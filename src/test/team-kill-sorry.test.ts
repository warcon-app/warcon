// A Team kill limit's sorry as the worker runs it, against the database and a stand-in game: a team
// kill comes in on the feed, the player types "!sorry" in the in-game chat, and the worker, reading
// the chat after its look, takes that team kill off the rule's count for the rest of the match.
//
// What the suite holds the panel to:
//   - the chat of a server is read for a Team kill limit only while it lets players say sorry;
//   - a sorry takes back the player's latest team kill within the rule's seconds, at most the rule's
//     number a match, so it moves them no nearer the whisper or the kick and no further; never the
//     one they are kicked for;
//   - nothing a player types is kept: no outbox row, no audit row, no word of a line in any table,
//     and nothing kept says who said sorry (counts and texts kept are every team kill);
//   - a rule that lets players say sorry is saved, changed and previewed only by someone holding
//     Read chat (and Chat, when it whispers back), which no API key does; one without is as before;
//   - its words are the server's: no Chat command may answer them, nor they a Chat command's.
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { Env } from '$lib/server/env';
import type { SessionUser } from '$lib/server/access';
import {
	auditLog,
	matches,
	organizations,
	orgRoles,
	outbox,
	playerSessions,
	servers,
	triggers
} from '$lib/server/db/schema';
import { acquireOrRenew, releaseOwnership } from '$lib/server/leadership';
import { forgetMemory, memoryFor, observeServer, type ServerMemory } from '$lib/server/observe';
import { chatMemoryOf, forgetChat } from '$lib/server/chat-look';
import { forgetSorries, sorryMemoryOf } from '$lib/server/team-kill-sorry';
import { onKillsIngested } from '$lib/server/feed-events';
import { ingestBatch } from '$lib/server/feed';
import { WardogsClient } from '$lib/server/rcon';
import { invalidateTriggers } from '$lib/server/triggers';
import { settings } from '$lib/server/settings';
import { SORRY_DEFAULTS } from '$lib/chat-commands';
import type { Capability } from '$lib/capabilities';
import type { DryRunResult, TriggerView } from '$lib/types';
import { callApi, stubGateway } from './call';
import { hasTestDb, testEnv } from './db';
import { seedWorld, type World } from './world';

const ROUTES = join(import.meta.dir, '..', 'routes');
const A = '76561198000000921';
const B = '76561198000000922';
const C = '76561198000000923';
const NAMES: Record<string, string> = { [A]: 'Night Owl', [B]: 'Kova', [C]: 'Brick' };
/** what a line carries that no table may: a word nobody else uses */
const MARK = 'qx7sorrymark';

interface Game {
	seq: number;
	lines: Record<string, unknown>[];
	whispers: [string, string][];
	chatReads: number;
	/** the chat terms are not accepted: every read is refused */
	terms: boolean;
}

