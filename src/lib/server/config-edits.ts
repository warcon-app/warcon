// Writing a game's config document. Whatever changes one in Warcon makes the new document and hands it
// to writeConfig. It goes whole (PUT /v1/config) while it fits the 64 KB the game takes in one
// request. Past that, where a long list of players brings it, what changed goes instead: builds from
// 0.3.3 take edits that each name one setting and leave the rest of the file alone (PATCH /v1/config;
// from the WARDOGS team's own reference, 2026-12-10, a live server's answer has not been seen).
//
// A setting goes by the id the server itself gives it ("WDGameSession.ServerName"), from the list of
// settings in its capabilities document. That list has every setting's value too, so it is read for
// the write at hand and nothing of it is kept.
import { parseIni, unquote } from '../config-doc';
import { S_SESSION } from '../config-fields';
import { parseQueueEntry, QUEUE_KEY } from '../queue-doc';
import { RESERVED_KEY } from '../reserved-doc';
import type { WardogsClient } from './rcon';

/** What the game's listener takes in one request (limits.maxBodyBytes, the same on every build seen). */
export const MAX_BODY_BYTES = 65_536;
/** Left of it by a body of edits, as the official console leaves it. */
const MARGIN_BYTES = 64;
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
const kb = (text: string): number => Math.ceil(bytes(text) / 1024);

/** Whether the game takes the document in one request. */
export const fitsWhole = (text: string): boolean => bytes(text) <= MAX_BODY_BYTES;

const at = (section: string, key: string): string => `${section}|${key}`.toLowerCase();

/** The settings a server lets RCON change one at a time, by section and key. */
export type EditableSettings = ReadonlyMap<string, { id: string; list: boolean }>;

/**
 * Those settings as a capabilities document lists them, or null where the build takes no edits: no
 * PATCH /v1/config among its routes, or no file to write them to. The official console asks the same
 * of the build and of each setting: pinned by a launch switch, kept to the file or of a part of the
 * game that is not loaded, and RCON may not change it.
 */
export function editableSettings(caps: any): EditableSettings | null {
	const routes: unknown[] = Array.isArray(caps?.routes) ? caps.routes : [];
	const edit = caps?.config?.edit;
	if (
		typeof edit !== 'string' ||
		!edit ||
		!caps.config.writable ||
		!routes.some((r) => typeof r === 'string' && /^\s*PATCH\s+\/v1\/config\s*$/i.test(r))
	)
		return null;
	const out = new Map<string, { id: string; list: boolean }>();
	for (const s of Array.isArray(caps.settings) ? caps.settings : []) {
		if (typeof s?.id !== 'string' || typeof s.section !== 'string' || typeof s.key !== 'string')
			continue;
		if (s.editableInRcon !== true || s.fileOnly === true || s.lockedBy || s.available === false)
			continue;
		out.set(at(s.section, s.key), { id: s.id, list: s.array === true });
	}
	return out;
}

/** Whether a capabilities document lists a setting RCON may change. */
export const canEdit = (caps: unknown, section: string, key: string): boolean =>
	!!editableSettings(caps)?.has(at(section, key));

/** What the server lets RCON change one at a time, asked of it. */
const settingsOf = async (client: WardogsClient): Promise<EditableSettings | null> =>
	editableSettings(await client.json('GET', '/v1/capabilities'));

/** Whether a setting can still be changed once the document is too long to go whole. */
export const takesEdits = async (
	client: WardogsClient,
	section: string,
	key: string
): Promise<boolean> => !!(await settingsOf(client))?.has(at(section, key));

/** One edit of a PATCH /v1/config body, its values written as the document's text has them. */
export type ConfigEdit =
	| { setting: string; set: string | string[] }
	| { setting: string; add: string[] }
	| { setting: string; remove: string[] };

/**
 * The lists of players, which can be longer than a request: only who came and who went is sent, each
 * taken off by what this makes of their entry. Any other list is set whole, since its order counts.
 */
const PLAYER_LISTS = new Map<string, (entry: string) => string>([
	[at(S_SESSION, RESERVED_KEY), unquote],
	// the game knows a queue priority by its SteamID: one added replaces the player's
	[at(S_SESSION, QUEUE_KEY), (entry) => parseQueueEntry(entry)?.steamId ?? entry]
]);

const settingsIn = (text: string) =>
	new Map(
		parseIni(text).sections.flatMap((s) =>
			s.keys.map((k) => [at(s.name, k.key), { key: k.key, values: k.values }] as const)
		)
	);
const same = (a: string[], b: string[]): boolean =>
	a.length === b.length && a.every((v, i) => v === b[i] || unquote(v) === unquote(b[i]));

/**
 * What turns one document into the other, as edits of the settings that differ; `beyond` names the
 * first of them that no edit can change (RCON may not, or its line is gone), and then nothing is to
 * be sent. A difference that is no setting's, such as a comment, is not among the edits.
 */
