// Reserved-slot groups: an organisation's reserved-slot lists beside its default one, each on in a
// window set by hand or ahead of time, on every server or chosen ones. A group is a row of `lists`
// (an org list that is not the default), so its entries, their history and the sync work as for
// any list; this module owns what is a group's own: its name, its window, its servers and its
// archive, and what it gives its players: a reserved slot, or a tier of the join queue. Whether a
// group is on is isListOn / listOnAt and nothing else, judged by each server's sync every minute, so
// nothing is written when a window opens or closes.
//
// Every function here takes a group already found with groupOf, under the org the caller was
// checked against: a group of another org, the default list, a server's own list, a ban list or an
// archived group is never reached.
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Env } from './env';
import { ApiError, newId, str } from './http';
import { writeAudit } from './audit';
import type { OrgRow, SessionUser } from './access';
import type { Tx } from './db';
import {
	listEntries,
	lists,
	serverLists,
	serverListState,
	servers,
	triggers,
	type ListRow,
	type ServerRow
} from './db/schema';
import {
	insertEntry,
	lockOrg,
	namesFor,
	orgServerRefs,
	parseExpiry,
	rosterOf,
	type RosterPage,
	slotGroupsView,
	touch,
	type ServerRef
} from './lists';
import { isListOn } from './lists-plan';
import { chunks } from './lists-sync';
import { requireSteamId } from './steam';
import { gateway } from './gateway';
import { isTier, type Tier } from '$lib/queue-doc';
import type {
	ListEntryView,
	ListSyncSummary,
	RuleSlotGroup,
	SlotGroupView,
	TierCandidate
} from '$lib/types';

const NAME_MAX = 40;
/** A window may be set up to a year ahead, and must last past the next minute. */
const AHEAD_MAX_MS = 366 * 86400_000;
const AHEAD_MIN_MS = 60_000;
/** How many servers one request may name. */
const SERVERS_MAX = 1000;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function groupName(v: unknown): string {
	const name = str(v, NAME_MAX).trim();
	if (!name) throw new ApiError(400, 'Give the group a name.');
	return name;
}

/** `tier`: what the group gives. 1 to 5, a place in the join queue; null or left out, a reserved slot. */
function groupTier(v: unknown): Tier | null {
	if (v === undefined || v === null || v === '') return null;
	const tier = typeof v === 'string' ? Number(v) : v;
	if (!isTier(tier))
		throw new ApiError(
			400,
			'tier must be 1 to 5 (1 is let in first), or null for a reserved slot.'
		);
	return tier;
}

/** What a group gives, as the trail words it. */
const given = (tier: number | null): string =>
	tier === null ? 'Reserved slot' : `Queue priority tier ${tier}`;

/**
 * What makes a row of `lists` one of an org's groups while it stands: the org's, no server's own,
 * a reserved-slot list, not the default one, not taken away. Every lookup of a group goes by this.
 */
const groupsOf = (orgId: string) =>
	and(
		eq(lists.orgId, orgId),
		isNull(lists.serverId),
		eq(lists.kind, 'reserve'),
		eq(lists.isDefault, false),
		isNull(lists.archivedAt)
	);

/**
 * One of an org's groups, by id, while it stands. Anything else under that id (another org's group,
 * the default list, a server's own list, a ban list, an archived group) is no group: null.
 */
export async function groupIn(env: Env, orgId: string, groupId: unknown): Promise<ListRow | null> {
	const id = typeof groupId === 'string' ? str(groupId, 64) : '';
	const [row] = id
		? await env.db
				.select()
				.from(lists)
				.where(and(eq(lists.id, id), groupsOf(orgId)))
				.limit(1)
		: [];
	return row ?? null;
}

/** Of these ids, the ones that are groups of the org while they stand (as groupIn has it). */
export async function groupsStanding(
	env: Env,
	orgId: string,
	groupIds: string[]
): Promise<Set<string>> {
	const ids = [...new Set(groupIds.filter(Boolean))];
	if (!ids.length) return new Set();
	const rows = await env.db
		.select({ id: lists.id })
		.from(lists)
		.where(and(inArray(lists.id, ids), groupsOf(orgId)));
	return new Set(rows.map((r) => r.id));
}

