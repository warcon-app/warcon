// The list sync: pushes each org's ban and reserved-slot lists, each server's own reserved slots
// and the queue tiers its groups give to its game servers. The worker runs it on a schedule inside its observations (planning
// against the snapshot it keeps in server_bans and server_reserved, and re-reading the server
// before it changes anything); the API runs it right after an admin edits a list, so the toast
// can say where the change landed.
//
// Rules of the road: the panel adds what the lists want and removes only what it added itself
// (server_list_state). Every game call is idempotent in the panel's reading of it ("already
// banned" is a success, "not banned" on delete is a success), so two replicas working the same
// server at once do no harm; the in-process lock below only keeps the poller and an API call in
// one process from interleaving.
import { and, eq, gt, inArray, isNotNull, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import type { Env } from './env';
import { banUid, renderBanMessage } from '$lib/ban-message';
import { ApiError, forLog } from './http';
import { writeAudit } from './audit';
import { ACTIONS, configResult, liveReservedIds, readConfig } from './actions';
import { takesEdits, writeConfig } from './config-edits';
import { withServer, type Priority } from './dispatcher';
import { classifyGameError, GameError, WardogsClient } from './rcon';
import { S_SESSION } from '$lib/config-fields';
import { isTier, MAX_QUEUE, queueFromText, queueIntoText, type Tier } from '$lib/queue-doc';
import { RESERVED_KEY, reservedFromText, reservedIntoText } from '$lib/reserved-doc';
import {
	listEntries,
	lists,
	organizations,
	orgMembers,
	serverBans,
	serverListState,
	serverListSync,
	serverLists,
	serverQueueTiers,
	serverReserved,
	servers,
	user,
	type OrgRow,
	type ServerRow
} from './db/schema';
import {
	activeEntries,
	desiredOf,
	isAlreadyApplied,
	isGone,
	isUnreachable,
	planHasWork,
	planSync,
	PRIORITY,
	type Kind,
	type PlanAdd,
	type PlanInput,
	type PlanKind,
	type PanelBan,
	type SyncPlan
} from './lists-plan';
import type { DbOrTx } from './db';
import { storableText } from './db/storable';
import type { Ban, Features, ListSyncServer, ListSyncSummary } from '$lib/types';

/** A failed add or remove is not retried for this long. */
const RETRY_AFTER_MS = 5 * 60_000;
/** How long an API-triggered fan-out waits for each server before reporting it as still syncing. */
const FANOUT_WAIT_MS = 15_000;

export interface Observed {
	bans: Ban[];
	/** the running server's reserved list: whom it holds a slot for now */
	reserved: string[];
	/**
	 * The list in the config document, which the server takes up when it next starts (the running
	 * list, on a build that has no document or edits both at once). The sync plans against this.
	 */
	configured: string[];
	/**
	 * Who has which tier of the join queue; empty on a build that has none, and null when the
	 * document that says could not be read, which is not the same as nobody.
	 */
	queue: Map<string, Tier> | null;
}

export interface SyncResult extends ListSyncServer {
	/** why nothing ran, when nothing ran */
	skipped?: 'busy' | 'suspended';
	/** the server's lists after the run; the poller keeps its in-memory copy from this */
	observed?: { bans: string[]; reserved: string[]; configured: string[] };
	/** the bans the lists put on this server; the worker removes these players on sight */
	bans?: PanelBan[];
}

// ---- per-server lock ---------------------------------------------------------------------------

const locks = new Map<string, Promise<void>>();

/** Runs fn while holding this process's lock on the server; undefined if it was busy for longer than waitMs. */
export async function withServerLock<T>(
	serverId: string,
	waitMs: number,
	fn: () => Promise<T>
): Promise<T | undefined> {
	const deadline = Date.now() + waitMs;
	for (;;) {
		const held = locks.get(serverId);
		if (!held) break;
		const left = deadline - Date.now();
		if (left <= 0) return undefined;
		const outcome = await Promise.race([
			held.then(() => 'free' as const),
			new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), left))
		]);
		if (outcome === 'timeout') return undefined;
	}
	let release!: () => void;
	locks.set(serverId, new Promise<void>((r) => (release = r)));
	try {
		return await fn();
	} finally {
		locks.delete(serverId);
		release();
	}
}

// ---- desired and observed ----------------------------------------------------------------------

/**
 * isListOn (lists-plan.ts) as a condition on `lists`, with `now` the caller's clock (the worker's,
 * as for an entry's expiry: the database is on another box).
 */
export const listOnAt = (now: Date) =>
	and(
		isNull(lists.archivedAt),
		or(isNull(lists.onFrom), lte(lists.onFrom, now)),
		or(isNull(lists.onUntil), gt(lists.onUntil, now))
	);

/**
 * What the lists this server subscribes to want on it right now: the default lists, its own, and
 * the groups given to it that are on at `now`. A group's window needs nothing written when it
 * opens or closes: the per-minute sync reads it here.
 */
