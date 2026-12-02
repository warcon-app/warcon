// An organisation's names in chat: who may change them (an owner of the org, never a key), who may
// read them in the panel (its owners, on the Messages tab; and, in what a Map vote's preview would
// say, whoever may set up a Map vote, which no key can), what a save may hold, and that a rule says
// its own organisation's names and never another's. The rules that say them live are tested
// with them (src/test/map-vote.test.ts, src/test/chat-commands.test.ts).
import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import type { Env } from '$lib/server/env';
import type { SessionUser } from '$lib/server/access';
import { chatNamesFor, chatNamesView } from '$lib/server/chat-names';
import { auditLog, orgChatNames, orgMembers, organizations, user } from '$lib/server/db/schema';
import { MAX_CHAT_NAMES, NO_CHAT_NAMES, type ChatNames } from '$lib/chat-names';
import type { DryRunResult } from '$lib/types';
import { load as messagesTab } from '../routes/(app)/orgs/[id]/messages/+page.server';
import { hasTestDb, testEnv } from './db';
import { callApi, callLoad, stubGateway } from './call';
import { PRINCIPALS, seedWorld, suspend, type PrincipalName, type World } from './world';

const ROUTES = join(import.meta.dir, '..', 'routes', 'api');
const SENT = {
	weather: { DayLateRain: 'Lluvia', DayClear: 'Despejado' },
	modes: { KOTH: 'Rey de la Colina' },
	modifiers: { KOTH_InfantryOnly: 'Solo infantería' }
};
const KEPT: ChatNames = {
	weather: { daylaterain: 'Lluvia', dayclear: 'Despejado' },
	modes: { koth: 'Rey de la Colina' },
	modifiers: { infantryonly: 'Solo infantería' }
};

