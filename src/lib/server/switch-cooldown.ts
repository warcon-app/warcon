// The Team switch cooldown rule (kind `switch_cooldown`). Once it applies in a match (from the
// start, once a side reaches a score, or some minutes in), a player stays on a side for the rule's
// minutes before they may switch: counted from when they took the side, or from when the cooldown
// began to apply, whichever is later. A player who switches sooner is moved back to the side they
// left and whispered which side and how long is left. A first pick is no switch, nor a move the
// panel made (a person from the Players tab or the API, or a Team balance rule), nor a switch by a
// player on the rule's list. A new match starts everyone over. No database, no game server:
// triggers.ts runs the step on each fresh player list, keeps its state in the worker's memory and
// writes the moves to the outbox, which sends each move and its whisper as one action
// (switchBack).
import { MAX_CHAT } from '$lib/chat';
import { ACTIONS } from './actions';
import { settingsFingerprint } from './fingerprint';
import { ApiError, forLog, int, str } from './http';
import { GameError, type WardogsClient } from './rcon';
import { steamIdList } from './steam';
import {
	SWITCH_COOLDOWN_DEFAULTS as DEFAULTS,
	SWITCH_COOLDOWN_FROM,
	SWITCH_COOLDOWN_MAX as MAX,
	type SwitchCooldownFrom
} from '$lib/switch-cooldown';

/** How long a move back is waited on before it is asked for again (the player is still off their side). */
export const SWITCH_BACK_RETRY_MS = 30_000;
/**
 * A player asked to move back this many times within SWITCH_BACK_ASK_WINDOW_MS without being seen
 * back is left on the side they took: something keeps them there. A move back that lands never
 * counts, so a player who keeps switching is moved back every time.
 */
export const SWITCH_BACK_MAX_ASKS = 3;
export const SWITCH_BACK_ASK_WINDOW_MS = 10 * 60_000;
/** A player off the list this long is forgotten: back after it, their next pick is a first pick. */
export const SWITCH_COOLDOWN_FORGET_MS = 3 * 3600_000;

export interface SwitchCooldownConfig {
	from: SwitchCooldownFrom;
	/** 'score': the cooldown applies once a side has this many points */
	score: number;
	/** 'time': the cooldown applies this many minutes after the match started */
	afterMinutes: number;
	/** how long a player stays on a side before they may switch */
	minutes: number;
	/** whispered to a player moved back, with {team} and {minutes}; '' sends nothing */
	message: string;
	/** SteamIDs the rule never moves */
	exempt: string[];
}

export function validateSwitchCooldown(c: Record<string, unknown>): SwitchCooldownConfig {
	const from = c.from === undefined || c.from === null || c.from === '' ? 'start' : c.from;
	if (!SWITCH_COOLDOWN_FROM.includes(from as SwitchCooldownFrom))
		throw new ApiError(
			400,
			'Start the cooldown at the start of a match, at a score, or at a time.'
		);
	const whole = (v: unknown, fallback: number, max: number, refusal: string): number => {
		const n = v === undefined || v === null || v === '' ? fallback : Number(v);
		if (!Number.isInteger(n) || n < 1 || n > max) throw new ApiError(400, refusal);
		return n;
	};
	const minutes = whole(
		c.minutes,
		DEFAULTS.minutes,
		MAX.minutes,
		`Keep players on a side for 1 to ${MAX.minutes} minutes.`
	);
	// Only the start the rule uses is held to its range; the other keeps what it was, within bounds.
	const score =
		from === 'score'
			? whole(
					c.score,
					DEFAULTS.score,
					MAX.score,
					`Start the cooldown at a score of 1 to ${MAX.score}.`
				)
			: int(c.score, DEFAULTS.score, 1, MAX.score);
	const afterMinutes =
		from === 'time'
			? whole(
					c.afterMinutes,
					DEFAULTS.afterMinutes,
					MAX.afterMinutes,
					`Start the cooldown 1 to ${MAX.afterMinutes} minutes into a match.`
				)
			: int(c.afterMinutes, DEFAULTS.afterMinutes, 1, MAX.afterMinutes);
	return {
		from: from as SwitchCooldownFrom,
		score,
		afterMinutes,
		minutes,
		message: str(c.message, MAX_CHAT),
		exempt: steamIdList(c.exempt, MAX.exempt)
	};
}