export async function desiredFor(
	env: Env,
	server: Pick<ServerRow, 'id' | 'orgId'>,
	org: Pick<OrgRow, 'membersReserved' | 'banMessage'>,
	now = new Date()
): Promise<PlanInput['desired']> {
	const rows = await env.db
		.select({
			e: listEntries,
			kind: lists.kind,
			listServerId: lists.serverId,
			isDefault: lists.isDefault,
			listName: lists.name,
			tier: lists.tier
		})
		.from(serverLists)
		.innerJoin(lists, eq(lists.id, serverLists.listId))
		.innerJoin(listEntries, eq(listEntries.listId, lists.id))
		.where(and(eq(serverLists.serverId, server.id), isNull(listEntries.removedAt), listOnAt(now)));
	const active = activeEntries(
		rows.map((r) => ({
			...r.e,
			kind: r.kind,
			serverId: r.listServerId,
			isDefault: r.isDefault,
			listName: r.listName,
			tier: isTier(r.tier) ? r.tier : null
		})),
		now
	);
	const { bans, reserved, queue } = desiredOf(active);
	if (org.membersReserved) {
		// Members who set a SteamID get a slot from the org's default reserve list, unless the org
		// has banned them.
		const [reserveList] = await env.db
			.select({ id: lists.id })
			.from(serverLists)
			.innerJoin(lists, eq(lists.id, serverLists.listId))
			.where(
				and(
					eq(serverLists.serverId, server.id),
					eq(lists.kind, 'reserve'),
					eq(lists.isDefault, true)
				)
			)
			.limit(1);
		if (reserveList) {
			const banned = new Set(bans.map((b) => b.steamId));
			const have = new Set(reserved.map((r) => r.steamId));
			for (const m of await memberSlots(env, server.orgId))
				if (!banned.has(m.steamId) && !have.has(m.steamId))
					reserved.push({
						steamId: m.steamId,
						listId: reserveList.id,
						member: true,
						priority: PRIORITY.member
					});
		}
	}
	return { bans, reserved, queue };
}

/** Members of the org who linked a SteamID on their account and are not disabled. */
export async function memberSlots(
	env: Env,
	orgId: string
): Promise<{ steamId: string; userId: string; username: string; since: Date }[]> {
	const rows = await env.db
		.select({
			steamId: user.steamId,
			userId: user.id,
			username: user.username,
			since: orgMembers.createdAt
		})
		.from(orgMembers)
		.innerJoin(user, eq(user.id, orgMembers.userId))
		.where(
			and(
				eq(orgMembers.orgId, orgId),
				isNotNull(user.steamId),
				or(isNull(user.banned), eq(user.banned, false))
			)
		)
		.orderBy(orgMembers.createdAt);
	return rows.map((r) => ({
		steamId: r.steamId!,
		userId: r.userId,
		username: r.username || '',
		since: r.since
	}));
}

/**
 * Lifts bans and reserved slots whose expiry has passed: the row is marked removed (so history
 * keeps it) and the next reconcile takes it off every server the panel applied it to. The poller runs this every
 * tick and fanOut before pushing, so an install without a poller still catches up on edit.
 */
export async function expireEntries(env: Env): Promise<{ lifted: number; orgIds: string[] }> {
	const now = new Date();
	const rows = await env.db
		.update(listEntries)
		.set({ removedAt: now, removedByName: 'expiry', removal: 'expired' })
		.where(
			and(
				isNull(listEntries.removedAt),
				isNotNull(listEntries.expiresAt),
				lte(listEntries.expiresAt, now)
			)
		)
		.returning({ listId: listEntries.listId, steamId: listEntries.steamId });
	if (!rows.length) return { lifted: 0, orgIds: [] };
	const listIds = [...new Set(rows.map((r) => r.listId))];
	const owners = await env.db
		.select({
			listId: lists.id,
			kind: lists.kind,
			tier: lists.tier,
			orgId: lists.orgId,
			orgName: organizations.name
		})
		.from(lists)
		.innerJoin(organizations, eq(organizations.id, lists.orgId))
		.where(inArray(lists.id, listIds));
	await env.db.update(lists).set({ updatedAt: now }).where(inArray(lists.id, listIds));
	for (const o of owners) {
		const ids = rows.filter((r) => r.listId === o.listId).map((r) => r.steamId);
		const [one, many] =
			o.kind === 'ban'
				? ['ban', 'bans']
				: o.tier === null
					? ['reserved slot', 'reserved slots']
					: ['queue priority', 'queue priorities'];
		await writeAudit(env, null, {
			actorName: 'list sync',
			orgId: o.orgId,
			category: 'system',
			action: 'list.expire',
			target: ids.join(', '),
			outcome: 'ok',
			message: `${ids.length} ${ids.length === 1 ? one : many} expired in ${o.orgName}`,
			detail: { orgId: o.orgId, org: o.orgName, steamIds: ids }
		}).catch((err) => console.error('[warcon] list.expire audit', forLog(err)));
	}
	return { lifted: rows.length, orgIds: [...new Set(owners.map((o) => o.orgId))] };
}

async function snapshotObserved(env: Env, serverId: string): Promise<Observed> {
	const [bans, reserved, queue] = await Promise.all([
		env.db.select().from(serverBans).where(eq(serverBans.serverId, serverId)),
		env.db
			.select({
				steamId: serverReserved.steamId,
				configured: serverReserved.configured,
				live: serverReserved.live
			})
			.from(serverReserved)
			.where(eq(serverReserved.serverId, serverId)),
		tiersOn(env.db, serverId)
	]);
	return {
		bans: bans.map((b) => ({
			steamId: b.steamId,
			reason: b.reason,
			bannedBy: b.bannedBy,
			bannedAtUtc: b.bannedAtUtc
		})),
		reserved: reserved.filter((r) => r.live).map((r) => r.steamId),
		configured: reserved.filter((r) => r.configured).map((r) => r.steamId),
		queue
	};
}

/** Who has which tier of a server's join queue, as the worker last saw it. */
async function tiersOn(db: DbOrTx, serverId: string): Promise<Map<string, Tier>> {
	const rows = await db
		.select({ steamId: serverQueueTiers.steamId, tier: serverQueueTiers.tier })
		.from(serverQueueTiers)
		.where(eq(serverQueueTiers.serverId, serverId));
	return new Map(rows.flatMap((r) => (isTier(r.tier) ? [[r.steamId, r.tier] as const] : [])));
}

const isSteamId = (id: string) => /^\d{17}$/.test(id);

/**
 * Reads the server's ban list and reserved slots, one request at a time (one in flight per
 * server). On a build that takes reserved slots through its config document, the document is read
 * too: the running list only catches up with it at the next restart, so a slot withdrawn and given
 * back before then would read as already there. The document is also where a build keeps the tiers
 * of its join queue. Only the ids and the tiers leave it; its text (which carries the RCON password)
 * is never kept.
 */
