// The org's names in chat ($lib/chat-names): saved whole by an owner, read by the rules that say a
// weather, mode or modifier in game (the worker, as a Map vote opens and for a Chat command's
// {next_weather} / {next_mode}; the web for the dry run) and by the owners' editor.
import { eq } from 'drizzle-orm';
import type { Env } from './env';
import { ApiError } from './http';
import { writeAudit } from './audit';
import type { OrgRow, SessionUser } from './access';
import { orgChatNames, user } from './db/schema';
import { cleanChatNames, NO_CHAT_NAMES, storedChatNames, type ChatNames } from '$lib/chat-names';

/** The org's names; the game's (none of its own) until its owners save some. */
export async function chatNamesFor(env: Env, orgId: string): Promise<ChatNames> {
	const [row] = await env.db
		.select({ names: orgChatNames.names })
		.from(orgChatNames)
		.where(eq(orgChatNames.orgId, orgId))
		.limit(1);
	return row ? storedChatNames(row.names) : NO_CHAT_NAMES;
}

export interface ChatNamesView {
	chatNames: ChatNames;
	/** when they were last saved, and by whom (null once that account is deleted) */
	chatNamesAt: string | null;
	chatNamesBy: string | null;
}

/** What the owners' editor shows: the names, and when and by whom they were last saved. */
export async function chatNamesView(env: Env, orgId: string): Promise<ChatNamesView> {
	const [row] = await env.db
		.select({
			names: orgChatNames.names,
			updatedAt: orgChatNames.updatedAt,
			username: user.username
		})
		.from(orgChatNames)
		.leftJoin(user, eq(user.id, orgChatNames.updatedBy))
		.where(eq(orgChatNames.orgId, orgId))
		.limit(1);
	return {
		chatNames: row ? storedChatNames(row.names) : NO_CHAT_NAMES,
		chatNamesAt: row ? row.updatedAt.toISOString() : null,
		chatNamesBy: row?.username ?? null
	};
}

/**
 * Owners: what the rules on every server of the org call each weather, mode and modifier in game.
 * Saved whole: a name left out is the game's again. A vote already open keeps the names it opened
 * with; a Chat command's reply takes them within a minute.
 */
export async function setChatNames(
	env: Env,
	req: Request,
	actor: SessionUser,
	org: OrgRow,
	value: unknown
): Promise<ChatNames> {
	let names: ChatNames;
	try {
		names = cleanChatNames(value);
	} catch (err) {
		throw new ApiError(400, (err as Error).message);
	}
	const at = new Date();
	await env.db
		.insert(orgChatNames)
		.values({ orgId: org.id, names, updatedAt: at, updatedBy: actor.id })
		.onConflictDoUpdate({
			target: orgChatNames.orgId,
			set: { names, updatedAt: at, updatedBy: actor.id }
		});
	await writeAudit(env, req, {
		actor,
		orgId: org.id,
		category: 'org',
		action: 'org.chat_names',
		outcome: 'ok',
		target: org.name,
		message: 'Names in chat changed',
		detail: { orgId: org.id, chatNames: names }
	});
	return names;
}
