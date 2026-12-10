// The action registry: every game-server operation the panel can perform, with the
// capability it needs (see $lib/capabilities). Routes call `runAction` and audit the result.
import { createHash } from 'node:crypto';
import type { Capability } from '../capabilities';
import { ApiError, int, str } from './http';
import { gamePath } from './hostpolicy';
import { classifyGameError, etagOf, GameError, parseJson, WardogsClient } from './rcon';
import { canEdit, fitsWhole, MAX_BODY_BYTES, writeConfig, type ConfigAnswer } from './config-edits';
import { field, named, noteStrange } from './renamed';
import { giveRate, takeRate } from './ratelimit';
import { steamIdRefusal } from './steam';
import { S_SESSION } from '../config-fields';
import { QUEUE_KEY } from '../queue-doc';
import { reservedFromText, reservedIntoText } from '../reserved-doc';
import { experiencesOn, saneScores } from '../format';
import { MAX_CHAT } from '../chat';
import { hideSecretValues, redactSecrets, restoreSecrets, SECRET_PLACEHOLDER } from '../config-doc';
import { feedReportOf } from '../feed-report';
import { CHAT_MAX_LIMIT, CHAT_PAGE, chatReadOf, chatTermsOf, type ChatRead } from '../chat-read';
import { hiddenNameOf } from '../anonymous';

export interface ActionDef {
	cap: Capability;
	/**
	 * Only an owner of the server's organisation (or the site owner) may run it, in person: never
	 * an API key, whatever capabilities it carries. For what is the organisation's own agreement
	 * rather than a permission it hands out (accepting the game's chat terms). Checked where
	 * `cap` is, in rcon-run.ts.
	 */
	manager?: true;
	/**
	 * Read on a timer by an open page (the Chat tab). It takes its turn in the server's lane with
	 * the worker's own looks, behind people's commands and rules' deliveries.
	 */
	poll?: true;
	mutating: boolean;
	// What the audit row's target column should hold.
	target?: (p: any) => string;
	/**
	 * What the audit row's detail column keeps instead of the raw params. Set on actions whose
	 * payload can carry credentials (a config document, a raw body); everything else is stored
	 * as sent, redacted by key.
	 */
	audit?: (p: any) => unknown;
	run: (client: WardogsClient, p: any) => Promise<unknown>;
}

/** Length and SHA-256 of a text payload: enough to match an audit row to a document, never the text. */
const fingerprint = (text: unknown) => {
	const s = String(text ?? '');
	return { length: s.length, sha256: createHash('sha256').update(s).digest('hex') };
};

/**
 * What the trail keeps of a raw request's body: JSON as it was sent (writeAudit redacts it by key
 * name), and the fingerprint of a text body and of anything that edits the config. From 0.3.3 an
 * edit names its setting in one field and gives the value in another, so no key says that a value is
 * a password; raw refuses the route, and a refusal is recorded like any other.
 */
const rawBody = (path: unknown, body: unknown): unknown => {
	if (typeof body === 'string') return fingerprint(body);
	const json = body === undefined ? '' : (JSON.stringify(body) ?? '');
	return json && (/config/i.test(str(path, 500)) || /"(edits|settings?)"\s*:/i.test(json))
		? fingerprint(json)
		: body;
};

// A string only: a JSON number that long arrives rounded to another 17-digit id (steam.ts).
const steamId = (v: unknown): string => {
	const id = typeof v === 'string' ? str(v, 32) : '';
	if (!/^\d{17}$/.test(id)) {
		throw new ApiError(400, steamIdRefusal(v));
	}
	return id;
};

const mapSelection = (p: any) => {
	const body: any = { map: str(p.map, 100) };
	if (!body.map) {
		throw new ApiError(400, 'map is required.');
	}
	if (Array.isArray(p.experiences) && p.experiences.length) {
		body.experiences = p.experiences.map((e: unknown) => str(e, 100)).filter(Boolean);
	}
	if (p.lighting) {
		body.lighting = str(p.lighting, 100);
	}
	if (p.zoneAlternator && p.zoneAlternator !== 'None') {
		body.zoneAlternator = str(p.zoneAlternator, 200);
	}
	return body;
};

const sameSelection = (entry: any, sel: any) => {
	const key = (v: unknown) => (!v || v === 'None' ? '' : String(v));
	const set = (ids: unknown) => [...((ids as string[]) || [])].sort().join('+');
	return (
		entry.map === sel.map &&
		set(entry.experiences) === set(sel.experiences) &&
		key(entry.lighting) === key(sel.lighting) &&
		key(entry.zoneAlternator) === key(sel.zoneAlternator)
	);
};

async function getRotation(client: WardogsClient) {
	const r = await client.json('GET', '/v1/rotation');
	const entries = (r.entries || []) as any[];
	noteStrange(client.serverId, 'rotation', r, entries);
	return {
		enabled: !!r.enabled,
		mode: String(r.mode || 'ordered').toLowerCase(),
		nowIndex: entries.findIndex((e) => e.status === 'now'),
		nextIndex: entries.findIndex((e) => e.status === 'next'),
		entries: entries.map((e) => ({
			map: e.map,
			experiences: e.experiences || [],
			lighting: e.lighting || '',
			zoneAlternator: e.zoneAlternator || '',
			denied: !!field(e, 'denied'),
			status: e.status || ''
		}))
	};
}

async function getStatus(client: WardogsClient, raw = false) {
	const s = await client.json('GET', '/v1/status');
	const rot = s.rotation || {};
	noteStrange(client.serverId, 'status', s, s.factionScores);
	const idx = (v: unknown) => (v === null || v === undefined ? -1 : Number(v));
	return {
		serverName: s.serverName || '',
		map: s.map || '',
		experiences: s.experiences || [],
		lighting: s.lighting || '',
		alternator: s.alternator || '',
		scoreTick: s.scoreTick?.current ?? null,
		scoreTickMin: s.scoreTick?.min ?? null,
		scoreTickMax: s.scoreTick?.max ?? null,
		scoreCap: s.scoreCap ?? null,
		matchSeconds: s.matchSeconds ?? null,
		playerCount: s.players?.current ?? 0,
		maxPlayers: s.players?.max ?? 0,
		// The game's own words, bound for style attributes and numeric reads: only safe shapes.
		scores: saneScores(named(s.factionScores, 'colorHex')),
		rotationNow: idx(rot.nowIndex),
		rotationNext: idx(rot.nextIndex),
		// Only for the connection test: fields the normaliser does not know (a build may add some).
		...(raw ? { raw: s } : {})
	};
}