export async function liveObserved(
	client: WardogsClient,
	features: Features | null = null
): Promise<Observed> {
	const bans = (await ACTIONS.bans.run(client, {})) as { bans: Ban[] };
	const reserved = (
		(await ACTIONS.reserved.run(client, {})) as { reserved: string[] }
	).reserved.filter(isSteamId);
	let configured = reserved;
	let queue: Observed['queue'] = null;
	if (!features?.reservedSlots || features.queueTiers) {
		try {
			const { text } = await readConfig(client);
			if (!features?.reservedSlots) configured = reservedFromText(text).filter(isSteamId);
			queue = queueFromText(text);
		} catch (err) {
			// a build too old to serve the document keeps its list in the running server alone
			if (!(err instanceof GameError && err.code === 'no_route')) throw err;
		}
	}
	return { bans: bans.bans.filter((b) => isSteamId(b.steamId)), reserved, configured, queue };
}

/** How many rows go in one statement: some lists have thousands, and a statement takes 65,535 values. */
const CHUNK = 1000;
export const chunks = <T>(rows: T[]): T[][] =>
	Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, i) =>
		rows.slice(i * CHUNK, (i + 1) * CHUNK)
	);

/**
 * Rewrites the poller's copies of a server's ban list and reserved slots, and of its queue tiers the
 * rows that changed.
 */
export async function writeSnapshot(
	env: Env,
	serverId: string,
	observed: Observed,
	ts = new Date()
): Promise<void> {
	await env.db.transaction(async (tx) => {
		// one row per player: a ban list naming one twice would fail the upsert, and with it every sync
		const bans = [...new Map(observed.bans.map((b) => [b.steamId, b])).values()];
		const banIds = bans.map((b) => b.steamId);
		await tx
			.delete(serverBans)
			.where(
				banIds.length
					? and(eq(serverBans.serverId, serverId), notInArray(serverBans.steamId, banIds))
					: eq(serverBans.serverId, serverId)
			);
		if (banIds.length)
			await tx
				.insert(serverBans)
				.values(
					// the game's text can hold what Postgres refuses: a NUL in a reason someone sent it
					bans.map((b) => ({
						serverId,
						steamId: b.steamId,
						reason: storableText(b.reason || ''),
						bannedBy: storableText(b.bannedBy || ''),
						bannedAtUtc: storableText(b.bannedAtUtc || ''),
						seenAt: ts
					}))
				)
				.onConflictDoUpdate({
					target: [serverBans.serverId, serverBans.steamId],
					set: {
						reason: sql`excluded.reason`,
						bannedBy: sql`excluded.banned_by`,
						bannedAtUtc: sql`excluded.banned_at_utc`,
						seenAt: ts
					}
				});
		const live = new Set(observed.reserved);
		const configured = new Set(observed.configured);
		const ids = [...new Set([...live, ...configured])];
		await tx
			.delete(serverReserved)
			.where(
				ids.length
					? and(eq(serverReserved.serverId, serverId), notInArray(serverReserved.steamId, ids))
					: eq(serverReserved.serverId, serverId)
			);
		if (ids.length)
			await tx
				.insert(serverReserved)
				.values(
					ids.map((steamId) => ({
						serverId,
						steamId,
						configured: configured.has(steamId),
						live: live.has(steamId),
						seenAt: ts
					}))
				)
				.onConflictDoUpdate({
					target: [serverReserved.serverId, serverReserved.steamId],
					set: { configured: sql`excluded.configured`, live: sql`excluded.live`, seenAt: ts }
				});
		const queue = observed.queue;
		if (!queue) return;
		const had = await tiersOn(tx, serverId);
		for (const gone of chunks([...had.keys()].filter((id) => !queue.has(id))))
			await tx
				.delete(serverQueueTiers)
				.where(
					and(eq(serverQueueTiers.serverId, serverId), inArray(serverQueueTiers.steamId, gone))
				);
		for (const changed of chunks([...queue].filter(([id, tier]) => had.get(id) !== tier)))
			await tx
				.insert(serverQueueTiers)
				.values(changed.map(([steamId, tier]) => ({ serverId, steamId, tier })))
				.onConflictDoUpdate({
					target: [serverQueueTiers.serverId, serverQueueTiers.steamId],
					set: { tier: sql`excluded.tier` }
				});
	});
}

/**
 * A ban or reserved slot someone just added or removed by hand through the rcon actions: the
 * copies in server_bans and server_reserved are brought in line at once, rather than at the
 * worker's next re-read (five minutes by default), so no page keeps showing a slot the server no
 * longer has, or misses one it just got. The worker's own re-read still follows and is the
 * authority; this only closes the gap. A slot written to the config document of a build that reads
 * it at start (`pendingRestart`) is in the document now and in the running list at the restart,
 * or the other way about for one taken out.
 */
export async function noteLocalEdit(
	env: Env,
	serverId: string,
	kind: Kind,
	op: 'add' | 'remove',
	steamId: string,
	opts: { reason?: string; pendingRestart?: boolean; ts?: Date } = {}
): Promise<void> {
	const { pendingRestart = false, ts = new Date() } = opts;
	const reason = storableText(opts.reason ?? '');
	if (kind === 'ban') {
		if (op === 'remove') {
			await env.db
				.delete(serverBans)
				.where(and(eq(serverBans.serverId, serverId), eq(serverBans.steamId, steamId)));
			return;
		}
		await env.db
			.insert(serverBans)
			.values({ serverId, steamId, reason, seenAt: ts })
			.onConflictDoUpdate({
				target: [serverBans.serverId, serverBans.steamId],
				set: { reason, seenAt: ts }
			});
		return;
	}
	const configured = op === 'add';
	const live = op === 'add' ? !pendingRestart : pendingRestart;
	if (!configured && !live) {
		await env.db
			.delete(serverReserved)
			.where(and(eq(serverReserved.serverId, serverId), eq(serverReserved.steamId, steamId)));
		return;
	}
	await env.db
		.insert(serverReserved)
		.values({ serverId, steamId, configured, live, seenAt: ts })
		.onConflictDoUpdate({
			target: [serverReserved.serverId, serverReserved.steamId],
			set: { configured, live, seenAt: ts }
		});
}

