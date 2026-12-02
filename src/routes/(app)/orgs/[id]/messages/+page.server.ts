import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getEnv } from '$lib/server/env';
import { requireOrgRole } from '$lib/server/access';
import { normalizeError } from '$lib/server/http';
import { savedMessagesView } from '$lib/server/saved-messages';
import { chatNamesView } from '$lib/server/chat-names';

/** The organisation's saved messages and names in chat, to edit. Owners (and the site owner) only. */
export const load: PageServerLoad = async ({ locals, params }) => {
	const env = getEnv();
	try {
		const { org } = await requireOrgRole(env, locals, params.id, 'owner');
		const [saved, names] = await Promise.all([
			savedMessagesView(env, org.id),
			chatNamesView(env, org.id)
		]);
		return { ...saved, ...names };
	} catch (err) {
		const known = normalizeError(err);
		if (!known) throw err;
		error(known.status, known.message);
	}
};
