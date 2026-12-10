// A Seeding reward or a Bounty rule that gives its reserved slot in one of the organisation's
// reserved-slot groups: who may save one, that the group named is always one of the organisation
// the rule's server is in (at the save, at the replay, and again when a slot is written), where
// the slot lands and where it counts, whom the rule passes over, that a group a rule feeds is not
// removed from under it, and who is told the group's name.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { and, eq, isNull, like } from 'drizzle-orm';
import type { Env } from '$lib/server/env';
import { getOrg, type SessionUser } from '$lib/server/access';
import {
	auditLog,
	jsonWebhookPosts,
	jsonWebhooks,
	listEntries,
	lists,
	organizations,
	orgRoles,
	outbox,
	playerSessions,
	samples,
	servers,
	triggers,
	type TriggerRow
} from '$lib/server/db/schema';
import { newId } from '$lib/server/http';
import { acquireOrRenew, releaseOwnership } from '$lib/server/leadership';
import { ensureServerLists, grantEntry, listOf, serverListOf } from '$lib/server/lists';
import { desiredFor } from '$lib/server/lists-sync';
import { forgetMemory, memoryFor } from '$lib/server/observe';
import { startDelivery, stopDelivery, wakeDelivery } from '$lib/server/outbox';
import { groupIn, rewardTier } from '$lib/server/slot-groups';
import { rewardWords } from '$lib/server/bounty';
import { SLOT_GROUP_GONE } from '$lib/server/slot-scope';
import { evaluateTriggers, validateConfig, type TickContext } from '$lib/server/triggers';
import type { DossierView, DryRunResult, Player, RuleSlotGroup, TriggerView } from '$lib/types';
import { hasTestDb, testEnv } from './db';
import { callApi, callLoad, stubGateway, type CallInput, type Outcome } from './call';
import { expected, outcomeOf } from './policy';
import { PRINCIPALS, seedWorld, suspend, type PrincipalName, type World } from './world';

const ROUTES = join(import.meta.dir, '..', 'routes');
const CREATE = 'POST api/servers/[id]/triggers';
const REPLAY = 'POST api/servers/[id]/triggers/dry-run';
const EDIT = 'PATCH api/servers/[id]/triggers/[triggerId]';

let seq = 0;
/** A player nobody else in this file is. */
const steam = () => `7656119800004${String(++seq).padStart(4, '0')}`;

