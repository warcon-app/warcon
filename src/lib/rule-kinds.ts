// The kinds of Automation rule as the panel shows them, grouped by when they act, in the order shown:
// the Automation tab's rule picker and a Discord webhook's Automation box list them the same way. The
// server's own list is TRIGGER_KINDS (trigger-rules.ts); rule-kinds.test.ts holds the two together.
import type { TriggerKind } from './types';

export type RuleGroup =
	'Messages' | 'Chat commands' | 'On join' | 'In play' | 'Seeding and rewards' | 'Server';
export const RULE_GROUPS: RuleGroup[] = [
	'Messages',
	'Chat commands',
	'On join',
	'In play',
	'Seeding and rewards',
	'Server'
];

export const RULE_KINDS: { kind: TriggerKind; group: RuleGroup; label: string; blurb: string }[] = [
	{
		kind: 'welcome',
		group: 'Messages',
		label: 'Welcome whisper',
		blurb: 'Whisper players as they join, or once they pick a faction.'
	},
	{
		kind: 'faction_change',
		group: 'Messages',
		label: 'Faction change whisper',
		blurb: 'Whisper players who switch sides.'
	},
	{
		kind: 'death_whisper',
		group: 'Messages',
		label: 'Death whisper',
		blurb:
			'Whisper players one of your messages while they wait to respawn, at most once every few minutes each.'
	},
	{
		kind: 'broadcast',
		group: 'Messages',
		label: 'Scheduled broadcast',
		blurb: 'Rotate through messages every few minutes while people are on.'
	},
	{
		kind: 'restart_notice',
		group: 'Messages',
		label: 'Restart notice',
		blurb: 'Warn players before the scheduled restart and tell them when it lands.'
	},
	{
		kind: 'match_broadcast',
		group: 'Messages',
		label: 'Match broadcast',
		blurb: 'Announce who won when a match ends, and the map as the next one starts.'
	},
	{
		kind: 'chat_command',
		group: 'Chat commands',
		label: 'Chat command',
		blurb:
			'Answer a word players type in chat, such as !rules or !discord, with your own text: to that player, or to everyone.'
	},
	{
		kind: 'staff_call',
		group: 'Chat commands',
		label: 'Staff call',
		blurb:
			'Send what a player types in chat after !admin or !report to your Discord, and tell them it is on its way.'
	},
	{
		kind: 'risk_kick',
		group: 'On join',
		label: 'Kick on connect risk',
		blurb: 'Kick joiners the panel already distrusts, before they get a slot.'
	},
	{
		kind: 'name_filter',
		group: 'On join',
		label: 'Name filter',
		blurb: 'Kick or flag joiners whose name uses characters or words this server does not allow.'
	},
	{
		kind: 'name_change',
		group: 'In play',
		label: 'Name change watch',
		blurb: "Flag or kick players who change their name mid-game, or take another player's."
	},
	{
		kind: 'team_kill',
		group: 'In play',
		label: 'Team kill limit',
		blurb: 'Whisper a player about team kills and kick them past a limit.'
	},
	{
		kind: 'kill_rate',
		group: 'In play',
		label: 'Kill rate watch',
		blurb: 'Flag players who get kills too fast, or too many headshots, for staff to check.'
	},
	{
		kind: 'kill_distance',
		group: 'In play',
		label: 'Kill distance watch',
		blurb:
			'Flag, warn, kill, kick or ban players for kills with chosen weapons or vehicles, at any distance or from too far.'
	},
	{
		kind: 'ping_kick',
		group: 'In play',
		label: 'High ping kick',
		blurb: 'Kick players whose ping stays too high for a configured time.'
	},
	{
		kind: 'afk_watch',
		group: 'In play',
		label: 'AFK watch',
		blurb:
			'Kick or flag players who go too long in a live match without a kill, a death or cash earned, even when a macro keeps the idle kick off them.'
	},
	{
		kind: 'seed_reward',
		group: 'Seeding and rewards',
		label: 'Seeding reward',
		blurb: 'Give players who stay while the server is quiet a reserved slot.'
	},
	{
		kind: 'afk_protection',
		group: 'Seeding and rewards',
		label: 'AFK protection',
		blurb: 'Kill everyone every few minutes while the server seeds, so the idle kick spares them.'
	},
	{
		kind: 'bounty',
		group: 'Seeding and rewards',
		label: 'Bounty',
		blurb:
			'Put a bounty on a player on a kill streak; whoever kills them first gets a reserved slot.'
	},
	{
		kind: 'two_teams',
		group: 'Server',
		label: 'Team balance',
		blurb: 'Keep the sides even, and close a faction to play two teams.'
	},
	{
		kind: 'switch_cooldown',
		group: 'Server',
		label: 'Team switch cooldown',
		blurb:
			'Keep players on a side for a few minutes before they may switch: from the match start, a score or a time, a switch sooner is moved back.'
	},
	{
		kind: 'empty_reset',
		group: 'Server',
		label: 'Empty-server map reset',
		blurb: 'Put an empty server back on a chosen map after a while.'
	},
	{
		kind: 'restart_skip',
		group: 'Server',
		label: 'Skip map after restart',
		blurb: 'After a restart, skip the map the game starts on when the rotation does not have it.'
	},
	{
		kind: 'rotation_shuffle',
		group: 'Server',
		label: 'Rotation shuffle',
		blurb: 'A new rotation order every day, the maps in turn so none plays twice in a row.'
	},
	{
		kind: 'weather_cycle',
		group: 'Server',
		label: 'Weather cycle',
		blurb:
			'Change the time of day and weather every few minutes, in the match being played, with no map change.'
	},
	{
		kind: 'map_vote',
		group: 'Server',
		label: 'Map vote',
		blurb:
			'Near the end of a match, players vote for the next map by typing !1, !2 or !3 in chat, and the winner plays next.'
	},
	{
		kind: 'live_name',
		group: 'Server',
		label: 'Live server name',
		blurb:
			"Add the match score, map or player count to the end of the server's name in the browser."
	}
];

