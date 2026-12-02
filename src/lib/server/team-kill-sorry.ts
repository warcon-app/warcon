// A Team kill limit's sorry: a player takes a team kill back by saying sorry in the in-game chat
// ("!sorry"). The words are the rule's own (`sorryWords`), read with the chat rules
// (chat-look.ts). At each team kill the rule counts but does not kick for, the player is told they
// can say sorry (`sorryHint`): alone below the warning, after it with it. A sorry takes back the
// player's latest team kill the rule counts, if it came in
// within `sorrySeconds`; a player takes back at most `sorryPerMatch` a match. A team kill taken back
// no longer brings the player nearer the whisper or the kick for the rest of that match
// (feed-events.ts, actOnTeamKills); it stays a team kill everywhere else (the Kills tab, match
// pages, boards, Discord), and so in every count the panel keeps or says: `{count}`, the actions'
// rows, the rule's last result.
//
// What players type is theirs, read under the game's chat terms. Nothing typed is kept, and nothing
// kept says who said sorry: this process remembers, per rule and player, the team kills of the
// match that a sorry may still take back and how many it took, and nothing else; no table, no
// outbox row, no audit row; `{left}` is filled only in the sorry's own whispers, which are sent in
// the look and recorded nowhere. A new period of ownership, or the server gone from the worker,
// forgets it all (poller.ts), and so does a worker that starts mid-match: its count is the kill
// rows' again, every team kill in it.
import { ApiError, int } from './http';
import { UNKNOWN } from './message-vars';
import { MAX_CHAT } from '$lib/chat';
import { oneLine } from '$lib/saved-messages';
import { COMMAND_PREFIX, commandWord, SORRY_DEFAULTS, SORRY_LIMITS } from '$lib/chat-commands';

/** A Team kill limit's sorry settings, kept in its config beside the counts. */
export interface SorryConfig {
	/** the words that say sorry, without "!"; none: players cannot take a team kill back */
	sorryWords: string[];
	/** team kills one player takes back a match, at most */
	sorryPerMatch: number;
	/** how long after a team kill came in a sorry still takes it back */
	sorrySeconds: number;
	/** whispered at each team kill the rule counts and does not kick for: how to say sorry; '' for
	 *  nothing */
	sorryHint: string;
	/** whispered when a team kill is taken back; '' for nothing */
	sorryReply: string;
	/** whispered when none is: none recent enough, or none left this match; '' for nothing */
	sorryRefused: string;
}

/** The words a Team kill limit's config says sorry with; none when it has no sorry. */
export function sorryWordsOf(config: unknown): string[] {
	const words = (config as { sorryWords?: unknown } | null)?.sorryWords;
	return Array.isArray(words) ? words.filter((w): w is string => typeof w === 'string' && !!w) : [];
}

/**
 * Whether a Team kill limit's config lets players say sorry, so reads the chat. The capability checks
 * read a config as sent, before it is validated (a dry run's), so this errs on their side: anything
 * there but nothing (absent, null, a blank text, a list of blanks) is a sorry, and validation then
 * takes it as words or refuses it.
 */
export function sorryOn(config: unknown): boolean {
	const raw = (config as { sorryWords?: unknown } | null)?.sorryWords;
	if (raw === undefined || raw === null) return false;
	if (typeof raw === 'string') return !!raw.trim();
	if (Array.isArray(raw))
		return raw.some((w) => (typeof w === 'string' ? !!w.trim() : w !== undefined && w !== null));
	return true;
}

/**
 * Whether a sorry whispers anything (how to say it, or back), read as `sorryOn` is: a text not sent
 * (the usual is used), or anything sent that validation keeps as text.
 */
export function sorryWhispers(config: unknown): boolean {
	const c = config as Partial<Record<'sorryHint' | 'sorryReply' | 'sorryRefused', unknown>> | null;
	const says = (v: unknown) => v === undefined || (v !== null && !!oneLine(v, MAX_CHAT));
	return says(c?.sorryHint) || says(c?.sorryReply) || says(c?.sorryRefused);
}

/**
 * The sorry part of a Team kill limit's config, as saved. No words is no sorry (as a rule saved
 * before there was one has); the rest is kept all the same, so switching it back on keeps the texts.
 */