/** The fingerprint a rule's moves carry: one decided under other settings is not sent. */
export const switchCooldownSettingsKey = (cfg: SwitchCooldownConfig): string =>
	settingsFingerprint(cfg);

/** What the rule remembers between player lists (the worker's memory, per rule). */
export interface SwitchCooldownState {
	/**
	 * Each player's side in this match, when it counts from (they took it, or the panel moved them
	 * to it) and when they were last on the list.
	 */
	sides: Map<string, { side: string; since: number; seen: number }>;
	/** moves back asked for and not yet seen landed, with the look that decided each (`seq`) */
	moving: Map<string, { from: string; to: string; at: number; seq: number }>;
	/** when each player's moves back that have not landed were asked for, within the ask window */
	asked: Map<string, number[]>;
	/** when the cooldown began to apply in this match; 0 while it does not */
	onAt: number;
}

export const emptySwitchCooldownState = (): SwitchCooldownState => ({
	sides: new Map(),
	moving: new Map(),
	asked: new Map(),
	onAt: 0
});

export interface SwitchCooldownLook {
	/** a match ended since the previous look: everyone picks a side again */
	newMatch?: boolean;
	/** when the match being played started (ms), as far as the panel knows; 0 when it does not */
	matchStart: number;
	/** which look of the rule's memory this is; each move records it for delivery to match */
	seq?: number;
	/**
	 * Players the panel moved lately, by a person or another rule: SteamID -> the side and when. The
	 * side they were moved to counts from then, as one they took.
	 */
	moved?: ReadonlyMap<string, { faction: string; at: number }>;
}

export interface SwitchCooldownStep {
	state: SwitchCooldownState;
	/** players to move back now: where they are, where they go, and how long they still wait */
	moves: { steamId: string; name: string; from: string; to: string; leftMs: number }[];
	/** players left on the side they took after moves back that did not land */
	stopped: { steamId: string; name: string; faction: string }[];
	/** the cooldown began to apply at this look */
	began: boolean;
}

/** Whether the cooldown applies at this look of a match (once it does, it does until the match ends). */
export function cooldownApplies(
	cfg: SwitchCooldownConfig,
	scores: readonly { score: number }[],
	matchStart: number,
	now: number
): boolean {
	if (cfg.from === 'start') return true;
	if (cfg.from === 'score') return scores.some((s) => s.score >= cfg.score);
	return matchStart > 0 && now - matchStart >= cfg.afterMinutes * 60_000;
}

/**
 * One fresh player list. `teams` is the match's sides (the scoreboard's factions): a player on any
 * other (the game's holding side between matches) has picked none, and keeps the side they had. At
 * most `maxMoves` moves are asked for; a move not seen landed after SWITCH_BACK_RETRY_MS is asked
 * for again.
 */