describe.skipIf(!hasTestDb)("an organisation's names in chat", () => {
	let env: Env;
	let w: World;
	const as = (who: PrincipalName | SessionUser) => (typeof who === 'string' ? w.users[who] : who);

	const patch = async (who: PrincipalName | SessionUser, chatNames: unknown, orgId = w.org.id) => {
		const mod = await import(join(ROUTES, 'orgs/[id]', '+server.ts'));
		return callApi(mod.PATCH, as(who), {
			method: 'PATCH',
			params: { id: orgId },
			body: { chatNames }
		});
	};
	const stored = async (orgId = w.org.id) =>
		(await env.db.select().from(orgChatNames).where(eq(orgChatNames.orgId, orgId)))[0] ?? null;
	const tab = (who: PrincipalName | SessionUser, orgId = w.org.id) =>
		callLoad(messagesTab, as(who), { params: { id: orgId } });
	/** what the Map vote's preview says its options are */
	const preview = async (who: PrincipalName | SessionUser, serverId = w.server.id) => {
		const mod = await import(join(ROUTES, 'servers/[id]/triggers/dry-run', '+server.ts'));
		return callApi(mod.POST, as(who), {
			method: 'POST',
			params: { id: serverId },
			body: { kind: 'map_vote', config: { resultMessage: '{winner}: {weather}' } }
		});
	};
	const previewText = (answer: { body: unknown }) =>
		(answer.body as { result: DryRunResult }).result.items.map((i) => i.text);

	beforeAll(async () => {
		env = await testEnv();
		w = await seedWorld(env);
		stubGateway();
	});

	test("an org that never named any has the game's", async () => {
		expect(await chatNamesFor(env, w.org.id)).toEqual(NO_CHAT_NAMES);
		expect(await chatNamesView(env, w.org.id)).toEqual({
			chatNames: NO_CHAT_NAMES,
			chatNamesAt: null,
			chatNamesBy: null
		});
		const answer = await tab('owner');
		expect(answer.status).toBe(200);
		expect(answer.body).toMatchObject({ chatNames: NO_CHAT_NAMES, chatNamesAt: null });
	});

	test('only an owner of the org changes them, and never through a key', async () => {
		const want: Partial<Record<PrincipalName, number>> = {
			anon: 401,
			keyView: 403,
			keyAll: 403,
			keyElsewhere: 403,
			keyBans: 403
		};
		for (const who of PRINCIPALS.filter((p) => p !== 'owner' && p !== 'site')) {
			const answer = await patch(who, SENT);
			const status = want[who];
			expect({ who, refused: answer.status >= 400, status: status ?? answer.status }).toEqual({
				who,
				refused: true,
				status: status ?? answer.status
			});
			expect(await stored()).toBeNull();
		}
		// an owner of one org cannot reach another's
		expect((await patch('owner', SENT, w.otherOrg.id)).status).toBe(404);
		expect(await stored(w.otherOrg.id)).toBeNull();

		const answer = await patch('owner', SENT);
		expect([answer.status, answer.message]).toEqual([200, '']);
		expect((answer.body as { chatNames: ChatNames }).chatNames).toEqual(KEPT);
		expect(await stored()).toMatchObject({ names: KEPT, updatedBy: w.users.owner!.id });
		expect(await chatNamesFor(env, w.org.id)).toEqual(KEPT);
	});

	test('the site owner changes them too', async () => {
		expect((await patch('site', { weather: { DayClear: 'Sol' } })).status).toBe(200);
		expect((await stored())?.updatedBy).toBe(w.users.site!.id);
		expect((await patch('owner', SENT)).status).toBe(200);
	});

	test('the change is in the audit trail with the names it saved', async () => {
		const [row] = await env.db
			.select()
			.from(auditLog)
			.where(and(eq(auditLog.orgId, w.org.id), eq(auditLog.action, 'org.chat_names')))
			.orderBy(desc(auditLog.id))
			.limit(1);
		expect(row).toMatchObject({
			actorId: w.users.owner!.id,
			category: 'org',
			outcome: 'ok',
			message: 'Names in chat changed'
		});
		expect((row.detail as { chatNames: ChatNames }).chatNames).toEqual(KEPT);
	});

	test('the Messages tab gives them to its owners and the site owner, nobody else', async () => {
		for (const who of ['owner', 'site'] as PrincipalName[]) {
			const answer = await tab(who);
			expect({ who, status: answer.status }).toEqual({ who, status: 200 });
			expect(answer.body).toMatchObject({
				chatNames: KEPT,
				chatNamesBy: w.users.owner!.username
			});
		}
		for (const who of PRINCIPALS.filter((p) => p !== 'owner' && p !== 'site')) {
			const answer = await tab(who);
			expect({ who, refused: answer.status >= 400 }).toEqual({ who, refused: true });
			expect(JSON.stringify(answer.body ?? null)).not.toContain('Lluvia');
		}
		// an owner of another org reads only their own
		const theirs = await tab('outsider', w.otherOrg.id);
		expect(theirs.status).toBe(200);
		expect((theirs.body as { chatNames: ChatNames }).chatNames).toEqual(NO_CHAT_NAMES);
	});

	test('names that would not save are refused and change nothing', async () => {
		for (const bad of [
			'Lluvia',
			null,
			['Lluvia'],
			{ lightings: { DayLateRain: 'Lluvia' } },
			{ weather: ['Lluvia'] },
			{ weather: { 'Day Late Rain': 'Lluvia' } },
			{ weather: { __proto__x: 'x', '../x': 'Lluvia' } },
			{
				weather: Object.fromEntries(
					Array.from({ length: MAX_CHAT_NAMES + 1 }, (_, i) => [`L${i}`, 'x'])
				)
			}
		]) {
			const answer = await patch('owner', bad);
			expect({ bad, status: answer.status }).toEqual({ bad, status: 400 });
			expect((await stored())?.names).toEqual(KEPT);
		}
	});

	test('a name is one line, cut to its cap; half an emoji is saved as the replacement character', async () => {
		const answer = await patch('owner', {
			weather: { DayLateRain: 'Llu\nvia\uD800 ' + 'x'.repeat(40), DayClear: '   ' }
		});
		expect(answer.status).toBe(200);
		const names = (await stored())?.names as ChatNames;
		expect(names.weather).toEqual({ daylaterain: ('Llu via� ' + 'x'.repeat(40)).slice(0, 32) });
		expect((await patch('owner', SENT)).status).toBe(200);
	});

	test("the Map vote's preview says this org's names, and another org's server its own", async () => {
		const ours = await preview('owner');
		expect(ours.status).toBe(200);
		// a Map vote's preview needs what saving one does (Read chat among it): no key, no viewer
		for (const who of [
			'anon',
			'viewer',
			'admin',
			'keyAll',
			'keyView',
			'outsider'
		] as PrincipalName[]) {
			const answer = await preview(who);
			expect({ who, refused: answer.status >= 400 }).toEqual({ who, refused: true });
			expect(JSON.stringify(answer.body ?? null)).not.toContain('Despejado');
		}
		expect(previewText(ours)).toContain('once the winner is next: Bakurani: Despejado');
		expect(previewText(ours).join(' ')).toContain(
			'!1 Bakurani (Despejado) · !2 Ozeti (Lluvia) · !3 Zestafona (Despejado)'
		);
		// another org with names of its own; one with none says the game's
		const theirs = await preview('outsider', w.otherOrgServer.id);
		expect(theirs.status).toBe(200);
		expect(previewText(theirs).join(' ')).toContain('!2 Ozeti (Day Late Rain)');
		expect(previewText(theirs).join(' ')).not.toContain('Lluvia');
		expect(
			(await patch('outsider', { weather: { DayLateRain: 'Pluie' } }, w.otherOrg.id)).status
		).toBe(200);
		expect(previewText(await preview('outsider', w.otherOrgServer.id)).join(' ')).toContain(
			'!2 Ozeti (Pluie)'
		);
		expect(previewText(await preview('owner')).join(' ')).not.toContain('Pluie');
	});

	test("an emptied list is the game's names again, and keeps who emptied it", async () => {
		expect((await patch('owner', {})).status).toBe(200);
		expect(await stored()).toMatchObject({
			names: { weather: {}, modes: {}, modifiers: {} },
			updatedBy: w.users.owner!.id
		});
		expect(await chatNamesFor(env, w.org.id)).toEqual({ weather: {}, modes: {}, modifiers: {} });
		expect((await patch('owner', SENT)).status).toBe(200);
	});

	test('a deleted account leaves the names, without its name', async () => {
		const id = `u_names_owner_${w.org.id}`;
		await env.db.insert(user).values({
			id,
			name: id,
			email: `${id}@test.invalid`,
			username: id,
			displayUsername: id,
			role: 'member',
			authComplete: true
		});
		await env.db.insert(orgMembers).values({ orgId: w.org.id, userId: id, role: 'owner' });
		const second: SessionUser = {
			id,
			username: id,
			name: id,
			role: 'member',
			mustChangePassword: false,
			image: null,
			defaultOrgId: null,
			authComplete: true,
			authGraceStartedAt: null
		};
		expect((await patch(second, SENT)).status).toBe(200);
		expect((await chatNamesView(env, w.org.id)).chatNamesBy).toBe(id);
		await env.db.delete(user).where(eq(user.id, id));
		expect(await stored()).toMatchObject({ names: KEPT, updatedBy: null });
		const view = await chatNamesView(env, w.org.id);
		expect(view).toMatchObject({ chatNames: KEPT, chatNamesBy: null });
		expect(view.chatNamesAt).not.toBeNull();
	});

	test("a suspended org's owners cannot change them, nor read them on the tab", async () => {
		await suspend(env, w.org.id);
		try {
			expect((await patch('owner', {})).status).toBe(403);
			expect((await stored())?.names).toEqual(KEPT);
			expect((await tab('owner')).status).toBeGreaterThanOrEqual(400);
		} finally {
			await env.db
				.update(organizations)
				.set({ suspendedAt: null, suspendedReason: '' })
				.where(eq(organizations.id, w.org.id));
		}
	});
});