/**
 * One of the org's groups, by id. Anything else under that id (another org's group, the default
 * list, a server's own list, a ban list, an archived group) is "Group not found.", before anything
 * is read from it or written to it.
 */
export async function groupOf(env: Env, org: OrgRow, groupId: unknown): Promise<ListRow> {
	const row = await groupIn(env, org.id, groupId);
	if (!row) throw new ApiError(404, 'Group not found.', 'not_found');
	return row;
}

/** A write to a group taken away since it was looked up changed nothing: the group is gone. */
async function stillThere(write: Promise<{ id: string }[]>): Promise<void> {
	if (!(await write).length) throw new ApiError(404, 'Group not found.', 'not_found');
}

/** The org's groups as their editors see them. */
export async function groupsView(env: Env, org: OrgRow): Promise<SlotGroupView[]> {
	return slotGroupsView(env, org.id, await orgServerRefs(env, org.id));
}

async function viewOf(env: Env, org: OrgRow, groupId: string): Promise<SlotGroupView> {
	return (await groupsView(env, org)).find((g) => g.id === groupId)!;
}

/** The servers a group reaches: every server of the org when it is for every server. */
async function groupServers(env: Env, group: ListRow): Promise<ServerRef[]> {
	const all = await orgServerRefs(env, group.orgId);
	if (group.everyServer) return all;
	const given = await env.db
		.select({ serverId: serverLists.serverId })
		.from(serverLists)
		.where(eq(serverLists.listId, group.id));
	const ids = new Set(given.map((g) => g.serverId));
	return all.filter((s) => ids.has(s.id));
}

type ServerChoice = { every: true } | { every: false; ids: string[] };

/** `servers`: "every", or a list of the org's server ids. Read under the org's lock. */
async function serverChoice(tx: Tx, orgId: string, v: unknown): Promise<ServerChoice> {
	if (v === 'every') return { every: true };
	if (!Array.isArray(v))
		throw new ApiError(400, 'servers must be "every" or a list of server ids.');
	const ids = [...new Set(v.slice(0, SERVERS_MAX).map((x) => str(x, 64)))].filter(Boolean);
	if (!ids.length) throw new ApiError(400, 'Choose at least one server, or every server.');
	const found = await tx
		.select({ id: servers.id })
		.from(servers)
		.where(and(eq(servers.orgId, orgId), inArray(servers.id, ids)));
	// no id is echoed: one that is not this org's is not to be told apart from one that is no one's
	if (found.length !== ids.length)
		throw new ApiError(400, 'One of those servers is not in this organisation.');
	return { every: false, ids };
}

/** Gives the group to the servers chosen (to every server of the org, for every server). */
async function setServers(tx: Tx, groupId: string, orgId: string, c: ServerChoice): Promise<void> {
	await tx.delete(serverLists).where(eq(serverLists.listId, groupId));
	const ids = c.every
		? (await tx.select({ id: servers.id }).from(servers).where(eq(servers.orgId, orgId))).map(
				(s) => s.id
			)
		: c.ids;
	if (ids.length)
		await tx
			.insert(serverLists)
			.values(ids.map((serverId) => ({ serverId, listId: groupId })))
			.onConflictDoNothing();
}

/** Refuses a name another of the org's lists has (in any case): the default list's too. */
async function assertNameFree(tx: Tx, orgId: string, name: string, exceptId?: string) {
	const [taken] = await tx
		.select({ id: lists.id })
		.from(lists)
		.where(
			and(
				eq(lists.orgId, orgId),
				isNull(lists.serverId),
				isNull(lists.archivedAt),
				sql`lower(${lists.name}) = lower(${name})`,
				exceptId ? sql`${lists.id} <> ${exceptId}` : undefined
			)
		)
		.limit(1);
	if (taken) throw new ApiError(409, `The name "${name}" is taken.`, 'duplicate');
}