// ---- the run -----------------------------------------------------------------------------------

export interface ReconcileOptions {
	/** the worker's cached feature flags, so the run need not ask the build again; null = unknown */
	features?: Features | null;
	reason: 'poll' | 'api';
	/** how long to wait for this process's lock on the server; 0 = skip if busy */
	waitMs: number;
	client?: WardogsClient;
	/** the server's lists as just read by the caller (the poller's periodic refresh) */
	observed?: Observed;
	/**
	 * How to get at the server: a dispatcher priority to queue for its lane, or 'held' when the
	 * caller already holds the lane (the worker, inside an observation).
	 */
	lane: Priority | 'held';
}

/**
 * What the sync stores, records and answers for a failure: a fixed phrase chosen by its status and
 * code. The game's own words, and the panel's (a refused address names the host and what it
 * resolved to), go to the log only.
 */
export function syncPhrase(err: unknown): string {
	if (!(err instanceof ApiError)) {
		console.warn('[warcon] list sync:', forLog(err));
		return 'The sync failed.';
	}
	const code = err.code ?? '';
	if (code === 'unreachable') return 'Could not reach the server.';
	if (code === 'rate_limited') return 'The server asked the panel to slow down.';
	if (code === 'blocked_host' || code === 'unresolvable')
		return "The panel no longer accepts the server's address.";
	if (code === 'no_route' || err.status === 405) return 'This server build does not serve it.';
	if (code === 'config_readonly') return "The server's config document is read-only.";
	if (code === 'revision_conflict')
		return 'The config document kept changing during the write; it is tried again.';
	if (code === 'bad_response') return 'The server did not answer as expected.';
	if (code === 'document_too_large') return DOCUMENT_FULL;
	if (code === 'not_listed') return 'The server did not find every entry to take off.';
	if (err.status === 401 || err.status === 403) return 'The server refused the RCON password.';
	if (err.status >= 500) return 'The server failed to answer.';
	return `Refused by the server (${err.status}${/^[a-z_]{1,40}$/.test(code) ? `, ${code}` : ''}).`;
}

const failure = (err: unknown) => {
	const g = err instanceof GameError ? err : null;
	return {
		status: g?.status ?? 500,
		code: g?.code,
		// read by the checks for "already there" and "already gone" only, never stored
		message: g?.message ?? '',
		phrase: syncPhrase(err)
	};
};

/** Brings one server in line with its lists. Never throws for game-side trouble; records it instead. */
export async function reconcileServer(
	env: Env,
	server: ServerRow,
	org: OrgRow,
	opts: ReconcileOptions
): Promise<SyncResult> {
	const base: SyncResult = {
		serverId: server.id,
		serverName: server.name,
		ok: false,
		added: 0,
		removed: 0,
		failed: 0,
		pending: false,
		error: '',
		note: ''
	};
	if (org.suspendedAt) return { ...base, skipped: 'suspended', error: 'Organisation suspended.' };
	const locked = () =>
		withServerLock(server.id, opts.waitMs, () => run(env, server, org, opts, base));
	const ran =
		opts.lane === 'held' ? await locked() : await withServer(server.id, opts.lane, locked);
	return ran ?? { ...base, pending: true, skipped: 'busy', error: 'Sync already running.' };
}

