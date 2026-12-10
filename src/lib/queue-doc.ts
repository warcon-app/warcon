// Queue priority: the tiers of a game's join queue, as its config document holds them (0.3.3 on).
// The list QueuePlayerPriorities of [/Script/WDGame.WDGameSession] has one entry a player,
// `(Tier=1,SteamId="76561198000000001")`. When the server is full, tier 1 is let in first, then tiers
// 2 to 5, then everyone else, first come first served within a tier; whoever holds a reserved slot
// goes ahead of them all. The game takes a change at once. From the patch notes and the WARDOGS
// team's own reference, 2026-12-10.
import { getArray, parseIni, setArrayInText } from './config-doc';
import { S_SESSION } from './config-fields';

export const QUEUE_KEY = 'QueuePlayerPriorities';
/** The tiers there are, the first let in first. */
export const TIERS = [1, 2, 3, 4, 5] as const;
export type Tier = (typeof TIERS)[number];
/** The most players the game takes on one server's list. */
export const MAX_QUEUE = 10_000;

export const isTier = (v: unknown): v is Tier => (TIERS as readonly unknown[]).includes(v);

export interface QueueEntry {
	steamId: string;
	tier: Tier;
}

export const formatQueueEntry = (e: QueueEntry): string =>
	`(Tier=${e.tier},SteamId="${e.steamId}")`;

/** One entry of the list as the file has it, or null for a line that names no SteamID64 and tier. */
export function parseQueueEntry(value: string): QueueEntry | null {
	const fields: Record<string, string> = {};
	for (const m of value.matchAll(/(\w+)\s*=\s*(?:"([^"]*)"|([^,)]*))/g))
		fields[m[1].toLowerCase()] = (m[2] ?? m[3] ?? '').trim();
	const steamId = fields.steamid ?? '';
	const tier = /^\d$/.test(fields.tier ?? '') ? Number(fields.tier) : 0;
	return /^\d{17}$/.test(steamId) && isTier(tier) ? { steamId, tier } : null;
}

const asWritten = (value: string): string => value;
const entriesOf = (text: string): string[] =>
	getArray(parseIni(text), S_SESSION, QUEUE_KEY, asWritten);

/** Every player's tier in the document; one listed more than once has the best, as the game says. */
export function queueFromText(text: string): Map<string, Tier> {
	const out = new Map<string, Tier>();
	for (const raw of entriesOf(text)) {
		const e = parseQueueEntry(raw);
		if (e && e.tier < (out.get(e.steamId) ?? Infinity)) out.set(e.steamId, e.tier);
	}
	return out;
}

/**
 * The document with these players' tiers set, and the players of `remove` off its list. Every other
 * entry keeps its line as it was written; nothing else in the file is touched.
 */
export function queueIntoText(
	text: string,
	set: ReadonlyMap<string, Tier>,
	remove: ReadonlySet<string> = new Set()
): string {
	const others = entriesOf(text).filter((raw) => {
		const id = parseQueueEntry(raw)?.steamId;
		return !id || !(set.has(id) || remove.has(id));
	});
	const ours = [...set].map(([steamId, tier]) => formatQueueEntry({ steamId, tier }));
	return setArrayInText(text, S_SESSION, QUEUE_KEY, [...others, ...ours], asWritten);
}
