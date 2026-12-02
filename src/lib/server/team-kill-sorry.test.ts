// A Team kill limit's sorry, the pure part: what its settings take, and what the worker remembers.
// A sorry takes back the player's latest team kill under the rule if it came in within the rule's
// seconds and they have one left this match; a new match gives them every one again. The memory
// holds team kills and counts, never what was typed.
import { afterEach, describe, expect, test } from 'bun:test';
import { MAX_CHAT } from '$lib/chat';
import { SORRY_DEFAULTS, SORRY_LIMITS } from '$lib/chat-commands';
import { MESSAGE_RULES, unfilled } from '$lib/placeholders';
import {
	forgetSorries,
	noteCount,
	noteTeamKills,
	saySorry,
	dropHeld,
	sorryMemoryOf,
	sorryOn,
	sorryVars,
	sorryWhispers,
	takenBack,
	teamKillWhispers,
	tellsSorry,
	validateSorry
} from './team-kill-sorry';
import { validateConfig, type TeamKillConfig } from './trigger-rules';
import {
	chatStep,
	chatWords,
	listedWords,
	newChatTracks,
	readsChatRule,
	wordClash,
	wordsOf,
	type ChatRule
} from './chat-rules';
import type { ChatLine } from '$lib/chat-read';

const S = 'server-1';
const R = 'rule-1';
const A = '76561198000000901';
const B = '76561198000000902';
const MATCH = 7;
const T0 = 1_000_000;
const cfg = { sorryPerMatch: 2, sorrySeconds: 60 };
const kill = (steamId: string, n: number) => ({ steamId, eventId: `e${n}`, victim: `Mate ${n}` });

afterEach(() => forgetSorries());