export function validateSorry(c: Record<string, unknown>): SorryConfig {
	const raw = c.sorryWords;
	if (raw !== undefined && raw !== null && typeof raw !== 'string' && !Array.isArray(raw))
		throw new ApiError(400, 'Give the words to say sorry with as text, such as sorry sry.');
	const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,]+/);
	const words: string[] = [];
	for (const item of list) {
		if (typeof item === 'string' && !item.trim()) continue;
		const word = commandWord(item);
		if (!word)
			throw new ApiError(
				400,
				`"${String(item).slice(0, 30)}" is not a word to say sorry with: one word of letters and digits, such as sorry.`
			);
		if (!words.includes(word)) words.push(word);
		if (words.length > SORRY_LIMITS.words)
			throw new ApiError(400, `A sorry has at most ${SORRY_LIMITS.words} words.`);
	}
	// absent: the usual text; blank: none
	const text = (v: unknown, usual: string) => (v === undefined ? usual : oneLine(v, MAX_CHAT));
	return {
		sorryWords: words,
		sorryPerMatch: int(
			c.sorryPerMatch,
			SORRY_DEFAULTS.perMatch,
			SORRY_LIMITS.perMatch.min,
			SORRY_LIMITS.perMatch.max
		),
		sorrySeconds: int(
			c.sorrySeconds,
			SORRY_DEFAULTS.seconds,
			SORRY_LIMITS.seconds.min,
			SORRY_LIMITS.seconds.max
		),
		sorryHint: text(c.sorryHint, SORRY_DEFAULTS.hint),
		sorryReply: text(c.sorryReply, SORRY_DEFAULTS.reply),
		sorryRefused: text(c.sorryRefused, SORRY_DEFAULTS.refused)
	};
}

/**
 * A Team kill limit's sorry placeholders: `{command}`, what to type ("!sorry", the first word);
 * `{sorries}`, how many a player may take back a match; `{seconds}`, how soon after a team kill a
 * sorry counts (blank and 0 where players cannot say sorry); and `{left}`, what a player has left
 * this match. `{left}` is given only for a sorry's own whispers back, which are recorded nowhere;
 * anywhere else (a whisper or kick the outbox keeps) it would say that the player said sorry, so it
 * is `…`.
 */
export function sorryVars(
	cfg: Partial<SorryConfig>,
	left?: number
): { command: string; sorries: number; seconds: number; left: number | string } {
	const on = sorryOn(cfg);
	const word = sorryWordsOf(cfg)[0];
	return {
		command: on && word ? COMMAND_PREFIX + word : '',
		sorries: on ? (cfg.sorryPerMatch ?? SORRY_DEFAULTS.perMatch) : 0,
		seconds: on ? (cfg.sorrySeconds ?? SORRY_DEFAULTS.seconds) : 0,
		left: left ?? UNKNOWN
	};
}

/** Whether a whisper as written already tells the player how to say sorry: it names `{command}` or
 *  one of the rule's words ("!sorry"). */
export function tellsSorry(text: string, cfg: unknown): boolean {
	const t = text.toLowerCase();
	return (
		t.includes('{command}') ||
		sorryWordsOf(cfg).some((w) => new RegExp(`${COMMAND_PREFIX}${w}(?![a-z0-9])`).test(t))
	);
}

/**
 * The whispers a team kill the rule counts brings the player, the sorry's hint with them: below the
 * warning the hint alone, with the warning the hint after it (one whisper where both fit the game's
 * length, else two), with a kick nothing (no sorry undoes it). No hint (blank, or players cannot say
 * sorry), or a warning that already tells them, leaves the warning as it is.
 */
export function teamKillWhispers(
	stage: 'warn' | 'kick' | null,
	warning: string,
	hint: string,
	tells: boolean
): string[] {
	if (stage === 'kick') return [];
	if (stage === null) return hint ? [hint] : [];
	if (!hint || tells) return [warning];
	const both = `${warning} ${hint}`;
	return both.length <= MAX_CHAT ? [both] : [warning, hint];
}

// ---- the worker's memory ------------------------------------------------------------------------

/** A team kill a sorry may still take back. */
interface HeldKill {
	eventId: string;
	/** when it came in (ms) */
	at: number;
	/** the victim as the killer knows them: the name the other players see */
	victim: string;
}

/** One player's team kills under one rule, in the match they came in. */
interface Killer {
	/** the match row the kills are of; null for kills that came in with no match open */
	match: number | null;
	/** team kills taken back this match */
	used: number;
	/** the player's team kills this match the rule counts, all of them, at the last one */
	count: number;
	/** the team kills of this match a sorry may still take back, oldest first */
	kills: HeldKill[];
	/** when its first team kill of the match came in (ms) */
	since: number;
	/** when anything last happened to it (ms) */
	at: number;
}

/** Per rule: the server it is on, and its players' team kills this match. */
const held = new Map<string, { serverId: string; players: Map<string, Killer> }>();
/** A player's team kills held at most: a sorry takes back only recent ones. */
const MAX_HELD = 20;
/** A player with nothing new for this long is forgotten: no match lasts that long. */
const IDLE_MS = 4 * 3600_000;
/** Team kills that came in with no match open count with the hour before (feed-events.ts): so do
 *  the sorries taken back on them. */
const NO_MATCH_MS = 3600_000;
const PRUNE_MS = 60_000;
let prunedAt = 0;

