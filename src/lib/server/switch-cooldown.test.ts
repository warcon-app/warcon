import { describe, expect, test } from 'bun:test';
import { ApiError } from './http';
import { GameError, type WardogsClient } from './rcon';
import {
	cooldownApplies,
	emptySwitchCooldownState,
	minutesLeft,
	SWITCH_BACK_RETRY_MS,
	SWITCH_COOLDOWN_FORGET_MS,
	switchBack,
	switchCooldownStep,
	validateSwitchCooldown,
	type SwitchCooldownConfig,
	type SwitchCooldownLook,
	type SwitchCooldownState
} from './switch-cooldown';

const V = 'Valkyra';
const M = 'Manticore';
const TEAMS = [V, M];
const MIN = 60_000;
const A = '76561198000000001';
const B = '76561198000000002';
const C = '76561198000000003';

const cfg = (over: Record<string, unknown> = {}): SwitchCooldownConfig =>
	validateSwitchCooldown({ minutes: 10, message: 'Back on {team}, {minutes} min', ...over });
const p = (steamId: string, faction: string | null) => ({
	steamId,
	name: `P${steamId.slice(-1)}`,
	faction
});

/** A run of looks at one rule, its memory carried from look to look as the worker carries it. */
function run(c: SwitchCooldownConfig, start = 1_000_000) {
	let state: SwitchCooldownState = emptySwitchCooldownState();
	let now = start;
	let seq = 0;
	return {
		at: (ms: number) => (now = start + ms),
		get now() {
			return now;
		},
		get state() {
			return state;
		},
		look(
			players: ReturnType<typeof p>[],
			over: Partial<SwitchCooldownLook> & { scores?: { score: number }[]; maxMoves?: number } = {}
		) {
			const step = switchCooldownStep(
				c,
				state,
				players,
				TEAMS,
				over.scores ?? [{ score: 0 }, { score: 0 }],
				now,
				over.maxMoves ?? 6,
				{ matchStart: start, seq: ++seq, ...over }
			);
			state = step.state;
			return step;
		}
	};
}

describe('validateSwitchCooldown', () => {
	test('a new rule applies from the start of a match, 10 minutes a side', () => {
		expect(validateSwitchCooldown({})).toEqual({
			from: 'start',
			score: 50,
			afterMinutes: 15,
			minutes: 10,
			message: '',
			exempt: []
		});
	});

	test('the start it uses is held to its range; the others keep a value within bounds', () => {
		expect(validateSwitchCooldown({ from: 'score', score: 70 }).score).toBe(70);
		expect(validateSwitchCooldown({ from: 'time', afterMinutes: 30 }).afterMinutes).toBe(30);
		for (const bad of [
			{ from: 'later' },
			{ minutes: 0 },
			{ minutes: 181 },
			{ minutes: 2.5 },
			{ minutes: 'ten' },
			{ from: 'score', score: 0 },
			{ from: 'score', score: 1001 },
			{ from: 'time', afterMinutes: 0 },
			{ from: 'time', afterMinutes: 181 },
			{ exempt: ['not a SteamID'] },
			{ exempt: Array.from({ length: 101 }, (_, i) => String(76561198000001000n + BigInt(i))) }
		])
			expect(() => validateSwitchCooldown(bad)).toThrow(ApiError);
		// a stray value for a start it does not use never refuses the save
		const kept = validateSwitchCooldown({ from: 'start', score: 0, afterMinutes: 9999 });
		expect([kept.score, kept.afterMinutes]).toEqual([1, 180]);
	});

	test('the whisper is cut to what the game takes, and SteamIDs are kept once each', () => {
		const c = validateSwitchCooldown({ message: 'x'.repeat(400), exempt: [A, A, ` ${B} `, ''] });
		expect(c.message.length).toBe(256);
		expect(c.exempt).toEqual([A, B]);
	});
});

