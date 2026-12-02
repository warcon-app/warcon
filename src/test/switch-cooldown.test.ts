// Team switch cooldown end to end. On the worker's own looks (the player list and status scripted,
// the clock moved on between looks): a rule that starts some minutes into a match counts them from
// the match the history holds, lets switches before then go, and queues one move back, its whisper
// filled, for a switch inside the cooldown; a first pick, a player on its list and a switch after
// the cooldown are left alone. At delivery (a stand-in game): the move back goes as the move alone,
// then the whisper; it is dropped when the player went back themselves or the rule changed. Beside a
// Team balance rule, neither undoes the other's move: each takes the side the other moved a player
// to as the player's own.
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	spyOn,
	test
} from 'bun:test';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import type { Env } from '$lib/server/env';
import {
	auditLog,
	matches,
	organizations,
	outbox,
	servers,
	triggers,
	type TriggerRow
} from '$lib/server/db/schema';
import { newId } from '$lib/server/http';
import { acquireOrRenew, releaseOwnership } from '$lib/server/leadership';
import { forgetMemory, memoryFor, memoryOf, observeServer } from '$lib/server/observe';
import { enqueueIntents, startDelivery, stopDelivery } from '$lib/server/outbox';
import { WardogsClient } from '$lib/server/rcon';
import {
	evaluateTriggers,
	forgetRuleMemory,
	invalidateTriggers,
	type TickContext
} from '$lib/server/triggers';
import { switchCooldownSettingsKey, validateSwitchCooldown } from '$lib/server/switch-cooldown';
import { validateTwoTeams } from '$lib/server/two-teams';
import type { Player } from '$lib/types';
import { hasTestDb, testEnv } from './db';
import { callApi, stubGateway, type CallInput, type Outcome } from './call';
import { seedWorld, type PrincipalName, type World } from './world';

const ROUTES = join(import.meta.dir, '..', 'routes');
const MIN = 60_000;
const V = 'Valkyra';
const M = 'Manticore';
const until = async (ok: () => Promise<boolean>, ms = 20_000) => {
	const end = Date.now() + ms;
	while (!(await ok())) {
		if (Date.now() > end) throw new Error('timed out waiting for the delivery loop');
		await Bun.sleep(25);
	}
};
const player = (steamId: string, faction: string | null): Player => ({
	name: `P${steamId.slice(-3)}`,
	steamId,
	faction,
	kills: 0,
	deaths: 0,
	cash: 0,
	ping: 40
});