/** A new group, off until it is switched on, on every server unless servers are chosen. */
export async function createGroup(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	body: Record<string, unknown>
): Promise<{ group: SlotGroupView }> {
	const name = groupName(body.name);
	const tier = groupTier(body.tier);
	const id = newId();
	const now = new Date();
	const choice = await env.db.transaction(async (tx) => {
		await lockOrg(tx, org.id);
		const choice = await serverChoice(tx, org.id, body.servers ?? 'every');
		await assertNameFree(tx, org.id, name);
		await tx.insert(lists).values({
			id,
			orgId: org.id,
			kind: 'reserve',
			name,
			isDefault: false,
			onUntil: now,
			everyServer: choice.every,
			tier,
			createdBy: actor.id,
			createdAt: now,
			updatedAt: now
		});
		await setServers(tx, id, org.id, choice);
		return choice;
	});
	await writeAudit(env, req, {
		actor,
		orgId: org.id,
		category: 'org',
		action: 'list.group.create',
		target: name,
		outcome: 'ok',
		message:
			`Reserved-slot group ${name} made in ${org.name}` +
			(tier === null ? '' : `, giving queue priority tier ${tier}`),
		detail: {
			orgId: org.id,
			groupId: id,
			group: name,
			tier,
			servers: choice.every ? 'every' : choice.ids
		}
	});
	return { group: await viewOf(env, org, id) };
}

/**
 * Renames a group, or changes its servers or what it gives; a change of either of those takes effect
 * on the servers at once.
 */
export async function updateGroup(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	group: ListRow,
	body: Record<string, unknown>
): Promise<{ group: SlotGroupView; sync: ListSyncSummary; rulesOn: string[] }> {
	const name = body.name !== undefined ? groupName(body.name) : null;
	const tier = body.tier !== undefined ? groupTier(body.tier) : group.tier;
	if (name === null && body.servers === undefined && body.tier === undefined)
		throw new ApiError(400, 'Nothing to change: send name, servers or tier.');
	const c = await env.db.transaction(async (tx) => {
		await lockOrg(tx, org.id);
		if (name !== null) await assertNameFree(tx, org.id, name, group.id);
		const choice = body.servers !== undefined ? await serverChoice(tx, org.id, body.servers) : null;
		await stillThere(
			tx
				.update(lists)
				.set({
					...(name !== null ? { name } : {}),
					...(choice ? { everyServer: choice.every } : {}),
					...(body.tier !== undefined ? { tier } : {}),
					updatedAt: new Date()
				})
				.where(and(eq(lists.id, group.id), isNull(lists.archivedAt)))
				.returning({ id: lists.id })
		);
		if (choice) await setServers(tx, group.id, org.id, choice);
		return choice;
	});
	await writeAudit(env, req, {
		actor,
		orgId: org.id,
		category: 'org',
		action: 'list.group.update',
		target: name ?? group.name,
		outcome: 'ok',
		message:
			`Reserved-slot group ${group.name}` +
			(name !== null && name !== group.name ? ` renamed ${name}` : '') +
			(c ? ` given to ${c.every ? 'every server' : `${c.ids.length} server(s)`}` : '') +
			(tier !== group.tier
				? ` now gives ${tier === null ? 'a reserved slot' : `queue priority tier ${tier}`}`
				: ''),
		detail: {
			orgId: org.id,
			groupId: group.id,
			group: name ?? group.name,
			...(c ? { servers: c.every ? 'every' : c.ids } : {}),
			...(tier !== group.tier ? { tier, was: group.tier } : {})
		}
	});
	// a group that is on reaches other servers now, or gives its players something else; a rename
	// changes nothing on a server
	const sync =
		(c || tier !== group.tier) && isListOn(group, new Date())
			? await gateway().syncOrg(env, org)
			: ({ servers: [] } as ListSyncSummary);
	// Given a tier in place of a slot, or the other way about: a rule that puts its players here may
	// still whisper them the other.
	const swapped = (tier === null) !== (group.tier === null);
	const rulesOn = swapped ? await serversGivingIn(env, org.id, group.id) : [];
	return { group: await viewOf(env, org, group.id), sync, rulesOn };
}

