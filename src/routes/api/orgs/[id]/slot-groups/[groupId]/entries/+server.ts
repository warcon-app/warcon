import { getEnv } from '$lib/server/env';
import { apiJson, param, readJson, route } from '$lib/server/http';
import { requireListsRole } from '$lib/server/access';
import { rosterPage, rosterSize } from '$lib/server/lists';
import { addGroupEntry, groupEntriesView, groupOf } from '$lib/server/slot-groups';

/** The group's players, the newest 2,000: `offset` for those after them, `steamId` for one. */
export const GET = route(async (event) => {
	const env = getEnv();
	const { org } = await requireListsRole(env, event.locals, param(event, 'id'), 'reserve');
	const group = await groupOf(env, org, param(event, 'groupId'));
	const page = rosterPage(event.url.searchParams);
	const [entries, total] = await Promise.all([
		groupEntriesView(env, org, group, page),
		rosterSize(env, group.id, page)
	]);
	return apiJson({ ok: true, entries, total });
});

export const POST = route(async (event) => {
	const env = getEnv();
	const { org, user } = await requireListsRole(env, event.locals, param(event, 'id'), 'reserve');
	const group = await groupOf(env, org, param(event, 'groupId'));
	const result = await addGroupEntry(
		env,
		event.request,
		user,
		org,
		group,
		await readJson(event.request)
	);
	return apiJson({ ok: true, ...result }, 201);
});