describe('settings', () => {
	test('a rule saved before sorry existed has none, and reads no chat', () => {
		const c = validateConfig('team_kill', { warnAt: 1, kickAt: 3 }) as TeamKillConfig;
		expect(c.sorryWords).toEqual([]);
		expect(sorryOn(c)).toBe(false);
		expect(readsChatRule('team_kill', c)).toBe(false);
		// and its texts are there for when it is switched on
		expect(c.sorryHint).toBe(SORRY_DEFAULTS.hint);
		expect(c.sorryReply).toBe(SORRY_DEFAULTS.reply);
		expect(c.sorryRefused).toBe(SORRY_DEFAULTS.refused);
		expect([c.sorryPerMatch, c.sorrySeconds]).toEqual([
			SORRY_DEFAULTS.perMatch,
			SORRY_DEFAULTS.seconds
		]);
	});

	test('words as typed: "!", case, commas and repeats do not matter; no words is no sorry', () => {
		expect(validateSorry({ sorryWords: '!Sorry, sry sorry' }).sorryWords).toEqual(['sorry', 'sry']);
		expect(validateSorry({ sorryWords: ['tk', 'oops'] }).sorryWords).toEqual(['tk', 'oops']);
		expect(validateSorry({ sorryWords: '' }).sorryWords).toEqual([]);
		expect(validateSorry({ sorryWords: [] }).sorryWords).toEqual([]);
		expect(() => validateSorry({ sorryWords: 'sorry m8!' })).toThrow('is not a word');
		expect(() => validateSorry({ sorryWords: 'a b c d e' })).toThrow(
			`at most ${SORRY_LIMITS.words} words`
		);
		const on = validateConfig('team_kill', {
			warnAt: 1,
			sorryWords: 'sorry'
		}) as TeamKillConfig;
		expect(readsChatRule('team_kill', on)).toBe(true);
		// as sent, before it is validated, any word at all is a sorry: the capability checks read it so
		expect(sorryOn({ sorryWords: 'sorry' })).toBe(true);
		expect(sorryOn({ sorryWords: '!!!' })).toBe(true);
		expect(sorryOn({ sorryWords: [7] })).toBe(true);
		// anything sent but nothing: a number or a yes is taken as words by validation, or refused
		expect(sorryOn({ sorryWords: 5 })).toBe(true);
		expect(sorryOn({ sorryWords: true })).toBe(true);
		expect(sorryOn({ sorryWords: null })).toBe(false);
		expect(() => validateSorry({ sorryWords: true })).toThrow('as text');
		expect(() => validateSorry({ sorryWords: 5 })).toThrow('as text');
		expect(() => validateSorry({ sorryWords: [5] })).toThrow('is not a word');
		expect(sorryWhispers({ sorryHint: '', sorryReply: 5, sorryRefused: '' })).toBe(true);
		expect(sorryWhispers({ sorryHint: null, sorryReply: null, sorryRefused: '' })).toBe(false);
		expect(sorryOn({ sorryWords: '  ' })).toBe(false);
		expect(sorryOn({ sorryWords: [''] })).toBe(false);
		expect(sorryOn({})).toBe(false);
		expect(sorryWhispers({})).toBe(true);
		expect(sorryWhispers({ sorryHint: '', sorryReply: '', sorryRefused: ' ' })).toBe(false);
		expect(sorryWhispers({ sorryHint: '', sorryReply: '', sorryRefused: 'x' })).toBe(true);
		// the hint is a whisper too, and absent it is the usual one
		expect(sorryWhispers({ sorryReply: '', sorryRefused: '' })).toBe(true);
		expect(sorryWhispers({ sorryHint: 'x', sorryReply: '', sorryRefused: '' })).toBe(true);
	});

	test('limits are kept within bounds; blank texts are none, absent ones the usual', () => {
		const c = validateSorry({
			sorryWords: 'sorry',
			sorryPerMatch: 99,
			sorrySeconds: 1,
			sorryReply: '',
			sorryRefused: `${'x'.repeat(MAX_CHAT + 50)}\nmore`
		});
		expect([c.sorryPerMatch, c.sorrySeconds]).toEqual([
			SORRY_LIMITS.perMatch.max,
			SORRY_LIMITS.seconds.min
		]);
		expect(c.sorryReply).toBe('');
		expect(c.sorryRefused.length).toBeLessThanOrEqual(MAX_CHAT);
		expect(c.sorryRefused).not.toContain('\n');
		expect(validateSorry({ sorryWords: 'sorry', sorryPerMatch: 0 }).sorryPerMatch).toBe(1);
	});

	test('the default texts fill every placeholder they name', () => {
		expect(MESSAGE_RULES.team_kill?.fields).toEqual(
			expect.arrayContaining(['sorryReply', 'sorryRefused'])
		);
		expect(
			unfilled([SORRY_DEFAULTS.hint, SORRY_DEFAULTS.reply, SORRY_DEFAULTS.refused], 'team_kill')
		).toEqual([]);
	});

	test('{sorries} and {seconds} from the settings; {left} only where it is given (a sorry whisper)', () => {
		expect(sorryVars({ sorryWords: ['sorry'], ...cfg })).toEqual({
			command: '!sorry',
			sorries: 2,
			seconds: 60,
			left: '…'
		});
		expect(sorryVars({ sorryWords: ['sorry'], ...cfg }, 1)).toEqual({
			command: '!sorry',
			sorries: 2,
			seconds: 60,
			left: 1
		});
		expect(sorryVars({ sorryWords: [], ...cfg })).toEqual({
			command: '',
			sorries: 0,
			seconds: 0,
			left: '…'
		});
	});

	test('the hint: alone below the warning, after it with it, two whispers where both do not fit, none with a kick', () => {
		const W = 'Careful: team kill.';
		const H = 'Type !sorry within 60 s if it was an accident.';
		expect(teamKillWhispers(null, W, H, false)).toEqual([H]);
		expect(teamKillWhispers(null, W, '', false)).toEqual([]);
		expect(teamKillWhispers('warn', W, H, false)).toEqual([`${W} ${H}`]);
		expect(teamKillWhispers('warn', W, '', false)).toEqual([W]);
		// a warning that already tells them is sent as it is
		expect(teamKillWhispers('warn', W, H, true)).toEqual([W]);
		const long = 'w'.repeat(MAX_CHAT - 10);
		expect(teamKillWhispers('warn', long, H, false)).toEqual([long, H]);
		expect(teamKillWhispers('kick', W, H, false)).toEqual([]);
	});

	test('a warning tells them how to say sorry when it names {command} or a sorry word', () => {
		const c = { sorryWords: ['sorry', 'sry'] };
		expect(tellsSorry('Type {COMMAND} now', c)).toBe(true);
		expect(tellsSorry('type !Sorry if it was an accident', c)).toBe(true);
		expect(tellsSorry('or !sry', c)).toBe(true);
		expect(tellsSorry('say sorry to your mate', c)).toBe(false);
		expect(tellsSorry('!sorryboy', c)).toBe(false);
		expect(tellsSorry('!sorry', { sorryWords: [] })).toBe(false);
	});
});