describe.skipIf(!hasTestDb)('a rule that gives its slots in a reserved-slot group', () => {
	let env: Env;

	beforeAll(async () => {
		env = { ...(await testEnv()), STEAM_API_KEY: '' };
		stubGateway();
		expect(await acquireOrRenew(env, 'reward-groups')).toBe(true);
		startDelivery(env);
	});
	afterAll(async () => {
		await stopDelivery();
		await releaseOwnership(env);
	});

	/** A route as someone calls it: `METHOD path` under src/routes. */
	async function call(
		who: SessionUser | null,
		route: string,
		input: Omit<CallInput, 'method'> = {}
	): Promise<Outcome> {
		const [method, path] = route.split(' ');
		const mod = await import(join(ROUTES, path, '+server.ts'));
		return callApi(mod[method], who, { ...input, method });
	}
	const api = (
		w: World,
		who: PrincipalName,
		route: string,
		input: Omit<CallInput, 'method'> = {}
	) => call(w.users[who], route, input);

	/** A fresh world whose lists exist, as a server added through the panel has them. */
	async function world(): Promise<World> {
		const w = await seedWorld(env);
		await listOf(env, w.org.id, 'reserve');
		await listOf(env, w.otherOrg.id, 'reserve');
		for (const [id, orgId] of [
			[w.server.id, w.org.id],
			[w.otherServer.id, w.org.id],
			[w.otherOrgServer.id, w.otherOrg.id]
		])
			await ensureServerLists(env.db, id, orgId);
		return w;
	}

	/** A group made through its route; on unless told otherwise. */
	async function group(
		w: World,
		name: string,
		o: {
			on?: boolean;
			servers?: 'every' | string[];
			who?: PrincipalName;
			orgId?: string;
			/** a tier of the join queue in place of a slot */
			tier?: number;
		} = {}
	): Promise<string> {
		const who = o.who ?? 'owner';
		const orgId = o.orgId ?? w.org.id;
		const made = await api(w, who, 'POST api/orgs/[id]/slot-groups', {
			params: { id: orgId },
			body: { name, servers: o.servers ?? 'every', tier: o.tier }
		});
		expect(made.status).toBe(201);
		const id = (made.body as { group: { id: string } }).group.id;
		if (o.on !== false) {
			const on = await api(w, who, 'PUT api/orgs/[id]/slot-groups/[groupId]/switch', {
				params: { id: orgId, groupId: id },
				body: { on: true }
			});
			expect(on.status).toBe(200);
		}
		return id;
	}

	const seed = (config: Record<string, unknown>) => ({
		kind: 'seed_reward',
		config: { minutes: 60, ...config }
	});
	const bounty = (config: Record<string, unknown>) => ({
		kind: 'bounty',
		config: { reward: 'slot', ...config }
	});
	const rulesOn = (serverId: string) =>
		env.db.select().from(triggers).where(eq(triggers.serverId, serverId));
	/** Every list that holds the player now, in any organisation. */
	const heldOn = async (steamId: string) =>
		(
			await env.db
				.select({ listId: listEntries.listId })
				.from(listEntries)
				.where(and(eq(listEntries.steamId, steamId), isNull(listEntries.removedAt)))
		).map((r) => r.listId);

	/** A queued grant as a rule's look writes it, and the row once delivery is done with it. */
	async function deliver(
		serverId: string,
		action: 'seed_reward' | 'bounty_reward',
		params: Record<string, unknown>
	) {
		const [row] = await env.db
			.insert(outbox)
			.values({
				serverId,
				triggerName: action === 'seed_reward' ? 'Seeding reward' : 'Bounty',
				triggerKind: action === 'seed_reward' ? 'seed_reward' : 'bounty',
				action,
				params: { name: 'Seeder', reason: 'Seeded: 61 min with 20 or fewer on', ...params },
				target: String(params.steamId),
				detail: {},
				okMessage: 'Reserved a slot.',
				dedupeKey: `reward-groups-${newId()}`
			})
			.returning({ id: outbox.id });
		wakeDelivery();
		for (let i = 0; i < 200; i++) {
			const [now] = await env.db.select().from(outbox).where(eq(outbox.id, row.id));
			if (now.state !== 'pending' && now.state !== 'sending') return now;
			await Bun.sleep(25);
		}
		throw new Error('the grant was not delivered');
	}

	test('saving or replaying one takes Org reserved slots on the server, with Automation', async () => {
		const w = await world();
		const groupId = await group(w, 'Seeders');
		const params = { id: w.server.id };
		// Automation opens the routes; the slot is the organisation's, so Org reserved slots here
		const want = (who: PrincipalName) => {
			const routeCheck = expected('cap:automation.manage', who);
			return routeCheck === 'ok' ? expected('cap:lists.reserve', who) : routeCheck;
		};
		expect(PRINCIPALS.filter((who) => want(who) === 'ok')).toEqual([
			'admin',
			'owner',
			'site',
			'keyAll'
		]);
		for (const body of [seed({ scope: 'group', groupId }), bounty({ scope: 'group', groupId })]) {
			for (const who of PRINCIPALS) {
				const replay = await api(w, who, REPLAY, { params, body });
				expect([body.kind, who, 'replay', outcomeOf(replay)]).toEqual([
					body.kind,
					who,
					'replay',
					want(who)
				]);
				const made = await api(w, who, CREATE, { params, body });
				expect([body.kind, who, 'save', outcomeOf(made)]).toEqual([
					body.kind,
					who,
					'save',
					want(who)
				]);
				expect([body.kind, who, made.status === 201]).toEqual([body.kind, who, want(who) === 'ok']);
				// one of each per server: the next principal starts from none
				await env.db.delete(triggers).where(eq(triggers.serverId, w.server.id));
			}
		}

		// what the role holds decides it: a slot here (Reserved slots), the other list, or Chat alone
		// do not reach a group; Org reserved slots does
		const holds = (caps: string[]) =>
			env.db
				.update(orgRoles)
				.set({ capabilities: ['server.view', 'automation.manage', ...caps] })
				.where(eq(orgRoles.id, w.roles.viewer));
		for (const caps of [[], ['slots.manage'], ['lists.ban'], ['slots.manage', 'lists.ban']]) {
			await holds(caps);
			for (const route of [CREATE, REPLAY]) {
				const got = await api(w, 'viewer', route, {
					params,
					body: seed({ scope: 'group', groupId })
				});
				expect([caps, route, got.status]).toEqual([caps, route, 403]);
			}
		}
		// a Bounty's slot in a group takes both: the group's, and Chat for its announcement
		for (const caps of [['lists.reserve'], ['chat.send'], ['slots.manage', 'chat.send']]) {
			await holds(caps);
			for (const route of [CREATE, REPLAY]) {
				const got = await api(w, 'viewer', route, {
					params,
					body: bounty({ scope: 'group', groupId })
				});
				expect([caps, route, got.status]).toEqual([caps, route, 403]);
			}
		}
		await holds(['slots.manage']);
		const here = await api(w, 'viewer', CREATE, { params, body: seed({ scope: 'server' }) });
		expect(here.status).toBe(201);
		const triggerId = (here.body as { trigger: TriggerView }).trigger.id;
		// nor is their own rule theirs to point at a group by an edit
		const edit = await api(w, 'viewer', EDIT, {
			params: { id: w.server.id, triggerId },
			body: { config: { minutes: 60, scope: 'group', groupId } }
		});
		expect(edit.status).toBe(403);
		expect((await rulesOn(w.server.id))[0].config).toMatchObject({ scope: 'server' });
		await holds(['lists.reserve']);
		const moved = await api(w, 'viewer', EDIT, {
			params: { id: w.server.id, triggerId },
			body: { config: { minutes: 60, scope: 'group', groupId } }
		});
		expect(moved.status).toBe(200);
		expect((await rulesOn(w.server.id))[0].config).toMatchObject({ scope: 'group', groupId });
		// and once it names a group, it is not theirs to rename or switch off and on without it
		await holds(['slots.manage']);
		for (const body of [{ enabled: false }, { enabled: true }, { name: 'Mine now' }]) {
			const got = await api(w, 'viewer', EDIT, { params: { id: w.server.id, triggerId }, body });
			expect([body, got.status]).toEqual([body, 403]);
		}
		expect((await rulesOn(w.server.id))[0]).toMatchObject({
			enabled: false,
			name: 'Seeding reward'
		});

		// a key held to some servers carries no org list on them, so no group through a rule either
		const key = { params: { id: w.otherServer.id }, body: seed({ scope: 'group', groupId }) };
		expect((await api(w, 'keyElsewhere', CREATE, key)).status).toBe(403);
		expect((await api(w, 'keyElsewhere', REPLAY, key)).status).toBe(403);
		expect(await rulesOn(w.otherServer.id)).toEqual([]);
	});

	test("the group is one of the organisation's own, or nothing is saved or replayed", async () => {
		const w = await world();
		const groupId = await group(w, 'Seeders');
		const theirs = await group(w, 'Their seeders', { who: 'outsider', orgId: w.otherOrg.id });
		const gone = await group(w, 'Gone');
		expect(
			(
				await api(w, 'owner', 'DELETE api/orgs/[id]/slot-groups/[groupId]', {
					params: { id: w.org.id, groupId: gone }
				})
			).status
		).toBe(200);
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const notGroups: [string, string][] = [
			["another organisation's group", theirs],
			['a group taken away', gone],
			["the organisation's own reserved list", (await listOf(env, w.org.id, 'reserve')).id],
			["the organisation's ban list", (await listOf(env, w.org.id, 'ban')).id],
			["the server's own reserved list", (await serverListOf(env, server, 'reserve')).id],
			["the server's own ban list", (await serverListOf(env, server, 'ban')).id],
			['an id of nothing', newId()]
		];
		const params = { id: w.server.id };
		// a rule to try the edits on, giving its slots across the organisation
		const made = await api(w, 'owner', CREATE, { params, body: seed({ scope: 'org' }) });
		expect(made.status).toBe(201);
		const triggerId = (made.body as { trigger: TriggerView }).trigger.id;
		const before = (await rulesOn(w.server.id)).map((r) => [r.id, r.config]);

		for (const who of ['owner', 'site', 'admin', 'keyAll'] as const)
			for (const [what, id] of notGroups) {
				for (const body of [
					seed({ scope: 'group', groupId: id }),
					bounty({ scope: 'group', groupId: id })
				])
					for (const route of [CREATE, REPLAY]) {
						const got = await api(w, who, route, { params, body });
						expect([who, what, body.kind, route, got.status, got.message]).toEqual([
							who,
							what,
							body.kind,
							route,
							404,
							'Group not found.'
						]);
					}
				const edit = await api(w, who, EDIT, {
					params: { id: w.server.id, triggerId },
					body: { config: { minutes: 60, scope: 'group', groupId: id } }
				});
				expect([who, what, 'edit', edit.status, edit.message]).toEqual([
					who,
					what,
					'edit',
					404,
					'Group not found.'
				]);
			}
		// a group named by anything but its id is no group named
		for (const bad of [undefined, null, '', '   ', 7, true, { id: groupId }, [groupId]]) {
			const got = await api(w, 'owner', CREATE, {
				params,
				body: bounty({ scope: 'group', groupId: bad })
			});
			expect([bad, got.status]).toEqual([bad, 400]);
			const edit = await api(w, 'owner', EDIT, {
				params: { id: w.server.id, triggerId },
				body: { config: { minutes: 60, scope: 'group', groupId: bad } }
			});
			expect([bad, 'edit', edit.status]).toEqual([bad, 'edit', 400]);
		}
		// nothing was saved, and the rule there was is as it was
		expect((await rulesOn(w.server.id)).map((r) => [r.id, r.config])).toEqual(before);

		// the other way round: their owner cannot name this organisation's group on their server
		for (const route of [CREATE, REPLAY]) {
			const got = await api(w, 'outsider', route, {
				params: { id: w.otherOrgServer.id },
				body: seed({ scope: 'group', groupId })
			});
			expect([route, got.status, got.message]).toEqual([route, 404, 'Group not found.']);
		}
		expect(await rulesOn(w.otherOrgServer.id)).toEqual([]);

		// the organisation's own group saves, and only a slot in a group carries a group's id
		const moved = await api(w, 'owner', EDIT, {
			params: { id: w.server.id, triggerId },
			body: { config: { minutes: 60, scope: 'group', groupId } }
		});
		expect(moved.status).toBe(200);
		expect((moved.body as { trigger: TriggerView }).trigger.config).toMatchObject({
			scope: 'group',
			groupId
		});
		const back = await api(w, 'owner', EDIT, {
			params: { id: w.server.id, triggerId },
			body: { config: { minutes: 60, scope: 'org', groupId: theirs } }
		});
		expect(back.status).toBe(200);
		expect((back.body as { trigger: TriggerView }).trigger.config).not.toHaveProperty('groupId');
		const plain = await api(w, 'owner', CREATE, {
			params,
			body: { kind: 'bounty', config: { reward: 'none', scope: 'group', groupId: theirs } }
		});
		expect(plain.status).toBe(201);
		const stored = (plain.body as { trigger: TriggerView }).trigger.config;
		expect(stored).toMatchObject({ reward: 'none', scope: 'server' });
		expect(stored).not.toHaveProperty('groupId');

		// a suspended organisation's servers take no rule from its people or its keys, group or not
		await suspend(env, w.org.id);
		const before2 = (await rulesOn(w.otherServer.id)).length;
		for (const who of ['owner', 'admin', 'elsewhere', 'keyAll'] as const)
			for (const route of [CREATE, REPLAY]) {
				const got = await api(w, who, route, {
					params: { id: w.otherServer.id },
					body: seed({ scope: 'group', groupId })
				});
				expect([who, route, got.status >= 400 && got.status < 500]).toEqual([who, route, true]);
			}
		expect((await rulesOn(w.otherServer.id)).length).toBe(before2);
	});

	test("a slot goes on the group's list and nowhere else, and counts where the group does", async () => {
		const w = await world();
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const [org] = await env.db.select().from(organizations).where(eq(organizations.id, w.org.id));
		forgetMemory(server.id);
		const m = memoryFor(server, org);
		const wanted = async (serverId: string) =>
			(
				await desiredFor(env, { id: serverId, orgId: w.org.id }, (await getOrg(env, w.org.id))!)
			).reserved.map((r) => r.steamId);
		try {
			const on = await group(w, 'Seeders');
			const off = await group(w, 'Event week', { on: false });
			// the organisation's own JSON webhook for grants, and another organisation's
			for (const [who, orgId] of [
				['owner', w.org.id],
				['outsider', w.otherOrg.id]
			] as const) {
				const hook = await api(w, who, 'POST api/orgs/[id]/json-webhooks', {
					params: { id: orgId },
					body: { url: 'https://93.184.216.34/grants', events: ['seed_reward'], serverIds: null }
				});
				expect(hook.status).toBe(201);
			}
			const other = await group(w, 'Server two regulars', { servers: [w.otherServer.id] });

			// a group that is on and given to this server: a slot here at once
			const a = steam();
			const first = await deliver(w.server.id, 'seed_reward', {
				steamId: a,
				slotDays: 7,
				scope: 'group',
				groupId: on
			});
			expect(first.state).toBe('delivered');
			expect(first.outcome).toMatch(/^Reserved a slot for Seeder until \d{4}-\d\d-\d\d\.$/);
			expect(await heldOn(a)).toEqual([on]);
			const [entry] = await env.db.select().from(listEntries).where(eq(listEntries.steamId, a));
			expect([entry.reason, entry.addedByName, entry.addedBy]).toEqual([
				'Seeded: 61 min with 20 or fewer on',
				'trigger: Seeding reward',
				null
			]);
			const days = (entry.expiresAt!.getTime() - Date.now()) / 86_400_000;
			expect(days).toBeGreaterThan(6.9);
			expect(days).toBeLessThan(7.01);
			expect(await wanted(w.server.id)).toContain(a);
			expect(m.reserved.has(a)).toBe(true);
			// the organisation's webhook is told which group, by id and name; nobody else's hears of it
			const told = await env.db
				.select({ orgId: jsonWebhooks.orgId, body: jsonWebhookPosts.body })
				.from(jsonWebhookPosts)
				.innerJoin(jsonWebhooks, eq(jsonWebhooks.id, jsonWebhookPosts.webhookId))
				.where(like(jsonWebhookPosts.body, `%"steamId":"${a}"%`));
			expect(told.map((t) => t.orgId)).toEqual([w.org.id]);
			expect(JSON.parse(told[0].body)).toMatchObject({
				event: 'seed_reward.granted',
				id: `seed_reward.granted:${entry.id}`,
				server: { id: w.server.id },
				player: { steamId: a },
				slot: { scope: 'group', days: 7, group: { id: on, name: 'Seeders' } }
			});

			// a group that is off holds the entry and gives no slot anywhere until it is switched on
			const b = steam();
			const held = await deliver(w.server.id, 'seed_reward', {
				steamId: b,
				slotDays: 7,
				scope: 'group',
				groupId: off
			});
			expect(held.state).toBe('delivered');
			expect(await heldOn(b)).toEqual([off]);
			expect(await wanted(w.server.id)).not.toContain(b);
			expect(await wanted(w.otherServer.id)).not.toContain(b);
			expect(m.reserved.has(b)).toBe(false);

			// a group given to another server: the slot counts there, not on the server that earned it
			const c = steam();
			const there = await deliver(w.server.id, 'bounty_reward', {
				steamId: c,
				slotDays: 1,
				scope: 'group',
				groupId: other
			});
			expect(there.state).toBe('delivered');
			expect(await heldOn(c)).toEqual([other]);
			expect(await wanted(w.server.id)).not.toContain(c);
			expect(await wanted(w.otherServer.id)).toContain(c);
			expect(m.reserved.has(c)).toBe(false);

			// a second Seeding grant is no second entry; a Bounty's longer slot lengthens the one there
			const again = await deliver(w.server.id, 'seed_reward', {
				steamId: a,
				slotDays: 7,
				scope: 'group',
				groupId: on
			});
			expect([again.state, again.outcome]).toEqual([
				'skipped',
				`${a} already has a reserved slot in the rule's reserved-slot group.`
			]);
			const longer = await deliver(w.server.id, 'bounty_reward', {
				steamId: c,
				slotDays: 3,
				scope: 'group',
				groupId: other
			});
			expect(longer.state).toBe('delivered');
			expect(longer.outcome).toMatch(/^Seeder's reserved slot now lasts until /);
			expect(await heldOn(c)).toEqual([other]);

			// what the queue, Recent actions and the audit trail keep names no group
			const kept = JSON.stringify(
				await env.db.select().from(outbox).where(eq(outbox.serverId, w.server.id))
			);
			for (const name of ['Seeders', 'Event week', 'Server two regulars'])
				expect([name, kept.includes(name)]).toEqual([name, false]);
			// nor do the audit rows the grants wrote (the group's own rows, under the organisation,
			// are its editors' and do)
			const audited = await env.db
				.select()
				.from(auditLog)
				.where(and(eq(auditLog.serverId, w.server.id), eq(auditLog.category, 'trigger')));
			// the four that were written; the grant that found its player already there wrote none
			expect(audited.length).toBe(4);
			for (const name of ['Seeders', 'Event week', 'Server two regulars'])
				expect([name, JSON.stringify(audited).includes(name)]).toEqual([name, false]);
		} finally {
			forgetMemory(server.id);
		}
	});

	test('where the group gives a tier of the join queue, that is what is given and said', async () => {
		const w = await world();
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const [org] = await env.db.select().from(organizations).where(eq(organizations.id, w.org.id));
		forgetMemory(server.id);
		const m = memoryFor(server, org);
		try {
			const vip = await group(w, 'VIP', { tier: 2 });
			const hook = await api(w, 'owner', 'POST api/orgs/[id]/json-webhooks', {
				params: { id: w.org.id },
				body: { url: 'https://93.184.216.34/grants', events: ['seed_reward'], serverIds: null }
			});
			expect(hook.status).toBe(201);
			const to = { scope: 'group', groupId: vip };
			const [a, b] = [steam(), steam()];
			const seeded = await deliver(w.server.id, 'seed_reward', { steamId: a, slotDays: 7, ...to });
			expect([seeded.state, seeded.outcome]).toEqual([
				'delivered',
				expect.stringMatching(
					/^Gave Seeder queue priority, tier 2, until \d{4}-\d\d-\d\d\.$/
				) as unknown as string
			]);
			const want = await desiredFor(env, server, (await getOrg(env, w.org.id))!);
			expect([want.queue, want.reserved]).toEqual([[{ steamId: a, listId: vip, tier: 2 }], []]);
			// no slot is held by it, so no rule that spares those who hold one spares them
			expect(m.reserved.has(a)).toBe(false);
			const [told] = await env.db
				.select({ body: jsonWebhookPosts.body })
				.from(jsonWebhookPosts)
				.where(like(jsonWebhookPosts.body, `%"steamId":"${a}"%`));
			expect(JSON.parse(told.body).slot).toMatchObject({
				scope: 'group',
				tier: 2,
				group: { id: vip, name: 'VIP' }
			});

			const again = await deliver(w.server.id, 'seed_reward', { steamId: a, slotDays: 7, ...to });
			expect([again.state, again.outcome]).toEqual([
				'skipped',
				`${a} already has queue priority, tier 2, in the rule's reserved-slot group.`
			]);
			const won = await deliver(w.server.id, 'bounty_reward', { steamId: b, slotDays: 1, ...to });
			expect(won.outcome).toMatch(/^Gave Seeder queue priority, tier 2, until /);
			const longer = await deliver(w.server.id, 'bounty_reward', {
				steamId: b,
				slotDays: 3,
				...to
			});
			expect(longer.outcome).toMatch(/^Seeder's queue priority now lasts until /);
			const shorter = await deliver(w.server.id, 'bounty_reward', {
				steamId: b,
				slotDays: 1,
				...to
			});
			expect(shorter.outcome).toBe(
				"Seeder already holds queue priority, tier 2, in the rule's reserved-slot group that lasts as long or longer."
			);
			expect(m.reserved.has(b)).toBe(false);
			// the words a Bounty announces, by what the group gives now
			const words = async () =>
				rewardWords(
					{ reward: 'slot', slotDays: 1 },
					await rewardTier(env, w.org.id, { scope: 'group', groupId: vip })
				);
			expect(await words()).toBe('queue priority for 1 day');
			// a rule that puts its players here may whisper them what the group no longer gives: whoever
			// changes that is told where, and only when it changes
			const made = await api(w, 'owner', CREATE, {
				params: { id: w.server.id },
				body: seed({ scope: 'group', groupId: vip })
			});
			expect(made.status).toBe(201);
			const change = async (body: Record<string, unknown>) => {
				const r = await api(w, 'owner', 'PATCH api/orgs/[id]/slot-groups/[groupId]', {
					params: { id: w.org.id, groupId: vip },
					body
				});
				return (r.body as { rulesOn: string[] }).rulesOn;
			};
			expect(await change({ tier: 3 })).toEqual([]);
			expect(await change({ name: 'VIPs' })).toEqual([]);
			expect(await change({ tier: null })).toEqual([server.name]);
			expect(await words()).toBe('a reserved slot for 1 day');
			expect(await rewardTier(env, w.otherOrg.id, { scope: 'group', groupId: vip })).toBeNull();
		} finally {
			forgetMemory(server.id);
		}
	});

	test("no slot is written for a group that is not the organisation's own", async () => {
		const w = await world();
		const theirs = await group(w, 'Their seeders', { who: 'outsider', orgId: w.otherOrg.id });
		const gone = await group(w, 'Gone');
		await env.db.update(lists).set({ archivedAt: new Date() }).where(eq(lists.id, gone));
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const notGroups: [string, unknown][] = [
			["another organisation's group", theirs],
			['a group taken away', gone],
			["the organisation's own reserved list", (await listOf(env, w.org.id, 'reserve')).id],
			["the organisation's ban list", (await listOf(env, w.org.id, 'ban')).id],
			["the server's own reserved list", (await serverListOf(env, server, 'reserve')).id],
			["the server's own ban list", (await serverListOf(env, server, 'ban')).id],
			['an id of nothing', newId()],
			['no id', undefined],
			['an id that is no text', { id: theirs }]
		];
		for (const action of ['seed_reward', 'bounty_reward'] as const)
			for (const [what, groupId] of notGroups) {
				const steamId = steam();
				const row = await deliver(w.server.id, action, {
					steamId,
					slotDays: 7,
					scope: 'group',
					groupId
				});
				expect([action, what, row.state, row.outcome]).toEqual([
					action,
					what,
					'skipped',
					SLOT_GROUP_GONE
				]);
				// on no list at all: not theirs, not this organisation's own, not a ban list
				expect([action, what, await heldOn(steamId)]).toEqual([action, what, []]);
			}
	});

	test('the rule passes over whoever the group holds, and stops when its group is gone', async () => {
		const w = await world();
		const groupId = await group(w, 'Event week', { on: false });
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const row = {
			id: `seed-${w.server.id}`,
			serverId: w.server.id,
			orgId: w.org.id,
			kind: 'seed_reward',
			name: 'Seeding reward',
			enabled: true,
			config: validateConfig('seed_reward', {
				minutes: 60,
				untilFull: false,
				scope: 'group',
				groupId,
				message: 'A slot is yours until {until}.'
			}),
			state: null,
			lastResult: ''
		} as unknown as TriggerRow;
		const player = (steamId: string): Player =>
			({
				name: `P${steamId.slice(-3)}`,
				steamId,
				faction: 'Valkyra',
				kills: 0,
				deaths: 0,
				cash: 0,
				ping: null
			}) as Player;
		let at = Date.now();
		/** One look a minute after the last, with these players on and an hour of seed time each. */
		const look = (...on: string[]) => {
			at += 61_000;
			return evaluateTriggers(
				env,
				{
					server,
					status: {
						serverName: 'One',
						map: 'Map',
						playerCount: on.length,
						maxPlayers: 100,
						scores: []
					},
					players: on.map(player),
					playersObserved: true,
					playersIntervalMs: 1000,
					joined: [],
					renamed: [],
					returned: [],
					riskCheck: [],
					factioned: [],
					firstVisit: new Set(),
					// nobody holds a slot on the server: the group is off
					reserved: new Set(),
					reservedLoaded: true,
					seedMs: new Map(on.map((id) => [id, 61 * 60_000])),
					signals: new Map(),
					profiles: new Map(),
					performance: new Map(),
					startedAt: 0,
					matchEnd: null,
					matchLines: [],
					ts: new Date(at)
				} as unknown as TickContext,
				[row]
			);
		};
		const grants = (ev: Awaited<ReturnType<typeof look>>) =>
			ev.intents.map((i) => [i.action, i.target]);

		// earned: the slot and the whisper, with the group in what delivery is handed
		const [a, b] = [steam(), steam()];
		const first = await look(a);
		expect(grants(first)).toEqual([
			['seed_reward', a],
			['whisper', a]
		]);
		expect(first.intents[0].params).toMatchObject({ scope: 'group', groupId, slotDays: 7 });
		// once the group holds them the rule passes over them, though the server's list never shows it
		const group_ = (await groupIn(env, w.org.id, groupId))!;
		await grantEntry(env, group_, {
			steamId: a,
			reason: 'Seeded',
			expiresAt: new Date(Date.now() + 7 * 86_400_000),
			addedByName: 'trigger: Seeding reward'
		});
		expect(grants(await look(a))).toEqual([]);
		// so is someone put in the group by hand
		expect(
			(
				await api(w, 'owner', 'POST api/orgs/[id]/slot-groups/[groupId]/entries', {
					params: { id: w.org.id, groupId },
					body: { steamId: b }
				})
			).status
		).toBe(201);
		expect(grants(await look(a, b))).toEqual([]);
		// withdrawn from the group, they earn it again
		await env.db
			.update(listEntries)
			.set({ removedAt: new Date(), removal: 'manual' })
			.where(and(eq(listEntries.listId, groupId), eq(listEntries.steamId, b)));
		expect(grants(await look(a, b))).toEqual([
			['seed_reward', b],
			['whisper', b]
		]);

		// the group gone: nobody is promised a slot, and the rule says why, once
		await env.db.update(lists).set({ archivedAt: new Date() }).where(eq(lists.id, groupId));
		const c = steam();
		const stopped = await look(c);
		expect(stopped.intents).toEqual([]);
		expect(stopped.updates).toEqual([{ id: row.id, lastResult: SLOT_GROUP_GONE }]);
		const quiet = await look(c);
		expect([quiet.intents, quiet.updates]).toEqual([[], []]);
		expect(await heldOn(c)).toEqual([]);
	});

	test('a group a rule gives its slots in is not removed from under it', async () => {
		const w = await world();
		const groupId = await group(w, 'Seeders');
		const spare = await group(w, 'Spare');
		const [server] = await env.db.select().from(servers).where(eq(servers.id, w.server.id));
		const made = await api(w, 'owner', CREATE, {
			params: { id: w.server.id },
			body: { ...seed({ scope: 'group', groupId }), enabled: false }
		});
		expect(made.status).toBe(201);
		const triggerId = (made.body as { trigger: TriggerView }).trigger.id;
		const remove = (who: PrincipalName, id: string) =>
			api(w, who, 'DELETE api/orgs/[id]/slot-groups/[groupId]', {
				params: { id: w.org.id, groupId: id }
			});
		// whoever edits the groups is told which server's rule it is (they see every server's name
		// on the group's own page), a rule switched off included
		for (const who of ['owner', 'orgSlots', 'keyAll'] as const) {
			const refused = await remove(who, groupId);
			expect([who, refused.status, refused.code, refused.message]).toEqual([
				who,
				409,
				'in_use',
				`A rule on ${server.name} gives its reserved slots in Seeders. Change where that rule's slots go first.`
			]);
		}
		expect(await groupIn(env, w.org.id, groupId)).not.toBeNull();
		// a group no rule names goes as before
		expect((await remove('orgSlots', spare)).status).toBe(200);
		// pointed elsewhere, the rule no longer holds the group
		const moved = await api(w, 'owner', EDIT, {
			params: { id: w.server.id, triggerId },
			body: { config: { minutes: 60, scope: 'server' } }
		});
		expect(moved.status).toBe(200);
		expect((await remove('orgSlots', groupId)).status).toBe(200);
		expect(await groupIn(env, w.org.id, groupId)).toBeNull();

		// a Bounty's reward holds its group the same way; one that gives nothing holds none
		const hunters = await group(w, 'Hunters');
		const [two] = await env.db.select().from(servers).where(eq(servers.id, w.otherServer.id));
		const hunt = await api(w, 'owner', CREATE, {
			params: { id: w.otherServer.id },
			body: bounty({ scope: 'group', groupId: hunters })
		});
		expect(hunt.status).toBe(201);
		const held = await remove('owner', hunters);
		expect([held.status, held.message]).toEqual([
			409,
			`A rule on ${two.name} gives its reserved slots in Hunters. Change where that rule's slots go first.`
		]);
		const plain = await api(w, 'owner', EDIT, {
			params: {
				id: w.otherServer.id,
				triggerId: (hunt.body as { trigger: TriggerView }).trigger.id
			},
			body: { config: { reward: 'none' } }
		});
		expect(plain.status).toBe(200);
		expect((await remove('owner', hunters)).status).toBe(200);
	});

	test('a rule whose group is gone says so on its row and can still be switched off or repointed', async () => {
		const w = await world();
		const groupId = await group(w, 'Seeders');
		const standing = await group(w, 'Hunters');
		const params = { id: w.server.id };
		const made = await api(w, 'owner', CREATE, { params, body: seed({ scope: 'group', groupId }) });
		const other = await api(w, 'owner', CREATE, {
			params,
			body: bounty({ scope: 'group', groupId: standing })
		});
		expect([made.status, other.status]).toEqual([201, 201]);
		const triggerId = (made.body as { trigger: TriggerView }).trigger.id;
		const listed = async (who: PrincipalName) =>
			Object.fromEntries(
				(
					(await api(w, who, 'GET api/servers/[id]/triggers', { params })).body as {
						triggers: TriggerView[];
					}
				).triggers.map((t) => [t.kind, t.slotGroupGone ?? false])
			);
		expect(await listed('owner')).toEqual({ seed_reward: false, bounty: false });
		// gone from under the rule, as a removal racing its save would leave it
		await env.db.update(lists).set({ archivedAt: new Date() }).where(eq(lists.id, groupId));
		await env.db
			.update(triggers)
			.set({ lastResult: SLOT_GROUP_GONE })
			.where(eq(triggers.id, triggerId));
		// everyone who reads the rules is told, people and keys, with or without the groups' names
		await env.db
			.update(orgRoles)
			.set({ capabilities: ['server.view', 'automation.manage'] })
			.where(eq(orgRoles.id, w.roles.operator));
		for (const who of ['owner', 'operator', 'keyAll'] as const)
			expect([who, await listed(who)]).toEqual([who, { seed_reward: true, bounty: false }]);
		const { load } = await import(
			join(ROUTES, '(app)', 'server/[id]/automation', '+page.server.ts')
		);
		const page = await callLoad(load, w.users.operator, { params });
		expect(
			(page.body as { triggers: TriggerView[] }).triggers.map((t) => t.slotGroupGone ?? false)
		).toEqual([true, false]);
		// saved again with that group it is refused; switched off and renamed it is not held up
		const again = await api(w, 'owner', EDIT, {
			params: { id: w.server.id, triggerId },
			body: { config: { minutes: 60, scope: 'group', groupId } }
		});
		expect([again.status, again.message]).toEqual([404, 'Group not found.']);
		for (const body of [{ enabled: false }, { name: 'Seeders, paused' }, { enabled: true }]) {
			const got = await api(w, 'owner', EDIT, { params: { id: w.server.id, triggerId }, body });
			expect([body, got.status]).toEqual([body, 200]);
		}
		expect((await rulesOn(w.server.id)).find((r) => r.id === triggerId)?.lastResult).toBe(
			SLOT_GROUP_GONE
		);
		// pointed at a list that stands, it stops saying so
		const moved = await api(w, 'owner', EDIT, {
			params: { id: w.server.id, triggerId },
			body: { config: { minutes: 60, scope: 'group', groupId: standing } }
		});
		expect(moved.status).toBe(200);
		expect((await rulesOn(w.server.id)).find((r) => r.id === triggerId)?.lastResult).toBe('');
		expect(await listed('operator')).toEqual({ seed_reward: false, bounty: false });
	});

	test('the dry run passes over whoever the group holds, and names no group', async () => {
		const w = await world();
		const NAME = 'Quartermasters';
		const groupId = await group(w, NAME, { on: false });
		const [inGroup, earns] = [steam(), steam()];
		// twelve quiet minutes the worker watched, with both players on throughout
		const now = Date.now();
		await env.db.insert(samples).values(
			Array.from({ length: 25 }, (_, i) => ({
				ts: new Date(now - 12 * 60_000 + i * 30_000),
				serverId: w.server.id,
				ok: true,
				playerCount: 2,
				maxPlayers: 100
			}))
		);
		await env.db.insert(playerSessions).values(
			[inGroup, earns].map((steamId) => ({
				serverId: w.server.id,
				steamId,
				name: `P${steamId.slice(-3)}`,
				joinedAt: new Date(now - 12 * 60_000),
				lastSeen: new Date(now),
				leftAt: null,
				seedSeconds: 0
			}))
		);
		const replay = async (who: PrincipalName, config: Record<string, unknown>) => {
			const got = await api(w, who, REPLAY, {
				params: { id: w.server.id },
				body: seed({ minutes: 5, untilFull: false, ...config })
			});
			expect([who, got.status]).toEqual([who, 200]);
			return (got.body as { result: DryRunResult }).result;
		};
		// nobody in the group yet: both would be given a slot, said without the group's name
		const both = await replay('owner', { scope: 'group', groupId });
		expect(both.fires).toBe(2);
		for (const item of both.items) expect(item.text).toContain("in the rule's reserved-slot group");
		// one of them put in the group by hand: passed over, as the live rule would
		expect(
			(
				await api(w, 'owner', 'POST api/orgs/[id]/slot-groups/[groupId]/entries', {
					params: { id: w.org.id, groupId },
					body: { steamId: inGroup }
				})
			).status
		).toBe(201);
		for (const who of ['owner', 'keyAll'] as const) {
			const one = await replay(who, { scope: 'group', groupId });
			expect([who, one.fires, one.items.map((i) => i.text.includes(earns))]).toEqual([
				who,
				1,
				[true]
			]);
			expect(one.notes.join(' ')).toContain('1 of those who reached 5 min already hold');
			expect([who, JSON.stringify(one).includes(NAME)]).toEqual([who, false]);
			expect([who, JSON.stringify(one).includes(inGroup)]).toEqual([who, false]);
		}
		// the same rule giving its slots here does not look in the group
		expect((await replay('owner', { scope: 'server' })).fires).toBe(2);
	});

	test("a group's name reaches only those who edit the organisation's reserved slots", async () => {
		const w = await world();
		const NAME = 'Quartermasters';
		const groupId = await group(w, NAME, { on: false });
		const PLAYER = steam();
		const made = await api(w, 'owner', CREATE, {
			params: { id: w.server.id },
			body: { ...seed({ scope: 'group', groupId }), enabled: true }
		});
		expect(made.status).toBe(201);
		expect(
			(
				await api(w, 'owner', 'POST api/orgs/[id]/slot-groups/[groupId]/entries', {
					params: { id: w.org.id, groupId },
					body: { steamId: PLAYER }
				})
			).status
		).toBe(201);
		// Automation and Reserved slots on the server, and no Org reserved slots: the rule is theirs
		// to read, the organisation's groups are not
		await env.db
			.update(orgRoles)
			.set({ capabilities: ['server.view', 'automation.manage', 'slots.manage', 'chat.send'] })
			.where(eq(orgRoles.id, w.roles.operator));

		const { load } = await import(
			join(ROUTES, '(app)', 'server/[id]/automation', '+page.server.ts')
		);
		const sessions = PRINCIPALS.filter((who) => !who.startsWith('key'));
		const named: string[] = [];
		for (const who of sessions) {
			const page = await callLoad(load, w.users[who], { params: { id: w.server.id } });
			const allowed = who === 'operator' ? 'ok' : expected('cap:automation.manage', who);
			expect([who, outcomeOf(page)]).toEqual([who, allowed]);
			if (page.status !== 200) {
				expect([who, page.body]).toEqual([who, null]);
				continue;
			}
			const data = page.body as { triggers: TriggerView[]; slotGroups: RuleSlotGroup[] | null };
			// the rule is there for all of them, with the group's id
			expect(data.triggers.map((t) => t.config)).toMatchObject([{ scope: 'group', groupId }]);
			if (data.slotGroups) {
				named.push(who);
				expect(data.slotGroups).toEqual([
					{ id: groupId, name: NAME, on: false, here: true, tier: null }
				]);
			} else expect([who, JSON.stringify(data).includes(NAME)]).toEqual([who, false]);
		}
		expect(named).toEqual(['admin', 'owner', 'site']);

		// the same through the API, for people and keys: the rules carry the id, never the name
		for (const who of PRINCIPALS) {
			const got = await api(w, who, 'GET api/servers/[id]/triggers', {
				params: { id: w.server.id }
			});
			if (got.status === 200)
				expect([who, JSON.stringify(got.body).includes(NAME)]).toEqual([who, false]);
		}

		// the dossier's Seeding reward panel: the group and whether it holds the player, for the same
		// people (and an org-wide key that carries Org reserved slots)
		const dossier = async (who: PrincipalName) => {
			const got = await api(w, who, 'GET api/servers/[id]/players/[steamId]', {
				params: { id: w.server.id, steamId: PLAYER }
			});
			return got.status === 200 ? (got.body as { dossier: DossierView }).dossier : null;
		};
		for (const who of PRINCIPALS) {
			const d = await dossier(who);
			if (!d) continue;
			const editsSlots = ['admin', 'owner', 'site', 'keyAll'].includes(who);
			if (editsSlots)
				expect([who, d.seedReward]).toMatchObject([
					who,
					{ scope: 'group', group: { name: NAME, held: { until: null } } }
				]);
			else if (who === 'operator') {
				expect([who, d.seedReward]).toMatchObject([who, { scope: 'group', group: null }]);
				expect([who, JSON.stringify(d.seedReward).includes(NAME)]).toEqual([who, false]);
			} else expect([who, d.seedReward]).toEqual([who, null]);
		}
		// and the role that reads the rule cannot ask the organisation for its groups either
		const listed = await api(w, 'operator', 'GET api/orgs/[id]/slot-groups', {
			params: { id: w.org.id }
		});
		expect(listed.status).toBe(404);

		// a key held to a server carries no org list there, so no group's name in a dossier either;
		// the admin of that server, who edits the organisation's reserved slots, is told
		const there = await api(w, 'owner', CREATE, {
			params: { id: w.otherServer.id },
			body: { ...seed({ scope: 'group', groupId }), enabled: true }
		});
		expect(there.status).toBe(201);
		const dossierThere = async (who: PrincipalName) =>
			(
				(
					await api(w, who, 'GET api/servers/[id]/players/[steamId]', {
						params: { id: w.otherServer.id, steamId: PLAYER }
					})
				).body as { dossier: DossierView }
			).dossier;
		const keyed = await dossierThere('keyElsewhere');
		expect(keyed.seedReward).toMatchObject({ scope: 'group', group: null });
		expect(JSON.stringify(keyed).includes(NAME)).toBe(false);
		expect((await dossierThere('elsewhere')).seedReward).toMatchObject({
			scope: 'group',
			group: { name: NAME, held: { until: null } }
		});

		// What Recent actions says of a grant that found the player already in the group is read by
		// whoever holds Automation on the server, as it is of the organisation's own list: the rule's
		// record of what it did. It says that much and never which group.
		const skipped = await deliver(w.server.id, 'seed_reward', {
			steamId: PLAYER,
			slotDays: 7,
			scope: 'group',
			groupId
		});
		expect([skipped.state, skipped.outcome]).toEqual([
			'skipped',
			`${PLAYER} already has a reserved slot in the rule's reserved-slot group.`
		]);
		for (const who of PRINCIPALS) {
			const got = await api(w, who, 'GET api/servers/[id]/outbox', {
				params: { id: w.server.id }
			});
			const reads = who === 'operator' ? 'ok' : expected('cap:automation.manage', who);
			expect([who, outcomeOf(got)]).toEqual([who, reads]);
			const text = JSON.stringify(got.body);
			expect([who, text.includes(NAME)]).toEqual([who, false]);
			expect([who, text.includes('already has a reserved slot')]).toEqual([who, reads === 'ok']);
		}
	});
});
