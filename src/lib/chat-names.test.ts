// An organisation's names in chat: what a save may hold, how it is kept, and how a weather, mode or
// modifier is then called.
import { describe, expect, test } from 'bun:test';
import {
	chatNameRows,
	chatNamesKey,
	cleanChatNames,
	KNOWN_CHAT_NAMES,
	MAX_CHAT_NAME,
	MAX_CHAT_NAMES,
	modeLine,
	modeName,
	modifierName,
	modifierNames,
	NO_CHAT_NAMES,
	storedChatNames,
	weatherName
} from './chat-names';

const SPANISH = {
	weather: { DayLateRain: 'Lluvia', DayClear: 'Despejado', None: 'Sin definir' },
	modes: { KOTH: 'Rey de la Colina' },
	modifiers: { KOTH_InfantryOnly: 'Solo infantería', LimitedGear: 'Equipo limitado' }
};
const refused = (raw: unknown): string => {
	try {
		cleanChatNames(raw);
		return '';
	} catch (err) {
		return (err as Error).message;
	}
};

describe('names as an owner saves them', () => {
	test("kept by the id in lower case, a modifier without the mode's prefix, every KOTH mode as one", () => {
		expect(cleanChatNames(SPANISH)).toEqual({
			weather: { daylaterain: 'Lluvia', dayclear: 'Despejado', none: 'Sin definir' },
			modes: { koth: 'Rey de la Colina' },
			modifiers: { infantryonly: 'Solo infantería', limitedgear: 'Equipo limitado' }
		});
		expect(cleanChatNames({ modes: { Moscow_KOTH_01: 'KOTH' } })).toEqual({
			weather: {},
			modes: { koth: 'KOTH' },
			modifiers: {}
		});
		// a group left out, or null, names nothing
		expect(cleanChatNames({})).toEqual({ weather: {}, modes: {}, modifiers: {} });
		expect(cleanChatNames({ weather: null })).toEqual({ weather: {}, modes: {}, modifiers: {} });
	});

	test("a blank name is the game's and is not kept; each name is one line, cut to its cap", () => {
		expect(
			cleanChatNames({
				weather: { DayClear: '   ', DayLateRain: ' Lluvia\n fuerte\t' },
				modifiers: { Hardcore: 'x'.repeat(40) }
			})
		).toEqual({
			weather: { daylaterain: 'Lluvia fuerte' },
			modes: {},
			modifiers: { hardcore: 'x'.repeat(MAX_CHAT_NAME) }
		});
		// never half an emoji at the cut; half of one elsewhere is the replacement character
		const at = 'y'.repeat(MAX_CHAT_NAME - 1) + '🌧';
		expect(cleanChatNames({ weather: { DayLateRain: at } }).weather.daylaterain).toBe(
			'y'.repeat(MAX_CHAT_NAME - 1)
		);
		expect(cleanChatNames({ weather: { DayLateRain: 'a\uD800b' } }).weather.daylaterain).toBe(
			'a�b'
		);
		// null is a blank box; anything else that is not text is refused
		expect(cleanChatNames({ weather: { DayLateRain: null } }).weather).toEqual({});
	});

	test('what is not names is refused, in a sentence', () => {
		for (const bad of [null, 'Lluvia', ['Lluvia'], 3])
			expect({ bad, why: refused(bad) }).toEqual({
				bad,
				why: expect.stringMatching(/Send the names/)
			});
		expect(refused({ lightings: {} })).toMatch(/not one of weather, modes and modifiers/);
		expect(refused({ weather: ['Lluvia'] })).toMatch(/Send weather as ids/);
		expect(refused({ weather: 'Lluvia' })).toMatch(/Send weather as ids/);
		for (const id of ['Day Late Rain', '__proto__', '-x', 'a/b', 'x'.repeat(65)])
			expect({ id, why: refused({ weather: { [id]: 'x' } }) }).toEqual({
				id,
				why: expect.stringMatching(/not an id the game gives/)
			});
		expect(refused({ modifiers: { KOTH_: 'x' } })).toMatch(/not an id the game gives/);
		for (const value of [7, true, {}, ['Lluvia']])
			expect({ value, why: refused({ weather: { DayLateRain: value } }) }).toEqual({
				value,
				why: 'The name for "DayLateRain" is not text.'
			});
		// a modifier sent as a game mode would rename King of the Hill (its id holds KOTH)
		for (const id of ['KOTH_InfantryOnly', 'KOTH_LimitedGear', 'LimitedGear'])
			expect({ id, why: refused({ modes: { [id]: 'Solo infantería' } }) }).toEqual({
				id,
				why: `"${id}" is a modifier: name it under modifiers.`
			});
		expect(cleanChatNames({ modes: { Bakurani_KOTH_02: 'Rey' } }).modes).toEqual({ koth: 'Rey' });
	});

	test('an organisation keeps at most sixty', () => {
		const many = (n: number) =>
			Object.fromEntries(Array.from({ length: n }, (_, i) => [`Light${i}`, `L${i}`]));
		expect(Object.keys(cleanChatNames({ weather: many(MAX_CHAT_NAMES) }).weather)).toHaveLength(
			MAX_CHAT_NAMES
		);
		expect(refused({ weather: many(MAX_CHAT_NAMES + 1) })).toMatch(/at most 60/);
		// blanks do not count
		expect(refused({ weather: { ...many(MAX_CHAT_NAMES), Extra: ' ' } })).toBe('');
	});

	test('a name an object has of its own is a name like any other', () => {
		const names = cleanChatNames({ weather: { constructor: 'Hecho' } });
		expect(names.weather).toEqual({ constructor: 'Hecho' });
		expect(weatherName(names, 'constructor')).toBe('Hecho');
		// and with none given it is the game's, not Object's
		expect(weatherName(NO_CHAT_NAMES, 'constructor')).toBe('constructor');
		expect(modifierName(NO_CHAT_NAMES, 'toString')).toBe('to String');
	});

	test('stored names are read leaving out what would not save', () => {
		expect(storedChatNames(null)).toEqual(NO_CHAT_NAMES);
		expect(storedChatNames('x')).toEqual(NO_CHAT_NAMES);
		expect(storedChatNames([])).toEqual(NO_CHAT_NAMES);
		expect(
			storedChatNames({
				weather: { daylaterain: 'Lluvia', 'bad key': 'x', dayclear: '' },
				modes: ['x'],
				modifiers: { hardcore: 'Duro\nde verdad' },
				other: { x: 'y' }
			})
		).toEqual({
			weather: { daylaterain: 'Lluvia' },
			modes: {},
			modifiers: { hardcore: 'Duro de verdad' }
		});
	});

	test('two lists say the same whatever order their names come in', () => {
		const a = cleanChatNames(SPANISH);
		const b = storedChatNames(
			JSON.parse(
				JSON.stringify({
					modifiers: { limitedgear: 'Equipo limitado', infantryonly: 'Solo infantería' },
					weather: { none: 'Sin definir', dayclear: 'Despejado', daylaterain: 'Lluvia' },
					modes: { koth: 'Rey de la Colina' }
				})
			)
		);
		expect(chatNamesKey(a)).toBe(chatNamesKey(b));
		expect(chatNamesKey(a)).not.toBe(chatNamesKey(NO_CHAT_NAMES));
	});
});