export function editsBetween(
	before: string,
	after: string,
	editable: EditableSettings
): { edits: ConfigEdit[]; beyond: string } {
	const was = settingsIn(before);
	const now = settingsIn(after);
	const edits: ConfigEdit[] = [];
	for (const [name, { key }] of was) if (!now.has(name)) return { edits: [], beyond: key };
	for (const [name, { key, values }] of now) {
		const old = was.get(name)?.values;
		if (old && same(old, values)) continue;
		const s = editable.get(name);
		if (!s) return { edits: [], beyond: key };
		const idOf = s.list ? PLAYER_LISTS.get(name) : undefined;
		if (!idOf) {
			edits.push({ setting: s.id, set: s.list ? values : (values[0] ?? '') });
			continue;
		}
		const had = new Map((old ?? []).map((v) => [idOf(v), unquote(v)]));
		const has = new Set(values.map(idOf));
		const remove = [...had.keys()].filter((id) => !has.has(id));
		const add = values.filter((v) => had.get(idOf(v)) !== unquote(v));
		if (remove.length) edits.push({ setting: s.id, remove });
		if (add.length) edits.push({ setting: s.id, add });
	}
	return { edits, beyond: '' };
}

const bodyOf = (edits: ConfigEdit[]): string => JSON.stringify({ edits });

/**
 * The edits as request bodies that each fit `limit`, in order: a long list goes in parts. Null when
 * one value is over it by itself.
 */
export function editBodies(
	edits: ConfigEdit[],
	limit = MAX_BODY_BYTES - MARGIN_BYTES
): string[] | null {
	const bodies: string[] = [];
	let batch: ConfigEdit[] = [];
	const flush = () => {
		if (batch.length) bodies.push(bodyOf(batch));
		batch = [];
	};
	for (const edit of edits) {
		if ('set' in edit) {
			if (bytes(bodyOf([edit])) > limit) return null;
			if (bytes(bodyOf([...batch, edit])) > limit) flush();
			batch.push(edit);
			continue;
		}
		const op = 'add' in edit ? 'add' : 'remove';
		let left = 'add' in edit ? edit.add : edit.remove;
		const part = (n: number) => ({ setting: edit.setting, [op]: left.slice(0, n) }) as ConfigEdit;
		while (left.length) {
			// the most entries that still fit beside what the batch holds
			let low = 0;
			let high = left.length;
			while (low < high) {
				const n = Math.ceil((low + high) / 2);
				if (bytes(bodyOf([...batch, part(n)])) <= limit) low = n;
				else high = n - 1;
			}
			if (!low && !batch.length) return null;
			if (low) batch.push(part(low));
			left = left.slice(low);
			if (left.length) flush();
		}
	}
	flush();
	return bodies;
}

/** A write's answer from the game: PUT's and PATCH's have one shape. */
export interface ConfigAnswer {
	status: number;
	body: any;
	etag: string;
}

const refused = (status: number, code: string, message: string): ConfigAnswer => ({
	status,
	body: { ok: false, error: { code, message } },
	etag: ''
});

/**
 * Writes `text` over the document `doc`, as read a moment ago: the game refuses it when the document
 * has moved on since. The answer is the game's own, or a refusal in its shape (`document_too_large`)
 * when the document is past what it takes whole and this change is more than it takes as edits.
 * Edits that go in several requests stop at the first one refused, and what went before it stands:
 * whoever asked reads the document again and sends what is left.
 */
export async function writeConfig(
	client: WardogsClient,
	doc: { text: string; revision: string },
	text: string
): Promise<ConfigAnswer> {
	if (fitsWhole(text)) return client.configCall('PUT', '/v1/config', text, doc.revision);
	const size = `The config file is ${kb(text)} KB and the game takes at most ${MAX_BODY_BYTES / 1024} KB at once.`;
	const tooLarge = (why: string) => refused(413, 'document_too_large', `${size} ${why}`);
	const editable = await settingsOf(client);
	if (!editable)
		return tooLarge("This server's build takes no smaller change than the whole file.");
	const { edits, beyond } = editsBetween(doc.text, text, editable);
	if (beyond)
		return tooLarge(
			`Past that it takes changes to single settings only, and ${beyond} cannot be changed that way.`
		);
	const bodies = editBodies(edits);
	if (!bodies) return tooLarge('One of the settings changed is over that by itself.');
	if (!bodies.length)
		return tooLarge('Past that it takes changes to settings only, and this changes none.');
	let answer: ConfigAnswer = refused(502, 'bad_response', '');
	let revision = doc.revision;
	for (const body of bodies) {
		answer = await client.configCall('PATCH', '/v1/config', body, revision, 'application/json');
		if (answer.status < 200 || answer.status >= 300 || answer.body.ok === false) return answer;
		revision = answer.body.revision || answer.etag || revision;
		// Every entry taken off is one the document had at this revision.
		const told: unknown[] = Array.isArray(answer.body.edits) ? answer.body.edits : [];
		if (told.some((e) => Number((e as { notListed?: unknown } | null)?.notListed) > 0))
			return refused(502, 'not_listed', 'The server did not find every entry to take off.');
	}
	return answer;
}
