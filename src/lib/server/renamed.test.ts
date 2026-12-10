// The fields 0.3.3 sends under scrambled names, read by the actions that the whole panel goes by.
// The names are written out here as hosts passed them on (2026-12-10), not taken from the table.
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { ACTIONS } from './actions';
import { field, hasStrangeName, scrambled, shapeOf, tellUnread } from './renamed';
import type { WardogsClient } from './rcon';

const A = '76561198000000001';
let servers = 0;
/** A client to a server of its own that answers one route. */
const answering = (body: unknown) =>
	({ serverId: `renamed-${++servers}`, json: async () => body }) as unknown as WardogsClient;
const run = async (action: string, body: unknown) =>
	(await ACTIONS[action].run(answering(body), {})) as any;

const logged: string[] = [];
let spy: ReturnType<typeof spyOn>;
beforeAll(() => {
	spy = spyOn(console, 'warn').mockImplementation((...a: unknown[]) => {
		logged.push(a.join(' '));
	});
});
afterEach(() => {
	logged.length = 0;
});
afterAll(() => spy.mockRestore());

describe('what 0.3.3 renames in its answers', () => {
	const PLAYER = { name: 'Alpha', steamId: A, faction: 'Valkyra', kills: 3, deaths: 1, cash: 900 };

	test('a player’s ping, which the High ping kick rule goes by', async () => {
		const pings = async (...rows: object[]) =>
			(await run('players', { players: rows.map((r) => ({ ...PLAYER, ...r })) })).players.map(
				(p: { ping: unknown }) => p.ping
			);
		expect(await pings({ _aaaagfjdehlcehioijmaa: 48 }, { pingMs: 60 }, { ping: 52 })).toEqual([
			48, 60, 52
		]);
		// no ping, rather than a number made of something else
		expect(
			await pings(
				{},
				{ pingMs: null },
				{ _aaaagfjdehlcehioijmaa: '48' },
				{ pingMs: NaN },
				{ pingMs: A }
			)
		).toEqual([null, null, null, null, null]);
		expect(await pings({ _aaaagfjdehlcehioijmaa: 0 })).toEqual([0]);
		expect(logged).toEqual([]);
	});

	test('a faction’s colour, kept to a colour whatever is sent', async () => {
		const { scores } = await run('status', {
			factionScores: [
				{ name: 'Valkyra', _aaaaimeaaldkoenigmkfe: '#D86060', score: 34 },
				{ name: 'Lonestar', colorHex: '#5B95D8', score: 27 },
				{ name: 'Manticore', _aaaaimeaaldkoenigmkfe: 'red;background:url(//x)', score: 30 }
			]
		});
		expect(scores).toEqual([
			{ name: 'Valkyra', colorHex: '#D86060', score: 34 },
			{ name: 'Lonestar', colorHex: '#5B95D8', score: 27 },
			{ name: 'Manticore', colorHex: '', score: 30 }
		]);
		expect((await run('status', { factionScores: 'none' })).scores).toEqual([]);
		expect((await run('status', { factionScores: [null, 3] })).scores).toEqual([]);
	});

	test('a rotation entry the server would skip', async () => {
		const { entries } = await run('rotation', {
			entries: [
				{ map: 'Kavkazi', _aaaahjfodjbhgoacomgnn: true },
				{ map: 'Europe', _aaaahjfodjbhgoacomgnn: false },
				{ map: 'Russia', denied: true },
				{ map: 'Russia' }
			]
		});
		expect(entries.map((e: { denied: boolean }) => e.denied)).toEqual([true, false, true, false]);
	});

	test('when the game banned someone', async () => {
		const { bans } = await run('bans', {
			bans: [
				{ steamId: A, _aaaalaikgjpgbfppcpnmn: '2026-12-10 12:00:00Z', bannedBy: 'rcon' },
				{ steamId: A, bannedAtUtc: '2026-12-09 12:00:00Z' },
				{ steamId: A, _aaaalaikgjpgbfppcpnmn: '0001-01-01 00:00:00Z', bannedBy: 'config' },
				{ steamId: A }
			]
		});
		expect(bans.map((b: { bannedAtUtc: string }) => b.bannedAtUtc)).toEqual([
			'2026-12-10 12:00:00Z',
			'2026-12-09 12:00:00Z',
			'',
			''
		]);
	});

	test('a joined or left player’s, known though nothing reads them', () => {
		const joined = { _aaaanjlbbgmjagieahpoe: A, _aaaakjhjphiegpamaohgb: 'Alpha' };
		expect([field(joined, 'playerSteamId'), field(joined, 'playerName')]).toEqual([A, 'Alpha']);
		expect(hasStrangeName(joined)).toBe(false);
	});
});

// The next build may scramble them otherwise. What it sends is not guessed at, and does not pass
// unnoticed either.
describe('a name not known', () => {
	test('reads as missing, and is told once by its name and kind alone', async () => {
		const row = { name: 'Alpha', steamId: A, _bbbbping: 48 };
		const client = answering({ players: [row, row] });
		for (let i = 0; i < 3; i++)
			expect(((await ACTIONS.players.run(client, {})) as any).players[0].ping).toBeNull();
		expect(logged).toHaveLength(1);
		expect(logged[0]).toContain(client.serverId);
		expect(logged[0]).toContain('players');
		expect(logged[0]).toEndWith('name text, steamId 17 digits, _bbbbping number');
		expect(logged[0]).not.toContain('Alpha');
	});

	test('in any of the answers read, in a row of it or in the answer itself', async () => {
		const answers = {
			status: [{ factionScores: [{ name: 'Valkyra', _bbbbhex: '#D86060' }] }, { _bbbbscores: [] }],
			rotation: [{ entries: [{ map: 'Kavkazi', _bbbbdenied: true }] }, { _bbbbentries: [] }],
			bans: [{ bans: [{ steamId: A, _bbbbat: '2026-12-10' }] }, { _bbbbbans: [] }]
		};
		for (const [action, sent] of Object.entries(answers))
			for (const body of sent) {
				logged.length = 0;
				await run(action, body);
				expect([action, logged.length]).toEqual([action, 1]);
				expect(logged[0]).toContain(`sends ${action} that cannot be read`);
				expect(logged[0]).toContain('_bbbb');
				for (const value of ['Valkyra', 'Kavkazi', A, '2026-12-10', 'D86060'])
					expect(logged[0]).not.toContain(value);
			}
	});

	test('ten servers an hour for each kind of thing, so none hides another', () => {
		const at = Date.now() + 10 * 3600_000;
		for (let i = 0; i < 20; i++) tellUnread(`s${i}`, 'players', 'x number', at);
		expect(logged).toHaveLength(10);
		tellUnread('s99', 'bans', 'x number', at);
		expect(logged).toHaveLength(11);
		tellUnread('s0', 'players', 'x number', at + 3599_000);
		expect(logged).toHaveLength(11);
		tellUnread('s0', 'players', 'x number', at + 3600_000);
		expect(logged).toHaveLength(12);
	});
});

test('scrambled gives what a build from before would send, under the new names', () => {
	const sent = scrambled({ type: 'killed', killerName: 'Alpha', distance: 70 });
	expect(shapeOf(sent)).toBe('type text, _aaaakbmbgldlnphkmpecg text, distance number');
	expect(field(sent, 'killerName')).toBe('Alpha');
});
