// The organisation's names in chat: what the panel calls each weather (lighting), the game mode and
// each modifier in the lines its rules say in game, in place of the game's own English names. A
// Spanish-speaking community can have a Map vote offer "Sabatulo (Lluvia)". Only the words players
// read change: nothing here reaches the game's settings, a rotation or the panel's own pages.
// Shared by the owners' editor, the server's check of what an owner saves, and the rules that say
// them (the Map vote's options, tally and {weather}; a Chat command's {next_weather} and
// {next_mode}).
import { isMod, modKey, prettify } from './format';
import { oneLine } from './saved-messages';

/** An organisation's names, each group by the id it names in lower case; a missing one is the game's. */
export interface ChatNames {
	/** by lighting id ("daylaterain"); `none` for an entry that names no lighting */
	weather: Readonly<Record<string, string>>;
	/** `koth` for King of the Hill (every map's mode has its own id), else the mode's id */
	modes: Readonly<Record<string, string>>;
	/** by the modifier with or without the mode's prefix (`modKey`: "limitedgear") */
	modifiers: Readonly<Record<string, string>>;
}

export type ChatNameGroup = keyof ChatNames;
export const CHAT_NAME_GROUPS: readonly ChatNameGroup[] = ['weather', 'modes', 'modifiers'];

/** The game's names, which an organisation that has named nothing keeps. */
export const NO_CHAT_NAMES: ChatNames = Object.freeze({
	weather: Object.freeze({}),
	modes: Object.freeze({}),
	modifiers: Object.freeze({})
});

/** A name is a word or two in a chat line: the longest of the game's is "Day Late Gray Fog". */
export const MAX_CHAT_NAME = 32;
/** More than the game has (nine lightings, one mode, three modifiers), with room for new ones. */
export const MAX_CHAT_NAMES = 60;
/** What an entry that names no lighting is called where its weather is asked for. */
export const NO_WEATHER = 'Unspecified';
/** The key of that entry's weather. */
export const NO_WEATHER_KEY = 'none';
/** The key every King of the Hill id shares (`Moscow_KOTH_01`, `Bakurani_KOTH_02`, ...). */
export const KOTH_KEY = 'koth';

/** An id as the game gives them, in lower case: a letter or digit first, so never `__proto__`. */
const KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

/** The key a lighting is named under: its id in lower case, `none` for none. */
export const weatherKey = (lighting: string | null | undefined): string => {
	const id = String(lighting ?? '')
		.trim()
		.toLowerCase();
	return id || NO_WEATHER_KEY;
};
/** The key a game mode is named under: `koth` for any King of the Hill id. */
export const modeKey = (id: string): string =>
	/koth/i.test(id) ? KOTH_KEY : id.trim().toLowerCase();

/** What the editor offers to name, in the order the game lists them, with the game's own name. */
export interface ChatNameRow {
	group: ChatNameGroup;
	key: string;
	/** what the game's name is, said where the organisation has none */
	game: string;
	/** what the editor calls the row, where that is not the game's name */
	label?: string;
}

/** The game's lightings (the nine of Season 3; a server lists the ones it allows). */
const LIGHTINGS = [
	'DayStartClear',
	'DayEarlyClear',
	'DayEarlyFog',
	'DayClear',
	'DayLateClear',
	'DayLateGray',
	'DayLateGrayFog',
	'DayEndClear',
	'DayLateRain'
];

export const KNOWN_CHAT_NAMES: readonly ChatNameRow[] = [
	...LIGHTINGS.map((id) => ({
		group: 'weather' as const,
		key: weatherKey(id),
		game: prettify(id)
	})),
	{ group: 'weather', key: NO_WEATHER_KEY, game: NO_WEATHER, label: 'None set' },
	{ group: 'modes', key: KOTH_KEY, game: 'King of the Hill' },
	...['InfantryOnly', 'Hardcore', 'LimitedGear'].map((id) => ({
		group: 'modifiers' as const,
		key: modKey(id),
		game: prettify(id)
	}))
];

/** The rows to show: the game's, then any other an organisation has named (a lighting added since). */
export function chatNameRows(names: ChatNames): ChatNameRow[] {
	const rows: ChatNameRow[] = [];
	for (const group of CHAT_NAME_GROUPS) {
		const known = KNOWN_CHAT_NAMES.filter((r) => r.group === group);
		rows.push(...known);
		for (const key of Object.keys(names[group]))
			if (!known.some((r) => r.key === key)) rows.push({ group, key, game: key });
	}
	return rows;
}

/** The name kept for a key, never one an object has of its own (`constructor`). */
const own = (group: Readonly<Record<string, string>>, key: string): string =>
	Object.hasOwn(group, key) && typeof group[key] === 'string' ? group[key] : '';

/** Whether an entry names a lighting: the game's `None` and a blank are none. */
export const namesWeather = (lighting: string | null | undefined): boolean =>
	weatherKey(lighting) !== NO_WEATHER_KEY;

/** A lighting as the organisation calls it, else the game's id made readable ("Day Late Rain"). */
export function weatherName(names: ChatNames, lighting: string | null | undefined): string {
	const key = weatherKey(lighting);
	const named = own(names.weather, key);
	if (named) return named;
	return key === NO_WEATHER_KEY ? NO_WEATHER : oneLine(prettify(String(lighting)), 100);
}