// `etag`: live builds send the revision as a header too (CL-501228+), a fallback for the body's.
export const configResult = (status: number, body: any, etag = '') => ({
	ok: status >= 200 && status < 300 && body.ok !== false,
	status,
	conflict: status === 412,
	revision: body.revision || etag,
	errorCode: body.error?.code || '',
	errorMessage:
		body.error?.message || (status >= 200 && status < 300 ? '' : `Request failed (${status}).`),
	outcomes: body.outcomes || [],
	shadowed: body.shadowed || [],
	stripped: body.stripped || [],
	errors: body.errors || [],
	changed: body.changed || [],
	conflictDeltas: body.conflict || [],
	warnings: body.warnings || [],
	timingsMs: body.timingsMs || null
});

/** A route this build does not serve: 404 "No such endpoint." (renamed `no_route`) or a 405. */
const isNoRoute = (err: unknown): boolean =>
	err instanceof GameError && (err.code === 'no_route' || err.status === 405);

/** A read's answer, or null where the build does not serve the route; any other failure is thrown. */
async function servedOnly<T>(read: Promise<T>): Promise<T | null> {
	try {
		return await read;
	} catch (err) {
		if (isNoRoute(err)) return null;
		throw err;
	}
}

/** What the panel takes from each part of the capabilities document. */
const CAPABILITY_FACTS = {
	auth: ['scheme', 'header', 'maxAttemptsPerMinute', 'cooldownSeconds'],
	limits: ['maxBodyBytes', 'maxRequestsPerMinutePerIp'],
	config: ['writable', 'document', 'edit']
} as const;

/**
 * The capabilities document kept to the build's own facts, by name. Since 0.3.3 the same document
 * lists every setting of the config file with its value now, so the rest of it is the config
 * document by another name: it stays in the panel, whatever the game says it has masked.
 */
function capabilityFacts(data: any): Record<string, unknown> {
	const keep = (from: any, keys: readonly string[]) => {
		const out: Record<string, unknown> = {};
		for (const k of keys) {
			const v = from?.[k];
			if (typeof v === 'string') out[k] = v.slice(0, 200);
			else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
		}
		return out;
	};
	const facts = keep(data, ['apiVersion', 'build']);
	for (const [part, keys] of Object.entries(CAPABILITY_FACTS)) {
		const kept = keep(data?.[part], keys);
		if (Object.keys(kept).length) facts[part] = kept;
	}
	return facts;
}

/**
 * The config document as the game serves it, RCON password and all. For the worker and the edits
 * in this file that write the document back; what a caller is handed is the `config` action's
 * answer, which hides the credentials.
 */
export async function readConfig(c: WardogsClient): Promise<{
	revision: string;
	writable: boolean;
	text: string;
	sections: unknown[];
	warnings: unknown[];
}> {
	// Read raw for the headers: CL-501228 sends the revision as an ETag as well, which
	// covers a build that stops putting it in the body.
	const res = await c.raw('GET', '/v1/config');
	const d = parseJson(res.text) ?? {};
	if (res.status < 200 || res.status >= 300)
		throw classifyGameError('GET', '/v1/config', res.status, res.statusText, d, res.headers);
	const revision = d.revision || etagOf(res.headers);
	// Anything but a document (a proxy page, an empty answer) must never become a writable
	// empty file that the reserved-slot path would then PUT back over the real one.
	if (typeof d.text !== 'string' || !revision || !Array.isArray(d.sections))
		throw new GameError(502, 'The server did not return a config document.', 'bad_response');
	return {
		revision,
		writable: d.writable !== false,
		text: d.text,
		sections: d.sections,
		warnings: d.warnings || []
	};
}

/**
 * A document on its way back to the game: where a credential still reads as the placeholder the
 * caller was shown, the value the server has now goes back in its place.
 */
async function withSecrets(c: WardogsClient, text: unknown): Promise<string> {
	const sent = String(text ?? '');
	if (!sent.includes(SECRET_PLACEHOLDER)) return sent;
	const live = (await readConfig(c)).text;
	try {
		return restoreSecrets(sent, live);
	} catch (err) {
		throw new ApiError(400, err instanceof Error ? err.message : 'Bad document.', 'hidden_value');
	}
}

/**
 * An edited document past what the game takes whole: what it changes in the one the server has,
 * which must be the revision it was edited from unless the caller names none (a forced apply).
 */
async function applyLarge(
	c: WardogsClient,
	text: string,
	revision: string | undefined
): Promise<ConfigAnswer> {
	const doc = await readConfig(c);
	if (!revision || revision === doc.revision) return writeConfig(c, doc, text);
	const message = 'The config changed on the server since it was loaded.';
	return { status: 412, body: { error: { code: 'revision_mismatch', message } }, etag: '' };
}

/**
 * Reserved slots on a build without the live routes (CL-499480 and CL-501228 alike), the way the
 * official console does it: the DefaultReservedPlayerIds array of the config document, edited with
 * the smallest possible change and applied against the revision that was read. Bounded to that one
 * key, which is why `slots.manage` may do it without `config.apply`. The list has no length limit
 * (MaxReservedSlots holds player slots back for its members; it does not cap the list). Error
 * codes match what the live routes and the org list sync expect: 409 `already_reserved`,
 * 404 `reserved_not_found`; a second revision conflict is 412 `revision_conflict`, never a 409.
 */
