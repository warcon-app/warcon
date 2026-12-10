// Writing the config document: whole while it fits the game's 64 KB, and past that only what
// changed, as the edits 0.3.3 takes. Run against the mock game, every request it gets recorded.
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import type { Env } from './env';
import {
	editableSettings,
	editBodies,
	editsBetween,
	fitsWhole,
	MAX_BODY_BYTES,
	takesEdits,
	writeConfig,
	type ConfigEdit
} from './config-edits';
import { ACTIONS, readConfig } from './actions';
import { writeServerName } from './live-name-write';
import { MOCK_PASSWORD } from './mockgame';
import { WardogsClient } from './rcon';
import { rewriteRotation } from './rotation-shuffle';
import { getScalar, parseIni, setArrayInText, setScalarInText } from '../config-doc';
import { S_ROTATION, S_SESSION } from '../config-fields';
import { reservedFromText, reservedIntoText } from '../reserved-doc';
import { rotationFromText, rotationIntoText } from '../rotation-doc';

const id = (n: number) => String(76561198000000000n + BigInt(n));
const ids = (from: number, count: number) => Array.from({ length: count }, (_, i) => id(from + i));

interface Sent {
	method: string;
	path: string;
	body: string;
	revision: string;
}

/** A client to a mock game of its own, and the writes it was sent. */
function game() {
	const client = new WardogsClient(
		{} as Env,
		{ id: 'edits', host: 'demo', port: 1, scheme: 'http' },
		MOCK_PASSWORD,
		randomUUID()
	);
	const sent: Sent[] = [];
	const reads: string[] = [];
	const raw = client.raw.bind(client);
	client.raw = async (method, path, body, headers) => {
		if (method === 'GET') reads.push(path);
		else
			sent.push({
				method,
				path,
				body: body ?? '',
				revision: (headers?.['If-Match'] ?? '').replace(/"/g, '')
			});
		return raw(method, path, body, headers);
	};
	return { client, sent, reads };
}

const S_RCON = '/Script/WDRCON.WDRCONSettings';
const SECRET = 'hunter2-rcon';

/**
 * The same with a list of reserved players already too long for the document to go whole, and the
 * RCON password in it, as a live one has.
 */
async function largeGame(count = 4000) {
	const g = game();
	let doc = await readConfig(g.client);
	await writeConfig(g.client, doc, setScalarInText(doc.text, S_RCON, 'Password', SECRET));
	doc = await readConfig(g.client);
	const text = reservedIntoText(doc.text, ids(1, count));
	expect(fitsWhole(text)).toBe(false);
	expect((await writeConfig(g.client, doc, text)).status).toBe(200);
	doc = await readConfig(g.client);
	expect(reservedFromText(doc.text)).toEqual(ids(1, count));
	g.sent.length = 0;
	g.reads.length = 0;
	return { ...g, doc };
}

afterEach(() => {
	delete process.env.MOCK_LIVE_BUILD;
});

const caps = (over: object = {}) => ({
	routes: ['GET /v1/config', 'PUT /v1/config', 'PATCH /v1/config'],
	config: { writable: true, document: '/v1/config', edit: '/v1/config' },
	settings: [
		{
			id: 'WDGameSession.ServerName',
			section: S_SESSION,
			key: 'ServerName',
			value: 'Ours',
			editableInRcon: true
		},
		{
			id: 'WDGameSession.DefaultReservedPlayerIds',
			section: S_SESSION,
			key: 'DefaultReservedPlayerIds',
			array: true,
			value: id(1),
			editableInRcon: true
		}
	],
	...over
});

describe('editableSettings', () => {
	test('the ids of what RCON may change, and no value of anything', () => {
		const got = editableSettings(
			caps({
				settings: [
					...caps().settings,
					{ id: 'A.Pinned', section: 'A', key: 'Pinned', editableInRcon: true, lockedBy: 'Switch' },
					{ id: 'A.File', section: 'A', key: 'File', editableInRcon: true, fileOnly: true },
					{ id: 'A.No', section: 'A', key: 'No', value: 'hunter2' },
					{ id: 'A.Off', section: 'A', key: 'Off', editableInRcon: true, available: false },
					{ id: 7, section: 'A', key: 'Odd', editableInRcon: true },
					null
				]
			})
		)!;
		expect([...got]).toEqual([
			[`${S_SESSION}|ServerName`.toLowerCase(), { id: 'WDGameSession.ServerName', list: false }],
			[
				`${S_SESSION}|DefaultReservedPlayerIds`.toLowerCase(),
				{ id: 'WDGameSession.DefaultReservedPlayerIds', list: true }
			]
		]);
	});

	test('null where the build takes no edits, or has no file to write them to', () => {
		expect(editableSettings(caps({ routes: ['PUT /v1/config'] }))).toBeNull();
		expect(editableSettings(caps({ config: { writable: true } }))).toBeNull();
		expect(editableSettings(caps({ config: { writable: false, edit: '/v1/config' } }))).toBeNull();
		for (const odd of [null, undefined, {}, 'text', { routes: 'PATCH /v1/config' }])
			expect(editableSettings(odd)).toBeNull();
	});
});

describe('editsBetween', () => {
	const names = new Map(
		(
			[
				[S_SESSION, 'ServerName', false],
				[S_SESSION, 'DefaultReservedPlayerIds', true],
				[S_ROTATION, 'RotationEntries', true],
				[S_ROTATION, 'bEnabled', false]
			] as const
		).map(([section, key, list]) => [
			`${section}|${key}`.toLowerCase(),
			{ id: `${section.split('.').at(-1)}.${key}`, list }
		])
	);
	const DOC = [
		`[${S_SESSION}]`,
		'ServerName="Our // server"',
		'ServerPassword=joinme',
		'!DefaultReservedPlayerIds=ClearArray',
		...ids(1, 4).map((x) => `.DefaultReservedPlayerIds=${x}`),
		'; a note',
		`[${S_ROTATION}]`,
		'bEnabled=True',
		'.RotationEntries=(Map="A")',
		'.RotationEntries=(Map="B")',
		''
	].join('\n');
	const between = (after: string) => editsBetween(DOC, after, names);

	test('nothing for the same document, whatever its quotes and comments', () => {
		expect(between(DOC)).toEqual({ edits: [], beyond: '' });
		expect(between(DOC.replace('; a note', '; another'))).toEqual({ edits: [], beyond: '' });
		expect(between(DOC.replace(`=${id(1)}`, `="${id(1)}"`))).toEqual({ edits: [], beyond: '' });
	});

	test('a list of players as who came and who went, in whatever order it now stands', () => {
		const after = reservedIntoText(DOC, [id(9), id(4), id(1), id(2), id(8)]);
		expect(between(after).edits).toEqual([
			{ setting: 'WDGameSession.DefaultReservedPlayerIds', remove: [id(3)] },
			{ setting: 'WDGameSession.DefaultReservedPlayerIds', add: [id(9), id(8)] }
		]);
		expect(between(reservedIntoText(DOC, [])).edits).toEqual([
			{ setting: 'WDGameSession.DefaultReservedPlayerIds', remove: ids(1, 4) }
		]);
	});

	test('any other list whole, its order being part of it; a value as the text has it', () => {
		const after = setArrayInText(
			setScalarInText(DOC, S_SESSION, 'ServerName', 'New name'),
			S_ROTATION,
			'RotationEntries',
			['(Map="B")', '(Map="A")', '(Map="B")']
		);
		expect(between(after).edits).toEqual([
			{ setting: 'WDGameSession.ServerName', set: 'New name' },
			{
				setting: 'WDServerMapRotationSettings.RotationEntries',
				set: ['(Map="B")', '(Map="A")', '(Map="B")']
			}
		]);
	});

	test('a setting the document did not have yet', () => {
		const bare = `[${S_SESSION}]\n`;
		expect(editsBetween(bare, reservedIntoText(bare, [id(1)]), names).edits).toEqual([
			{ setting: 'WDGameSession.DefaultReservedPlayerIds', add: [id(1)] }
		]);
	});

	test('names what no edit can change, and then sends nothing at all', () => {
		const both = setScalarInText(
			setScalarInText(DOC, S_SESSION, 'ServerName', 'New'),
			S_SESSION,
			'ServerPassword',
			'other'
		);
		expect(between(both)).toEqual({ edits: [], beyond: 'ServerPassword' });
		// a line taken out is not a value the game can be given
		expect(between(DOC.replace('bEnabled=True\n', ''))).toEqual({ edits: [], beyond: 'bEnabled' });
	});
});

describe('editBodies', () => {
	const entries = (bodies: string[]) =>
		bodies.flatMap((b) => (JSON.parse(b).edits as ConfigEdit[]).map((e) => ({ ...e })));

	test('a long list goes in parts that each fit, every entry once and in order', () => {
		const add = ids(1, 1000);
		const bodies = editBodies(
			[
				{ setting: 'S.Name', set: 'x' },
				{ setting: 'S.List', add }
			],
			4096
		)!;
		expect(bodies.length).toBeGreaterThan(4);
		for (const b of bodies) expect(Buffer.byteLength(b)).toBeLessThanOrEqual(4096);
		// as few as they can be: every part but the last is full
		for (const b of bodies.slice(0, -1)) expect(Buffer.byteLength(b)).toBeGreaterThan(4096 - 40);
		const [first, ...rest] = entries(bodies);
		expect(first).toEqual({ setting: 'S.Name', set: 'x' });
		expect(rest.flatMap((e) => (e as { add: string[] }).add)).toEqual(add);
	});

	test('a removal that fills a request is not split by the add after it', () => {
		const bodies = editBodies(
			[
				{ setting: 'S.List', remove: ids(1, 180) },
				{ setting: 'S.List', add: ids(500, 180) }
			],
			4096
		)!;
		expect(bodies).toHaveLength(2);
		expect(entries(bodies).map((e) => Object.keys(e)[1])).toEqual(['remove', 'add', 'add']);
	});

	test('null for one value that is over a request by itself', () => {
		expect(editBodies([{ setting: 'S.Name', set: 'x'.repeat(5000) }], 4096)).toBeNull();
		expect(editBodies([{ setting: 'S.List', add: ['x'.repeat(5000)] }], 4096)).toBeNull();
		expect(editBodies([], 4096)).toEqual([]);
	});
});

describe('writeConfig', () => {
	test('a document that fits goes whole, as it always has, and nothing else is asked', async () => {
		const g = game();
		const doc = await readConfig(g.client);
		const text = reservedIntoText(doc.text, [id(1)]);
		g.reads.length = 0;
		const r = await writeConfig(g.client, doc, text);
		expect(r.status).toBe(200);
		expect(g.sent).toEqual([
			{ method: 'PUT', path: '/v1/config', body: text, revision: doc.revision }
		]);
		expect(g.reads).toEqual([]);
	});

	test('past that only what changed is sent, and the rest of the file stays as it was', async () => {
		const g = await largeGame();
		const name = setScalarInText(g.doc.text, S_SESSION, 'ServerName', 'Renamed');
		const r = await writeConfig(g.client, g.doc, reservedIntoText(name, ids(2, 4000)));
		expect(r.status).toBe(200);
		expect(g.sent).toHaveLength(1);
		expect(g.sent[0]).toMatchObject({ method: 'PATCH', revision: g.doc.revision });
		expect(JSON.parse(g.sent[0].body)).toEqual({
			edits: [
				{ setting: 'WDGameSession.ServerName', set: 'Renamed' },
				{ setting: 'WDGameSession.DefaultReservedPlayerIds', remove: [id(1)] },
				{ setting: 'WDGameSession.DefaultReservedPlayerIds', add: [id(4001)] }
			]
		});
		const after = await readConfig(g.client);
		expect(after.revision).toBe(r.body.revision);
		expect(after.text).toBe(reservedIntoText(name, ids(2, 4000)));
		// the document has the RCON password; what was sent does not
		expect(getScalar(parseIni(after.text), S_RCON, 'Password')).toBe(SECRET);
		expect(g.sent[0].body).not.toContain(SECRET);
	});

	test('a list longer than a request goes in several, each against the revision before it', async () => {
		const g = await largeGame();
		const r = await writeConfig(g.client, g.doc, reservedIntoText(g.doc.text, ids(1, 9000)));
		expect(r.status).toBe(200);
		expect(g.sent.length).toBeGreaterThan(1);
		for (const s of g.sent) {
			expect(s.method).toBe('PATCH');
			expect(Buffer.byteLength(s.body)).toBeLessThanOrEqual(MAX_BODY_BYTES);
		}
		expect(new Set(g.sent.map((s) => s.revision)).size).toBe(g.sent.length);
		const after = await readConfig(g.client);
		expect(after.revision).toBe(r.body.revision);
		expect(reservedFromText(after.text)).toEqual(ids(1, 9000));
	});

	test('a rotation written into a long document keeps its order, repeats and all', async () => {
		const g = await largeGame();
		const rot = rotationFromText(g.doc.text);
		const entries = [...rot.entries.slice().reverse(), rot.entries[0]];
		const text = rotationIntoText(g.doc.text, { ...rot, entries });
		expect((await writeConfig(g.client, g.doc, text)).status).toBe(200);
		expect(g.sent.map((s) => s.method)).toEqual(['PATCH']);
		expect(rotationFromText((await readConfig(g.client)).text).entries).toEqual(entries);
	});

	test('refused without a write: a build that takes no edits, and a change that is none', async () => {
		const g = await largeGame();
		const named = setScalarInText(g.doc.text, S_SESSION, 'ServerName', 'Renamed');
		const told = async (text: string) => {
			const r = await writeConfig(g.client, g.doc, text);
			expect([r.status, r.body.ok, r.body.error.code]).toEqual([413, false, 'document_too_large']);
			return r.body.error.message as string;
		};
		expect(await told(setScalarInText(named, S_RCON, 'Password', 'another'))).toMatch(
			/^The config file is \d+ KB and the game takes at most 64 KB at once\. .*Password /
		);
		expect(await told(`${g.doc.text}; a note\n`)).toContain('changes none');
		expect(
			await told(
				setArrayInText(g.doc.text, S_ROTATION, 'RotationEntries', ['x'.repeat(MAX_BODY_BYTES)])
			)
		).toContain('by itself');
		process.env.MOCK_LIVE_BUILD = 'true';
		expect(await told(named)).toContain('no smaller change');
		expect(g.sent).toEqual([]);
	});

	test('a document that moved on is the game’s 412, and nothing is written', async () => {
		const g = await largeGame();
		const text = reservedIntoText(g.doc.text, ids(1, 4001));
		const r = await writeConfig(g.client, { ...g.doc, revision: 'demo00000000' }, text);
		expect(r.status).toBe(412);
		expect(reservedFromText((await readConfig(g.client)).text)).toHaveLength(4000);
	});

	test('a refusal part way stops there; what went before it stands', async () => {
		const g = await largeGame();
		const raw = g.client.raw.bind(g.client);
		g.client.raw = async (method, path, body, headers) =>
			method === 'PATCH' && g.sent.length === 1
				? {
						status: 503,
						statusText: '',
						headers: {},
						text: '{"ok":false,"error":{"code":"busy","message":"later"}}'
					}
				: raw(method, path, body, headers);
		const r = await writeConfig(g.client, g.doc, reservedIntoText(g.doc.text, ids(1, 12_000)));
		expect([r.status, r.body.error.code]).toEqual([503, 'busy']);
		expect(g.sent).toHaveLength(1);
		const held = reservedFromText((await readConfig(g.client)).text);
		expect(held.length).toBeGreaterThan(4000);
		expect(held).toEqual(ids(1, held.length));
	});

	test('an entry the server says it did not find to take off is a failure, not a success', async () => {
		const g = await largeGame();
		const raw = g.client.raw.bind(g.client);
		g.client.raw = async (method, path, body, headers) => {
			const r = await raw(method, path, body, headers);
			if (method !== 'PATCH') return r;
			const said = JSON.parse(r.text);
			said.edits = [
				{ setting: 'WDGameSession.DefaultReservedPlayerIds', removed: 0, notListed: 1 }
			];
			return { ...r, text: JSON.stringify(said) };
		};
		const r = await writeConfig(g.client, g.doc, reservedIntoText(g.doc.text, ids(2, 3999)));
		expect([r.status, r.body.error.code]).toEqual([502, 'not_listed']);
	});

	test('takesEdits: the setting on a build that lets RCON change it, and no other', async () => {
		const { client } = game();
		expect(await takesEdits(client, S_SESSION, 'DefaultReservedPlayerIds')).toBe(true);
		expect(await takesEdits(client, S_RCON, 'Password')).toBe(false);
		process.env.MOCK_LIVE_BUILD = 'true';
		expect(await takesEdits(client, S_SESSION, 'DefaultReservedPlayerIds')).toBe(false);
	});
});

// Everything in Warcon that changes the document, on one too long to go whole.
describe('the panel on a server whose file is past 64 KB', () => {
	const edits = (sent: Sent[]) => sent.flatMap((s) => JSON.parse(s.body).edits as ConfigEdit[]);

	test('the Config tab sends the settings that changed, and no credential', async () => {
		const g = await largeGame();
		const shown = (await ACTIONS.config.run(g.client, {})) as { text: string; revision: string };
		expect(shown.text).not.toContain(SECRET);
		const text = setScalarInText(shown.text, 'MatchState.Playing.KOTH', 'ScorePeriod', '30');
		const r = await ACTIONS.configApply.run(g.client, { text, revision: shown.revision });
		expect(r).toMatchObject({ ok: true, conflict: false });
		expect(edits(g.sent)).toEqual([{ setting: 'KOTH.ScorePeriod', set: '30' }]);
		const now = (await readConfig(g.client)).text;
		expect(now).toBe(setScalarInText(g.doc.text, 'MatchState.Playing.KOTH', 'ScorePeriod', '30'));
		expect(JSON.stringify(r)).not.toContain(SECRET);
	});

	test('an edit of a document that moved on is a conflict, unless it is forced', async () => {
		const g = await largeGame();
		const shown = (await ACTIONS.config.run(g.client, {})) as { text: string; revision: string };
		await writeServerName(g.client, 'Someone else’s');
		g.sent.length = 0;
		const text = setScalarInText(shown.text, 'MatchState.Playing.KOTH', 'ScorePeriod', '30');
		const at = { text, revision: shown.revision };
		expect(await ACTIONS.configApply.run(g.client, at)).toMatchObject({
			ok: false,
			conflict: true,
			errorMessage: 'The config changed on the server since it was loaded.'
		});
		expect(g.sent).toEqual([]);
		expect(await ACTIONS.configApply.run(g.client, { ...at, force: true })).toMatchObject({
			ok: true
		});
		// forced means what it does with a whole file: the other change is written over
		expect((await readConfig(g.client)).text).toBe(
			setScalarInText(g.doc.text, 'MatchState.Playing.KOTH', 'ScorePeriod', '30')
		);
	});

	test('what cannot go as an edit is refused by name, never by value', async () => {
		const g = await largeGame();
		const { text } = (await ACTIONS.config.run(g.client, {})) as { text: string };
		const refused: any = await ACTIONS.configApply
			.run(g.client, { text: setScalarInText(text, S_RCON, 'Password', 'typed-by-me') })
			.catch((e) => e);
		expect([refused.status, refused.code]).toEqual([413, 'document_too_large']);
		expect(refused.message).toContain('Password cannot be changed that way');
		for (const secret of [SECRET, 'typed-by-me'])
			expect(refused.message + JSON.stringify(refused.body)).not.toContain(secret);
		// checking it first would send all of it
		const check: any = await ACTIONS.configValidate.run(g.client, { text }).catch((e) => e);
		expect([check.status, check.code]).toEqual([413, 'document_too_large']);
		expect(g.sent).toEqual([]);
	});

	test('a slot by hand, the rotation and the server name each send their own setting', async () => {
		const g = await largeGame();
		await ACTIONS.reservedAdd.run(g.client, { steamId: id(9000) });
		await ACTIONS.reservedRemove.run(g.client, { steamId: id(1) });
		expect(await writeServerName(g.client, 'Two // slashes')).toBe('written');
		const turned = await rewriteRotation(g.client, ({ entries }) => entries.slice().reverse());
		expect(g.sent.map((s) => s.method)).toEqual(['PATCH', 'PATCH', 'PATCH', 'PATCH']);
		const sent = edits(g.sent);
		expect(sent.slice(0, 3)).toEqual([
			{ setting: 'WDGameSession.DefaultReservedPlayerIds', add: [id(9000)] },
			{ setting: 'WDGameSession.DefaultReservedPlayerIds', remove: [id(1)] },
			{ setting: 'WDGameSession.ServerName', set: '"Two // slashes"' }
		]);
		// (the demo's file has `bEnabled=true`, which is written `True`)
		expect(sent.slice(3).map((e) => e.setting)).toEqual([
			'WDServerMapRotationSettings.bEnabled',
			'WDServerMapRotationSettings.RotationEntries'
		]);
		const now = (await readConfig(g.client)).text;
		expect(reservedFromText(now)).toEqual([...ids(2, 3999), id(9000)]);
		expect(getScalar(parseIni(now), S_SESSION, 'ServerName')).toBe('Two // slashes');
		expect(rotationFromText(now).entries).toEqual(turned!);
	});
});
