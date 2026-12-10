import { describe, expect, test } from 'bun:test';
import { eventFeedLines, eventFeedUrl, usesEventFeed } from './feed-setup';
import { parseIni } from './config-doc';

describe('kill feed setup', () => {
	test('a build whose RCON block allows EventFeedEndpoints takes the pasted lines', () => {
		const rcon = {
			section: '/Script/WDRCON.WDRCONSettings',
			appliesWhen: 'next-restart',
			allowedKeys: ['bEnabled', 'bEventFeedEnabled', 'EventFeedEndpoints', 'Password', 'Port']
		};
		expect(usesEventFeed([rcon])).toBe(true);
		expect(usesEventFeed([{ ...rcon, allowedKeys: ['bEnabled', 'Password', 'Port'] }])).toBe(false);
		expect(usesEventFeed(null)).toBe(false);
	});
	test('a document that lists no allowed keys goes by the build: one that reports on its feed has it', () => {
		// 0.3.3 describes its settings elsewhere, and need not list them in the document too
		const bare = { section: '/Script/WDRCON.WDRCONSettings', appliesWhen: 'next-restart' };
		expect(usesEventFeed([bare], true)).toBe(true);
		expect(usesEventFeed([{ ...bare, allowedKeys: [] }], true)).toBe(true);
		expect(usesEventFeed([], true)).toBe(true);
		// a build from before Season 2 serves no such report
		expect(usesEventFeed([bare], false)).toBe(false);
		// where the document lists the RCON block's, its word is the one that counts
		const listed = { ...bare, allowedKeys: ['bEnabled', 'Password', 'Port'] };
		expect(usesEventFeed([listed], true)).toBe(false);
		// another section's keys say nothing about the RCON block's
		const session = {
			section: '/Script/WDGame.WDGameSession',
			appliesWhen: 'applied',
			allowedKeys: ['ServerName']
		};
		expect(usesEventFeed([session, bare], true)).toBe(true);
		expect(usesEventFeed([session, bare], false)).toBe(false);
		// and with no document read yet there is nothing to say
		expect(usesEventFeed(null, true)).toBe(false);
		expect(usesEventFeed(undefined, true)).toBe(false);
	});
	test('the lines switch the feed on, name this panel with its token, and name the server', () => {
		const lines = eventFeedLines('https://console.example', 'wkf_abc', '[EU] "Night" #1');
		expect(lines).toBe(
			[
				'bEventFeedEnabled=True',
				'+EventFeedEndpoints=(Url="https://console.example/api/ingest/events",Token="wkf_abc")',
				'EventFeedServerName="[EU] Night #1"'
			].join('\n')
		);
		const doc = parseIni(`[/Script/WDRCON.WDRCONSettings]\n${lines}\n`);
		expect(doc.warnings).toEqual([]);
		expect(doc.sections[0].keys.map((k) => k.key)).toEqual([
			'bEventFeedEnabled',
			'EventFeedEndpoints',
			'EventFeedServerName'
		]);
	});
	test('the Url names the ingest route: Season 2 posts to it as written', () => {
		expect(eventFeedUrl('https://console.example')).toBe(
			'https://console.example/api/ingest/events'
		);
		expect(eventFeedUrl('https://console.example/')).toBe(
			'https://console.example/api/ingest/events'
		);
	});
});