/**
 * Takes a group away: it is off for good and its name is free again, while its entries, its
 * servers and their history stay. Its slots come off the servers as for a switch off.
 */
export async function archiveGroup(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	group: ListRow
): Promise<{ sync: ListSyncSummary }> {
	const now = new Date();
	// A rule that gives its slots here would go on promising them: it is pointed elsewhere first.
	const fed = await serversGivingIn(env, org.id, group.id);
	if (fed.length)
		throw new ApiError(
			409,
			`A rule on ${fed.join(', ')} gives its reserved slots in ${group.name}. Change where that rule's slots go first.`,
			'in_use'
		);
	await stillThere(
		env.db
			.update(lists)
			.set({ archivedAt: now, updatedAt: now })
			.where(and(eq(lists.id, group.id), isNull(lists.archivedAt)))
			.returning({ id: lists.id })
	);
	await writeAudit(env, req, {
		actor,
		orgId: org.id,
		category: 'org',
		action: 'list.group.archive',
		target: group.name,
		outcome: 'ok',
		message: `Reserved-slot group ${group.name} removed from ${org.name}`,
		detail: { orgId: org.id, groupId: group.id, group: group.name }
	});
	const sync = isListOn(group, now)
		? await gateway().syncOrg(env, org)
		: ({ servers: [] } as ListSyncSummary);
	return { sync };
}

/** A time a window is set to, as the browser sent it (UTC). */
function instant(v: unknown, what: string, now: number): Date {
	const d = new Date(str(v, 40));
	if (Number.isNaN(d.getTime())) throw new ApiError(400, `${what} must be an ISO 8601 timestamp.`);
	if (d.getTime() > now + AHEAD_MAX_MS)
		throw new ApiError(400, `${what} must be within a year from now.`);
	return d;
}

const blank = (v: unknown) => v === undefined || v === null || v === '';

/**
 * Switches a group on or off, or sets the window it is on in:
 * `{ on: false }` ends it now; `{ on: true, until }` starts it now, until then or (null) until
 * switched off; `{ on: true, from, until }` sets a window ahead. Each starts a new window in place
 * of the one there was. The servers it reaches change at once when it goes on or off now; a window
 * ahead opens and closes by itself, at each server's next sync after the time.
 */
export async function switchGroup(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	group: ListRow,
	body: Record<string, unknown>
): Promise<{ group: SlotGroupView; sync: ListSyncSummary }> {
	if (typeof body.on !== 'boolean') throw new ApiError(400, 'on must be true or false.');
	const now = new Date();
	const t = now.getTime();
	let onFrom: Date | null = null;
	let onUntil: Date | null = now;
	if (body.on) {
		onUntil = blank(body.until) ? null : instant(body.until, 'until', t);
		onFrom = blank(body.from) ? null : instant(body.from, 'from', t);
		if (onUntil && onUntil.getTime() < t + AHEAD_MIN_MS)
			throw new ApiError(400, 'The end must be at least a minute from now.');
		if (onFrom && !onUntil) throw new ApiError(400, 'A window that opens later needs an end too.');
		if (onFrom && onUntil && onFrom.getTime() >= onUntil.getTime())
			throw new ApiError(400, 'The start must be before the end.');
		// a start already past is a window open now
		if (onFrom && onFrom.getTime() <= t) onFrom = null;
	}
	await stillThere(
		env.db
			.update(lists)
			.set({ onFrom, onUntil, updatedAt: now })
			.where(and(eq(lists.id, group.id), isNull(lists.archivedAt)))
			.returning({ id: lists.id })
	);
	const message = !body.on
		? `${group.name} switched off`
		: onFrom
			? `${group.name} on from ${onFrom.toISOString()} until ${onUntil!.toISOString()}`
			: onUntil
				? `${group.name} on until ${onUntil.toISOString()}`
				: `${group.name} switched on`;
	await writeAudit(env, req, {
		actor,
		orgId: org.id,
		category: 'org',
		action: 'list.group.switch',
		target: group.name,
		outcome: 'ok',
		message,
		detail: {
			orgId: org.id,
			groupId: group.id,
			group: group.name,
			on: body.on,
			from: iso(onFrom),
			until: iso(onUntil)
		}
	});
	const was = isListOn(group, now);
	const is = isListOn({ archivedAt: null, onFrom, onUntil }, now);
	const sync =
		was !== is ? await gateway().syncOrg(env, org) : ({ servers: [] } as ListSyncSummary);
	return { group: await viewOf(env, org, group.id), sync };
}