export function switchCooldownStep(
	cfg: SwitchCooldownConfig,
	previous: SwitchCooldownState,
	listed: { steamId: string; name: string; faction: string | null }[],
	teams: string[],
	scores: readonly { score: number }[],
	now: number,
	maxMoves: number,
	look: SwitchCooldownLook
): SwitchCooldownStep {
	const state: SwitchCooldownState = look.newMatch
		? emptySwitchCooldownState()
		: {
				sides: new Map(previous.sides),
				moving: new Map(previous.moving),
				asked: new Map(previous.asked),
				onAt: previous.onAt
			};
	const moves: SwitchCooldownStep['moves'] = [];
	const stopped: SwitchCooldownStep['stopped'] = [];
	const exempt = new Set(cfg.exempt);
	const cooldownMs = cfg.minutes * 60_000;
	const isTeam = (f: string | null): f is string => f !== null && teams.includes(f);

	for (const [id, s] of state.sides)
		if (now - s.seen > SWITCH_COOLDOWN_FORGET_MS) state.sides.delete(id);
	for (const [id, m] of state.moving)
		if (now - m.at >= SWITCH_BACK_RETRY_MS) state.moving.delete(id);
	for (const [id, times] of state.asked) {
		const recent = times.filter((t) => now - t < SWITCH_BACK_ASK_WINDOW_MS);
		if (recent.length) state.asked.set(id, recent);
		else state.asked.delete(id);
	}

	const began = !state.onAt && cooldownApplies(cfg, scores, look.matchStart, now);
	if (began) state.onAt = now;

	for (const p of listed) {
		const id = p.steamId;
		const known = state.sides.get(id);
		const keep = (side: string, since: number) => state.sides.set(id, { side, since, seen: now });
		if (!isTeam(p.faction)) {
			// On no side for now: they keep the one they had.
			if (known) keep(known.side, known.since);
			continue;
		}
		const f = p.faction;
		const m = state.moving.get(id);
		if (m && f === m.to) {
			// Back where they were: the move landed (or they went back themselves).
			state.moving.delete(id);
			state.asked.delete(id);
		} else if (m && f !== m.from) state.moving.delete(id);
		// A first pick, or a side the match no longer has: theirs from now.
		if (!known || !isTeam(known.side)) {
			keep(f, now);
			continue;
		}
		if (known.side === f) {
			// On their own side: any move back took, so none of them counts against them.
			state.asked.delete(id);
			keep(f, known.since);
			continue;
		}
		// On another side than their own. A move back on its way: wait for it.
		if (state.moving.has(id)) {
			keep(known.side, known.since);
			continue;
		}
		// Moved by the panel since they took their side: the new one is theirs from the move.
		const by = look.moved?.get(id);
		if (by && by.faction.toLowerCase() === f.toLowerCase() && by.at >= known.since) {
			keep(f, by.at);
			continue;
		}
		const leftMs = Math.max(known.since, state.onAt) + cooldownMs - now;
		if (exempt.has(id) || !state.onAt || leftMs <= 0) {
			keep(f, now);
			continue;
		}
		const times = state.asked.get(id) ?? [];
		if (times.length >= SWITCH_BACK_MAX_ASKS) {
			// Asked enough without seeing them back: left on the side they took, which is theirs now.
			state.asked.delete(id);
			keep(f, now);
			stopped.push({ steamId: id, name: p.name, faction: f });
			continue;
		}
		keep(known.side, known.since);
		if (moves.length >= maxMoves) continue;
		state.asked.set(id, [...times, now]);
		state.moving.set(id, { from: f, to: known.side, at: now, seq: look.seq ?? 0 });
		moves.push({ steamId: id, name: p.name, from: f, to: known.side, leftMs });
	}
	return { state, moves, stopped, began };
}

/** Whole minutes still to wait, never 0 while any is left. */
export const minutesLeft = (ms: number): number => Math.max(1, Math.ceil(ms / 60_000));

/** The outbox action that moves a player back and tells them (not in ACTIONS, so no route runs it). */
export const SWITCH_BACK = 'switch_back';

/**
 * Moves the player back to their side (the move alone, as Team balance sends it: whether the game
 * needs a kill to respawn them is not settled), then whispers them the rule's text, if it has one.
 * A refused move fails the row and nothing is whispered. Once the move is done, a whisper that is
 * not sent leaves the row delivered; one refused for sending too fast carries the wait the game
 * asked for (`retryAfterMs`), so the caller holds the server. The outcome is in fixed words.
 */
export async function switchBack(
	client: WardogsClient,
	params: Record<string, unknown>
): Promise<{ message: string; retryAfterMs?: number }> {
	const steamId = str(params.steamId, 32);
	const who = str(params.name, 100) || steamId;
	const faction = str(params.faction, 100);
	await ACTIONS.changeTeam.run(client, { steamId, faction, kill: false });
	const message = str(params.message, MAX_CHAT);
	let told = false;
	let retryAfterMs = 0;
	if (message)
		try {
			await ACTIONS.whisper.run(client, { steamId, message });
			told = true;
		} catch (err) {
			if (err instanceof GameError && err.code === 'rate_limited')
				retryAfterMs = err.retryAfterMs || 5000;
			else if (!(err instanceof GameError))
				console.warn('[warcon] a move back’s whisper was not sent:', forLog(err));
		}
	const note = !message
		? ''
		: told
			? ', told'
			: retryAfterMs
				? ' (not told: the server asked the panel to slow down)'
				: ' (not told)';
	return {
		message: `Moved ${who} back to ${faction}${note}.`,
		...(retryAfterMs ? { retryAfterMs } : {})
	};
}