async function reservedViaConfig(
	c: WardogsClient,
	id: string,
	op: 'add' | 'remove'
): Promise<{ message: string; via: 'config'; revision: string; pendingRestart: boolean }> {
	for (let attempt = 0; ; attempt++) {
		const doc = await readConfig(c);
		if (!doc.writable) {
			throw new GameError(
				400,
				'This server build has no live reserved-slot routes and reports its config document as read-only, so nothing can be reserved from the panel.',
				'config_readonly'
			);
		}
		const ids = reservedFromText(doc.text);
		const present = ids.includes(id);
		if (op === 'add') {
			if (present) {
				throw new GameError(409, `SteamId ${id} is already reserved.`, 'already_reserved');
			}
		} else if (!present) {
			throw new GameError(404, `SteamId ${id} has no reserved slot.`, 'reserved_not_found');
		}
		const next = op === 'add' ? [...ids, id] : ids.filter((x) => x !== id);
		const { status, body, etag } = await writeConfig(c, doc, reservedIntoText(doc.text, next));
		const r = configResult(status, body, etag);
		if (r.ok) {
			// Say what actually happened: the document is written, but the running server may not
			// read it until it restarts. The caller sees `pendingRestart` and the message says so.
			const live = await liveReservedIds(c).catch(() => null);
			const pendingRestart = live !== null && live.includes(id) !== (op === 'add');
			const done =
				op === 'add' ? `Reserved a slot for ${id}` : `Removed the reserved slot for ${id}`;
			return {
				message: pendingRestart
					? op === 'add'
						? `${done} in the config document. The running server takes it up when it restarts.`
						: `${done} in the config document. The running server keeps it until it restarts.`
					: `${done}.`,
				via: 'config',
				revision: r.revision,
				pendingRestart
			};
		}
		if (r.conflict) {
			if (attempt === 0) continue;
			throw new GameError(
				412,
				'The config document changed underneath this edit twice; try again.',
				'revision_conflict'
			);
		}
		// Classified like any other refusal (a missing PUT route stays no_route, so the sync never
		// reads it as "already gone") and without the body: a rejected document's error lines can
		// quote the file, which slots.manage alone may not see.
		const e = classifyGameError('PUT', '/v1/config', status, '', body);
		e.body = null;
		e.message = hideSecretValues(e.message, doc.text);
		throw e;
	}
}

/**
 * The running server's reserved list, or null on a build without the read route. Used to check
 * whether a document edit reached the running list: the live builds load DefaultReservedPlayerIds
 * at start, so a slot added or removed through the document reads back unchanged here until the
 * server restarts (seen on a real server 2026-09-15).
 */
export async function liveReservedIds(c: WardogsClient): Promise<string[] | null> {
	try {
		return ((await c.json('GET', '/v1/reserved-slots')).reservedSlots || []) as string[];
	} catch (err) {
		if (isNoRoute(err)) return null;
		throw err;
	}
}

/** Whether the build takes a reserved slot by the live route; one too old to say is asked by trying. */
async function takesReserved(c: WardogsClient): Promise<boolean> {
	const caps = (await servedOnly(ACTIONS.capabilities.run(c, {}))) as {
		features: { reservedSlots: boolean };
	} | null;
	return caps?.features.reservedSlots ?? true;
}

/**
 * The live route where the build takes one SteamID by it, the document otherwise. `viaConfig` is a
 * caller's word for which (the list sync, the slots page); without it the build is asked.
 */
async function editReserved(c: WardogsClient, p: any, op: 'add' | 'remove'): Promise<unknown> {
	const id = steamId(p.steamId);
	if (p.viaConfig === undefined ? await takesReserved(c) : !p.viaConfig) {
		try {
			return op === 'add'
				? await c.json('POST', '/v1/reserved-slots', { steamId: id })
				: await c.json('DELETE', `/v1/reserved-slots/${id}`);
		} catch (err) {
			if (!isNoRoute(err)) throw err;
		}
	}
	return reservedViaConfig(c, id, op);
}

function rotationSettingsOf(p: any): { rotationEnabled?: boolean; rotationMode?: string } {
	const body: { rotationEnabled?: boolean; rotationMode?: string } = {};
	if (p.rotationEnabled !== undefined)
		body.rotationEnabled =
			p.rotationEnabled === true || p.rotationEnabled === 'on' || p.rotationEnabled === 'true';
	if (p.rotationMode !== undefined)
		body.rotationMode = String(p.rotationMode).toLowerCase() === 'random' ? 'random' : 'ordered';
	return body;
}

/** The most players one group whisper may name. */
export const GROUP_MAX = 200;
/**
 * Players a server may be group-whispered in a minute. Each is a request to the game, whose
 * listener takes 600 a minute from one address; the worker's own looks use up to 90 of those
 * while someone watches the server, which leaves room for them, the official console and trigger
 * actions.
 */
export const GROUP_BUDGET = 300;
/** A group whisper starts no whisper after this long, so it never holds the server's lane for long. */
export const GROUP_MS = 10_000;

/**
 * A faction, or players named by SteamID, whispered one at a time: the game has no message route
 * for more than one player. Who is on is read first, in the same turn of the server's lane, so a
 * faction means whoever is on it now. A player gone by their turn is passed over; any other
 * refusal ends the run, as does GROUP_MS, and the answer says who got it and who did not. Each
 * whisper is sent once.
 */