// ---- a group's players ---------------------------------------------------------------------------

/** A group's entries, with where each stands on the servers the group reaches. */
export async function groupEntriesView(
	env: Env,
	org: OrgRow,
	group: ListRow,
	opts: RosterPage = {}
): Promise<ListEntryView[]> {
	return rosterOf(env, org, group, await groupServers(env, group), opts);
}

/** While a group is on, a change to its players reaches its servers at once; while off, never. */
const syncIfOn = async (env: Env, org: OrgRow, group: ListRow): Promise<ListSyncSummary> =>
	isListOn(group, new Date()) ? gateway().syncOrg(env, org) : { servers: [] };

export async function addGroupEntry(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	group: ListRow,
	body: Record<string, unknown>
): Promise<{ entry: ListEntryView; sync: ListSyncSummary }> {
	const steamId = requireSteamId(body.steamId);
	const reason = str(body.reason, 200);
	const expiresAt = parseExpiry(body.expiresAt);
	const { id, added } = await insertEntry(env, group, {
		steamId,
		reason,
		expiresAt,
		addedBy: actor.id,
		addedByName: actor.username
	});
	if (!added) throw new ApiError(409, `${steamId} is already in ${group.name}.`, 'duplicate');
	await writeAudit(env, req, {
		actor,
		orgId: org.id,
		category: 'org',
		action: 'list.add',
		target: steamId,
		outcome: 'ok',
		message:
			`${given(group.tier)} in ${group.name} across ${org.name}` +
			(reason ? `: ${reason}` : '') +
			(expiresAt ? ` (until ${expiresAt.toISOString()})` : ''),
		detail: {
			orgId: org.id,
			org: org.name,
			kind: group.tier === null ? 'reserve' : 'queue',
			listId: group.id,
			groupId: group.id,
			group: group.name,
			reason,
			expiresAt: iso(expiresAt)
		}
	});
	const sync = await syncIfOn(env, org, group);
	const entry = (await groupEntriesView(env, org, group, { steamId })).find((e) => e.id === id)!;
	return { entry, sync };
}

export async function removeGroupEntry(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	group: ListRow,
	steamIdIn: unknown
): Promise<{ sync: ListSyncSummary }> {
	const steamId = requireSteamId(steamIdIn);
	const [row] = await env.db
		.update(listEntries)
		.set({
			removedAt: new Date(),
			removedBy: actor.id,
			removedByName: actor.username,
			removal: 'manual'
		})
		.where(
			and(
				eq(listEntries.listId, group.id),
				eq(listEntries.steamId, steamId),
				isNull(listEntries.removedAt)
			)
		)
		.returning({ id: listEntries.id });
	if (!row) throw new ApiError(404, `${steamId} is not in ${group.name}.`, 'not_found');
	await touch(env.db, group.id);
	await writeAudit(env, req, {
		actor,
		orgId: org.id,
		category: 'org',
		action: 'list.remove',
		target: steamId,
		outcome: 'ok',
		message: `${given(group.tier)} in ${group.name} withdrawn across ${org.name}`,
		detail: {
			orgId: org.id,
			org: org.name,
			kind: group.tier === null ? 'reserve' : 'queue',
			listId: group.id,
			groupId: group.id,
			group: group.name,
			entryId: row.id
		}
	});
	return { sync: await syncIfOn(env, org, group) };
}

