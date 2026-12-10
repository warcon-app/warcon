import { getEnv } from '$lib/server/env';
import { apiJson, param, readJson, route } from '$lib/server/http';
import { requireListsRole } from '$lib/server/access';
import {
	addEntry,
	entriesView,
	listOf,
	parseKind,
	rosterPage,
	rosterSize
} from '$lib/server/lists';

/** The list's entries, the newest 2,000: `offset` for those after them, `steamId` for one. */
export const GET = route(async (event) => {
	const env = getEnv();
	const kind = parseKind(param(event, 'kind'));
	const { org } = await requireListsRole(env, event.locals, param(event, 'id'), kind);
	const page = rosterPage(event.url.searchParams);
	const list = await listOf(env, org.id, kind);
	const [entries, total] = await Promise.all([
		entriesView(env, org, kind, page),
		rosterSize(env, list.id, page)
	]);
	return apiJson({ ok: true, entries, total });
});

export const POST = route(async (event) => {
	const env = getEnv();
	const kind = parseKind(param(event, 'kind'));
	const { org, user } = await requireListsRole(env, event.locals, param(event, 'id'), kind);
	const result = await addEntry(env, event.request, user, org, kind, await readJson(event.request));
	return apiJson({ ok: true, ...result }, 201);
});