async function run(
	env: Env,
	server: ServerRow,
	org: OrgRow,
	opts: ReconcileOptions,
	base: SyncResult
): Promise<SyncResult> {
	const now = new Date();
	// What the panel placed is read before what its lists want: an import writes both at once, and one
	// that lands in between must read as someone else's still, never as placed and no longer wanted.
	const state = await env.db
		.select()
		.from(serverListState)
		.where(eq(serverListState.serverId, server.id));
	const desired = await desiredFor(env, server, org, now);
	const panelBans = desired.bans.map(({ steamId, listId }) => ({ steamId, listId }));
	const [syncRow] = await env.db
		.select()
		.from(serverListSync)
		.where(eq(serverListSync.serverId, server.id))
		.limit(1);

	// Tiers of the join queue are a setting of builds from 0.3.3. On one that takes none those wanted
	// wait, and the server's line on the lists' page says so; a build not asked yet is asked below.
	// What the panel put there while the build took them is still its own to take off: a long list
	// left in the file would keep everything else from being written to it.
	let tiers = opts.features?.queueTiers ?? true;
	const waiting = () => (!tiers && desired.queue.length ? NO_QUEUE_TIERS : '');
	const planWith = ({ configured, queue }: Observed) => {
		const plan = planSync({
			now,
			retryAfterMs: RETRY_AFTER_MS,
			// who has a tier there is not known: nothing is concluded from it
			desired: queue ? desired : { ...desired, queue: [] },
			observed: { reserved: configured, queue: queue ?? new Map() },
			state: queue ? state : state.filter((s) => s.kind !== 'queue')
		});
		return tiers ? plan : { ...plan, adds: plan.adds.filter((a) => a.kind !== 'queue') };
	};

	// Plan against what we last saw; before touching the server, look again.
	let observed = opts.observed ?? (await snapshotObserved(env, server.id));
	let fresh = !!opts.observed;
	let plan = planWith(observed);
	let client = opts.client;
	let reserve: ReserveMode = { writable: true, viaConfig: false };
	if (!planHasWork(plan) && plan.confirms.length === 0 && plan.deletes.length === 0) {
		await bookkeep(env, server.id, { syncedAt: now, lastError: waiting() });
		return {
			...base,
			ok: true,
			note: waiting(),
			observed: flat(observed),
			bans: panelBans
		};
	}
	try {
		client ??= await WardogsClient.forServer(env, server);
		if (!fresh) {
			observed = await liveObserved(client, opts.features ?? null);
			fresh = true;
			await writeSnapshot(env, server.id, observed, now);
		}
		plan = planWith(observed);
		// Live builds since CL-499480 have no reserved-slot routes and answer those calls 404, which
		// would otherwise read as "already gone"; there the slots go through the config document.
		// Ask the build once before touching reserved slots.
		if (planHasWork(plan)) {
			try {
				const features =
					opts.features ??
					((await ACTIONS.capabilities.run(client, {})) as { features: Features }).features;
				reserve = {
					writable: features.reservedSlots || features.configDocument,
					viaConfig: !features.reservedSlots
				};
				tiers = !!features.queueTiers;
			} catch (err) {
				// A build too old to report capabilities still has the routes. One that could not be
				// asked is not taken for one: 0.3.3 refuses a slot sent their way.
				if (!(err instanceof GameError && err.code === 'no_route')) throw err;
				tiers = false;
			}
			if (!tiers) plan = planWith(observed);
		}
	} catch (err) {
		const message = syncPhrase(err);
		await bookkeep(env, server.id, { syncedAt: syncRow?.syncedAt ?? null, lastError: message });
		return { ...base, error: message };
	}

	await claim(env, server.id, plan.adds, now);
	const outcome = await execute(client, plan, observed, reserve);
	await record(env, server.id, plan, outcome, now, {
		syncedAt: now,
		lastError: outcome.aborted ?? waiting()
	});

	const failedNow = [...outcome.failedAdds, ...outcome.failedRemoves];
	const previous = new Map(state.map((s) => [`${s.kind}:${s.steamId}`, s.error]));
	const newFailures = failedNow.filter((f) => previous.get(`${f.kind}:${f.steamId}`) !== f.error);
	if (outcome.added.length || outcome.removed.length || newFailures.length || outcome.aborted) {
		const parts: string[] = [];
		if (outcome.added.length) parts.push(`${outcome.added.length} added`);
		if (outcome.removed.length) parts.push(`${outcome.removed.length} removed`);
		if (failedNow.length) parts.push(`${failedNow.length} failed`);
		if (outcome.aborted) parts.push(`stopped: ${outcome.aborted}`);
		await writeAudit(env, null, {
			actorName: 'list sync',
			server: { id: server.id, name: server.name },
			orgId: server.orgId,
			category: 'system',
			action: 'lists.sync',
			target: org.name,
			outcome: failedNow.length || outcome.aborted ? 'error' : 'ok',
			status: failedNow.length || outcome.aborted ? 502 : 200,
			message: parts.join(', '),
			detail: {
				reason: opts.reason,
				added: outcome.added.slice(0, MAX_REFS).map(refOf),
				removed: outcome.removed.slice(0, MAX_REFS).map(refOf),
				failed: failedNow
					.slice(0, MAX_REFS)
					.map((f) => ({ kind: f.kind, steamId: f.steamId, error: f.error }))
			}
		}).catch((err) => console.error('[warcon] lists.sync audit', forLog(err)));
	}
	return {
		...base,
		ok: true,
		added: outcome.added.length,
		removed: outcome.removed.length,
		failed: failedNow.length,
		error: outcome.aborted ?? '',
		note: waiting(),
		observed: flat(outcome.observed),
		bans: panelBans
	};
}

/** The most players one run's row in the trail names; its message has the count of them all. */
const MAX_REFS = 1000;
const refOf = (r: { kind: PlanKind; steamId: string }) => `${r.kind}:${r.steamId}`;
const flat = (o: Observed) => ({
	bans: o.bans.map((b) => b.steamId),
	reserved: o.reserved,
	configured: o.configured
});

interface Failed {
	kind: PlanKind;
	steamId: string;
	listId?: string;
	error: string;
}

interface Outcome {
	added: SyncPlan['adds'];
	removed: SyncPlan['removes'];
	failedAdds: (Failed & { listId: string })[];
	failedRemoves: Failed[];
	/** the server stopped answering part-way; the rest was not attempted */
	aborted: string | null;
	observed: Observed;
}

const NO_QUEUE_TIERS =
	'This server takes no queue priority: that needs game 0.3.3 and a config file the panel can change.';
const QUEUE_FULL = `The server has ${MAX_QUEUE.toLocaleString('en')} queue priorities, the most the game takes.`;
const NOT_KEPT = 'The server did not keep it.';
const NO_RESERVED_ROUTES =
	'This server build has no reserved-slot routes and its config document is not writable, so the panel cannot place reserved slots on it.';

/** How reserved slots reach this server: live routes, the config document, or not at all. */
interface ReserveMode {
	writable: boolean;
	/** no live routes: tell the actions to go straight to the document */
	viaConfig: boolean;
}

const ofKind = (plan: SyncPlan, kind: PlanKind): SyncPlan => ({
	...plan,
	adds: plan.adds.filter((a) => a.kind === kind),
	removes: plan.removes.filter((r) => r.kind === kind)
});