/**
 * Kinds a server holds one rule of (createTrigger refuses a second): seed time is one count per
 * server, two Team balance rules would move players back and forth, two AFK protection rules would
 * kill everyone twice a round, two Bounty rules would mark two players at once, two Rotation shuffle
 * rules would each undo the other's order, two Live server name rules would each write their own
 * name over the other's, two Skip map after restart rules would end the match twice, two Weather
 * cycle rules would each change the weather on a clock of their own, two Staff call rules would
 * split one server's words for calling staff between them, two Map vote rules would each put their
 * own winner next, two Team switch cooldown rules would each move a switcher back. The picker opens
 * the one a server has.
 */
export const ONE_PER_SERVER: TriggerKind[] = [
	'seed_reward',
	'two_teams',
	'afk_protection',
	'bounty',
	'rotation_shuffle',
	'live_name',
	'restart_skip',
	'weather_cycle',
	'staff_call',
	'map_vote',
	'switch_cooldown'
];

/**
 * Rules whose actions come by the hundred as a matter of course (a Team balance sort at every match
 * start, an AFK protection round every few minutes while a server seeds, a Weather cycle change
 * every few minutes all day, a Death whisper at nearly every death, a Map vote's two or three
 * messages at the end of every match): Discord hears only of those that fail (webhook-delivery.ts).
 */
export const FAILURES_ONLY: TriggerKind[] = [
	'two_teams',
	'afk_protection',
	'weather_cycle',
	'death_whisper',
	'map_vote'
];

/**
 * Rules whose delivered actions the audit trail leaves out, keeping only those that fail
 * (outbox.ts): a Death whisper goes to a player at nearly every death, and a row for each would push
 * their kicks and bans off their page (its last 50 actions) and fill the trail. The outbox keeps
 * every one, its text included, for good, and Recent actions shows them.
 */
export const TRAIL_FAILURES_ONLY: TriggerKind[] = ['death_whisper'];

/**
 * Rules that act on the kill feed and nothing else: without batches arriving they never fire, so
 * the Automation tab says so on each of them when the feed is silent.
 */
export const FEED_KINDS: TriggerKind[] = [
	'death_whisper',
	'name_change',
	'team_kill',
	'kill_rate',
	'kill_distance',
	'bounty'
];

/**
 * Rules that act on what players type in the in-game chat (Season 3; chat-look.ts): the worker
 * reads the chat for a server that has one switched on, and for no other. Saving one needs Read
 * chat, which no API key holds.
 */
export const CHAT_KINDS: TriggerKind[] = ['chat_command', 'staff_call', 'map_vote'];

/**
 * Of those, the ones that answer what a player types and queue no action: the Automation tab lists
 * them apart, as Chat commands. A Map vote acts by itself at the end of each match (its messages and
 * the winner go through the outbox), so it is a rule like any other there.
 */
export const COMMAND_KINDS: TriggerKind[] = ['chat_command', 'staff_call'];

/**
 * Rules that queue no actions, so a Discord webhook has nothing of theirs to carry: the Live server
 * name rule writes the name at the worker's look (live-name.ts), and the chat commands answer in the
 * look that read the line, recorded nowhere (a Staff call's own Discord box carries its cards).
 * The webhook editor leaves them out.
 */
export const NO_ACTIONS: TriggerKind[] = ['live_name', ...COMMAND_KINDS];
