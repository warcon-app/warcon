// Queue priority: a reserved-slot group that gives its players a tier of the join queue in place of
// a slot. What reaches a server's config document and what stays off it, who is left alone, what a
// build without tiers does, and who sees whom in the server's list.
import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Env } from '$lib/server/env';
import { getOrg, getServer, type SessionUser } from '$lib/server/access';
import { readConfig } from '$lib/server/actions';
import { encryptSecret } from '$lib/server/crypto';
import {
	auditLog,
	listEntries,
	lists,
	playerSessions,
	serverListState,
	serverListSync,
	serverQueueTiers,
	servers
} from '$lib/server/db/schema';
import { newId } from '$lib/server/http';
import { ensureServerLists, importCandidates, listOf } from '$lib/server/lists';
import {
	expireEntries,
	liveObserved,
	reconcileServer,
	writeSnapshot
} from '$lib/server/lists-sync';
import { WardogsClient } from '$lib/server/rcon';
import { queueFromText, queueIntoText, type Tier } from '$lib/queue-doc';
import { reservedFromText } from '$lib/reserved-doc';
import type { ListEntryView, ServerQueueView, SlotGroupView, TierCandidate } from '$lib/types';
import { gateway } from '$lib/server/gateway';
import { hasTestDb, testEnv } from './db';
import { callApi, stubGateway, type CallInput } from './call';
import { seedWorld, type World } from './world';

const ROUTES = join(import.meta.dir, '..', 'routes');
const A = '76561198000000801';
const B = '76561198000000802';
const C = '76561198000000803';
const many = (n: number, from = 0) =>
	Array.from({ length: n }, (_, i) => String(76561198400000000n + BigInt(from + i)));

