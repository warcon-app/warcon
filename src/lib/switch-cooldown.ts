// The Team switch cooldown rule's settings as the editor and the server share them: what a new rule
// starts from, and the most each number may be. Pure and client-safe; the rule itself is
// server/switch-cooldown.ts.

/** When in each match the cooldown applies: from its start, once a side has scored, or minutes in. */
export type SwitchCooldownFrom = 'start' | 'score' | 'time';
export const SWITCH_COOLDOWN_FROM: readonly SwitchCooldownFrom[] = ['start', 'score', 'time'];

/** What a new Team switch cooldown rule starts from. */
export const SWITCH_COOLDOWN_DEFAULTS = {
	/** minutes on a side before a player may switch */
	minutes: 10,
	/** the score a side reaches for the cooldown to start (KOTH plays to 100) */
	score: 50,
	/** the match minute the cooldown starts at */
	afterMinutes: 15,
	message: 'Team switching is on cooldown: you are back on {team}. You can switch in {minutes} min.'
} as const;

/** The most each number may be (each is at least 1), and the most players left alone. */
export const SWITCH_COOLDOWN_MAX = {
	minutes: 180,
	score: 1000,
	afterMinutes: 180,
	exempt: 100
} as const;