async function whisperMany(c: WardogsClient, p: any) {
	const message = str(p.message, MAX_CHAT);
	if (!message) throw new ApiError(400, 'message is required.');
	const faction = typeof p.faction === 'string' ? str(p.faction, 100) : '';
	const listed = p.steamIds !== undefined;
	if (Boolean(faction) === listed) throw new ApiError(400, 'Give either faction or steamIds.');
	let asked: string[] = [];
	if (listed) {
		if (!Array.isArray(p.steamIds) || !p.steamIds.length)
			throw new ApiError(400, 'steamIds must be a list of SteamID64s.');
		if (p.steamIds.length > GROUP_MAX)
			throw new ApiError(400, `At most ${GROUP_MAX} players at once.`);
		asked = [...new Set(p.steamIds.map(steamId))] as string[];
	}
	const started = Date.now();
	const { players } = (await ACTIONS.players.run(c, {})) as {
		players: { steamId: string; faction: string | null }[];
	};
	const on = new Set(players.map((x) => x.steamId));
	const recipients = listed
		? asked.filter((id) => on.has(id))
		: players
				.filter((x) => x.faction === faction && /^\d{17}$/.test(x.steamId))
				.map((x) => x.steamId);
	const absent = asked.filter((id) => !on.has(id));
	if (!recipients.length)
		throw new ApiError(
			404,
			faction ? `No one is on ${faction}.` : 'None of these players is on the server.',
			'no_recipients'
		);
	const budget = `whisper:${c.serverId}`;
	const wait = takeRate(budget, recipients.length, GROUP_BUDGET, 60_000);
	if (wait)
		throw new ApiError(
			429,
			`This server has had ${GROUP_BUDGET} players whispered in groups in the last minute; try again in ${wait} s.`,
			'rate_limited'
		);

	const sent: string[] = [];
	let refused: GameError | null = null;
	let i = 0;
	try {
		for (; i < recipients.length; i++) {
			if (i > 0 && Date.now() - started >= GROUP_MS) break;
			try {
				await c.json('POST', `/v1/players/${recipients[i]}/message`, { message });
				sent.push(recipients[i]);
			} catch (err) {
				if (!(err instanceof GameError)) throw err;
				if (err.code === 'player_not_found') {
					absent.push(recipients[i]);
					continue;
				}
				refused = err;
				break;
			}
		}
	} finally {
		// Whispers never tried go back to the budget; a refused one was a request all the same.
		giveRate(budget, recipients.length - i - (refused ? 1 : 0));
	}
	// Not tried, the one refused included: the run ended before them.
	const unsent = recipients.slice(i);
	if (!sent.length) {
		if (refused) throw refused;
		if (!unsent.length)
			throw new ApiError(404, 'None of these players is on the server any more.', 'no_recipients');
	}
	const stopped = refused
		? refused.message
		: unsent.length
			? `Stopped after ${GROUP_MS / 1000} s.`
			: '';
	const to = faction ? ` on ${faction}` : '';
	const short = [
		absent.length ? `${absent.length} not on the server` : '',
		unsent.length ? `${unsent.length} not sent` : ''
	].filter(Boolean);
	return {
		message: short.length
			? `Whispered ${sent.length} of ${sent.length + absent.length + unsent.length} players${to}; ${short.join('; ')}.${stopped ? ` ${stopped}` : ''}`
			: `Whispered ${sent.length} player${sent.length === 1 ? '' : 's'}${to}.`,
		sent,
		absent,
		unsent,
		...(stopped ? { stopped } : {}),
		...(refused?.retryAfterMs ? { retryAfterMs: refused.retryAfterMs } : {})
	};
}

/** The chat terms version a request names; 0 when it names none. */
const termsVersion = (p: any): number => int(p?.version, 0, 0, 1_000_000);