/** Changes the note or the expiry of a group's entry; nothing is sent to a server. */
export async function updateGroupEntry(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	group: ListRow,
	steamIdIn: unknown,
	body: Record<string, unknown>
): Promise<{ entry: { steamId: string; reason: string; expiresAt: string | null } }> {
	const steamId = requireSteamId(steamIdIn);
	const set: { reason?: string; expiresAt?: Date | null } = {};
	if ('reason' in body) set.reason = str(body.reason, 200);
	if ('expiresAt' in body) set.expiresAt = parseExpiry(body.expiresAt);
	if (!('reason' in set) && !('expiresAt' in set))
		throw new ApiError(400, 'Nothing to change: send reason, expiresAt or both.');
	const [row] = await env.db
		.update(listEntries)
		.set(set)
		.where(
			and(
				eq(listEntries.listId, group.id),
				eq(listEntries.steamId, steamId),
				isNull(listEntries.removedAt)
			)
		)
		.returning({
			id: listEntries.id,
			reason: listEntries.reason,
			expiresAt: listEntries.expiresAt
		});
	if (!row) throw new ApiError(404, `${steamId} is not in ${group.name}.`, 'not_found');
	await touch(env.db, group.id);
	await writeAudit(env, req, {
		actor,
		orgId: org.id,
		category: 'org',
		action: 'list.update',
		target: steamId,
		outcome: 'ok',
		message:
			`${given(group.tier)} in ${group.name} changed across ${org.name}` +
			('expiresAt' in set
				? set.expiresAt
					? ` (until ${set.expiresAt.toISOString()})`
					: ' (permanent)'
				: ''),
		detail: {
			kind: group.tier === null ? 'reserve' : 'queue',
			listId: group.id,
			groupId: group.id,
			group: group.name,
			entryId: row.id,
			...('reason' in set ? { reason: set.reason } : {}),
			...('expiresAt' in set ? { expiresAt: iso(set.expiresAt ?? null) } : {})
		}
	});
	return { entry: { steamId, reason: row.reason, expiresAt: iso(row.expiresAt) } };
}

// ---- tiers given outside the panel ----------------------------------------------------------------
// A player another tool (or the file) put in a tier of a server's join queue keeps it: the sync leaves
// alone what it did not put there. An owner may take them over into a group, and from then on the
// group says their tier on every server it reaches.

/** The most players taken over in one go, and offered at once. */
const IMPORT_MAX = 500;

/**
 * The players a group may take over: in a tier on one of its servers that the panel did not give,
 * and in no other group that gives one. The first IMPORT_MAX of them (of `among` alone, when
 * given), and how many there are.
 */