describe.skipIf(!hasTestDb)('Team switch cooldown on the worker’s looks', () => {
	const SWITCHER = '76561198000000951';
	const STAYS = '76561198000000952';
	const STAFF = '76561198000000953';
	const LATE = '76561198000000954';
	const CONFIG = validateSwitchCooldown({
		from: 'time',
		afterMinutes: 2,
		minutes: 3,
		message: 'Back on {team}, {name}: switch in {minutes} min.',
		exempt: [STAFF]
	});
	let env: Env;
	let w: World;
	let spy: ReturnType<typeof spyOn>;
	// the mock game's process started at load; its first look here is a few minutes after
	let clock = Date.now() + 3 * MIN;
	const game = new Map<string, Player>();
	const on = (steamId: string, faction: string | null) =>
		game.set(steamId, player(steamId, faction));

	beforeAll(async () => {
		env = { ...(await testEnv()), STEAM_API_KEY: '' };
		w = await seedWorld(env);
		expect(await acquireOrRenew(env, 'switch-cooldown-looks')).toBe(true);
		const json = (body: unknown) => ({
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'application/json' },
			text: JSON.stringify(body)
		});
		// The mock game answers everything but the player list and the status, which the test scripts.
		spy = spyOn(WardogsClient, 'forServer').mockImplementation(async (_env, server) => {
			const client = new WardogsClient(
				env,
				{ id: server.id, host: 'demo', port: 1, scheme: 'http' },
				'demo',
				`switch-cooldown-${server.id}`
			);
			const raw = client.raw.bind(client);
			client.raw = async (method, path, body, headers) => {
				const players = [...game.values()].map((p) => ({ ...p, pingMs: p.ping }));
				if (method === 'GET' && path === '/v1/players')
					return json({ players, count: players.length });
				if (method === 'GET' && path === '/v1/status')
					return json({
						serverName: 'Switch test',
						map: 'Kavkazi',
						experiences: [],
						players: { current: players.length, max: 98 },
						factionScores: [
							{ name: V, colorHex: '#D86060', score: 10 },
							{ name: M, colorHex: '#5B95D8', score: 10 }
						],
						rotation: { nowIndex: 0, nextIndex: 1 }
					});
				return raw(method, path, body, headers);
			};
			return client;
		});
	});

	afterAll(async () => {
		setSystemTime();
		spy.mockRestore();
		// nothing this file queued may reach another file's delivery loop
		await env.db
			.update(outbox)
			.set({ state: 'skipped', outcome: 'Test over.' })
			.where(and(eq(outbox.serverId, w.server.id), eq(outbox.state, 'pending')));
		forgetMemory(w.server.id);
		forgetRuleMemory();
		await releaseOwnership(env);
	});

	const later = async (ms: number) => {
		clock += ms;
		setSystemTime(new Date(clock));
		expect(await acquireOrRenew(env, 'switch-cooldown-looks')).toBe(true);
	};
	const look = async () => {
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const [org] = await env.db.select().from(organizations).where(eq(organizations.id, w.org.id));
		const m = memoryFor(server, org);
		// a look a minute, so a minute between looks is no gap
		m.playersIntervalMs = MIN;
		await observeServer(env, m, { status: true, players: true });
	};
	const rowsOf = async (ruleId: string) =>
		(await env.db.select().from(outbox).where(eq(outbox.triggerId, ruleId)).orderBy(outbox.id)).map(
			(r) => [r.action, r.steamId, r.state]
		);
	const resultOf = async (ruleId: string) =>
		(await env.db.select().from(triggers).where(eq(triggers.id, ruleId)))[0].lastResult;

	test('two minutes into the match: a switch before is free, one after inside three minutes goes back', async () => {
		setSystemTime(new Date(clock));
		expect(await acquireOrRenew(env, 'switch-cooldown-looks')).toBe(true);
		// The match began a minute before the worker's first look (it started, say, mid-match): the
		// history's open match dates it.
		await env.db.insert(matches).values({
			serverId: w.server.id,
			startedAt: new Date(clock - MIN),
			map: 'Kavkazi',
			experiences: '',
			lighting: '',
			peakPlayers: 4
		});
		const ruleId = newId();
		await env.db.insert(triggers).values({
			id: ruleId,
			serverId: w.server.id,
			orgId: w.org.id,
			kind: 'switch_cooldown',
			name: 'Switch cooldown',
			enabled: true,
			config: CONFIG
		});
		invalidateTriggers(w.server.id);
		on(SWITCHER, V);
		on(STAYS, M);
		on(STAFF, V);
		on(LATE, null);
		await look();
		// a minute and a half in: the cooldown has not started, so the switch is theirs
		await later(30_000);
		on(SWITCHER, M);
		await look();
		expect(memoryOf(w.server.id)?.matchStartedAt).toBe(clock - 30_000 - MIN);
		expect(await rowsOf(ruleId)).toEqual([]);
		// two minutes in: the cooldown starts, counted for everyone from now
		await later(30_000);
		on(SWITCHER, V);
		on(STAFF, M);
		on(LATE, V);
		await look();
		expect(await rowsOf(ruleId)).toEqual([['switch_back', SWITCHER, 'pending']]);
		const [row] = await env.db.select().from(outbox).where(eq(outbox.triggerId, ruleId));
		expect(row.params).toMatchObject({
			steamId: SWITCHER,
			name: `P${SWITCHER.slice(-3)}`,
			faction: M,
			from: V,
			message: `Back on Manticore, P${SWITCHER.slice(-3)}: switch in 3 min.`,
			rule: switchCooldownSettingsKey(CONFIG),
			on: null
		});
		expect(row.detail).toEqual({ name: `P${SWITCHER.slice(-3)}`, from: V, to: M, minutes: 3 });
		expect(await resultOf(ruleId)).toBe(
			`Moving P${SWITCHER.slice(-3)} back; cooldown on for the rest of the match`
		);
		// the move landed; three minutes after the cooldown started they may switch again
		await later(MIN);
		on(SWITCHER, M);
		await look();
		await later(2 * MIN);
		on(SWITCHER, V);
		await look();
		expect(await rowsOf(ruleId)).toEqual([['switch_back', SWITCHER, 'pending']]);
		await env.db.delete(triggers).where(eq(triggers.id, ruleId));
		invalidateTriggers(w.server.id);
	});
});