/** Every change the plan holds, the way this build takes them. */
async function execute(
	client: WardogsClient,
	plan: SyncPlan,
	before: Observed,
	reserve: ReserveMode = { writable: true, viaConfig: false }
): Promise<Outcome> {
	const out: Outcome = {
		added: [],
		removed: [],
		failedAdds: [],
		failedRemoves: [],
		aborted: null,
		observed: {
			bans: before.bans,
			reserved: [...before.reserved],
			configured: [...before.configured],
			queue: before.queue && new Map(before.queue)
		}
	};
	const slots = ofKind(plan, 'reserve');
	if (planHasWork(slots) && !reserve.writable) {
		for (const r of slots.removes)
			out.failedRemoves.push({ ...r, error: `Could not remove: ${NO_RESERVED_ROUTES}` });
		for (const a of slots.adds)
			out.failedAdds.push({ ...a, error: `Could not add: ${NO_RESERVED_ROUTES}` });
	} else if (planHasWork(slots))
		await (reserve.viaConfig ? throughDocument : oneByOne)(client, slots, out);
	// In a write of their own: a server that refuses a tier still gets its slots.
	const tiers = ofKind(plan, 'queue');
	if (planHasWork(tiers) && !out.aborted) await setTiers(client, tiers, out);
	return out;
}

/**
 * On a build with the live routes: removes, then adds, one call at a time, each changing the
 * running list and the document together; stops at the first sign the server is gone.
 */
async function oneByOne(client: WardogsClient, plan: SyncPlan, out: Outcome): Promise<void> {
	const lists = () => [out.observed.reserved, out.observed.configured];
	const drop = (steamId: string) => {
		out.observed.reserved = out.observed.reserved.filter((id) => id !== steamId);
		out.observed.configured = out.observed.configured.filter((id) => id !== steamId);
	};
	const put = (steamId: string) => {
		for (const l of lists()) if (!l.includes(steamId)) l.push(steamId);
	};
	for (const r of plan.removes) {
		try {
			await ACTIONS.reservedRemove.run(client, { steamId: r.steamId, viaConfig: false });
			out.removed.push(r);
			drop(r.steamId);
		} catch (err) {
			const f = failure(err);
			if (isGone(f)) {
				out.removed.push(r);
				drop(r.steamId);
			} else if (isUnreachable(f)) {
				out.aborted = f.phrase;
				return;
			} else out.failedRemoves.push({ ...r, error: `Could not remove: ${f.phrase}` });
		}
	}
	for (const a of plan.adds) {
		try {
			await ACTIONS.reservedAdd.run(client, { steamId: a.steamId, viaConfig: false });
			out.added.push(a);
			put(a.steamId);
		} catch (err) {
			const f = failure(err);
			if (isAlreadyApplied(f)) {
				out.added.push(a);
				put(a.steamId);
			} else if (isUnreachable(f)) {
				out.aborted = f.phrase;
				return;
			} else out.failedAdds.push({ ...a, error: `Could not add: ${f.phrase}` });
		}
	}
}

/**
 * The listener refuses a request body over 64 KB (`limits.maxBodyBytes` on every build seen), and
 * the whole document goes in one; this much of it is left for the reserved list to grow into.
 */
const DOCUMENT_BUDGET_BYTES = 65_536 - 2048;
const DOCUMENT_FULL = "The server's config document is full.";

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

/**
 * The adds that fit, in the order given: the document with `kept` must stay within the budget.
 * Each add is one more `.DefaultReservedPlayerIds=<id>` line.
 */
export function fitting(text: string, kept: string[], adds: string[]): string[] {
	const eol = text.includes('\r\n') ? 2 : 1;
	let size = bytes(reservedIntoText(text, kept));
	const placed: string[] = [];
	for (const id of adds) {
		const cost = bytes(`.${RESERVED_KEY}=${id}`) + eol;
		if (size + cost > DOCUMENT_BUDGET_BYTES) break;
		size += cost;
		placed.push(id);
	}
	return placed;
}

/**
 * One change of the server's document, written against the revision read. On a conflict the document
 * is read again and the same change made to what it now holds, so the other writer's edit stays; a
 * second conflict is a failure. `change` gives the new text, or null when it changes nothing (and
 * then nothing is written). The text never leaves here but to `change`.
 */
async function rewrite(
	client: WardogsClient,
	change: (text: string) => string | null | Promise<string | null>
): Promise<boolean> {
	for (let attempt = 0; ; attempt++) {
		const doc = await readConfig(client);
		if (!doc.writable) throw new GameError(400, 'The document is read-only.', 'config_readonly');
		const text = await change(doc.text);
		if (text === null) return false;
		const { status, body, etag } = await writeConfig(client, doc, text);
		const r = configResult(status, body, etag);
		if (r.ok) return true;
		if (!r.conflict) throw classifyGameError('PUT', '/v1/config', status, '', body);
		if (attempt) throw new GameError(412, 'The document kept changing.', 'revision_conflict');
	}
}

/** A write that failed: the run stops where the server is gone, else every change of it failed. */
function refusedAll(plan: SyncPlan, out: Outcome, err: unknown): void {
	const f = failure(err);
	if (isUnreachable(f)) {
		out.aborted = f.phrase;
		return;
	}
	for (const r of plan.removes)
		out.failedRemoves.push({ ...r, error: `Could not remove: ${f.phrase}` });
	for (const a of plan.adds) out.failedAdds.push({ ...a, error: `Could not add: ${f.phrase}` });
}

/**
 * On a build that takes reserved slots through its config document: every slot that changes in one
 * write (see rewrite), then one look at the running list. An add already there and a removal
 * already gone change nothing. Removals always go in; so do adds where the build takes changes to
 * one setting, and elsewhere they go in by priority while the document stays within the budget,
 * and the rest wait as failed until there is room.
 */