/**
 * The player's record under the rule for a team kill of `match`; null for a batch of an earlier
 * match than the one held, acted on late (batches are not taken in turn), which holds nothing.
 */
function killerOf(
	serverId: string,
	ruleId: string,
	steamId: string,
	match: number | null,
	now: number
): Killer | null {
	let rule = held.get(ruleId);
	if (!rule || rule.serverId !== serverId)
		held.set(ruleId, (rule = { serverId, players: new Map() }));
	let k = rule.players.get(steamId);
	if (k && k.match !== null && match !== null && match < k.match) return null;
	// a team kill of another match, or of none an hour on: the player starts with every sorry
	const stale = !k || k.match !== match || (match === null && now - k.since > NO_MATCH_MS);
	if (stale)
		rule.players.set(steamId, (k = { match, used: 0, count: 0, kills: [], since: now, at: now }));
	k!.at = now;
	return k!;
}

/**
 * The team kills of one batch that a rule counts, held for a sorry: each under the match the batch
 * came in during. Called before the rule counts them.
 */
export function noteTeamKills(
	serverId: string,
	ruleId: string,
	match: number | null,
	kills: readonly { steamId: string; eventId: string; victim: string }[],
	keepMs: number,
	now: number
): void {
	prune(now);
	for (const kill of kills) {
		const k = killerOf(serverId, ruleId, kill.steamId, match, now);
		if (!k || k.kills.some((h) => h.eventId === kill.eventId)) continue;
		k.kills.push({ eventId: kill.eventId, at: now, victim: kill.victim });
		k.kills = k.kills.filter((h) => now - h.at <= keepMs).slice(-MAX_HELD);
	}
}

/** The team kills a player took back this match under a rule: off its count. */
export function takenBack(ruleId: string, steamId: string, match: number | null): number {
	const k = held.get(ruleId)?.players.get(steamId);
	return k && k.match === match ? k.used : 0;
}

/** The player's count under the rule as it was just worked out, for a sorry's whisper. */
export function noteCount(ruleId: string, steamId: string, count: number): void {
	const k = held.get(ruleId)?.players.get(steamId);
	if (k) k.count = count;
}

/** The player is being kicked under the rule: no sorry takes back what got them kicked. */
export function dropHeld(ruleId: string, steamId: string): void {
	const k = held.get(ruleId)?.players.get(steamId);
	if (k) k.kills = [];
}

/** What a sorry did: the team kill it took back (null for none), the sorries left, the count. */
export interface SorryResult {
	taken: { victim: string } | null;
	left: number;
	/** the player's team kills this match the rule counts, all of them; null when it has seen none */
	count: number | null;
}

/**
 * A player said sorry under a rule: their latest team kill the rule counts, if it came in within the
 * rule's seconds and they have a sorry left this match, is taken back. Each one once. `closed` is
 * the match the server's last boundary closed (null for none known): a record of it or an earlier
 * one is the last match's, and the player has every sorry of this one.
 */
export function saySorry(
	serverId: string,
	ruleId: string,
	cfg: Partial<Pick<SorryConfig, 'sorryPerMatch' | 'sorrySeconds'>>,
	steamId: string,
	now: number,
	closed: number | null = null
): SorryResult {
	const perMatch = cfg.sorryPerMatch ?? SORRY_DEFAULTS.perMatch;
	const seconds = cfg.sorrySeconds ?? SORRY_DEFAULTS.seconds;
	const rule = held.get(ruleId);
	const k = rule && rule.serverId === serverId ? rule.players.get(steamId) : undefined;
	const over = !!k && k.match !== null && closed !== null && k.match <= closed;
	if (!k || over) return { taken: null, left: perMatch, count: null };
	const left = Math.max(0, perMatch - k.used);
	const last = k.kills.at(-1);
	if (!left || !last || now - last.at > seconds * 1000)
		return { taken: null, left, count: k.count };
	k.kills.pop();
	k.used++;
	k.at = now;
	return { taken: { victim: last.victim }, left: left - 1, count: k.count };
}

/** Forgets what one server's rules hold (gone from the worker), or every server's (a new period of
 *  ownership: another worker may have counted meanwhile). */
export function forgetSorries(serverId?: string): void {
	if (!serverId) held.clear();
	else for (const [ruleId, r] of held) if (r.serverId === serverId) held.delete(ruleId);
}

/** Players with nothing new for hours go, and rules left with none. */
function prune(now: number): void {
	if (now - prunedAt < PRUNE_MS) return;
	prunedAt = now;
	for (const [ruleId, r] of held) {
		for (const [steamId, k] of r.players) if (now - k.at >= IDLE_MS) r.players.delete(steamId);
		if (!r.players.size) held.delete(ruleId);
	}
}

/** What one rule holds of one player, for the tests. */
export const sorryMemoryOf = (ruleId: string, steamId: string) =>
	held.get(ruleId)?.players.get(steamId);