describe('a weather, mode or modifier as players read it', () => {
	const names = cleanChatNames(SPANISH);

	test("the organisation's name, else the game's id made readable", () => {
		expect(weatherName(names, 'DayLateRain')).toBe('Lluvia');
		expect(weatherName(names, 'daylaterain')).toBe('Lluvia');
		expect(weatherName(names, 'DayLateGrayFog')).toBe('Day Late Gray Fog');
		expect(weatherName(NO_CHAT_NAMES, 'DayLateRain')).toBe('Day Late Rain');
		// an entry that names no lighting
		for (const none of ['', '  ', 'None', 'nOnE', null, undefined]) {
			expect(weatherName(names, none)).toBe('Sin definir');
			expect(weatherName(NO_CHAT_NAMES, none)).toBe('Unspecified');
		}
		expect(modifierName(names, 'KOTH_InfantryOnly')).toBe('Solo infantería');
		expect(modifierName(names, 'InfantryOnly')).toBe('Solo infantería');
		expect(modifierName(names, 'KOTH_Hardcore')).toBe('Hardcore');
		expect(modeName(names, 'Bakurani_KOTH_02')).toBe('Rey de la Colina');
		expect(modeName(NO_CHAT_NAMES, 'Moscow_KOTH_01')).toBe('King of the Hill');
		expect(modeName(names, 'Capture_Flag')).toBe('Capture Flag');
	});

	test('Limited Gear under either of its ids is one modifier', () => {
		expect(modifierNames(names, ['KOTH_LimitedGear', 'LimitedGear', 'KOTH_Hardcore'])).toEqual([
			'Equipo limitado',
			'Hardcore'
		]);
		expect(modeLine(names, ['Moscow_KOTH_01', 'KOTH_LimitedGear', 'LimitedGear'])).toBe(
			'Equipo limitado'
		);
	});

	test('how an entry is played: its modifiers, or the game mode where it has none', () => {
		expect(modeLine(NO_CHAT_NAMES, ['Moscow_KOTH_01', 'KOTH_InfantryOnly'])).toBe('Infantry Only');
		expect(
			modeLine(names, ['Bakurani_KOTH_01', 'KOTH_InfantryOnly', 'KOTH_Hardcore', 'LimitedGear'])
		).toBe('Solo infantería + Hardcore + Equipo limitado');
		// a modifier with no mode named says the modifier
		expect(modeLine(names, ['KOTH_Hardcore'])).toBe('Hardcore');
		// a plain match: the mode, by the organisation's name for it where it has one
		expect(modeLine(NO_CHAT_NAMES, ['Moscow_KOTH_01'])).toBe('King of the Hill');
		expect(modeLine(names, ['Madrid_KOTH_01'])).toBe('Rey de la Colina');
		expect(modeLine(names, ['Capture_Flag'])).toBe('Capture Flag');
		expect(modeLine(names, [])).toBe('');
	});
});

describe("the editor's rows", () => {
	test("the game's lightings, none, the mode and the modifiers, then any other named", () => {
		expect(chatNameRows(NO_CHAT_NAMES)).toEqual([...KNOWN_CHAT_NAMES]);
		expect(KNOWN_CHAT_NAMES.filter((r) => r.group === 'weather')).toHaveLength(10);
		expect(KNOWN_CHAT_NAMES.find((r) => r.key === 'daylaterain')?.game).toBe('Day Late Rain');
		expect(KNOWN_CHAT_NAMES.find((r) => r.key === 'none')).toMatchObject({
			game: 'Unspecified',
			label: 'None set'
		});
		const rows = chatNameRows(cleanChatNames({ weather: { DaySnow: 'Nieve', DayClear: 'Sol' } }));
		expect(rows.slice(0, 11).map((r) => r.key)).toEqual([
			'daystartclear',
			'dayearlyclear',
			'dayearlyfog',
			'dayclear',
			'daylateclear',
			'daylategray',
			'daylategrayfog',
			'dayendclear',
			'daylaterain',
			'none',
			'daysnow'
		]);
		expect(rows).toHaveLength(KNOWN_CHAT_NAMES.length + 1);
	});
});