export async function tierCandidates(
	env: Env,
	org: OrgRow,
	group: ListRow,
	among: string[] | null = null
): Promise<{ candidates: TierCandidate[]; total: number }> {
	const srv = group.tier === null ? [] : await groupServers(env, group);
	if (!srv.length || among?.length === 0) return { candidates: [], total: 0 };
	const rows = await env.db.execute<{
		steamId: string;
		serverId: string;
		tier: number;
		inGroup: boolean;
		total: number;
	}>(sql`
		WITH outside AS (
			SELECT q.steam_id, q.server_id, q.tier FROM server_queue_tiers q
			 WHERE q.server_id IN ${srv.map((s) => s.id)}
			   ${among ? sql`AND q.steam_id IN ${among}` : sql``}
			   AND NOT EXISTS (SELECT 1 FROM server_list_state s
			                    WHERE s.server_id = q.server_id AND s.kind = 'queue'
			                      AND s.steam_id = q.steam_id)
			   AND NOT EXISTS (SELECT 1 FROM list_entries e JOIN lists l ON l.id = e.list_id
			                    WHERE e.steam_id = q.steam_id AND e.removed_at IS NULL
			                      AND l.org_id = ${org.id} AND l.server_id IS NULL
			                      AND l.archived_at IS NULL AND l.tier IS NOT NULL
			                      AND l.id <> ${group.id})
		), first AS (SELECT DISTINCT steam_id FROM outside ORDER BY steam_id LIMIT ${IMPORT_MAX})
		SELECT o.steam_id AS "steamId", o.server_id AS "serverId", o.tier,
		       EXISTS (SELECT 1 FROM list_entries e WHERE e.list_id = ${group.id}
		                  AND e.steam_id = o.steam_id AND e.removed_at IS NULL) AS "inGroup",
		       (SELECT COUNT(DISTINCT steam_id)::int FROM outside) AS total
		  FROM outside o JOIN first USING (steam_id) ORDER BY o.steam_id`);
	const nameOf = new Map(srv.map((s) => [s.id, s.name]));
	const out = new Map<string, TierCandidate>();
	for (const r of rows) {
		if (!isTier(r.tier)) continue;
		const c: TierCandidate = out.get(r.steamId) ?? {
			steamId: r.steamId,
			name: null,
			inGroup: r.inGroup,
			servers: []
		};
		out.set(r.steamId, c);
		c.servers.push({
			serverId: r.serverId,
			serverName: nameOf.get(r.serverId) ?? '',
			tier: r.tier
		});
	}
	const names = await namesFor(
		env,
		(await orgServerRefs(env, org.id)).map((s) => s.id),
		[...out.keys()]
	);
	for (const c of out.values()) c.name = names.get(c.steamId) ?? null;
	return { candidates: [...out.values()], total: rows[0]?.total ?? 0 };
}

/**
 * Takes players over into the group: each goes on its list, unless they are on it, and the servers
 * that have them in a tier count them as the panel's, so the sync gives them the group's tier
 * there and takes it off when they leave the group. Refused while the group is off: the next sync
 * would take the tier they have now off every one of them.
 */
export async function importTiers(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	group: ListRow,
	steamIdsIn: unknown
): Promise<{ imported: number; skipped: number; sync: ListSyncSummary }> {
	const picks = [
		...new Set(
			(Array.isArray(steamIdsIn) ? steamIdsIn : []).slice(0, IMPORT_MAX).map(requireSteamId)
		)
	];
	if (!picks.length) throw new ApiError(400, 'Nothing to import.');
	if (group.tier === null)
		throw new ApiError(400, `${group.name} gives a reserved slot, not a tier of the join queue.`);
	const now = new Date();
	if (!isListOn(group, now))
		throw new ApiError(
			409,
			`Switch ${group.name} on first: while it is off, its players have no tier anywhere.`,
			'group_off'
		);
	const { candidates } = await tierCandidates(env, org, group, picks);
	await env.db.transaction(async (tx) => {
		if (!candidates.length) return;
		await tx
			.insert(listEntries)
			.values(
				candidates.map((c) => ({
					id: newId(),
					listId: group.id,
					steamId: c.steamId,
					addedBy: actor.id,
					addedByName: actor.username
				}))
			)
			// on the list already: the partial index of active entries (list_entries_active_uidx)
			.onConflictDoNothing();
		const held = candidates.flatMap((c) =>
			c.servers.map((s) => ({
				serverId: s.serverId,
				kind: 'queue' as const,
				steamId: c.steamId,
				sourceListId: group.id,
				state: 'applied' as const,
				attemptedAt: now,
				updatedAt: now
			}))
		);
		for (const some of chunks(held))
			await tx.insert(serverListState).values(some).onConflictDoNothing();
		await touch(tx, group.id);
	});
	const imported = candidates.length;
	if (imported)
		await writeAudit(env, req, {
			actor,
			orgId: org.id,
			category: 'org',
			action: 'list.import',
			target: `${imported} player${imported === 1 ? '' : 's'}`,
			outcome: 'ok',
			message: `${imported} player${imported === 1 ? '' : 's'} given a tier outside the panel taken into ${group.name}`,
			detail: {
				orgId: org.id,
				org: org.name,
				groupId: group.id,
				group: group.name,
				entries: candidates.map((c) => `queue:${c.steamId}`)
			}
		});
	const sync = imported ? await gateway().syncOrg(env, org) : { servers: [] };
	return { imported, skipped: picks.length - imported, sync };
}