describe('cooldownApplies', () => {
	test('from the start always; at a score once a side has it; at a time once the match is that old', () => {
		const at = 1_000_000;
		expect(cooldownApplies(cfg(), [], 0, at)).toBe(true);
		const score = cfg({ from: 'score', score: 60 });
		expect(cooldownApplies(score, [{ score: 59 }, { score: 10 }], at, at)).toBe(false);
		expect(cooldownApplies(score, [{ score: 3 }, { score: 60 }], at, at)).toBe(true);
		const time = cfg({ from: 'time', afterMinutes: 20 });
		expect(cooldownApplies(time, [], at, at + 20 * MIN - 1)).toBe(false);
		expect(cooldownApplies(time, [], at, at + 20 * MIN)).toBe(true);
		// a match whose start the panel does not know never reaches its minute
		expect(cooldownApplies(time, [], 0, at + 999 * MIN)).toBe(false);
	});
});

describe('switchCooldownStep', () => {
	test('a first pick is no switch; a switch inside the cooldown is moved back with the time left', () => {
		const r = run(cfg());
		expect(r.look([p(A, null)]).moves).toEqual([]);
		expect(r.look([p(A, V)]).moves).toEqual([]);
		r.at(4 * MIN);
		const step = r.look([p(A, M)]);
		expect(step.moves).toEqual([{ steamId: A, name: 'P1', from: M, to: V, leftMs: 6 * MIN }]);
		expect(r.state.sides.get(A)?.side).toBe(V);
	});

	test('after the cooldown a player may switch once, and the new side starts it again', () => {
		const r = run(cfg());
		r.look([p(A, V)]);
		r.at(10 * MIN);
		expect(r.look([p(A, M)]).moves).toEqual([]);
		r.at(15 * MIN);
		const back = r.look([p(A, V)]).moves;
		expect(back.map((m) => [m.to, m.leftMs])).toEqual([[M, 5 * MIN]]);
	});

	test('at a score: switches are free until a side reaches it, then everyone waits from then', () => {
		const r = run(cfg({ from: 'score', score: 50 }));
		r.look([p(A, V), p(B, M)]);
		r.at(20 * MIN);
		// long on their side, and the cooldown not started: free
		expect(r.look([p(A, M), p(B, M)], { scores: [{ score: 49 }, { score: 30 }] }).moves).toEqual(
			[]
		);
		r.at(21 * MIN);
		const on = r.look([p(A, M), p(B, M)], { scores: [{ score: 50 }, { score: 30 }] });
		expect(on.began).toBe(true);
		// B took Manticore 21 minutes ago, but the cooldown counts from when it started
		r.at(30 * MIN);
		const step = r.look([p(A, M), p(B, V)], { scores: [{ score: 60 }, { score: 40 }] });
		expect(step.moves.map((m) => [m.steamId, m.to, m.leftMs])).toEqual([[B, M, MIN]]);
		expect(step.began).toBe(false);
	});

	test('at a time: counted from the match start the panel knows', () => {
		const r = run(cfg({ from: 'time', afterMinutes: 15 }));
		r.look([p(A, V)]);
		r.at(14 * MIN);
		expect(r.look([p(A, M)]).moves).toEqual([]);
		r.at(15 * MIN);
		expect(r.look([p(A, M)]).began).toBe(true);
		r.at(16 * MIN);
		expect(r.look([p(A, V)]).moves.map((m) => m.to)).toEqual([M]);
	});

	test('players on the list and players the panel moved are never moved back', () => {
		const r = run(cfg({ exempt: [B] }));
		r.look([p(A, V), p(B, V), p(C, V)]);
		r.at(MIN);
		// C was moved by a person (or a Team balance rule) a moment ago
		const moved = new Map([[C, { faction: M, at: r.now - 1000 }]]);
		const step = r.look([p(A, M), p(B, M), p(C, M)], { moved });
		expect(step.moves.map((m) => m.steamId)).toEqual([A]);
		// the side the panel moved C to is theirs from the move: switching back is a switch
		expect(r.state.sides.get(C)).toMatchObject({ side: M, since: r.now - 1000 });
		r.at(2 * MIN);
		expect(r.look([p(A, V), p(B, V), p(C, V)], { moved }).moves.map((m) => m.steamId)).toEqual([C]);
	});

	test('a move the panel made is matched to the side whatever its letter case', () => {
		const r = run(cfg());
		r.look([p(A, V)]);
		r.at(MIN);
		const moved = new Map([[A, { faction: 'manticore', at: r.now - 1000 }]]);
		expect(r.look([p(A, M)], { moved }).moves).toEqual([]);
		expect(r.state.sides.get(A)?.side).toBe(M);
	});

	test('a note of a move from before the player took their side does not count', () => {
		const r = run(cfg());
		const moved = new Map([[A, { faction: M, at: r.now - 1000 }]]);
		r.look([p(A, V)], { moved });
		r.at(MIN);
		expect(r.look([p(A, M)], { moved }).moves.map((m) => m.steamId)).toEqual([A]);
	});

	test('a move back on its way is not asked again until the retry, and a landed one is done', () => {
		const r = run(cfg());
		r.look([p(A, V)]);
		r.at(MIN);
		expect(r.look([p(A, M)]).moves).toHaveLength(1);
		r.at(MIN + 5000);
		expect(r.look([p(A, M)]).moves).toEqual([]);
		r.at(MIN + SWITCH_BACK_RETRY_MS);
		expect(r.look([p(A, M)]).moves).toHaveLength(1);
		r.at(2 * MIN);
		r.look([p(A, V)]);
		expect(r.state.moving.size + r.state.asked.size).toBe(0);
	});

	test('a player who keeps switching is moved back every time', () => {
		const r = run(cfg());
		r.look([p(A, V)]);
		for (let i = 1; i <= 6; i++) {
			r.at(i * 10_000);
			expect(r.look([p(A, M)]).moves.map((m) => m.to)).toEqual([V]);
			r.at(i * 10_000 + 2000);
			expect(r.look([p(A, V)]).moves).toEqual([]);
		}
	});

	test('three moves back that never land: the player is left on the side they took', () => {
		const r = run(cfg());
		r.look([p(A, V)]);
		for (let i = 0; i < 3; i++) {
			r.at(MIN + i * SWITCH_BACK_RETRY_MS);
			expect(r.look([p(A, M)]).moves).toHaveLength(1);
		}
		r.at(MIN + 3 * SWITCH_BACK_RETRY_MS);
		const step = r.look([p(A, M)]);
		expect(step.moves).toEqual([]);
		expect(step.stopped).toEqual([{ steamId: A, name: 'P1', faction: M }]);
		expect(r.state.sides.get(A)).toMatchObject({ side: M, since: r.now });
	});

	test('at most so many moves a look; the rest wait for the next one', () => {
		const r = run(cfg());
		const ids = Array.from({ length: 5 }, (_, i) => String(76561198000000100n + BigInt(i)));
		r.look(ids.map((id) => p(id, V)));
		r.at(MIN);
		expect(
			r.look(
				ids.map((id) => p(id, M)),
				{ maxMoves: 2 }
			).moves
		).toHaveLength(2);
		r.at(MIN + 1000);
		expect(
			r.look(
				ids.map((id) => p(id, M)),
				{ maxMoves: 2 }
			).moves
		).toHaveLength(2);
	});

	test('the holding side between matches keeps a player’s side; leaving and coming back is no way round', () => {
		const r = run(cfg());
		r.look([p(A, V)]);
		r.at(MIN);
		expect(r.look([p(A, 'Lonestar'), p(B, null)]).moves).toEqual([]);
		r.at(2 * MIN);
		// gone from the list, then back on the other side inside the cooldown
		r.look([]);
		r.at(5 * MIN);
		expect(r.look([p(A, M)]).moves.map((m) => [m.to, m.leftMs])).toEqual([[V, 5 * MIN]]);
	});

	test('a player away long enough is forgotten', () => {
		const r = run(cfg({ minutes: 180 }));
		r.look([p(A, V)]);
		r.at(SWITCH_COOLDOWN_FORGET_MS + 1);
		r.look([]);
		expect(r.state.sides.has(A)).toBe(false);
		expect(r.look([p(A, M)]).moves).toEqual([]);
	});

	test('a new match starts everyone over, the cooldown at a score with it', () => {
		const r = run(cfg({ from: 'score', score: 50 }));
		r.look([p(A, V)], { scores: [{ score: 60 }, { score: 0 }] });
		r.at(MIN);
		expect(r.look([p(A, M)], { scores: [{ score: 61 }, { score: 0 }] }).moves).toHaveLength(1);
		r.at(2 * MIN);
		const fresh = r.look([p(A, M)], { newMatch: true, scores: [{ score: 0 }, { score: 0 }] });
		expect(fresh.moves).toEqual([]);
		expect([r.state.onAt, r.state.moving.size, r.state.sides.get(A)?.side]).toEqual([0, 0, M]);
	});

	test('a side the match does not have is no side to go back to', () => {
		const r = run(cfg());
		r.look([p(A, V)]);
		r.state.sides.set(A, { side: 'Lonestar', since: r.now, seen: r.now });
		r.at(MIN);
		expect(r.look([p(A, M)]).moves).toEqual([]);
		expect(r.state.sides.get(A)?.side).toBe(M);
	});
});