async function throughDocument(client: WardogsClient, plan: SyncPlan, out: Outcome): Promise<void> {
	const adds = [...plan.adds].sort((a, b) => a.priority - b.priority);
	const removing = new Set(plan.removes.map((r) => r.steamId));
	let ids: string[] = [];
	try {
		const written = await rewrite(client, async (text) => {
			const before = reservedFromText(text);
			const kept = before.filter((id) => !removing.has(id));
			const held = new Set(kept);
			const fresh = adds.map((a) => a.steamId).filter((id) => !held.has(id));
			let placing = fitting(text, kept, fresh);
			// Only what changes is sent once the document is past that, where the build takes it.
			if (placing.length < fresh.length && (await takesEdits(client, S_SESSION, RESERVED_KEY)))
				placing = fresh;
			ids = [...kept, ...placing];
			const changed = ids.length !== before.length || ids.some((id, i) => id !== before[i]);
			return changed ? reservedIntoText(text, ids) : null;
		});
		const placed = new Set(ids);
		out.removed.push(...plan.removes);
		for (const a of adds)
			if (placed.has(a.steamId)) out.added.push(a);
			else out.failedAdds.push({ ...a, error: `Could not add: ${DOCUMENT_FULL}` });
		out.observed.configured = ids.filter(isSteamId);
		if (written) {
			const live = await liveReservedIds(client).catch(() => null);
			if (live) out.observed.reserved = live.filter(isSteamId);
		}
	} catch (err) {
		refusedAll(plan, out, err);
	}
}

/**
 * Every tier of the join queue that changes, in one write (see rewrite), then one look at what the
 * server kept: a setting it will not have from RCON it leaves as it was and answers the write as
 * done, and a tier it did not keep is a failure, not one to write again at every look. It takes
 * MAX_QUEUE players a server, those the panel did not put there among them: past that the better
 * tiers go in and the rest wait as failed until there is room.
 */
async function setTiers(client: WardogsClient, plan: SyncPlan, out: Outcome): Promise<void> {
	const adds = [...plan.adds].sort((a, b) => a.priority - b.priority);
	const removing = new Set(plan.removes.map((r) => r.steamId));
	let queue = new Map<string, Tier>();
	let set = new Map<string, Tier>();
	try {
		const written = await rewrite(client, (text) => {
			const before = queueFromText(text);
			queue = new Map([...before].filter(([id]) => !removing.has(id)));
			set = new Map();
			for (const { steamId, tier } of adds)
				if (tier && (queue.has(steamId) || queue.size < MAX_QUEUE)) {
					queue.set(steamId, tier);
					set.set(steamId, tier);
				}
			const changed =
				queue.size !== before.size || [...queue].some(([id, tier]) => before.get(id) !== tier);
			return changed ? queueIntoText(text, set, removing) : null;
		});
		if (written) {
			const { text } = await readConfig(client).catch(() => ({ text: null }));
			if (text !== null) queue = queueFromText(text);
		}
		for (const r of plan.removes)
			if (queue.has(r.steamId))
				out.failedRemoves.push({ ...r, error: `Could not remove: ${NOT_KEPT}` });
			else out.removed.push(r);
		for (const a of adds)
			if (!set.has(a.steamId)) out.failedAdds.push({ ...a, error: `Could not add: ${QUEUE_FULL}` });
			else if (queue.get(a.steamId) !== a.tier)
				out.failedAdds.push({ ...a, error: `Could not add: ${NOT_KEPT}` });
			else out.added.push(a);
		out.observed.queue = queue;
	} catch (err) {
		refusedAll(plan, out, err);
	}
}

interface Bookkeeping {
	syncedAt: Date | null;
	lastError: string;
}

async function bookkeep(env: Env, serverId: string, b: Bookkeeping): Promise<void> {
	await env.db
		.insert(serverListSync)
		.values({ serverId, ...b, updatedAt: new Date() })
		.onConflictDoUpdate({ target: serverListSync.serverId, set: { ...b, updatedAt: new Date() } });
}

/**
 * Ownership before the write: each add is recorded as the panel's before the server is touched, so
 * a crash between the write and the record cannot leave an id the panel placed looking like
 * someone else's (local, which the panel never removes). Until the server holds it, such a row
 * reads as pending and the next run adds it again; a removal's row goes only after the write.
 */
async function claim(env: Env, serverId: string, adds: PlanAdd[], now: Date): Promise<void> {
	if (!adds.length) return;
	await env.db.transaction((tx) =>
		upsertStates(
			tx,
			adds.map((a) => ({
				serverId,
				kind: a.kind,
				steamId: a.steamId,
				sourceListId: a.listId,
				state: 'applied',
				error: '',
				attemptedAt: now,
				updatedAt: now
			}))
		)
	);
}

/** One transaction: state rows for what happened, the snapshot as it now stands, the sync row. */
async function record(
	env: Env,
	serverId: string,
	plan: SyncPlan,
	o: Outcome,
	now: Date,
	b: Bookkeeping
): Promise<void> {
	const applied = (r: { kind: PlanKind; steamId: string; listId: string }): StateUpsert => ({
		serverId,
		kind: r.kind,
		steamId: r.steamId,
		sourceListId: r.listId,
		state: 'applied',
		error: '',
		attemptedAt: now,
		updatedAt: now
	});
	const failed = (r: {
		kind: PlanKind;
		steamId: string;
		listId?: string;
		error: string;
	}): StateUpsert => ({
		serverId,
		kind: r.kind,
		steamId: r.steamId,
		sourceListId: r.listId ?? null,
		state: 'failed',
		error: r.error.slice(0, 300),
		attemptedAt: now,
		updatedAt: now
	});
	const upserts: StateUpsert[] = [
		...o.added.map(applied),
		...plan.confirms.map(applied),
		...o.failedAdds.map(failed),
		...o.failedRemoves.map((f) => failed({ ...f }))
	];
	const drops = [...o.removed, ...plan.deletes];
	await env.db.transaction(async (tx) => {
		await upsertStates(tx, upserts);
		for (const kind of new Set(drops.map((d) => d.kind)))
			for (const ids of chunks(drops.filter((d) => d.kind === kind).map((d) => d.steamId)))
				await tx
					.delete(serverListState)
					.where(
						and(
							eq(serverListState.serverId, serverId),
							eq(serverListState.kind, kind),
							inArray(serverListState.steamId, ids)
						)
					);
		await tx
			.insert(serverListSync)
			.values({ serverId, ...b, updatedAt: now })
			.onConflictDoUpdate({ target: serverListSync.serverId, set: { ...b, updatedAt: now } });
	});
	await writeSnapshot(env, serverId, o.observed, now);
}