describe('the words', () => {
	const tk = (id: string, words: string[]): ChatRule => ({
		id,
		name: `TK ${id}`,
		kind: 'team_kill',
		config: {
			warnAt: 1,
			warnMessage: '',
			kickAt: 0,
			kickReason: '',
			sorryWords: words,
			sorryReply: SORRY_DEFAULTS.reply,
			sorryRefused: SORRY_DEFAULTS.refused
		}
	});
	const command = (id: string, word: string): ChatRule => ({
		id,
		name: `Command ${id}`,
		kind: 'chat_command',
		config: { command: word, aliases: [], replies: ['x'], to: 'player', cooldownSeconds: 0 }
	});

	test("a Team kill limit's sorry words are the server's: a Chat command cannot take them", () => {
		expect(chatWords('team_kill', tk('t', ['sorry', 'sry']).config)).toEqual(['sorry', 'sry']);
		expect(wordClash(command('c', 'sry'), [tk('t', ['sorry', 'sry'])])).toEqual({
			word: 'sry',
			rule: 'TK t'
		});
		expect(wordClash(tk('t', ['sorry']), [command('c', 'sorry')])?.word).toBe('sorry');
		expect(wordClash(tk('t', []), [command('c', 'sorry')])).toBeNull();
	});

	test('{commands} lists its first word only', () => {
		expect(listedWords([command('c', 'rules'), tk('t', ['sorry', 'sry'])])).toEqual([
			'rules',
			'sorry'
		]);
	});

	test('a sorry is taken whatever the budget; only its whisper back needs one', () => {
		const rules = [tk('t', ['sorry'])];
		const line = (seq: number, text: string): ChatLine => ({
			seq,
			at: null,
			channel: 'Team',
			faction: 'RED',
			steamId: A,
			name: 'Night Owl',
			hiddenName: '',
			anonymous: false,
			text,
			typed: null,
			ping: false
		});
		const withBudget = chatStep(wordsOf(rules), newChatTracks(), [line(1, '!sorry mate')], T0, 1);
		expect(withBudget.acts.map((a) => [a.type, a.sends])).toEqual([['sorry', 1]]);
		const without = chatStep(wordsOf(rules), newChatTracks(), [line(1, '!SORRY')], T0, 0);
		expect(without.acts.map((a) => [a.type, a.sends])).toEqual([['sorry', 0]]);
		// with nothing to whisper back, nothing is sent
		const silent = chatStep(
			wordsOf([
				{
					...rules[0],
					config: { ...rules[0].config, sorryReply: '', sorryRefused: '' } as TeamKillConfig
				}
			]),
			newChatTracks(),
			[line(1, '!sorry')],
			T0,
			8
		);
		expect(silent.acts.map((a) => [a.type, a.sends])).toEqual([['sorry', 0]]);
	});
});