export const ACTIONS: Record<string, ActionDef> = {
	// ---- reads (viewer) ----
	capabilities: {
		cap: 'server.view',
		mutating: false,
		run: async (c) => {
			const data = await c.json('GET', '/v1/capabilities');
			const listed = (Array.isArray(data.routes) ? data.routes : []).filter(
				(r: unknown): r is string => typeof r === 'string'
			);
			const routes = listed.map((r: string) =>
				r
					.trim()
					.replace(/\{[^}]*\}|:[^/\s]+/g, '*')
					.replace(/\s+/g, ' ')
			);
			return {
				routes: listed,
				features: {
					changeTeam: routes.includes('PATCH /v1/players/*'),
					configDocument: routes.includes('PUT /v1/config') && !!data.config?.writable,
					// One SteamID a request. From 0.3.3 the path takes a list of them in another body and
					// refuses the one ("playerIds is required"), with a route to remove a list beside it.
					// Its answer to a list has not been seen, so there the slots go through the document,
					// as on every live build before it.
					reservedSlots:
						routes.includes('POST /v1/reserved-slots') &&
						!routes.includes('POST /v1/reserved-slots/remove'),
					rotationEdit:
						routes.includes('POST /v1/rotation/entries') &&
						routes.includes('POST /v1/rotation/entries/*/move'),
					rotationSave: routes.includes('POST /v1/rotation/save'),
					liveSettings: routes.includes('PATCH /v1/settings'),
					serverId: routes.includes('GET /v1/server-id'),
					chat:
						routes.includes('GET /v1/chat') &&
						routes.includes('GET /v1/chat/terms') &&
						routes.includes('POST /v1/chat/terms'),
					feed: routes.includes('GET /v1/feed'),
					queueTiers: canEdit(data, S_SESSION, QUEUE_KEY)
				},
				raw: capabilityFacts(data)
			};
		}
	},
	status: { cap: 'server.view', mutating: false, run: (c, p) => getStatus(c, !!p.raw) },
	// Live build CL-499480: { status, uptimeSeconds, connections:{active}, gameThreadQueue:{inFlight,depth,rejectedTotal} }.
	health: { cap: 'server.view', mutating: false, run: (c) => c.json('GET', '/v1/health') },
	// Live build CL-501228 (2026-09-14): { serverId } is the join code the WARDOGS backend issued; read-only.
	serverId: {
		cap: 'server.view',
		mutating: false,
		run: async (c) => ({ serverId: String((await c.json('GET', '/v1/server-id')).serverId ?? '') })
	},
	players: {
		cap: 'server.view',
		mutating: false,
		run: async (c) => {
			const d = await c.json('GET', '/v1/players');
			// Anything but a list means the answer is not a player list (a proxy page, a half-written
			// response): treating it as "nobody on" would close every session and fire join triggers
			// for everyone on the next poll.
			if (!Array.isArray(d?.players))
				throw new GameError(502, 'The server did not return a player list.', 'bad_response', d);
			noteStrange(c.serverId, 'players', d, d.players);
			return {
				players: d.players.map((p: any) => {
					// Season 3: the name the others see, kept only for a player in anonymous mode
					const hiddenName = hiddenNameOf(p);
					// A number or nothing: the High ping kick rule goes by it.
					const ping = field(p, 'pingMs') ?? p.ping;
					return {
						name: p.name,
						steamId: p.steamId,
						faction: p.faction ?? null,
						kills: p.kills ?? 0,
						deaths: p.deaths ?? 0,
						cash: p.cash ?? 0,
						ping: Number.isFinite(ping) ? ping : null,
						...(hiddenName ? { hiddenName } : {})
					};
				})
			};
		}
	},
	maps: {
		cap: 'server.view',
		mutating: false,
		run: async (c) => ({
			maps: ((await c.json('GET', '/v1/catalog/maps')).maps || []).map((m: any) => ({
				id: m.id,
				display: m.displayName || m.id
			}))
		})
	},
	lightings: {
		cap: 'server.view',
		mutating: false,
		run: async (c) => ({
			lightings: ((await c.json('GET', '/v1/catalog/lightings')).lightings || []).map((l: any) => ({
				id: l.id,
				display: l.displayName || l.id
			}))
		})
	},
	experiences: {
		cap: 'server.view',
		mutating: false,
		run: async (c, p) => {
			const all = ((await c.json('GET', '/v1/catalog/experiences')).experiences || []).map(
				(e: any) => ({ id: e.id, display: e.displayName || e.id })
			);
			if (!p.map) {
				return { experiences: all };
			}
			const map = str(p.map, 100);
			const names = new Map(all.map((e: any) => [e.id, e.display]));
			const own = await servedOnly(
				c.json('GET', `/v1/catalog/maps/${encodeURIComponent(map)}/experiences`)
			);
			// No list per map on this build (0.3.3 took it away): the whole list, less what is named
			// for other maps, as the official console does.
			if (!own) return { experiences: experiencesOn(map, all) };
			return {
				experiences: (own.experiences || []).map((id: string) => ({
					id,
					display: names.get(id) || id
				}))
			};
		}
	},
	// A build that does not list a map's control zones has none to pick from.
	alternators: {
		cap: 'server.view',
		mutating: false,
		run: async (c, p) => {
			const d = await servedOnly(
				c.json('GET', `/v1/catalog/maps/${encodeURIComponent(str(p.map, 100))}/alternators`)
			);
			return {
				alternators: (d?.alternators || []).map((a: any) => ({
					tag: a.tag,
					display: a.displayName || a.tag
				}))
			};
		}
	},
	catalog: {
		cap: 'server.view',
		mutating: false,
		run: async (c) => {
			const [maps, lightings, experiences] = await Promise.all([
				ACTIONS.maps.run(c, {}),
				ACTIONS.lightings.run(c, {}),
				ACTIONS.experiences.run(c, {})
			]);
			return { ...(maps as object), ...(lightings as object), ...(experiences as object) };
		}
	},
	rotation: { cap: 'server.view', mutating: false, run: (c) => getRotation(c) },
	bans: {
		cap: 'server.view',
		mutating: false,
		run: async (c) => {
			const d = await c.json('GET', '/v1/bans');
			const bans = d.bans || [];
			noteStrange(c.serverId, 'bans', d, bans);
			return {
				bans: bans.map((b: any) => {
					const at = String(field(b, 'bannedAtUtc') ?? '');
					return {
						steamId: b.steamId,
						// Entries loaded from +DefaultBannedPlayerIds carry year 0001 and bannedBy "config".
						bannedAtUtc: /^0001-/.test(at) ? '' : at,
						bannedBy: b.bannedBy || '',
						reason: b.reason || ''
					};
				})
			};
		}
	},
	// `document: 1` also reads DefaultReservedPlayerIds from the config document (null when the
	// build has none), so the slots page can show which ids the running server has not caught up
	// with: in the document but not live arrives at restart; live but not in the document leaves.
	reserved: {
		cap: 'server.view',
		mutating: false,
		run: async (c, p) => {
			const reserved = (await c.json('GET', '/v1/reserved-slots')).reservedSlots || [];
			if (!p.document) return { reserved };
			let document: string[] | null = null;
			try {
				document = reservedFromText((await readConfig(c)).text);
			} catch (err) {
				if (!(err instanceof GameError)) throw err;
			}
			return { reserved, document };
		}
	},
	sponsor: {
		cap: 'server.view',
		mutating: false,
		run: async (c) => ({ imageUrl: (await c.json('GET', '/v1/sponsor')).imageUrl || '' })
	},
	// The game's own RCON log: who connected and what they ran. Audit trail, like the panel's
	// record of the same actions. The peer addresses are blanked in rcon-run.ts for everyone but
	// the site owner.
	serverLog: {
		cap: 'audit.read',
		mutating: false,
		run: async (c, p) => {
			const limit = int(p.limit, 50, 1, 500);
			const d = await c.json('GET', `/v1/audit?limit=${limit}`);
			return {
				entries: (d.entries || []).map((e: any) => ({
					timestampUtc: e.timestampUtc,
					peer: e.peer,
					sessionId: e.sessionId,
					event: e.event,
					detail: e.detail || ''
				}))
			};
		}
	},
	// The document without its credentials: the RCON password, its hash and the kill feed token
	// read as a placeholder for everyone, and validate/apply put the live values back. Nobody
	// needs them from here (README, "Roles"). The rest of the document (the join password, the
	// admin list, every setting) is for those who may apply it.
	config: {
		cap: 'config.apply',
		mutating: false,
		run: async (c) => {
			const doc = await readConfig(c);
			return hideSecretValues({ ...doc, text: redactSecrets(doc.text) }, doc.text);
		}
	},
	// Season 2's report on its kill feed (CL-516586 on; $lib/feed-report): on or not, and per
	// endpoint the scheme and host it posts to, its health and the last answer it had. It names
	// every service the server posts to, so it is for those who may apply the config, as the
	// document is. Kept to the known fields; a build without the route answers no_route.
	feed: {
		cap: 'config.apply',
		mutating: false,
		run: async (c) => {
			const report = feedReportOf(await c.json('GET', '/v1/feed'));
			if (!report)
				throw new GameError(502, 'The server did not return a feed report.', 'bad_response');
			return report;
		}
	},

	// ---- Season 3: in-game chat ($lib/chat-read) ----
	// The terms the game sets on its chat and on its event feed, for those who may read the chat:
	// they are the conditions it is read under. A build without the route answers no_route.
	chatTerms: {
		cap: 'chat.read',
		poll: true,
		mutating: false,
		run: async (c) => {
			const terms = chatTermsOf(await c.json('GET', '/v1/chat/terms'));
			if (!terms)
				throw new GameError(502, 'The server did not return its chat terms.', 'bad_response');
			return terms;
		}
	},
	// Accepting them is the agreement of whoever runs the server: an owner of its organisation, in
	// person, for the version they were shown. The trail keeps who accepted which version.
	chatTermsAccept: {
		cap: 'chat.read',
		manager: true,
		mutating: true,
		target: (p) => (termsVersion(p) ? `version ${termsVersion(p)}` : ''),
		audit: (p) => ({ version: termsVersion(p) }),
		run: async (c, p) => {
			const version = termsVersion(p);
			if (!version)
				throw new ApiError(400, 'Say which version of the terms is accepted.', 'missing_version');
			const answer = await c.json('POST', '/v1/chat/terms', { version });
			// `pending` is the game's own word that the acceptance has yet to take effect
			return {
				message: `Chat terms version ${version} accepted.`,
				pending: answer?.pending === true
			};
		}
	},
	// The chat lines after `after`, oldest first. Players' messages: handed to the caller and kept
	// nowhere. A read writes no audit detail, and nothing here stores or forwards a line.
	chat: {
		cap: 'chat.read',
		poll: true,
		mutating: false,
		run: (c, p) =>
			readChat(
				c,
				int(p.after, 0, 0, Number.MAX_SAFE_INTEGER),
				int(p.limit, CHAT_PAGE, 1, CHAT_MAX_LIMIT)
			)
	},

	// ---- operator ----
	broadcast: {
		cap: 'chat.send',
		mutating: true,
		target: (p) => str(p.message, MAX_CHAT),
		run: (c, p) => {
			const message = str(p.message, MAX_CHAT);
			if (!message) {
				throw new ApiError(400, 'message is required.');
			}
			return c.json('POST', '/v1/broadcast', { message });
		}
	},
	whisper: {
		cap: 'chat.send',
		mutating: true,
		target: (p) => str(p.steamId, 32),
		run: (c, p) => {
			const message = str(p.message, MAX_CHAT);
			if (!message) {
				throw new ApiError(400, 'message is required.');
			}
			return c.json('POST', `/v1/players/${steamId(p.steamId)}/message`, { message });
		}
	},
	// Everyone on a faction, or the players named, each whispered in turn (see whisperMany). The
	// trail keeps the faction, or the SteamIDs, as the target.
	whisperMany: {
		cap: 'chat.send',
		mutating: true,
		target: (p) =>
			typeof p.faction === 'string' && p.faction.trim()
				? str(p.faction, 100)
				: Array.isArray(p.steamIds)
					? p.steamIds
							.slice(0, GROUP_MAX)
							.map((v: unknown) => str(v, 32))
							.join(' ')
					: '',
		run: (c, p) => whisperMany(c, p)
	},
	kick: {
		cap: 'players.kick',
		mutating: true,
		target: (p) => str(p.steamId, 32),
		run: (c, p) =>
			c.json('POST', `/v1/players/${steamId(p.steamId)}/kick`, {
				reason: str(p.reason, 200) || 'Kicked by admin.'
			})
	},
	kill: {
		cap: 'players.kill',
		mutating: true,
		target: (p) => str(p.steamId, 32),
		run: (c, p) => c.json('POST', `/v1/players/${steamId(p.steamId)}/kill`)
	},
	// As the official console does it: move the faction, then kill the player so they respawn on the
	// new side. A failed kill is not an error; the move already happened. A kill refused for sending
	// too fast says so, and carries the wait the game asked for (`retryAfterMs`) so a caller can
	// hold off the server; it is not sent again, since the move is done. `kill: false` sends the move
	// alone (the Team balance rule's moves).
	changeTeam: {
		cap: 'players.move',
		mutating: true,
		target: (p) => str(p.steamId, 32),
		run: async (c, p) => {
			const faction = str(p.faction, 100);
			if (!faction) {
				throw new ApiError(400, 'faction is required.');
			}
			const id = steamId(p.steamId);
			const moved = await c.json('PATCH', `/v1/players/${id}`, { faction });
			if (p.kill === false) return { ...moved, message: `Moved to ${faction}.` };
			let respawned = true;
			let retryAfterMs = 0;
			try {
				await c.json('POST', `/v1/players/${id}/kill`);
			} catch (err) {
				if (!(err instanceof GameError)) throw err;
				respawned = false;
				if (err.code === 'rate_limited') retryAfterMs = err.retryAfterMs || 5000;
			}
			return {
				...moved,
				respawned,
				...(retryAfterMs ? { retryAfterMs } : {}),
				message: respawned
					? `Moved to ${faction} and killed, so they respawn on the new side.`
					: retryAfterMs
						? `Moved to ${faction}. The game refused the kill for sending too fast, so they stay where they are until they next die.`
						: `Moved to ${faction}. No living character to kill, so they spawn on the new side.`
			};
		}
	},
	endMatch: { cap: 'match.control', mutating: true, run: (c) => c.json('POST', '/v1/match/end') },
	restartMatch: {
		cap: 'match.control',
		mutating: true,
		run: (c) => c.json('POST', '/v1/match/restart')
	},
	changeMap: {
		cap: 'match.control',
		mutating: true,
		target: (p) => str(p.map, 100),
		run: (c, p) => c.json('POST', '/v1/match/map', mapSelection(p))
	},
	setWeather: {
		cap: 'match.control',
		mutating: true,
		target: (p) => str(p.lighting, 100),
		run: (c, p) => {
			const lighting = str(p.lighting, 100);
			if (!lighting) {
				throw new ApiError(400, 'lighting is required.');
			}
			return c.json('PUT', '/v1/world/lighting', { lighting });
		}
	},
	// Same algorithm as the official console: move (or add) the selection into the slot after "now".
	setNextMap: {
		cap: 'match.control',
		mutating: true,
		target: (p) => str(p.map, 100),
		run: async (c, p) => {
			const sel = mapSelection(p);
			const rotation = await getRotation(c);
			const now = rotation.nowIndex;
			let index = rotation.entries.findIndex((e, i) => i !== now && sameSelection(e, sel));
			let nowAfter = now;
			let restLast: number;
			if (index < 0) {
				await c.json('POST', '/v1/rotation/entries', sel);
				index = rotation.entries.length;
				restLast = rotation.entries.length - 1;
			} else {
				if (now > index) {
					nowAfter = now - 1;
				}
				restLast = rotation.entries.length - 2;
			}
			const slot = nowAfter < 0 || nowAfter >= restLast ? 0 : nowAfter + 1;
			if (index !== slot) {
				const direction = slot < index ? 'up' : 'down';
				for (let cur = index; cur !== slot; cur += direction === 'down' ? 1 : -1) {
					await c.json('POST', `/v1/rotation/entries/${cur}/move`, { direction });
				}
			}
			return { message: `Next map set to ${sel.map} (rotation entry ${slot + 1}).` };
		}
	},
	rotationAdd: {
		cap: 'rotation.edit',
		mutating: true,
		target: (p) => str(p.map, 100),
		run: (c, p) => c.json('POST', '/v1/rotation/entries', mapSelection(p))
	},
	rotationRemove: {
		cap: 'rotation.edit',
		mutating: true,
		target: (p) => String(p.index),
		run: (c, p) => c.json('DELETE', `/v1/rotation/entries/${int(p.index, -1, 0, 10000)}`)
	},
	rotationMove: {
		cap: 'rotation.edit',
		mutating: true,
		target: (p) => `${p.index} ${p.direction}`,
		run: (c, p) => {
			const direction = p.direction === 'up' ? 'up' : 'down';
			return c.json('POST', `/v1/rotation/entries/${int(p.index, -1, 0, 10000)}/move`, {
				direction
			});
		}
	},
	rotationReorder: {
		cap: 'rotation.edit',
		mutating: true,
		target: (p) => `${p.from} -> ${p.to}`,
		run: async (c, p) => {
			const from = int(p.from, -1, 0, 10000);
			const to = int(p.to, -1, 0, 10000);
			if (from < 0 || to < 0) {
				throw new ApiError(400, 'from and to are required.');
			}
			const direction = to < from ? 'up' : 'down';
			for (let cur = from; cur !== to; cur += direction === 'down' ? 1 : -1) {
				await c.json('POST', `/v1/rotation/entries/${cur}/move`, { direction });
			}
			return { message: `Moved rotation entry ${from + 1} to position ${to + 1}.` };
		}
	},

	// ---- admin ----
	ban: {
		cap: 'bans.manage',
		mutating: true,
		target: (p) => str(p.steamId, 32),
		run: (c, p) =>
			c.json('POST', '/v1/bans', {
				steamId: steamId(p.steamId),
				reason: str(p.reason, 200) || undefined
			})
	},
	unban: {
		cap: 'bans.manage',
		mutating: true,
		target: (p) => str(p.steamId, 32),
		run: (c, p) => c.json('DELETE', `/v1/bans/${steamId(p.steamId)}`)
	},
	// Both go through the config document on builds without the routes; `viaConfig` says which when
	// the caller already knows (the org list sync, the slots page).
	reservedAdd: {
		cap: 'slots.manage',
		mutating: true,
		target: (p) => str(p.steamId, 32),
		run: (c, p) => editReserved(c, p, 'add')
	},
	reservedRemove: {
		cap: 'slots.manage',
		mutating: true,
		target: (p) => str(p.steamId, 32),
		run: (c, p) => editReserved(c, p, 'remove')
	},
	rotationSave: {
		cap: 'rotation.save',
		mutating: true,
		run: (c) => c.json('POST', '/v1/rotation/save')
	},
	// Rotation on or off and its order belong with saving the rotation, which is what the
	// capability says and what the rotation page enables the switch on.
	rotationSettings: {
		cap: 'rotation.save',
		mutating: true,
		target: (p) => Object.keys(p || {}).join(','),
		run: (c, p) => {
			const body = rotationSettingsOf(p);
			if (!Object.keys(body).length)
				throw new ApiError(400, 'No settings to apply (rotationEnabled, rotationMode).');
			return c.json('PATCH', '/v1/settings', body);
		}
	},
	settings: {
		cap: 'config.apply',
		mutating: true,
		target: (p) => Object.keys(p || {}).join(','),
		run: (c, p) => {
			const body: any = rotationSettingsOf(p);
			if (p.scoreTick !== undefined) {
				body.scoreTick = int(p.scoreTick, 24, 1, 600);
			}
			if (!Object.keys(body).length) {
				throw new ApiError(400, 'No settings to apply (scoreTick, rotationEnabled, rotationMode).');
			}
			return c.json('PATCH', '/v1/settings', body);
		}
	},
	// There is no live route for the sponsor image any more: real listeners answer PUT /v1/sponsor
	// with "PUT is not supported on this endpoint", and the official console only ever writes
	// ServerImageURL through the config document (PUT /v1/config). Warcon does the same.
	configValidate: {
		cap: 'config.apply',
		mutating: false,
		audit: (p) => ({ text: fingerprint(p.text) }),
		run: async (c, p) => {
			const text = await withSecrets(c, p.text);
			if (!fitsWhole(text))
				throw new ApiError(
					413,
					`The game checks at most ${MAX_BODY_BYTES / 1024} KB at once and this file is longer. Applying it sends only the settings that changed, where the server's build takes that.`,
					'document_too_large'
				);
			const { status, body, etag } = await c.configCall('POST', '/v1/config/validate', text);
			return hideSecretValues(configResult(status, body, etag), text);
		}
	},
	configApply: {
		cap: 'config.apply',
		mutating: true,
		target: (p) => str(p.revision, 100),
		// The document itself holds Password= / ServerPassword= lines; the trail keeps its fingerprint.
		audit: (p) => ({
			text: fingerprint(p.text),
			revision: str(p.revision, 100),
			force: !!p.force,
			fullApply: !!p.fullApply
		}),
		run: async (c, p) => {
			const query: string[] = [];
			if (p.force) {
				query.push('force=true');
			}
			if (p.fullApply) {
				query.push('fullApply=true');
			}
			const path = '/v1/config' + (query.length ? `?${query.join('&')}` : '');
			const text = await withSecrets(c, p.text);
			const revision = str(p.revision, 100) || undefined;
			const { status, body, etag } = fitsWhole(text)
				? await c.configCall('PUT', path, text, revision)
				: await applyLarge(c, text, p.force ? undefined : revision);
			const answered = configResult(status, body, etag);
			// A conflict is told as the lines that differ, and the live side of one may be a
			// credential this document never held.
			const live = answered.conflict
				? await readConfig(c)
						.then((d) => d.text)
						.catch(() => '')
				: '';
			const result = hideSecretValues(answered, text, live);
			if (!result.ok && !result.conflict) {
				throw new GameError(
					status,
					result.errorMessage || 'Config apply failed.',
					result.errorCode,
					result
				);
			}
			return result;
		}
	},
	// Escape hatch for routes this panel does not model yet. Admin only, /v1 only, fully audited.
	raw: {
		cap: 'rcon.raw',
		mutating: true,
		target: (p) => `${str(p.method, 10).toUpperCase()} ${str(p.path, 300)}`,
		audit: (p) => ({
			method: str(p.method, 10).toUpperCase(),
			path: str(p.path, 500),
			body: rawBody(p.path, p.body)
		}),
		run: async (c, p) => {
			const method = str(p.method, 10).toUpperCase();
			if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
				throw new ApiError(400, 'Unsupported method.');
			}
			// Parsed and re-serialised first: "%2e%2e" is a dot segment to a URL parser.
			const path = gamePath(str(p.path, 500));
			// The config document carries the RCON password, so it leaves through the config actions,
			// which hide it. What a listener makes of an escape, a ';' or a control character in a
			// route is not something to guess at (%3F, a second layer of %25, a trailing %20), and no
			// /v1 route needs one: the route is plain characters or it is refused. A query may carry
			// escapes.
			const route = path.split('?')[0];
			if (!/^[A-Za-z0-9/_~.-]+$/.test(route))
				throw new ApiError(
					400,
					'A raw path is letters, digits, "/", "-", "_", "." and "~"; put anything else in the query or the body.',
					'bad_path'
				);
			if (/^\/v1\/config(?![a-z0-9_-])/i.test(route))
				throw new ApiError(
					403,
					"The config document is not served through raw: use the 'config', 'configValidate' and 'configApply' actions.",
					'use_config_actions'
				);
			// Since 0.3.3 it lists every setting of that document with its value.
			if (/^\/v1\/capabilities(?![a-z0-9_-])/i.test(route))
				throw new ApiError(
					403,
					"What a build serves is not read through raw: use the 'capabilities' action.",
					'use_capabilities'
				);
			// Players' chat is read with its own capability and never by a key, and its terms are the
			// organisation's owners' to accept: neither is to be had by the back door.
			if (/^\/v1\/chat(?![a-z0-9_-])/i.test(route))
				throw new ApiError(
					403,
					"Chat and its terms are not served through raw: use the server's Chat tab.",
					'use_chat'
				);
			// The listener's log names the address of everyone who connected to it; 'serverLog' serves
			// it, with those addresses for the site owner only.
			if (/^\/v1\/audit(?![a-z0-9_-])/i.test(route))
				throw new ApiError(
					403,
					"The listener's log is not served through raw: use the 'serverLog' action.",
					'use_server_log'
				);
			const isText = typeof p.body === 'string';
			const res = await c.raw(
				method,
				path,
				p.body === undefined ? undefined : isText ? p.body : JSON.stringify(p.body),
				p.body === undefined ? {} : { 'Content-Type': isText ? 'text/plain' : 'application/json' }
			);
			let parsed: any = null;
			try {
				parsed = JSON.parse(res.text);
			} catch {
				parsed = null;
			}
			// Only the headers the API documents: a proxy in front of the listener answers with a
			// Location, Via or Alt-Svc that names where RCON listens, and raw is not an owner's tool.
			const headers: Record<string, string> = {};
			for (const name of RAW_HEADERS) if (res.headers[name]) headers[name] = res.headers[name];
			return { status: res.status, headers, body: parsed ?? res.text };
		}
	}
};

/**
 * The chat lines after `after`, oldest first, `limit` at most: the one request that reads the chat
 * from the game. Two callers: the action above, for a reader's Chat tab, and the worker's chat
 * rules (chat-look.ts), which give the read less time than a request usually gets. Players'
 * messages: handed to the caller, and neither stored nor forwarded here.
 */
export async function readChat(
	c: WardogsClient,
	after: number,
	limit: number,
	timeoutMs?: number
): Promise<ChatRead> {
	const read = chatReadOf(
		await c.json('GET', `/v1/chat?after=${after}&limit=${limit}`, undefined, timeoutMs)
	);
	if (!read) throw new GameError(502, 'The server did not return its chat.', 'bad_response');
	return read;
}

const RAW_HEADERS = ['content-type', 'etag', 'retry-after'];

export const ACTION_NAMES = Object.keys(ACTIONS);

/**
 * The action of that name, of the registry's own alone: a name that reaches here from a request
 * path may be `constructor` or `toString`, which every object answers to and no action is.
 */
export const actionNamed = (name: string): ActionDef | undefined =>
	Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : undefined;