describe.skipIf(!hasTestDb)('Team switch cooldown at delivery', () => {
	let env: Env;
	let w: World;
	let spy: ReturnType<typeof spyOn>;
	let renewing: ReturnType<typeof setInterval>;
	const requests: { method: string; path: string; body: unknown }[] = [];
	const X = '76561198000000961';
	const Y = '76561198000000962';
	const filler = (n: number, base: number) =>
		Array.from({ length: n }, (_, i) => String(76561198000000700n + BigInt(base + i)));
	const COOLDOWN = validateSwitchCooldown({ minutes: 10, message: 'Back on {team}.' });
	const BALANCE = validateTwoTeams({ balance: true, gap: 1 });
	let cooldown: TriggerRow;
	let balance: TriggerRow;

	beforeAll(async () => {
		env = { ...(await testEnv()), STEAM_API_KEY: '' };
		w = await seedWorld(env);
		stubGateway();
		expect(await acquireOrRenew(env, 'switch-cooldown-delivery')).toBe(true);
		renewing = setInterval(() => void acquireOrRenew(env, 'switch-cooldown-delivery'), 5000);
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const [org] = await env.db.select().from(organizations).where(eq(organizations.id, w.org.id));
		memoryFor(server, org);
		[cooldown, balance] = await env.db
			.insert(triggers)
			.values([
				{
					id: `cooldown-${w.server.id}`,
					serverId: w.server.id,
					orgId: w.org.id,
					kind: 'switch_cooldown',
					name: 'Switch cooldown',
					enabled: true,
					config: COOLDOWN
				},
				{
					id: `balance-${w.server.id}`,
					serverId: w.server.id,
					orgId: w.org.id,
					kind: 'two_teams',
					name: 'Team balance',
					enabled: true,
					config: BALANCE
				}
			])
			.returning();
		invalidateTriggers(w.server.id);
		spy = spyOn(WardogsClient, 'forServer').mockImplementation(
			async () =>
				({
					json: async (method: string, path: string, body?: unknown) => {
						requests.push({ method, path, body });
						return { ok: true };
					}
				}) as unknown as WardogsClient
		);
	});

	afterEach(async () => {
		await stopDelivery();
		requests.length = 0;
		await env.db
			.update(outbox)
			.set({ state: 'skipped', outcome: 'Test over.' })
			.where(and(eq(outbox.serverId, w.server.id), eq(outbox.state, 'pending')));
		await env.db
			.update(triggers)
			.set({ enabled: true, config: COOLDOWN })
			.where(eq(triggers.id, cooldown.id));
		invalidateTriggers(w.server.id);
		forgetRuleMemory();
	});

	afterAll(async () => {
		clearInterval(renewing);
		await stopDelivery();
		spy?.mockRestore();
		forgetMemory(w.server.id);
		await releaseOwnership(env);
	});

	async function api(
		who: PrincipalName,
		route: string,
		input: Omit<CallInput, 'method'> = {}
	): Promise<Outcome> {
		const [method, path] = route.split(' ');
		const mod = await import(join(ROUTES, path, '+server.ts'));
		return callApi(mod[method], w.users[who], { ...input, method });
	}

	/**
	 * One look of the worker at `ts`, at these rules: what it saw is what delivery reads, its memory
	 * moves on, and what it decided is queued. Returns the actions queued, as [action, player, to].
	 */
	const look = async (
		rules: TriggerRow[],
		players: Player[],
		ts = Date.now(),
		over: Partial<TickContext> = {}
	) => {
		const m = memoryOf(w.server.id)!;
		m.players = players;
		m.playersAt = ts;
		m.status = {
			serverName: 'Server',
			map: 'Kavkazi',
			experiences: [],
			lighting: '',
			alternator: '',
			scoreTick: null,
			scoreTickMin: null,
			scoreTickMax: null,
			scoreCap: null,
			matchSeconds: null,
			playerCount: players.length,
			maxPlayers: 100,
			scores: [V, M].map((name) => ({ name, colorHex: '', score: 5 })),
			rotationNow: 0,
			rotationNext: 1
		};
		m.statusAt = ts;
		const ctx = {
			server: m.server,
			status: m.status,
			players,
			playersObserved: true,
			playersIntervalMs: 1000,
			joined: [],
			factioned: [],
			matchEnd: null,
			matchStartedAt: ts - 30 * MIN,
			ts: new Date(ts),
			...over
		} as unknown as TickContext;
		const ev = await evaluateTriggers(env, ctx, rules);
		await enqueueIntents(env.db, w.server.id, ev.intents);
		for (const f of ev.afterCommit ?? []) f();
		return ev.intents.map((i) => [i.action, i.steamId, i.params.faction]);
	};
	const rowsOf = async (steamId: string) =>
		(
			await env.db
				.select()
				.from(outbox)
				.where(and(eq(outbox.serverId, w.server.id), eq(outbox.steamId, steamId)))
				.orderBy(outbox.id)
		).map((r) => [r.triggerKind, r.state, r.outcome]);
	const settled = (steamId: string) => async () =>
		(await rowsOf(steamId)).every(([, state]) => state !== 'pending' && state !== 'sending');

	test('moved back as the move alone, then told; Team balance keeps the player where it put them', async () => {
		// 6 v 4, as the match stood when the rules first looked: nobody playing is moved for that
		const team = (x: string) => [
			player(X, x),
			...filler(5, 0).map((id) => player(id, V)),
			...filler(4, 10).map((id) => player(id, M))
		];
		expect(await look([balance, cooldown], team(V))).toEqual([]);
		// X switches to Manticore, 5 v 5: Team balance takes it; the cooldown does not
		expect(await look([balance, cooldown], team(M))).toEqual([['switch_back', X, V]]);
		startDelivery(env);
		await until(settled(X));
		expect(await rowsOf(X)).toEqual([
			['switch_cooldown', 'delivered', `Moved P${X.slice(-3)} back to Valkyra, told.`]
		]);
		expect(requests).toEqual([
			{ method: 'PATCH', path: `/v1/players/${X}`, body: { faction: V } },
			{ method: 'POST', path: `/v1/players/${X}/message`, body: { message: 'Back on Valkyra.' } }
		]);
		// the trail is written just after the row
		const audit = () =>
			env.db
				.select()
				.from(auditLog)
				.where(
					and(eq(auditLog.serverId, w.server.id), eq(auditLog.action, 'trigger.switch_cooldown'))
				);
		await until(async () => (await audit()).length > 0);
		expect((await audit()).map((a) => [a.target, a.outcome])).toEqual([[X, 'ok']]);
		// Back on Valkyra, 6 v 4: the side Team balance had taken him to is not his any more, and it
		// does not move him for the switch the cooldown undid
		expect(await look([balance, cooldown], team(V))).toEqual([]);
	}, 30_000);

	test('a Team balance move is the player’s side: the cooldown does not move them back', async () => {
		const team = [
			...filler(6, 20).map((id) => player(id, V)),
			...filler(5, 30).map((id) => player(id, M))
		];
		expect(await look([balance, cooldown], team)).toEqual([]);
		// Y arrives on Valkyra, 7 v 5: Team balance places them on Manticore
		expect(await look([balance, cooldown], [...team, player(Y, V)])).toEqual([
			['changeTeam', Y, M]
		]);
		startDelivery(env);
		await until(settled(Y));
		expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([`PATCH /v1/players/${Y}`]);
		// on Manticore, where Team balance put them, inside the cooldown: theirs
		expect(await look([balance, cooldown], [...team, player(Y, M)])).toEqual([]);
	}, 30_000);

	for (const order of ['Team balance first', 'the cooldown first'])
		test(`both rules moving one switcher back send one move (${order})`, async () => {
			const rules = order === 'Team balance first' ? [balance, cooldown] : [cooldown, balance];
			const team = (x: string) => [
				player(X, x),
				...filler(4, 40).map((id) => player(id, V)),
				...filler(5, 50).map((id) => player(id, M))
			];
			expect(await look(rules, team(V))).toEqual([]);
			// X switches onto Manticore, 4 v 6: both want him back on Valkyra
			const queued = await look(rules, team(M));
			expect(queued.map(([, id, to]) => [id, to])).toEqual([
				[X, V],
				[X, V]
			]);
			startDelivery(env);
			await until(async () => requests.some((r) => r.method === 'PATCH'));
			// the next player list shows him back; whichever move is left is dropped
			await Bun.sleep(50);
			await look(rules, team(V));
			await until(settled(X));
			expect(requests.filter((r) => r.method === 'PATCH')).toEqual([
				{ method: 'PATCH', path: `/v1/players/${X}`, body: { faction: V } }
			]);
			const states = (await rowsOf(X)).slice(-2).map(([, state]) => state);
			expect(states.sort()).toEqual(['delivered', 'skipped']);
		}, 30_000);

	test('a start some minutes into the match never counts from before the game process started', async () => {
		// a rule that starts 15 minutes in, and a match the history opened 30 minutes ago
		const timed = (id: string) =>
			({
				...cooldown,
				id: `${cooldown.id}-${id}`,
				config: validateSwitchCooldown({ from: 'time', afterMinutes: 15, minutes: 10 })
			}) as TriggerRow;
		const t = Date.now();
		// the game restarted a minute ago (onto the same map, so the history's match is still open),
		// seen as the server back from being out of reach: the cooldown has not started
		const restarted = timed('restarted');
		const back = { recovered: true, startedAt: t - MIN };
		await look([restarted], [player(X, V)], t - 2000, back);
		expect(await look([restarted], [player(X, M)], t - 1000, { startedAt: t - MIN })).toEqual([]);
		// the same match with the game up for an hour: it has
		const running = timed('running');
		await look([running], [player(Y, V)], t - 2000, { startedAt: t - 60 * MIN });
		expect(await look([running], [player(Y, M)], t - 1000, { startedAt: t - 60 * MIN })).toEqual([
			['switch_back', Y, V]
		]);
	});

	test('a rule that whispers asks for half as many moves a look, each being two requests', async () => {
		const ids = filler(4, 60);
		const silent = {
			...cooldown,
			id: `${cooldown.id}-silent`,
			config: validateSwitchCooldown({ minutes: 10 })
		} as TriggerRow;
		const t = Date.now();
		for (const [rule, at] of [
			[cooldown, t - 4000],
			[silent, t - 2000]
		] as const) {
			await look(
				[rule],
				ids.map((id) => player(id, V)),
				at
			);
			const moved = await look(
				[rule],
				ids.map((id) => player(id, M)),
				at + 1000
			);
			// a look a second: three moves a look, or one when each also whispers
			expect([rule.id, moved.length]).toEqual([rule.id, rule === cooldown ? 1 : 3]);
		}
	});

	test('dropped when the player went back themselves, or when the rule changed', async () => {
		const team = (x: string, y: string) => [player(X, x), player(Y, y)];
		const lastOf = async (steamId: string) => (await rowsOf(steamId)).at(-1);
		await look([cooldown], team(V, V));
		expect(await look([cooldown], team(M, V))).toEqual([['switch_back', X, V]]);
		// X is back on Valkyra before the move goes
		await look([cooldown], team(V, V));
		startDelivery(env);
		await until(settled(X));
		expect(await lastOf(X)).toEqual(['switch_cooldown', 'skipped', 'Already off Manticore.']);
		await stopDelivery();
		// Y switches; the rule's minutes are changed before the move goes
		expect(await look([cooldown], team(V, M))).toEqual([['switch_back', Y, V]]);
		const [rule] = await env.db.select().from(triggers).where(eq(triggers.id, cooldown.id));
		const changed = await api('owner', 'PATCH api/servers/[id]/triggers/[triggerId]', {
			params: { id: w.server.id, triggerId: cooldown.id },
			body: { config: { ...(rule.config as object), minutes: 20 } }
		});
		expect(changed.status).toBe(200);
		startDelivery(env);
		await until(settled(Y));
		expect(await lastOf(Y)).toEqual([
			'switch_cooldown',
			'skipped',
			'The rule was changed before this was sent.'
		]);
		expect(requests).toEqual([]);
	}, 30_000);
});