describe("the worker's memory", () => {
	test('nothing held: nothing to take back, every sorry left', () => {
		expect(saySorry(S, R, cfg, A, T0)).toEqual({ taken: null, left: 2, count: null });
		expect(sorryMemoryOf(R, A)).toBeUndefined();
	});

	test("the latest team kill is taken back, once each, up to the rule's number a match", () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1), kill(A, 2), kill(A, 3)], 60_000, T0);
		noteCount(R, A, 3);
		// the count is every team kill of the match: a sorry changes what the rule does, not that
		expect(saySorry(S, R, cfg, A, T0 + 5_000)).toEqual({
			taken: { victim: 'Mate 3' },
			left: 1,
			count: 3
		});
		expect(saySorry(S, R, cfg, A, T0 + 6_000)).toEqual({
			taken: { victim: 'Mate 2' },
			left: 0,
			count: 3
		});
		// none left this match
		expect(saySorry(S, R, cfg, A, T0 + 7_000)).toEqual({ taken: null, left: 0, count: 3 });
		expect(takenBack(R, A, MATCH)).toBe(2);
		// another match's count is not this one's
		expect(takenBack(R, A, MATCH + 1)).toBe(0);
		// nor another player's, or another rule's
		expect(takenBack(R, B, MATCH)).toBe(0);
		expect(takenBack('rule-2', A, MATCH)).toBe(0);
	});

	test('too late: a team kill older than the seconds is not taken back, and costs no sorry', () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1)], 60_000, T0);
		expect(saySorry(S, R, cfg, A, T0 + 60_001).taken).toBeNull();
		expect(takenBack(R, A, MATCH)).toBe(0);
		// a newer one is
		noteTeamKills(S, R, MATCH, [kill(A, 2)], 60_000, T0 + 61_000);
		expect(saySorry(S, R, cfg, A, T0 + 62_000).taken).toEqual({ victim: 'Mate 2' });
	});

	test("a new match gives every sorry back and drops the last match's team kills", () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1), kill(A, 2)], 60_000, T0);
		saySorry(S, R, cfg, A, T0 + 1_000);
		saySorry(S, R, cfg, A, T0 + 1_000);
		expect(takenBack(R, A, MATCH)).toBe(2);
		noteTeamKills(S, R, MATCH + 1, [kill(A, 3)], 60_000, T0 + 2_000);
		expect(takenBack(R, A, MATCH + 1)).toBe(0);
		expect(sorryMemoryOf(R, A)?.kills.map((k) => k.eventId)).toEqual(['e3']);
		expect(saySorry(S, R, cfg, A, T0 + 2_500).left).toBe(1);
		// a batch of the last match acted on late holds nothing, and leaves this match's sorries be
		noteTeamKills(S, R, MATCH, [kill(A, 9)], 60_000, T0 + 3_000);
		expect(takenBack(R, A, MATCH + 1)).toBe(1);
		expect(sorryMemoryOf(R, A)?.kills.map((k) => k.eventId)).toEqual([]);
		// and kills that came in with no match open are a "match" of their own
		noteTeamKills(S, R, null, [kill(A, 4)], 60_000, T0 + 4_000);
		expect(takenBack(R, A, MATCH + 1)).toBe(0);
	});

	test('with no match open, the sorries taken back count for an hour, as such team kills do', () => {
		noteTeamKills(S, R, null, [kill(A, 1)], 60_000, T0);
		saySorry(S, R, cfg, A, T0 + 1_000);
		expect(takenBack(R, A, null)).toBe(1);
		noteTeamKills(S, R, null, [kill(A, 2)], 60_000, T0 + 30 * 60_000);
		expect(takenBack(R, A, null)).toBe(1);
		noteTeamKills(S, R, null, [kill(A, 3)], 60_000, T0 + 61 * 60_000);
		expect(takenBack(R, A, null)).toBe(0);
	});

	test("once the server's match has closed, a sorry finds the next match's every sorry, and nothing to take back", () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1), kill(A, 2)], 60_000, T0);
		saySorry(S, R, cfg, A, T0 + 1_000);
		expect(saySorry(S, R, cfg, A, T0 + 2_000, MATCH)).toEqual({
			taken: null,
			left: 2,
			count: null
		});
		expect(takenBack(R, A, MATCH)).toBe(1);
		// an earlier closed match is no news
		expect(saySorry(S, R, cfg, A, T0 + 3_000, MATCH - 1).taken).toEqual({ victim: 'Mate 1' });
	});

	test('no sorry takes back the team kill a player is kicked for', () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1)], 60_000, T0);
		dropHeld(R, A);
		expect(saySorry(S, R, cfg, A, T0 + 1_000)).toEqual({ taken: null, left: 2, count: 0 });
		expect(takenBack(R, A, MATCH)).toBe(0);
	});

	test('a batch sent again holds each team kill once', () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1)], 60_000, T0);
		noteTeamKills(S, R, MATCH, [kill(A, 1)], 60_000, T0 + 1_000);
		expect(sorryMemoryOf(R, A)?.kills).toHaveLength(1);
	});

	test("a rule's memory is its server's: a sorry under its id from another server finds nothing", () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1)], 60_000, T0);
		expect(saySorry('server-2', R, cfg, A, T0).taken).toBeNull();
	});

	test('forgotten with its server, or all at once', () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1)], 60_000, T0);
		noteTeamKills('server-2', 'rule-2', MATCH, [kill(A, 1)], 60_000, T0);
		forgetSorries(S);
		expect(sorryMemoryOf(R, A)).toBeUndefined();
		expect(sorryMemoryOf('rule-2', A)).toBeDefined();
		forgetSorries();
		expect(sorryMemoryOf('rule-2', A)).toBeUndefined();
	});

	test('holds team kills and counts, never anything typed', () => {
		noteTeamKills(S, R, MATCH, [kill(A, 1)], 60_000, T0);
		saySorry(S, R, cfg, A, T0);
		expect(Object.keys(sorryMemoryOf(R, A)!).sort()).toEqual([
			'at',
			'count',
			'kills',
			'match',
			'since',
			'used'
		]);
	});
});
