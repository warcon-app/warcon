import { getEnv } from '$lib/server/env';
import { apiJson, param, route } from '$lib/server/http';
import { requireServerCap } from '$lib/server/access';
import { serverQueueView } from '$lib/server/lists';

/**
 * Who has which tier of this server's join queue, the best first: `?q=` finds players by name or
 * SteamID, `offset` and `limit` page through them.
 */
export const GET = route(async (event) => {
	const env = getEnv();
	const { server, user, access } = await requireServerCap(
		env,
		event.locals,
		param(event, 'id'),
		'server.view'
	);
	const query = event.url.searchParams;
	const view = await serverQueueView(env, server, user, access, {
		q: query.get('q'),
		offset: query.get('offset'),
		limit: query.get('limit')
	});
	return apiJson({ ok: true, ...view });
});
