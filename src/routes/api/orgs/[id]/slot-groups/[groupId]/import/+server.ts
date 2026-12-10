import { getEnv } from '$lib/server/env';
import { apiJson, param, readJson, route } from '$lib/server/http';
import { requireListsRole } from '$lib/server/access';
import { groupOf, importTiers, tierCandidates } from '$lib/server/slot-groups';

/**
 * Players given a tier of the join queue outside the panel on the group's servers, whom it may take
 * over. Owners only, like taking them over and like the lists' import: it reads every server of
 * the group's, and who edits the reserved slots may hold a role on one server only.
 */
export const GET = route(async (event) => {
	const env = getEnv();
	const { org } = await requireListsRole(env, event.locals, param(event, 'id'), 'owner');
	const group = await groupOf(env, org, param(event, 'groupId'));
	return apiJson({ ok: true, ...(await tierCandidates(env, org, group)) });
});

/** Takes some of them over: `{ steamIds: [...] }`, at most 500 at a time. */
export const POST = route(async (event) => {
	const env = getEnv();
	const { org, user } = await requireListsRole(env, event.locals, param(event, 'id'), 'owner');
	const group = await groupOf(env, org, param(event, 'groupId'));
	const body = await readJson(event.request);
	return apiJson({
		ok: true,
		...(await importTiers(env, event.request, user, org, group, body.steamIds))
	});
});