describe.skipIf(!hasTestDb)('Team kill limit, sorry, live', () => {
	let env: Env;
	let spy: ReturnType<typeof spyOn>;
	let renewing: ReturnType<typeof setInterval>;
	const games = new Map<string, Game>();
	const game = (serverId: string): Game => {
		let g = games.get(serverId);
		if (!g)
			games.set(serverId, (g = { seq: 0, lines: [], whispers: [], chatReads: 0, terms: false }));
		return g;
	};
	const watched = new Set<string>();

	beforeAll(async () => {
		env = { ...(await testEnv()), STEAM_API_KEY: '' };
		stubGateway();
		expect(await acquireOrRenew(env, 'sorry test')).toBe(true);
		// the suite outlasts one lease: kept as a worker keeps it
		renewing = setInterval(() => void acquireOrRenew(env, 'sorry test'), 5000);
		spy = spyOn(WardogsClient, 'forServer').mockImplementation(async (_env, server) => {
			const client = new WardogsClient(
				env,
				{ id: server.id, host: 'demo', port: 1, scheme: 'http' },
				'demo',
				`sorry-${server.id}`
			);
			const raw = client.raw.bind(client);
			const g = game(server.id);
			const answer = (status: number, body: unknown) => ({
				status,
				statusText: 'OK',
				headers: { 'content-type': 'application/json' },
				text: JSON.stringify(body)
			});
			client.raw = async (method, path, body, headers) => {
				if (method === 'GET' && path === '/v1/players')
					return answer(200, {
						players: [A, B, C].map((steamId) => ({
							name: NAMES[steamId],
							steamId,
							faction: 'Lonestar',
							kills: 0,
							deaths: 0,
							cash: 0,
							pingMs: 40
						}))
					});
				if (method === 'GET' && path === '/v1/status')
					return answer(200, {
						serverName: 'Example Clan #1',
						map: 'Kavkazi',
						experiences: [],
						players: { current: 3, max: 98 },
						factionScores: [
							{ name: 'Lonestar', colorHex: '#888888', score: 12 },
							{ name: 'Valkyra', colorHex: '#888888', score: 30 }
						],
						rotation: { nowIndex: 0, nextIndex: 1 }
					});
				if (method === 'GET' && path.startsWith('/v1/chat?')) {
					g.chatReads++;
					if (g.terms)
						return answer(409, {
							ok: false,
							error: { code: 'chat_terms_not_accepted', message: 'Not accepted.' }
						});
					const q = new URLSearchParams(path.split('?')[1]);
					const after = Number(q.get('after'));
					const messages = g.lines
						.filter((l) => (l.seq as number) > after)
						.slice(0, Number(q.get('limit')));
					return answer(200, { latestSeq: g.seq, messages, count: messages.length });
				}
				const whisper = /^\/v1\/players\/(\d{17})\/message$/.exec(path);
				if (method === 'POST' && whisper) {
					g.whispers.push([whisper[1], JSON.parse(body ?? '{}').message]);
					return answer(200, { message: 'Message sent.' });
				}
				return raw(method, path, body, headers);
			};
			return client;
		});
	});

	afterAll(async () => {
		clearInterval(renewing);
		for (const id of watched) forgetMemory(id);
		forgetChat();
		forgetSorries();
		spy.mockRestore();
		await releaseOwnership(env);
	});

	/** A world with a match on and three players on one side, and the worker's fresh memory of it. */
	const setUp = async (): Promise<{ w: World; m: ServerMemory; match: number }> => {
		const w = await seedWorld(env);
		const [{ id: match }] = await env.db
			.insert(matches)
			.values({ serverId: w.server.id, startedAt: new Date(Date.now() - 600_000), map: 'Kavkazi' })
			.returning({ id: matches.id });
		await env.db.insert(playerSessions).values(
			[A, B, C].map((steamId) => ({
				serverId: w.server.id,
				steamId,
				name: NAMES[steamId],
				faction: 'Lonestar',
				joinedAt: new Date(Date.now() - 600_000),
				lastSeen: new Date()
			}))
		);
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const [org] = await env.db.select().from(organizations).where(eq(organizations.id, w.org.id));
		forgetMemory(server.id);
		forgetChat(server.id);
		watched.add(server.id);
		return { w, m: memoryFor(server, org), match };
	};
	/** The worker's next look at the server, a little over the chat interval after the last. */
	const look = async (m: ServerMemory) => {
		const mem = chatMemoryOf(m.server.id);
		if (mem) mem.readAt -= settings().chatMs + 100;
		invalidateTriggers(m.server.id);
		await observeServer(env, m, { status: true, players: true });
	};
	/** A player typing a line in the game's chat. */
	const say = (w: World, steamId: string, text: string) => {
		const g = game(w.server.id);
		g.lines.push({
			seq: ++g.seq,
			sentUtc: new Date().toISOString(),
			channel: 'Team',
			faction: 'RED',
			steamId,
			realName: NAMES[steamId],
			hiddenName: 'Amber Falcon',
			anonymous: false,
			text,
			rawText: text,
			ping: false
		});
	};
	/** A team kill by `killer` on Kova, in through the feed and handed to the rules, as the worker does. */
	const teamKill = async (w: World, killer: string, cause = 'Id.Item.AK74M') => {
		const r = await ingestBatch(env, w.server.id, {
			serverId: randomUUID(),
			serverName: 'Test',
			events: [
				{
					eventId: randomUUID(),
					type: 'killed',
					eventTime: 100,
					matchId: randomUUID(),
					mapName: 'Kavkazi',
					killerName: NAMES[killer],
					killerSteamId: killer,
					victimName: NAMES[B],
					victimSteamId: B,
					cause,
					distance: 3000,
					contextTags: []
				}
			]
		});
		expect(r.kills.map((k) => k.teamKill)).toEqual([true]);
		await onKillsIngested(env, w.server.id, r.kills);
	};
	/** What a rule queued about a player, oldest first: the action and the count it acted on. */
	const actionsOn = async (rule: string, steamId: string) =>
		(
			await env.db
				.select()
				.from(outbox)
				.where(and(eq(outbox.triggerId, rule), eq(outbox.steamId, steamId)))
				.orderBy(asc(outbox.id))
		).map((r) => [r.action, (r.detail as { count: number }).count]);
	/** The whispers a sorry got back, in order. */
	const sorryWhispers = (w: World) =>
		game(w.server.id).whispers.filter(
			([, text]) => text.startsWith('Apology') || text.startsWith('Nothing taken back')
		);
	const route = async (method: string, path: string) =>
		(await import(join(ROUTES, path, '+server.ts')))[method];
	const save = async (
		w: World,
		kind: 'team_kill' | 'chat_command',
		config: Record<string, unknown>,
		{ who = w.users.owner as SessionUser | null, enabled = true } = {}
	) =>
		callApi(await route('POST', 'api/servers/[id]/triggers'), who, {
			method: 'POST',
			params: { id: w.server.id },
			body: { kind, enabled, config }
		});
	const patch = async (
		w: World,
		id: string,
		body: Record<string, unknown>,
		who: SessionUser | null = w.users.owner
	) =>
		callApi(await route('PATCH', 'api/servers/[id]/triggers/[triggerId]'), who, {
			method: 'PATCH',
			params: { id: w.server.id, triggerId: id },
			body
		});
	const RULE = { warnAt: 1, kickAt: 3, sorryWords: 'sorry sry', sorryPerMatch: 1 };
	const ruleOn = async (w: World, config: Record<string, unknown> = RULE) => {
		const res = await save(w, 'team_kill', config);
		expect([res.status, res.message]).toEqual([201, '']);
		return (res.body as { trigger: TriggerView }).trigger.id;
	};

	test('a sorry takes the team kill back: the next one counts as if it had not happened', async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w);
		await look(m); // finds where the chat stands
		await teamKill(w, A);
		expect(await actionsOn(id, A)).toEqual([['whisper', 1]]);
		say(w, A, `!sorry mate my bad ${MARK}`);
		await look(m);
		expect(sorryWhispers(w)).toEqual([
			[A, 'Apology accepted, Night Owl: that team kill is off your count (0 left this match).']
		]);
		// the next team kill is the second of the match, and counts as the first toward the kick
		await teamKill(w, A);
		expect(await actionsOn(id, A)).toEqual([
			['whisper', 1],
			['whisper', 2]
		]);
		// one sorry a match: the second is refused, and the count goes on
		say(w, A, '!SRY');
		await look(m);
		expect(sorryWhispers(w).at(-1)).toEqual([
			A,
			'Nothing taken back: a sorry counts within 60 s of your team kill (0 left this match).'
		]);
		// the kick comes at the fourth team kill, where it would have come at the third
		await teamKill(w, A);
		await teamKill(w, A);
		expect(await actionsOn(id, A)).toEqual([
			['whisper', 1],
			['whisper', 2],
			['whisper', 3],
			['kick', 4]
		]);
		const [kick] = await env.db
			.select()
			.from(outbox)
			.where(and(eq(outbox.triggerId, id), eq(outbox.action, 'kick')));
		expect((kick.params as { reason: string }).reason).toBe('Team killing (4 this match).');
		// another player's count is their own
		await teamKill(w, C);
		expect(await actionsOn(id, C)).toEqual([['whisper', 1]]);
	});

	test('too late, or nothing to take back: refused, and the count stands', async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w, { ...RULE, sorryPerMatch: 2, sorrySeconds: 30 });
		await look(m);
		// a sorry before any team kill takes nothing back and costs nothing
		say(w, A, '!sorry');
		await look(m);
		expect(sorryWhispers(w)).toEqual([
			[A, 'Nothing taken back: a sorry counts within 30 s of your team kill (2 left this match).']
		]);
		await teamKill(w, A);
		// half a minute and more after the team kill
		sorryMemoryOf(id, A)!.kills.at(-1)!.at -= 31_000;
		say(w, A, '!sorry');
		await look(m);
		expect(sorryWhispers(w).at(-1)?.[1]).toContain('(2 left this match)');
		await teamKill(w, A);
		expect(await actionsOn(id, A)).toEqual([
			['whisper', 1],
			['whisper', 2]
		]);
		// a team kill the rule does not count (barbed wire) is none to take back either
		await teamKill(w, C, 'Id.Buildable.BarbedWire');
		say(w, C, '!sorry');
		await look(m);
		expect(sorryWhispers(w).at(-1)).toEqual([
			C,
			'Nothing taken back: a sorry counts within 30 s of your team kill (2 left this match).'
		]);
	});

	test("the chat is read for a Team kill limit only while players may say sorry, and its texts can be the owner's", async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w, { warnAt: 1, kickAt: 3 });
		await look(m);
		await look(m);
		expect(game(w.server.id).chatReads).toBe(0);
		const on = await patch(w, id, {
			config: {
				...RULE,
				sorryReply: 'Forgiven, {name}. {left} left; it was {victim}, you are on {count}.',
				sorryRefused: ''
			}
		});
		expect(on.status).toBe(200);
		await look(m);
		expect(game(w.server.id).chatReads).toBeGreaterThan(0);
		await teamKill(w, A);
		await teamKill(w, A);
		say(w, A, '!sorry');
		await look(m);
		expect(game(w.server.id).whispers.at(-1)).toEqual([
			A,
			'Forgiven, Night Owl. 0 left; it was Kova, you are on 2.'
		]);
		// with no text for a refusal, nothing is whispered
		const before = game(w.server.id).whispers.length;
		say(w, A, '!sorry');
		await look(m);
		expect(game(w.server.id).whispers).toHaveLength(before);
		// switched off again, the chat is not read
		expect((await patch(w, id, { config: { warnAt: 1, kickAt: 3 } })).status).toBe(200);
		await look(m);
		const reads = game(w.server.id).chatReads;
		await look(m);
		expect(game(w.server.id).chatReads).toBe(reads);
		expect(chatMemoryOf(w.server.id)).toBeUndefined();
	});

	test('nothing a player types is kept: not the line, not who said sorry', async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w);
		await look(m);
		await teamKill(w, A);
		say(w, A, `!sorry ${MARK}`);
		say(w, C, `just chatting ${MARK}`);
		await look(m);
		expect(sorryWhispers(w)).toHaveLength(1);
		// the rule's own whisper on the team kill is its only outbox row; the sorry and its answer none
		expect(
			(await env.db.select().from(outbox).where(eq(outbox.serverId, w.server.id))).map(
				(r) => r.action
			)
		).toEqual(['whisper']);
		// the trail has the rule's save and nothing of the sorry
		const audit = await env.db.select().from(auditLog).where(eq(auditLog.serverId, w.server.id));
		expect(audit.map((r) => r.action)).toEqual(['trigger.create']);
		const tables = await env.sql<{ tablename: string }[]>`
			SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
		for (const { tablename } of tables) {
			const rows = await env.sql.unsafe(`SELECT row_to_json(t)::text AS row FROM "${tablename}" t`);
			const text = (rows as { row: string }[]).map((r) => r.row).join('\n');
			expect([tablename, text.includes(MARK)]).toEqual([tablename, false]);
		}
		// nor is the rule's row told of it: its last result is its whisper's
		const [row] = await env.db.select().from(triggers).where(eq(triggers.id, id));
		expect(row.lastResult).toBe('Whispering Night Owl (1)');
		expect(row.fireCount).toBe(0);
	});

	test('waiting for the chat terms is said on the row beside its whispers and kicks, not over them', async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w);
		await teamKill(w, A);
		game(w.server.id).terms = true;
		await look(m);
		const [row] = await env.db.select().from(triggers).where(eq(triggers.id, id));
		expect(row.lastResult).toBe('Whispering Night Owl (1)');
		expect(row.state).toEqual({ wait: 'terms' });
		const list = await callApi(await route('GET', 'api/servers/[id]/triggers'), w.users.owner, {
			params: { id: w.server.id }
		});
		const view = (list.body as { triggers: TriggerView[] }).triggers.find((t) => t.id === id);
		expect(view?.chatWait).toBe('terms');
	});

	test('each team kill tells them how to say sorry: alone below the warning, with it from there, never with the kick', async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w, { ...RULE, warnAt: 2, kickAt: 3 });
		await look(m);
		const messages = async () =>
			(
				await env.db
					.select()
					.from(outbox)
					.where(and(eq(outbox.triggerId, id), eq(outbox.steamId, A)))
					.orderBy(asc(outbox.id))
			).map((r) => [
				r.action,
				(r.params as { message?: string; reason?: string }).message ??
					(r.params as { reason: string }).reason
			]);
		await teamKill(w, A);
		await teamKill(w, A);
		await teamKill(w, A);
		expect(await messages()).toEqual([
			['whisper', 'If that team kill was an accident, type !sorry within 60 s to take it back.'],
			[
				'whisper',
				'Careful, Night Owl: that was a team kill (2 this match). If that team kill was an accident, type !sorry within 60 s to take it back.'
			],
			['kick', 'Team killing (3 this match).']
		]);
		// the dry run shows the same
		const dry = await callApi(
			await route('POST', 'api/servers/[id]/triggers/dry-run'),
			w.users.owner,
			{
				method: 'POST',
				params: { id: w.server.id },
				body: { kind: 'team_kill', config: { ...RULE, warnAt: 2, kickAt: 3 } }
			}
		);
		expect((dry.body as { result: DryRunResult }).result.items.map((i) => i.text)).toEqual([
			'whisper Night Owl: If that team kill was an accident, type !sorry within 60 s to take it back.',
			'whisper Night Owl: Careful, Night Owl: that was a team kill (2 this match). If that team kill was an accident, type !sorry within 60 s to take it back.',
			`kick Night Owl (${A}): Team killing (3 this match).`
		]);
		// blank, nothing is said below the warning
		const { w: w2, m: m2 } = await setUp();
		const quiet = await ruleOn(w2, { ...RULE, warnAt: 2, kickAt: 3, sorryHint: '' });
		await look(m2);
		await teamKill(w2, A);
		expect(await actionsOn(quiet, A)).toEqual([]);
		// and a rule players cannot say sorry under says nothing of it, its saved hint or not
		const { w: w3, m: m3 } = await setUp();
		const plain = await ruleOn(w3, { warnAt: 2, kickAt: 3 });
		expect(
			(
				(await env.db.select().from(triggers).where(eq(triggers.id, plain)))[0].config as {
					sorryHint: string;
				}
			).sorryHint
		).not.toBe('');
		await look(m3);
		await teamKill(w3, A);
		expect(await actionsOn(plain, A)).toEqual([]);
		await teamKill(w3, A);
		expect(
			(await env.db.select().from(outbox).where(eq(outbox.triggerId, plain))).map(
				(r) => (r.params as { message: string }).message
			)
		).toEqual(['Careful, Night Owl: that was a team kill (2 this match).']);
	});

	test('no sorry takes back the team kill a player is kicked for', async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w, { ...RULE, warnAt: 0, kickAt: 1, sorryPerMatch: 3 });
		await look(m);
		await teamKill(w, A);
		expect(await actionsOn(id, A)).toEqual([['kick', 1]]);
		say(w, A, '!sorry');
		await look(m);
		expect(sorryWhispers(w)).toEqual([
			[A, 'Nothing taken back: a sorry counts within 60 s of your team kill (3 left this match).']
		]);
	});

	test('a worker that starts mid-match has forgotten the sorries: every team kill counts again', async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w);
		await look(m);
		await teamKill(w, A);
		say(w, A, '!sorry');
		await look(m);
		expect(sorryWhispers(w)).toHaveLength(1);
		// a new period of ownership, as at a deploy
		forgetSorries();
		await teamKill(w, A);
		expect(await actionsOn(id, A)).toEqual([
			['whisper', 1],
			['whisper', 2]
		]);
		await teamKill(w, A);
		expect((await actionsOn(id, A)).at(-1)).toEqual(['kick', 3]);
	});

	test('a whisper or kick the outbox keeps says {sorries} and {seconds}, and never {left}', async () => {
		const { w, m } = await setUp();
		const id = await ruleOn(w, {
			...RULE,
			warnMessage: 'TK {count}: type !sorry within {seconds} s ({sorries} a match, {left} left)'
		});
		await look(m);
		await teamKill(w, A);
		const [row] = await env.db.select().from(outbox).where(eq(outbox.triggerId, id));
		expect((row.params as { message: string }).message).toBe(
			'TK 1: type !sorry within 60 s (1 a match, … left)'
		);
	});

	describe('who may save one', () => {
		/** an owner gives the admin role these, as on the Roles tab */
		const adminHolds = async (w: World, caps: Capability[]) => {
			const [row] = await env.db.select().from(orgRoles).where(eq(orgRoles.id, w.roles.admin));
			const keep = (row.capabilities as Capability[]).filter(
				(c) => c !== 'chat.read' && c !== 'chat.send'
			);
			const { PATCH } = await import(join(ROUTES, 'api/orgs/[id]/roles/[roleId]', '+server.ts'));
			const res = await callApi(PATCH, w.users.owner, {
				method: 'PATCH',
				params: { id: w.org.id, roleId: w.roles.admin },
				body: { capabilities: [...keep, ...caps] }
			});
			expect(res.status).toBe(200);
		};

		test('Read chat as well as Kick and Automation; never a key; without sorry, as before', async () => {
			const w = await seedWorld(env);
			const create = async (who: SessionUser | null, config: Record<string, unknown> = RULE) => {
				const res = await save(w, 'team_kill', config, { who, enabled: false });
				return [res.status, res.code];
			};
			expect(await create(null)).toEqual([401, 'unauthenticated']);
			expect(await create(w.users.outsider)).toEqual([404, 'not_found']);
			expect(await create(w.users.elsewhere)).toEqual([404, 'not_found']);
			expect(await create(w.users.viewer)).toEqual([403, 'forbidden']);
			expect(await create(w.users.operator)).toEqual([403, 'forbidden']);
			expect(await create(w.users.keyView)).toEqual([403, 'forbidden']);
			// a key held to the organisation's other server does not reach this one
			expect(await create(w.users.keyElsewhere)).toEqual([404, 'not_found']);
			// the built-in admin holds Automation, Kick and Chat, and not Read chat
			for (const who of [w.users.admin, w.users.keyAll]) {
				const res = await save(w, 'team_kill', RULE, { who, enabled: false });
				expect([res.status, res.code]).toEqual([403, 'forbidden']);
				expect(res.message).toContain("needs 'Read chat'");
			}
			expect(
				await env.db.select().from(triggers).where(eq(triggers.serverId, w.server.id))
			).toEqual([]);
			// without sorry, the same rule is theirs to save as it always was
			const plain = { warnAt: 1, kickAt: 3 };
			expect((await create(w.users.admin, plain))[0]).toBe(201);
			expect((await create(w.users.keyAll, plain))[0]).toBe(201);
			// Read chat without Chat: only a sorry that whispers nothing back
			await adminHolds(w, ['chat.read']);
			const whispers = await save(w, 'team_kill', RULE, { who: w.users.admin });
			expect([whispers.status, whispers.message.includes("needs 'Chat'")]).toEqual([403, true]);
			const silent = { ...RULE, sorryHint: '', sorryReply: '', sorryRefused: '' };
			const made = await save(w, 'team_kill', silent, { who: w.users.admin });
			expect(made.status).toBe(201);
			const id = (made.body as { trigger: TriggerView }).trigger.id;
			// taken from the role again, its people can change, switch on and preview nothing of it
			await adminHolds(w, ['chat.send']);
			for (const body of [{ enabled: false }, { name: 'x' }, { config: silent }]) {
				const res = await patch(w, id, body, w.users.admin);
				expect([res.status, res.message.includes("needs 'Read chat'")]).toEqual([403, true]);
			}
			expect((await patch(w, id, { enabled: false }, w.users.keyAll)).status).toBe(403);
			// ... but may take its sorry away, which leaves a rule they can hold
			expect((await patch(w, id, { config: plain }, w.users.admin)).status).toBe(200);
			const dry = await route('POST', 'api/servers/[id]/triggers/dry-run');
			const preview = (who: SessionUser | null) =>
				callApi(dry, who, {
					method: 'POST',
					params: { id: w.server.id },
					body: { kind: 'team_kill', config: RULE }
				});
			expect((await preview(w.users.admin)).status).toBe(403);
			expect((await preview(w.users.keyAll)).status).toBe(403);
			// words sent as anything but text are a sorry too, to the check (validation refuses them)
			for (const sorryWords of [true, 5, [5], ['sorry']]) {
				const res = await callApi(dry, w.users.admin, {
					method: 'POST',
					params: { id: w.server.id },
					body: { kind: 'team_kill', config: { ...RULE, sorryWords } }
				});
				expect([JSON.stringify(sorryWords), res.status]).toEqual([JSON.stringify(sorryWords), 403]);
			}
			expect((await preview(w.users.outsider)).status).toBe(404);
			expect((await preview(null)).status).toBe(401);
			const owner = await preview(w.users.owner);
			expect(owner.status).toBe(200);
			expect((owner.body as { result: DryRunResult }).result.notes.join(' ')).toContain(
				'as if nobody said sorry'
			);
			// another organisation's owner reaches none of it
			expect((await patch(w, id, { enabled: false }, w.users.outsider)).status).toBe(404);
		});

		test("its words are the server's: a clash with a Chat command is refused either way", async () => {
			const w = await seedWorld(env);
			const id = await ruleOn(w);
			const command = await save(w, 'chat_command', { command: 'sry', replies: 'x' });
			expect([command.status, command.code]).toEqual([409, 'duplicate']);
			expect(command.message).toContain('!sry is already answered by the rule "Team kill limit"');
			// with other words it goes on; the Team kill limit cannot then take that word
			expect((await save(w, 'chat_command', { command: 'oops', replies: 'x' })).status).toBe(201);
			const edit = await patch(w, id, { config: { ...RULE, sorryWords: 'sorry oops' } });
			expect([edit.status, edit.code]).toEqual([409, 'duplicate']);
			// saved off, it may hold one; switching it on is refused
			const off = await save(w, 'team_kill', { ...RULE, sorryWords: 'oops' }, { enabled: false });
			expect(off.status).toBe(201);
			const offId = (off.body as { trigger: TriggerView }).trigger.id;
			const on = await patch(w, offId, { enabled: true });
			expect([on.status, on.code]).toEqual([409, 'duplicate']);
			// a Team kill limit without sorry holds no words at all
			expect((await save(w, 'team_kill', { warnAt: 1, kickAt: 3 })).status).toBe(201);
			// {commands} lists the first word
			const help = await save(w, 'chat_command', { command: 'help', replies: '{commands}' });
			expect(help.status).toBe(201);
			const dry = await callApi(
				await route('POST', 'api/servers/[id]/triggers/dry-run'),
				w.users.owner,
				{
					method: 'POST',
					params: { id: w.server.id },
					body: { kind: 'chat_command', config: { command: 'help', replies: '{commands}' } }
				}
			);
			expect(
				(dry.body as { result: DryRunResult }).result.items.map((i) => i.text).join(' ')
			).toContain('!sorry');
		});
	});
});