test('minutesLeft rounds up and never says 0', () => {
	expect([minutesLeft(1), minutesLeft(MIN), minutesLeft(MIN + 1), minutesLeft(0)]).toEqual([
		1, 1, 2, 1
	]);
});

describe('switchBack', () => {
	const game = (refuse: Record<string, GameError> = {}) => {
		const sent: { method: string; path: string; body: unknown }[] = [];
		const client = {
			json: async (method: string, path: string, body?: unknown) => {
				sent.push({ method, path, body });
				const no = refuse[`${method} ${path}`];
				if (no) throw no;
				return { ok: true };
			}
		} as unknown as WardogsClient;
		return { sent, client };
	};
	const params = { steamId: A, name: 'Ann', faction: V, message: 'Back on Valkyra, 6 min' };

	test('moves the player alone, no kill, then whispers them', async () => {
		const g = game();
		expect(await switchBack(g.client, params)).toEqual({
			message: 'Moved Ann back to Valkyra, told.'
		});
		expect(g.sent).toEqual([
			{ method: 'PATCH', path: `/v1/players/${A}`, body: { faction: V } },
			{ method: 'POST', path: `/v1/players/${A}/message`, body: { message: params.message } }
		]);
	});

	test('a refused move fails and whispers nothing', async () => {
		const g = game({ [`PATCH /v1/players/${A}`]: new GameError(404, 'no', 'player_not_found') });
		await expect(switchBack(g.client, params)).rejects.toBeInstanceOf(GameError);
		expect(g.sent).toHaveLength(1);
	});

	test('a whisper refused for sending too fast leaves the move done and asks for the wait', async () => {
		const slow = new GameError(429, 'slow', 'rate_limited');
		slow.retryAfterMs = 7000;
		const g = game({ [`POST /v1/players/${A}/message`]: slow });
		expect(await switchBack(g.client, params)).toEqual({
			message: 'Moved Ann back to Valkyra (not told: the server asked the panel to slow down).',
			retryAfterMs: 7000
		});
		const none = game();
		expect(await switchBack(none.client, { ...params, message: '' })).toEqual({
			message: 'Moved Ann back to Valkyra.'
		});
		expect(none.sent).toHaveLength(1);
	});
});