/** A modifier as the organisation calls it, else as players know it ("Infantry Only"). */
export const modifierName = (names: ChatNames, id: string): string =>
	own(names.modifiers, modKey(id)) || oneLine(prettify(id.replace(/^KOTH_/i, '')), 100);

/** A game mode as the organisation calls it, else as players know it ("King of the Hill"). */
export function modeName(names: ChatNames, id: string): string {
	const key = modeKey(id);
	return (
		own(names.modes, key) || (key === KOTH_KEY ? 'King of the Hill' : oneLine(prettify(id), 100))
	);
}

/** An entry's modifiers, each once (Limited Gear has two ids), as the organisation calls them. */
export function modifierNames(names: ChatNames, experiences: readonly string[]): string[] {
	const one = new Map<string, string>();
	for (const id of experiences.filter(isMod))
		if (!one.has(modKey(id))) one.set(modKey(id), modifierName(names, id));
	return [...one.values()];
}

/**
 * How an entry is played, as a next-map reply says it: its modifiers ("Infantry Only + Limited
 * Gear"), or its game mode where it has none ("King of the Hill"). Every map is King of the Hill,
 * so the mode would only repeat itself beside a modifier; an organisation's name for it is what a
 * plain match is called. '' for an entry that names neither.
 */
export function modeLine(names: ChatNames, experiences: readonly string[]): string {
	const modifiers = modifierNames(names, experiences);
	if (modifiers.length) return modifiers.join(' + ');
	return [...new Set(experiences.filter((id) => !isMod(id)).map((id) => modeName(names, id)))].join(
		' + '
	);
}

// ---- what an owner saves ----------------------------------------------------------------------

/** The key a group gives an id, or '' where it names nothing (a modifier is no game mode). */
const keyIn = (group: ChatNameGroup, id: string): string => {
	if (group === 'modes' && isMod(id)) return '';
	const key =
		group === 'weather'
			? weatherKey(id)
			: group === 'modes'
				? modeKey(id)
				: modKey(id.trim()).toLowerCase();
	return KEY.test(key) ? key : '';
};

/**
 * Names as sent (`{ weather: { DayLateRain: "Lluvia" }, modes: {...}, modifiers: {...} }`), each
 * on one line and cut to its cap, keyed as they are kept; a blank name is the game's and is left
 * out. Throws a sentence for what cannot be saved.
 */
export function cleanChatNames(raw: unknown): ChatNames {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw))
		throw new Error('Send the names as weather, modes and modifiers, each an id with its name.');
	const given = raw as Record<string, unknown>;
	const stray = Object.keys(given).find(
		(k) => !(CHAT_NAME_GROUPS as readonly string[]).includes(k)
	);
	if (stray !== undefined)
		throw new Error(`"${oneLine(stray, 40)}" is not one of weather, modes and modifiers.`);
	const out = { weather: {}, modes: {}, modifiers: {} } as Record<
		ChatNameGroup,
		Record<string, string>
	>;
	let count = 0;
	for (const group of CHAT_NAME_GROUPS) {
		const list = given[group];
		if (list === undefined || list === null) continue;
		if (typeof list !== 'object' || Array.isArray(list))
			throw new Error(`Send ${group} as ids, each with its name.`);
		for (const [id, value] of Object.entries(list as Record<string, unknown>)) {
			const key = keyIn(group, id);
			if (!key)
				throw new Error(
					group === 'modes' && isMod(id)
						? `"${oneLine(id, 40)}" is a modifier: name it under modifiers.`
						: `"${oneLine(id, 40)}" is not an id the game gives.`
				);
			if (value !== null && value !== undefined && typeof value !== 'string')
				throw new Error(`The name for "${oneLine(id, 40)}" is not text.`);
			const name = oneLine(value, MAX_CHAT_NAME);
			if (!name) continue;
			if (!Object.hasOwn(out[group], key)) count++;
			out[group][key] = name;
		}
	}
	if (count > MAX_CHAT_NAMES)
		throw new Error(`An organisation keeps at most ${MAX_CHAT_NAMES} names.`);
	return out;
}

/** Stored names, trusted but read defensively: anything that would not save is left out. */
export function storedChatNames(raw: unknown): ChatNames {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return NO_CHAT_NAMES;
	const given = raw as Record<string, unknown>;
	const out = { weather: {}, modes: {}, modifiers: {} } as Record<
		ChatNameGroup,
		Record<string, string>
	>;
	let count = 0;
	for (const group of CHAT_NAME_GROUPS) {
		const list = Object.hasOwn(given, group) ? given[group] : null;
		if (!list || typeof list !== 'object' || Array.isArray(list)) continue;
		for (const [key, value] of Object.entries(list as Record<string, unknown>)) {
			const name = oneLine(value, MAX_CHAT_NAME);
			if (!KEY.test(key) || !name || count >= MAX_CHAT_NAMES || Object.hasOwn(out[group], key))
				continue;
			out[group][key] = name;
			count++;
		}
	}
	return out;
}

/** The names as one text whatever order their keys come in (jsonb keeps an order of its own). */
export const chatNamesKey = (names: ChatNames): string =>
	JSON.stringify(
		CHAT_NAME_GROUPS.map((g) =>
			Object.entries(names[g]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		)
	);

/** How many names an organisation has given. */
export const chatNameCount = (names: ChatNames): number =>
	CHAT_NAME_GROUPS.reduce((n, g) => n + Object.keys(names[g]).length, 0);
