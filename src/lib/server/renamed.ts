// Fields the game sends under scrambled names. Build CL-548173 (0.3.3, 2026-12-10) gives some fields
// of its event feed and of four of its answers names such as `_aaaagfjdehlcehioijmaa`, the same on
// every server. The rest of each event and answer reads as it always did.
//
// Which is which: a kill's own were settled that day on four full servers, 42 kills against the
// scoreboards (the players in the first SteamID field gained the kills, those in the second the
// deaths, and each side's name was its player's every time). A list hosts passed on that evening has
// the same nine, and the others here are from it. The live servers bore those out: none of 1,078
// players had a ping by its own name, no faction a colour, no result a winner. `factionScores` still
// came under its own name from six servers of nineteen, so a field is read by either name.
//
// They are looked up by name, never by place or by what a value looks like: one killer and one
// victim of those 42 went by a name of seventeen digits, and a kill or a ping laid on the wrong
// player gets them kicked. A build that scrambles them otherwise is not guessed at: what it sends
// reads as missing until its names are added here, and the log says what they are (tellUnread).
const SCRAMBLED = {
	// the feed: a kill
	killerName: '_aaaakbmbgldlnphkmpecg',
	killerId: '_aaaaiadgbafgpbbnioimn',
	killerSteamId: '_aaaangoabmnmbgfnlmogj',
	victimName: '_aaaakmcpaghopdhbaipfe',
	victimId: '_aaaaihpmchabnekkojopa',
	victimSteamId: '_aaaannjnonkfkpaboncip',
	killerFaction: '_aaaanniikgomppmofgaap',
	victimFaction: '_aaaanicbomeoabfjemlkn',
	cause: '_aaaafpjmchpgonokionhp',
	// the feed: a player who joined or left
	playerSteamId: '_aaaanjlbbgmjagieahpoe',
	playerName: '_aaaakjhjphiegpamaohgb',
	// the feed: a match's result
	winningFaction: '_aaaaolclinegdefhiogij',
	randomWinner: '_aaaanjclhemfabncohfpl',
	factionScores: '_aaaandjgdakigcpjfodid',
	// GET /v1/status: a faction's score
	colorHex: '_aaaaimeaaldkoenigmkfe',
	// GET /v1/rotation: an entry
	denied: '_aaaahjfodjbhgoacomgnn',
	// GET /v1/bans
	bannedAtUtc: '_aaaalaikgjpgbfppcpnmn',
	// GET /v1/players
	pingMs: '_aaaagfjdehlcehioijmaa'
} as const;
export type RenamedField = keyof typeof SCRAMBLED;
const KNOWN = new Set<string>(Object.values(SCRAMBLED));

/** A field of something the game sent, by its own name or else by the scrambled one. */
export const field = (o: object, name: RenamedField): unknown =>
	(o as Record<string, unknown>)[name] ?? (o as Record<string, unknown>)[SCRAMBLED[name]];

/** The rows of an answer with that field under its own name, and nothing else of them changed. */
export const named = (rows: unknown, name: RenamedField): unknown[] =>
	Array.isArray(rows)
		? rows.map((r) => (r && typeof r === 'object' ? { ...r, [name]: field(r, name) } : r))
		: [];

/** Whether something the game sent has a field under a scrambled name that is not one of those. */
export const hasStrangeName = (o: object): boolean =>
	Object.keys(o).some((k) => k.startsWith('_') && !KNOWN.has(k));

/** The same thing as build CL-548173 sends it, for the demo game and the tests. */
export const scrambled = (o: object): Record<string, unknown> =>
	Object.fromEntries(
		Object.entries(o).map(([k, v]) => [(SCRAMBLED as Record<string, string>)[k] ?? k, v])
	);

/** The kinds of thing the game sends that Warcon reads such a field of. */
export type RenamedIn = 'kills' | 'match results' | 'players' | 'status' | 'rotation' | 'bans';

const STEAM_RE = /^\d{17}$/;

/**
 * Something the game sent that could not be read, as its fields' names in the order they came, each
 * with the kind of its value: what it takes to see that a game update has renamed them. Never a
 * value, since those are players' names and ids.
 */
export function shapeOf(o: object): string {
	const kind = (v: unknown) =>
		typeof v === 'string'
			? STEAM_RE.test(v)
				? '17 digits'
				: v
					? 'text'
					: 'empty'
			: v === null
				? 'null'
				: Array.isArray(v)
					? 'list'
					: typeof v;
	return Object.entries(o)
		.slice(0, 40)
		.map(([k, v]) => {
			// a name, not a place to put an id: the sender writes these
			const name = k.replace(/\d{6,}/g, '?').replace(/[^A-Za-z0-9_]/g, '?');
			return `${name.slice(0, 40)} ${kind(v)}`;
		})
		.join(', ');
}

/**
 * What could not be read of a server, told in the log: a game update that renames a field shows
 * here, where otherwise the server looks alive and the field is merely never there. Names and kinds
 * only (shapeOf). For each kind of thing a server is told once an hour, and ten servers in all, so
 * that whoever holds a feed token, and chooses what they post, cannot fill the log, and one thing
 * missing everywhere (players are read every few seconds) does not hide another.
 */
const told = new Map<string, Map<string, number>>();
const TELL_EVERY_MS = 3600_000;
const MAX_LINES = 10;
export function tellUnread(
	serverId: string,
	what: RenamedIn,
	shape: string,
	now = Date.now()
): void {
	const lines = told.get(what) ?? new Map<string, number>();
	told.set(what, lines);
	for (const [id, at] of lines) if (now - at >= TELL_EVERY_MS) lines.delete(id);
	if (lines.has(serverId) || lines.size >= MAX_LINES) return;
	lines.set(serverId, now);
	console.warn(
		`[warcon] renamed fields: server ${serverId} sends ${what} that cannot be read, the fields: ${shape}`
	);
}

/**
 * Tells of an answer with a field under a scrambled name not known here: the answer's own fields
 * and those of the first of its rows.
 */
export function noteStrange(
	serverId: string,
	what: RenamedIn,
	answer: unknown,
	rows: unknown
): void {
	const first = Array.isArray(rows) ? rows[0] : null;
	for (const o of [answer, first])
		if (o && typeof o === 'object' && hasStrangeName(o)) tellUnread(serverId, what, shapeOf(o));
}
