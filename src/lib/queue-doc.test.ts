// The join queue's tiers as the config document has them.
import { describe, expect, test } from 'bun:test';
import {
	formatQueueEntry,
	isTier,
	parseQueueEntry,
	queueFromText,
	queueIntoText,
	type Tier
} from './queue-doc';
import { redactSecrets } from './config-doc';
import { S_SESSION } from './config-fields';

const A = '76561198000000001';
const B = '76561198000000002';
const C = '76561198000000003';
const tiers = (...e: [string, Tier][]) => new Map<string, Tier>(e);

const DOC = [
	`[${S_SESSION}]`,
	'ServerName=Ours',
	'!QueuePlayerPriorities=ClearArray',
	`.QueuePlayerPriorities=(Tier=3,SteamId="${A}")`,
	`.QueuePlayerPriorities=( SteamId = ${B}, Tier = 1 )`,
	'; a note',
	'',
	'[/Script/WDRCON.WDRCONSettings]',
	'Password=hunter2',
	''
].join('\r\n');

describe('an entry', () => {
	test('as the reference writes it, and back', () => {
		expect(formatQueueEntry({ steamId: A, tier: 1 })).toBe(`(Tier=1,SteamId="${A}")`);
		expect(parseQueueEntry(`(Tier=1,SteamId="${A}")`)).toEqual({ steamId: A, tier: 1 });
		expect(parseQueueEntry(`( steamid = ${A}, TIER = 5 )`)).toEqual({ steamId: A, tier: 5 });
	});

	test('nothing without a SteamID64 and one of the five tiers', () => {
		for (const odd of [
			'',
			A,
			`(SteamId="${A}")`,
			'(Tier=1)',
			`(Tier=0,SteamId="${A}")`,
			`(Tier=6,SteamId="${A}")`,
			`(Tier=12,SteamId="${A}")`,
			`(Tier=1.5,SteamId="${A}")`,
			'(Tier=1,SteamId="7656119800000000")',
			'(Tier=1,SteamId="Ghostpepper")'
		])
			expect([odd, parseQueueEntry(odd)]).toEqual([odd, null]);
		expect([1, 5, 0, 6, '1', null, 1.5].map(isTier)).toEqual([
			true,
			true,
			false,
			false,
			false,
			false,
			false
		]);
	});
});

describe('the list in the document', () => {
	test('reads each player once, in the best of their tiers', () => {
		expect([...queueFromText(DOC)]).toEqual([
			[A, 3],
			[B, 1]
		]);
		const twice = queueIntoText(DOC, tiers([C, 2])).replace(
			`(Tier=2,SteamId="${C}")`,
			`(Tier=2,SteamId="${C}")\r\n.QueuePlayerPriorities=(Tier=1,SteamId="${C}")`
		);
		expect(queueFromText(twice).get(C)).toBe(1);
		expect(queueFromText('[Other]\nQueuePlayerPriorities=x').size).toBe(0);
	});

	test('sets and takes off the players named; every other line stays as it was written', () => {
		const text = queueIntoText(DOC, tiers([C, 2], [A, 1]), new Set(['76561198000000009']));
		expect(text).toBe(
			DOC.replace(`.QueuePlayerPriorities=(Tier=3,SteamId="${A}")\r\n`, '').replace(
				`( SteamId = ${B}, Tier = 1 )`,
				[
					`( SteamId = ${B}, Tier = 1 )`,
					`.QueuePlayerPriorities=(Tier=2,SteamId="${C}")`,
					`.QueuePlayerPriorities=(Tier=1,SteamId="${A}")`
				].join('\r\n')
			)
		);
		const none = queueIntoText(DOC, new Map(), new Set([A, B]));
		expect(queueFromText(none).size).toBe(0);
		expect(none).toContain('!QueuePlayerPriorities=ClearArray\r\n; a note');
	});

	test('goes in where the document has no such list, and hides nothing it should show', () => {
		const bare = `[${S_SESSION}]\nServerName=x\n`;
		const text = queueIntoText(bare, tiers([A, 4]));
		expect([...queueFromText(text)]).toEqual([[A, 4]]);
		expect(redactSecrets(text)).toBe(text);
		expect(redactSecrets(queueIntoText(DOC, tiers([C, 2])))).not.toContain('hunter2');
	});
});