type StateUpsert = typeof serverListState.$inferInsert;

/** One server's state rows, one per player and kind (the last given). */
async function upsertStates(db: DbOrTx, rows: StateUpsert[]): Promise<void> {
	const one = new Map(rows.map((u) => [`${u.kind}:${u.steamId}`, u]));
	for (const some of chunks([...one.values()]))
		await db
			.insert(serverListState)
			.values(some)
			.onConflictDoUpdate({
				target: [serverListState.serverId, serverListState.kind, serverListState.steamId],
				set: {
					sourceListId: sql`excluded.source_list_id`,
					state: sql`excluded.state`,
					error: sql`excluded.error`,
					attemptedAt: sql`excluded.attempted_at`,
					updatedAt: sql`excluded.updated_at`
				}
			});
}

// ---- bans, enforced by the panel -----------------------------------------------------------------

/** How long a kick the game refused waits before it is tried again on the same player. */
const KICK_RETRY_MS = 30_000;

/**
 * A server's bans are the panel's alone: nothing is written to the game's ban list (some hosts
 * keep that list in a file an unban never leaves). The worker holds the bans its lists put on the
 * server (`bans`, from the last sync) and this removes any of those players found on it: one kick,
 * with the org's ban message as it reads now, on the connection the observation already holds.
 * Nothing at all happens on a server whose players are not banned.
 *
 * The worker's copy is as old as the last sync, so the entry is read again before the kick: one
 * taken off its list or run out since then removes nobody. That is one query, and only when such
 * a player is actually on the server.
 */
export async function kickBanned(
	env: Env,
	server: ServerRow,
	org: OrgRow,
	client: WardogsClient,
	present: string[],
	bans: Map<string, PanelBan>
): Promise<void> {
	for (const steamId of present) {
		const b = bans.get(steamId);
		if (!b) continue;
		const now = new Date();
		if (b.retryAt && b.retryAt > now.getTime()) continue;
		const entry = await liveEntry(env, server.id, b, now);
		if (!entry) {
			bans.delete(steamId);
			continue;
		}
		let error = '';
		try {
			await ACTIONS.kick.run(client, {
				steamId,
				reason: renderBanMessage(org.banMessage, { ...entry, entryId: entry.id })
			});
		} catch (err) {
			const f = failure(err);
			// gone between the look and the kick: that is what was wanted
			if (isGone(f)) continue;
			if (isUnreachable(f)) return;
			b.retryAt = now.getTime() + KICK_RETRY_MS;
			error = f.phrase;
		}
		await writeAudit(env, null, {
			actorName: 'ban list',
			server: { id: server.id, name: server.name },
			orgId: server.orgId,
			category: 'system',
			action: 'ban.enforce',
			target: steamId,
			outcome: error ? 'error' : 'ok',
			status: error ? 502 : 200,
			message: error ? `Could not remove a banned player: ${error}` : 'Banned player removed',
			detail: { banId: banUid(entry.id) }
		}).catch((err) => console.error('[warcon] ban.enforce audit', forLog(err)));
	}
}

/** The entry behind a ban, if it is still live on a list the server subscribes to. */
async function liveEntry(env: Env, serverId: string, b: PanelBan, now: Date) {
	const [row] = await env.db
		.select({ entry: listEntries })
		.from(serverLists)
		.innerJoin(listEntries, eq(listEntries.listId, serverLists.listId))
		.where(
			and(
				eq(serverLists.serverId, serverId),
				eq(serverLists.listId, b.listId),
				eq(listEntries.steamId, b.steamId),
				isNull(listEntries.removedAt),
				or(isNull(listEntries.expiresAt), gt(listEntries.expiresAt, now))
			)
		)
		.limit(1);
	return row?.entry ?? null;
}

// ---- fan-out from the API ----------------------------------------------------------------------

/**
 * Pushes an org's lists to every one of its servers now. Waits up to FANOUT_WAIT_MS per server so
 * the caller's toast can be specific; anything slower carries on in the background and is
 * reported as still syncing.
 */
export async function fanOut(env: Env, org: OrgRow): Promise<ListSyncSummary> {
	await expireEntries(env).catch((err) => console.error('[warcon] list expiry', forLog(err)));
	const rows = await env.db
		.select({ server: servers })
		.from(servers)
		.innerJoin(organizations, eq(organizations.id, servers.orgId))
		.where(eq(servers.orgId, org.id));
	const results = await Promise.all(
		rows.map(async ({ server }) => {
			const pending: SyncResult = {
				serverId: server.id,
				serverName: server.name,
				ok: false,
				added: 0,
				removed: 0,
				failed: 0,
				pending: true,
				error: '',
				note: ''
			};
			const work = reconcileServer(env, server, org, {
				reason: 'api',
				waitMs: FANOUT_WAIT_MS,
				lane: 0
			}).catch((err): SyncResult => ({
				...pending,
				pending: false,
				error: syncPhrase(err)
			}));
			const timer = new Promise<SyncResult>((r) => setTimeout(() => r(pending), FANOUT_WAIT_MS));
			return Promise.race([work, timer]);
		})
	);
	return { servers: results.map(summaryOf) };
}

/**
 * What an API answer says of a sync: where it landed, in counts. The rest of a SyncResult is the
 * worker's own (the server's lists, and the bans the worker enforces) and never leaves.
 */
export function summaryOf(r: SyncResult): ListSyncServer {
	const { serverId, serverName, ok, added, removed, failed, pending, error, note } = r;
	return { serverId, serverName, ok, added, removed, failed, pending, error, note };
}