describe.skipIf(!hasTestDb)('queue priority', () => {
	let env: Env;
	beforeAll(async () => {
		env = await testEnv();
		stubGateway();
	});
	afterEach(() => {
		delete process.env.MOCK_LIVE_BUILD;
	});

	const api = async (
		who: SessionUser | null,
		method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
		path: string,
		input: CallInput = {}
	) => {
		const mod = await import(join(ROUTES, 'api', path, '+server.ts'));
		return callApi(mod[method], who, { method, ...input });
	};

	/** A fresh org whose server, the one its members have roles on, is a demo game of its own. */
	async function setup() {
		const w: World = await seedWorld(env);
		const orgList = await listOf(env, w.org.id, 'reserve');
		const id = w.server.id;
		await env.db
			.update(servers)
			.set({ host: 'demo', port: 1, passwordEnc: encryptSecret(env, 'demo') })
			.where(eq(servers.id, id));
		await ensureServerLists(env.db, id, w.org.id);
		const server = (await getServer(env, id))!;
		const client = await WardogsClient.forServer(env, server);
		const org = { id: w.org.id };
		const text = async () => (await readConfig(client)).text;
		const queue = async () => queueFromText(await text());
		return {
			w,
			id,
			client,
			orgList,
			text,
			/** the tier the server's document has a player in */
			tierOf: async (steamId: string) => (await queue()).get(steamId) ?? null,
			queue,
			slots: async () => reservedFromText(await text()),
			/** given a tier there by another tool */
			outside: async (...entries: [string, Tier][]) => {
				const doc = await readConfig(client);
				const text = queueIntoText(doc.text, new Map(entries));
				const r = await client.configCall('PUT', '/v1/config', text, doc.revision);
				expect(r.status).toBe(200);
			},
			sync: async () =>
				reconcileServer(env, (await getServer(env, id))!, (await getOrg(env, w.org.id))!, {
					reason: 'api',
					waitMs: 0,
					lane: 'held',
					client
				}),
			/** what the worker does every five minutes */
			look: async () => writeSnapshot(env, id, await liveObserved(client)),
			group: async (name: string, body: Record<string, unknown> = {}, on = true) => {
				const r = await api(w.users.owner, 'POST', 'orgs/[id]/slot-groups', {
					params: org,
					body: { name, servers: [id], ...body }
				});
				expect(r.status).toBe(201);
				const { group } = r.body as { group: SlotGroupView };
				const params = { id: w.org.id, groupId: group.id };
				const call = async (
					method: 'PUT' | 'PATCH' | 'POST' | 'DELETE',
					path: string,
					input: CallInput = {}
				) => {
					const res = await api(w.users.owner, method, `orgs/[id]/slot-groups/[groupId]${path}`, {
						params,
						...input
					});
					expect(res.status).toBeLessThan(300);
					return res.body as { group: SlotGroupView };
				};
				const it = {
					...group,
					change: (b: Record<string, unknown>) => call('PATCH', '', { body: b }),
					switch: (v: boolean) => call('PUT', '/switch', { body: { on: v } }),
					add: (steamId: string, b: Record<string, unknown> = {}) =>
						call('POST', '/entries', { body: { steamId, ...b } }),
					fill: (steamIds: string[]) =>
						env.db.insert(listEntries).values(
							steamIds.map((steamId) => ({
								id: newId(),
								listId: group.id,
								steamId,
								addedByName: 'owner'
							}))
						),
					archive: () => call('DELETE', ''),
					/** where a player stands on the server, as the group's page says it */
					standing: async (steamId: string) => {
						const res = await api(w.users.owner, 'GET', 'orgs/[id]/slot-groups/[groupId]/entries', {
							params
						});
						const { entries } = res.body as { entries: ListEntryView[] };
						const s = entries.find((e) => e.steamId === steamId)?.servers[0];
						return s ? [s.state, s.error] : null;
					}
				};
				if (on) await it.switch(true);
				return it;
			}
		};
	}

	test('a group that gives a tier puts its players in it, and gives nobody a slot', async () => {
		const t = await setup();
		const before = await t.slots();
		const vip = await t.group('VIP', { tier: 2 });
		expect(vip.tier).toBe(2);
		await vip.add(A);
		expect(await vip.standing(A)).toEqual(['pending', '']);

		expect(await t.sync()).toMatchObject({ ok: true, added: 1, removed: 0, failed: 0, error: '' });
		expect(await t.tierOf(A)).toBe(2);
		expect(await t.slots()).toEqual(before);
		expect(await vip.standing(A)).toEqual(['applied', '']);
		expect(
			await env.db.select().from(serverQueueTiers).where(eq(serverQueueTiers.serverId, t.id))
		).toEqual([{ serverId: t.id, steamId: A, tier: 2 }]);
		// and then there is nothing left to do
		expect(await t.sync()).toMatchObject({ ok: true, added: 0, removed: 0, failed: 0 });
		const rows = await env.db
			.select({ action: auditLog.action, message: auditLog.message, detail: auditLog.detail })
			.from(auditLog)
			.where(eq(auditLog.orgId, t.w.org.id));
		expect(rows.find((r) => r.action === 'list.add')?.message).toContain(
			'Queue priority tier 2 in VIP'
		);
		expect(rows.find((r) => r.action === 'lists.sync')?.detail).toMatchObject({
			added: [`queue:${A}`]
		});
	});

	test('what a group gives can change: one sync takes the one off and puts the other on', async () => {
		const t = await setup();
		const g = await t.group('Event');
		expect(g.tier).toBeNull();
		await g.add(A);
		await t.sync();
		expect([(await t.slots()).includes(A), await t.tierOf(A)]).toEqual([true, null]);

		// what changes on the servers is sent to them at once; a rename is not
		const synced = spyOn(gateway(), 'syncOrg');
		await g.change({ name: 'Event week' });
		await g.change({ tier: null });
		expect(synced).toHaveBeenCalledTimes(0);
		expect((await g.change({ tier: 4 })).group.tier).toBe(4);
		expect(synced).toHaveBeenCalledTimes(1);
		synced.mockRestore();
		expect(await t.sync()).toMatchObject({ ok: true, added: 1, removed: 1 });
		expect([(await t.slots()).includes(A), await t.tierOf(A)]).toEqual([false, 4]);

		await g.change({ tier: 1 });
		expect(await g.standing(A)).toEqual(['pending', '']);
		await t.sync();
		expect(await t.tierOf(A)).toBe(1);

		// a rename leaves it alone; null is a slot again
		expect((await g.change({ name: 'Event 2' })).group.tier).toBe(1);
		await g.change({ tier: null });
		await t.sync();
		expect([(await t.slots()).includes(A), await t.tierOf(A)]).toEqual([true, null]);
		const kinds = await env.db
			.select({ kind: serverListState.kind })
			.from(serverListState)
			.where(eq(serverListState.serverId, t.id));
		expect(kinds).toEqual([{ kind: 'reserve' }]);
	});

	test('in two groups the better tier counts, and the other is there when it ends', async () => {
		const t = await setup();
		const gold = await t.group('Gold', { tier: 1 });
		const silver = await t.group('Silver', { tier: 3 });
		await gold.add(A);
		await silver.add(A);
		await t.sync();
		expect(await t.tierOf(A)).toBe(1);
		// in the better tier, the lesser one is as good as given
		expect([await gold.standing(A), await silver.standing(A)]).toEqual([
			['applied', ''],
			['applied', '']
		]);
		await gold.switch(false);
		await t.sync();
		expect(await t.tierOf(A)).toBe(3);
		await silver.archive();
		await t.sync();
		expect(await t.tierOf(A)).toBeNull();
	});

	test('a slot and a tier are both kept, and an entry that runs out takes its tier along', async () => {
		const t = await setup();
		await env.db
			.insert(listEntries)
			.values({ id: newId(), listId: t.orgList.id, steamId: A, addedByName: 'owner' });
		const g = await t.group('Supporters', { tier: 2 });
		await g.add(A);
		await t.sync();
		expect([(await t.slots()).includes(A), await t.tierOf(A)]).toEqual([true, 2]);

		await env.db
			.update(listEntries)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(listEntries.listId, g.id));
		await t.sync();
		expect([(await t.slots()).includes(A), await t.tierOf(A)]).toEqual([true, null]);
		await expireEntries(env);
		const [row] = await env.db
			.select({ message: auditLog.message })
			.from(auditLog)
			.where(and(eq(auditLog.orgId, t.w.org.id), eq(auditLog.action, 'list.expire')));
		expect(row.message).toStartWith('1 queue priority expired in ');
	});

	test('a player given a tier outside the panel keeps it, whatever a group gives them', async () => {
		const t = await setup();
		await t.outside([A, 5], [C, 1]);
		await t.look();
		const g = await t.group('VIP', { tier: 1 });
		await g.add(A);
		await g.add(B);
		await t.sync();
		expect([await t.tierOf(A), await t.tierOf(B), await t.tierOf(C)]).toEqual([5, 1, 1]);
		expect(await g.standing(A)).toEqual(['local', 'tier 5 there']);
		await g.switch(false);
		await t.sync();
		expect([await t.tierOf(A), await t.tierOf(B), await t.tierOf(C)]).toEqual([5, null, 1]);
	});

	test('one the panel gave is put right when another tool moves them', async () => {
		const t = await setup();
		const g = await t.group('VIP', { tier: 1 });
		await g.add(A);
		await t.sync();
		await t.outside([A, 5]);
		await t.look();
		expect(await g.standing(A)).toEqual(['pending', '']);
		await t.sync();
		expect(await t.tierOf(A)).toBe(1);
	});

	test('a build before 0.3.3 waits and says why; slots go on as ever, and tiers once it updates', async () => {
		process.env.MOCK_LIVE_BUILD = 'true';
		const t = await setup();
		const g = await t.group('VIP', { tier: 1 });
		await g.add(A);
		await env.db
			.insert(listEntries)
			.values({ id: newId(), listId: t.orgList.id, steamId: B, addedByName: 'owner' });
		const why =
			'This server takes no queue priority: that needs game 0.3.3 and a config file the panel can change.';
		const r = await t.sync();
		// the run went well, and says beside that what waits
		expect(r).toMatchObject({ ok: true, added: 1, failed: 0, error: '', note: why });
		expect(await t.slots()).toContain(B);
		expect(await t.text()).not.toContain('QueuePlayerPriorities');
		expect(await g.standing(A)).toEqual(['pending', '']);
		const lastError = async () =>
			(
				await env.db
					.select({ lastError: serverListSync.lastError })
					.from(serverListSync)
					.where(eq(serverListSync.serverId, t.id))
			)[0].lastError;
		expect(await lastError()).toBe(why);

		delete process.env.MOCK_LIVE_BUILD;
		expect(await t.sync()).toMatchObject({ ok: true, added: 1, error: '', note: '' });
		expect(await t.tierOf(A)).toBe(1);
		expect(await lastError()).toBe('');
	});

	test('a build that stops taking tiers is given none, and the ones there can still be taken off', async () => {
		const t = await setup();
		const g = await t.group('Everyone', { tier: 3 });
		await g.fill(many(3));
		await t.sync();
		process.env.MOCK_LIVE_BUILD = 'true';
		await g.add(A);
		expect(await t.sync()).toMatchObject({ added: 0, removed: 0, failed: 0 });
		expect((await t.queue()).size).toBe(3);
		await g.switch(false);
		expect(await t.sync()).toMatchObject({ removed: 3, failed: 0 });
		expect((await t.queue()).size).toBe(0);
	});

	test('a file that cannot be read says nothing of who has a tier: nothing is given up', async () => {
		const t = await setup();
		await t.outside([C, 2]);
		const g = await t.group('VIP', { tier: 1 });
		await g.add(A);
		await t.look();
		await t.sync();
		const raw = t.client.raw.bind(t.client);
		t.client.raw = async (method, path, ...rest) =>
			path === '/v1/config'
				? {
						status: 404,
						statusText: '',
						headers: {},
						text: '{"error":{"code":"not_found","message":"No such endpoint."}}'
					}
				: raw(method, path, ...rest);
		await g.add(C);
		await g.switch(false);
		await t.look();
		await t.sync();
		// the copy and whose each one is are as they were
		const copy = await env.db
			.select({ steamId: serverQueueTiers.steamId, tier: serverQueueTiers.tier })
			.from(serverQueueTiers)
			.where(eq(serverQueueTiers.serverId, t.id))
			.orderBy(serverQueueTiers.steamId);
		expect(copy).toEqual([
			{ steamId: A, tier: 1 },
			{ steamId: C, tier: 2 }
		]);
		const ours = async () =>
			(
				await env.db
					.select({ steamId: serverListState.steamId })
					.from(serverListState)
					.where(and(eq(serverListState.serverId, t.id), eq(serverListState.kind, 'queue')))
			).map((r) => r.steamId);
		expect(await ours()).toEqual([A]);
		// readable again: the group is off, so its own comes off and the other's stays
		t.client.raw = raw;
		await t.sync();
		expect([await t.tierOf(A), await t.tierOf(C), await ours()]).toEqual([null, 2, []]);
	});

	test('a list longer than a page: counted whole, read on from an offset, anyone found by SteamID', async () => {
		const t = await setup();
		const g = await t.group('Big', { tier: 5 }, false);
		const all = many(2005);
		const at = Date.now() - 86400_000;
		await env.db.insert(listEntries).values(
			all.map((steamId, i) => ({
				id: newId(),
				listId: g.id,
				steamId,
				addedByName: 'owner',
				addedAt: new Date(at + i * 1000)
			}))
		);
		const read = async (query = '') => {
			const r = await api(t.w.users.owner, 'GET', 'orgs/[id]/slot-groups/[groupId]/entries', {
				params: { id: t.w.org.id, groupId: g.id },
				query
			});
			const { entries, total } = r.body as { entries: ListEntryView[]; total: number };
			return { ids: entries.map((e) => e.steamId), total };
		};
		const first = await read();
		expect([first.ids.length, first.total, first.ids[0]]).toEqual([2000, 2005, all[2004]]);
		const rest = await read('offset=2000');
		expect(rest).toEqual({ ids: all.slice(0, 5).reverse(), total: 2005 });
		expect(await read(`steamId=${all[0]}`)).toEqual({ ids: [all[0]], total: 1 });
		expect(await read('steamId=1')).toEqual({ ids: [], total: 0 });
		// and the same of the organisation's own list
		await env.db
			.insert(listEntries)
			.values({ id: newId(), listId: t.orgList.id, steamId: A, addedByName: 'owner' });
		const own = await api(t.w.users.owner, 'GET', 'orgs/[id]/lists/[kind]/entries', {
			params: { id: t.w.org.id, kind: 'reserve' },
			query: `steamId=${A}`
		});
		expect(own.body).toMatchObject({ total: 1, entries: [{ steamId: A }] });
	});

	test('as many go in as the config file has room for, the better tiers first; slots still do', async () => {
		const t = await setup();
		// up to here of the 64 KB a file may be, which leaves some of it for slots
		const ROOM = 65_536 - 2048 - 8192;
		const LINE = `.QueuePlayerPriorities=(Tier=5,SteamId="${A}")\n`.length;
		const size = async () => Buffer.byteLength(await t.text());
		const spread = async () => {
			const tiers = [...(await t.queue()).values()];
			return [1, 4, 5].map((tier) => tiers.filter((x) => x === tier).length);
		};
		const all = many(1500);
		const low = await t.group('Everyone', { tier: 5 });
		await low.fill(all);
		const top = await t.group('Top', { tier: 1 });
		await top.fill(many(100, 5000));
		const r = await t.sync();
		const [first, , last] = await spread();
		expect(first).toBe(100);
		expect(last).toBeGreaterThan(300);
		expect(r).toMatchObject({ ok: true, added: 100 + last, failed: 1500 - last });
		expect(await size()).toBeLessThanOrEqual(ROOM);
		expect(await size()).toBeGreaterThan(ROOM - LINE);
		const placed = await t.queue();
		const out = all.find((id) => !placed.has(id))!;
		const full = [
			'failed',
			"Could not add: The server's config file has no room for more queue priorities."
		];
		expect(await low.standing(out)).toEqual(full);

		// the file is written whole each time: a slot still goes in, and a group that changes its tier
		// takes no more room than it has
		await env.db
			.insert(listEntries)
			.values({ id: newId(), listId: t.orgList.id, steamId: A, addedByName: 'owner' });
		expect(await t.sync()).toMatchObject({ ok: true, added: 1, removed: 0, failed: 0 });
		expect(await t.slots()).toContain(A);
		await low.change({ tier: 4 });
		expect(await t.sync()).toMatchObject({ ok: true, added: last, removed: 0 });
		expect(await spread()).toEqual([100, last, 0]);

		// nobody is taken out for a better tier; who leaves makes room, and it goes to that one first
		await top.add(B);
		expect(await t.sync()).toMatchObject({ added: 0 });
		expect(await top.standing(B)).toEqual(full);
		await env.db
			.update(listEntries)
			.set({ removedAt: new Date() })
			.where(
				and(
					eq(listEntries.listId, low.id),
					inArray(listEntries.steamId, all.filter((id) => placed.has(id)).slice(0, 3))
				)
			);
		await env.db
			.update(serverListState)
			.set({ attemptedAt: null })
			.where(eq(serverListState.serverId, t.id));
		expect(await t.sync()).toMatchObject({ removed: 3 });
		expect(await t.tierOf(B)).toBe(1);
		expect(await size()).toBeLessThanOrEqual(ROOM);
	});

	test('a server that refuses a tier still takes its slots', async () => {
		const t = await setup();
		const g = await t.group('VIP', { tier: 1 });
		await g.add(A);
		await env.db
			.insert(listEntries)
			.values({ id: newId(), listId: t.orgList.id, steamId: B, addedByName: 'owner' });
		const send = t.client.configCall.bind(t.client);
		t.client.configCall = async (method, path, text, ...rest) =>
			text.includes(A)
				? {
						status: 422,
						body: { ok: false, error: { code: 'validation_failed', message: 'Password=hunter2' } },
						etag: ''
					}
				: send(method, path, text, ...rest);
		expect(await t.sync()).toMatchObject({ ok: true, added: 1, failed: 1 });
		expect(await t.slots()).toContain(B);
		expect(await g.standing(A)).toEqual([
			'failed',
			'Could not add: Refused by the server (422, validation_failed).'
		]);
	});

	test('a server that says yes and keeps its own list is a failure, told once', async () => {
		const t = await setup();
		const g = await t.group('VIP', { tier: 1 });
		await g.add(A);
		const send = t.client.configCall.bind(t.client);
		let writes = 0;
		t.client.configCall = async (method, path, text, ...rest) => {
			if (!text.includes('QueuePlayerPriorities')) return send(method, path, text, ...rest);
			writes++;
			return { status: 200, body: { ok: true, revision: 'r' }, etag: '' };
		};
		expect(await t.sync()).toMatchObject({ ok: true, added: 0, failed: 1 });
		const why = ['failed', 'Could not add: The server did not keep it.'];
		expect(await g.standing(A)).toEqual(why);
		// not written again at the next look, and the trail has it once
		expect(await t.sync()).toMatchObject({ ok: true, added: 0, failed: 0 });
		expect(writes).toBe(1);
		await env.db
			.update(serverListState)
			.set({ attemptedAt: new Date(Date.now() - 6 * 60_000) })
			.where(eq(serverListState.serverId, t.id));
		expect(await t.sync()).toMatchObject({ failed: 1 });
		expect([writes, await g.standing(A)]).toEqual([2, why]);
		const runs = await env.db
			.select({ id: auditLog.id })
			.from(auditLog)
			.where(and(eq(auditLog.serverId, t.id), eq(auditLog.action, 'lists.sync')));
		expect(runs).toHaveLength(1);

		// and one that will not let go of a tier says so of the removal
		t.client.configCall = send;
		await env.db
			.update(serverListState)
			.set({ attemptedAt: null })
			.where(eq(serverListState.serverId, t.id));
		expect(await t.sync()).toMatchObject({ added: 1, failed: 0 });
		t.client.configCall = async () => ({ status: 200, body: { ok: true }, etag: 'r' });
		await g.switch(false);
		expect(await t.sync()).toMatchObject({ removed: 0, failed: 1 });
		expect(await t.tierOf(A)).toBe(1);
	});

	test('the tier is checked, and only a group has one', async () => {
		const t = await setup();
		const make = (tier: unknown) =>
			api(t.w.users.owner, 'POST', 'orgs/[id]/slot-groups', {
				params: { id: t.w.org.id },
				body: { name: `T ${JSON.stringify(tier)}`.slice(0, 40), tier }
			});
		for (const bad of [0, 6, -1, 1.5, 'gold', true, [1], { tier: 1 }]) {
			const r = await make(bad);
			expect([bad, r.status]).toEqual([bad, 400]);
		}
		for (const [given, kept] of [
			[5, 5],
			['3', 3],
			[null, null]
		] as const)
			expect((((await make(given)).body as any).group as SlotGroupView).tier).toBe(kept);
		const bare = await api(t.w.users.owner, 'PATCH', 'orgs/[id]/slot-groups/[groupId]', {
			params: { id: t.w.org.id, groupId: (await t.group('Bare')).id },
			body: {}
		});
		expect(bare.status).toBe(400);
		const refused = await env.db
			.update(lists)
			.set({ tier: 1 })
			.where(eq(lists.id, t.orgList.id))
			.then(
				() => null,
				(err) => err
			);
		expect(refused).not.toBeNull();
	});

	test('a player in such a group may still have a slot of theirs adopted', async () => {
		const t = await setup();
		const g = await t.group('VIP', { tier: 1 });
		await t.look();
		const [held] = await t.slots();
		await g.add(held);
		const offered = await importCandidates(env, (await getOrg(env, t.w.org.id))!);
		expect(offered.map((c) => [c.kind, c.steamId])).toContainEqual(['reserve', held]);
	});

	test('an owner takes over players who were given a tier outside the panel', async () => {
		const t = await setup();
		await t.outside([A, 5], [B, 2], [C, 3]);
		await t.look();
		const vip = await t.group('VIP', { tier: 1 }, false);
		const gold = await t.group('Gold', { tier: 2 });
		// C is another group's already, and A this one's: left in the tier the server had them in
		await gold.add(C);
		await vip.add(A);
		const params = { id: t.w.org.id, groupId: vip.id };
		const offered = async (who = t.w.users.owner) => {
			const r = await api(who, 'GET', 'orgs/[id]/slot-groups/[groupId]/import', { params });
			return r.status === 200
				? (r.body as { candidates: TierCandidate[]; total: number })
				: r.status;
		};
		const take = (steamIds: unknown, who = t.w.users.owner) =>
			api(who, 'POST', 'orgs/[id]/slot-groups/[groupId]/import', { params, body: { steamIds } });
		const on = (tier: number) => [{ serverId: t.id, serverName: expect.any(String), tier }];
		expect(await offered()).toMatchObject({
			total: 2,
			candidates: [
				{ steamId: A, inGroup: true, servers: on(5) },
				{ steamId: B, inGroup: false, servers: on(2) }
			]
		});
		// reading who has what everywhere, and taking them over, is an owner's alone
		for (const [who, refusal] of [
			['admin', 403],
			['orgSlots', 403],
			['keyAll', 403],
			// not told that the organisation has lists at all
			['viewer', 404],
			['outsider', 404]
		] as const) {
			expect([who, await offered(t.w.users[who])]).toEqual([who, refusal]);
			expect([who, (await take([B], t.w.users[who])).status]).toEqual([who, refusal]);
		}

		// off, the group would take from them the tier they have
		const off = await take([A, B]);
		expect([off.status, off.message]).toEqual([
			409,
			'Switch VIP on first: while it is off, its players have no tier anywhere.'
		]);
		await vip.switch(true);
		for (const bad of [[], 'all', ['7656'], [null]])
			expect([bad, (await take(bad)).status]).toEqual([bad, 400]);
		const stranger = many(1)[0];
		const done = await take([A, B, C, stranger, B]);
		expect(done.body).toMatchObject({ ok: true, imported: 2, skipped: 2 });
		await t.sync();
		// the group's tier now, where it was something else; nobody else is touched
		expect([await t.tierOf(A), await t.tierOf(B), await t.tierOf(C)]).toEqual([1, 1, 3]);
		expect(await t.tierOf(stranger)).toBeNull();
		expect([await vip.standing(A), await vip.standing(B)]).toEqual([
			['applied', ''],
			['applied', '']
		]);
		expect(await offered()).toEqual({ ok: true, candidates: [], total: 0 } as never);
		// and they are the panel's: out of the group, out of the tier
		await vip.archive();
		await t.sync();
		expect([await t.tierOf(A), await t.tierOf(B), await t.tierOf(C)]).toEqual([null, null, 3]);
	});

	test('the server’s list: best first, a page at a time, found by SteamID or name', async () => {
		const t = await setup();
		await t.outside([C, 5]);
		await t.look();
		const gold = await t.group('Gold', { tier: 1 });
		const silver = await t.group('Silver', { tier: 3 });
		// wanted in a better tier, and left in the one given outside the panel
		await silver.add(C);
		const until = new Date(Date.now() + 86400_000).toISOString();
		await gold.add(B, { expiresAt: until, reason: 'a note for staff' });
		await silver.fill(many(150));
		await t.sync();
		await silver.add(A);
		await env.db.insert(playerSessions).values({
			serverId: t.id,
			steamId: A,
			name: 'Willowisp',
			joinedAt: new Date(),
			lastSeen: new Date()
		});
		const read = async (who: SessionUser | null, query = '') => {
			const r = await api(who, 'GET', 'servers/[id]/lists/queue', { params: { id: t.id }, query });
			return { status: r.status, view: r.body as ServerQueueView, text: JSON.stringify(r.body) };
		};
		const { view } = await read(t.w.users.owner);
		expect([view.counts, view.total, view.entries.length]).toEqual([[1, 0, 151, 0, 1], 153, 100]);
		expect(view.entries[0]).toEqual({
			steamId: B,
			name: null,
			tier: 1,
			state: 'applied',
			group: 'Gold',
			expiresAt: until
		});
		expect(view.entries[1]).toMatchObject({
			steamId: A,
			name: 'Willowisp',
			tier: 3,
			state: 'pending',
			group: 'Silver'
		});
		const rest = (await read(t.w.users.owner, 'offset=100&limit=500')).view;
		expect(rest.entries).toHaveLength(53);
		expect(rest.entries.at(-1)).toEqual({
			steamId: C,
			name: null,
			tier: 5,
			state: 'local',
			group: null,
			expiresAt: null
		});
		for (const q of ['willow', A.slice(-6)]) {
			const found = (await read(t.w.users.owner, `q=${q}`)).view;
			expect([q, found.total, found.entries.map((e) => e.steamId)]).toEqual([q, 1, [A]]);
			expect(found.counts).toEqual(view.counts);
		}
		expect((await read(t.w.users.owner, 'limit=9999')).view.entries).toHaveLength(153);

		// who has a tier is View; which group it is from is for those who manage slots
		const viewer = await read(t.w.users.viewer);
		expect(viewer.status).toBe(200);
		expect(viewer.view.entries[0]).toMatchObject({ steamId: B, tier: 1, group: null });
		for (const told of ['Gold', 'Silver', 'a note for staff'])
			expect(viewer.text).not.toContain(told);
		expect((await read(t.w.users.admin)).view.entries[0].group).toBe('Gold');
		expect((await read(t.w.users.outsider)).status).toBe(404);
		expect((await read(null)).status).toBe(401);
		expect(
			await env.db
				.select({ id: listEntries.id })
				.from(listEntries)
				.where(and(eq(listEntries.steamId, A), isNull(listEntries.removedAt)))
		).not.toEqual([]);
	});
});