// ---- a rule's group ------------------------------------------------------------------------------
// A Seeding reward or a Bounty rule may give its slot in a group instead of the org's list or the
// server's own (slot-scope.ts). The rule's settings hold the group's id and nothing else of it, and
// the id is never taken at its word: groupIn finds it under the rule's own organisation when the
// rule is saved (triggers.ts) and again each time a slot is written (outbox.ts).

/** Whether a group's slots count on a server at `now`: the group is on, and given to that server. */
export async function groupReaches(
	env: Env,
	group: ListRow,
	serverId: string,
	now = new Date()
): Promise<boolean> {
	if (!isListOn(group, now)) return false;
	const [given] = await env.db
		.select({ serverId: serverLists.serverId })
		.from(serverLists)
		.where(and(eq(serverLists.listId, group.id), eq(serverLists.serverId, serverId)))
		.limit(1);
	return !!given;
}

/** Of these players, the ones a group holds already (an entry not withdrawn and not expired). */
export async function groupHolders(
	env: Env,
	groupId: string,
	steamIds: string[]
): Promise<Set<string>> {
	if (!steamIds.length) return new Set();
	const rows = await env.db
		.select({ steamId: listEntries.steamId })
		.from(listEntries)
		.where(
			and(
				eq(listEntries.listId, groupId),
				inArray(listEntries.steamId, steamIds),
				isNull(listEntries.removedAt)
			)
		);
	return new Set(rows.map((r) => r.steamId));
}

/**
 * The org's groups as a rule's editor on one of its servers offers them, by name: for those who
 * edit the org's reserved slots, as the groups themselves are.
 */
export async function ruleSlotGroups(
	env: Env,
	server: Pick<ServerRow, 'id' | 'orgId'>,
	now = new Date()
): Promise<RuleSlotGroup[]> {
	const groups = await env.db
		.select()
		.from(lists)
		.where(groupsOf(server.orgId))
		.orderBy(sql`lower(${lists.name})`);
	if (!groups.length) return [];
	const given = await env.db
		.select({ listId: serverLists.listId })
		.from(serverLists)
		.where(
			and(
				eq(serverLists.serverId, server.id),
				inArray(
					serverLists.listId,
					groups.map((g) => g.id)
				)
			)
		);
	const here = new Set(given.map((g) => g.listId));
	return groups.map((g) => ({
		id: g.id,
		name: g.name,
		on: isListOn(g, now),
		here: here.has(g.id),
		tier: isTier(g.tier) ? g.tier : null
	}));
}

/**
 * The tier of the join queue a rule's reward is, when the group it goes in gives one; null for a
 * reserved slot, wherever that goes. For the words a rule says of it.
 */
export async function rewardTier(
	env: Env,
	orgId: string,
	to: { scope: string; groupId?: string }
): Promise<number | null> {
	return to.scope === 'group' ? ((await groupIn(env, orgId, to.groupId))?.tier ?? null) : null;
}

/** The org's servers with a rule that gives its slots in the group, by name. */
async function serversGivingIn(env: Env, orgId: string, groupId: string): Promise<string[]> {
	const rows = await env.db
		.selectDistinct({ name: servers.name })
		.from(triggers)
		.innerJoin(servers, eq(servers.id, triggers.serverId))
		.where(
			and(
				eq(servers.orgId, orgId),
				inArray(triggers.kind, ['seed_reward', 'bounty']),
				sql`${triggers.config}->>'scope' = 'group'`,
				sql`${triggers.config}->>'groupId' = ${groupId}`
			)
		)
		.orderBy(asc(servers.name));
	return rows.map((r) => r.name);
}
