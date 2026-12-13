<script lang="ts">
	import { untrack } from 'svelte';
	import { goto, invalidate, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { api, errorMessage } from '$lib/api';
	import { MAX_CHAT } from '$lib/chat';
	import {
		andList,
		fmtAgo,
		fmtSpan,
		fmtTime,
		lightingLabel,
		lightingsOn,
		limitsLightings,
		mapLabel
	} from '$lib/format';
	import { can } from '$lib/capabilities';
	import {
		causeKind,
		causeLabel,
		knownCauses,
		notCountedLabel,
		TEAM_KILL_NOT_COUNTED,
		VEHICLE_CRASH
	} from '$lib/causes';
	import { placeholdersFor, unfilled, type PlaceholderGroupKey } from '$lib/placeholders';
	import { isSteamId } from '$lib/steam-profiles';
	import { toast } from '$lib/toast.svelte';
	import { confirmDialog } from '$lib/confirm.svelte';
	import Badge from '$lib/components/Badge.svelte';
	import Modal from '$lib/components/Modal.svelte';
	import MapPicker from '$lib/components/MapPicker.svelte';
	import RowMenu from '$lib/components/RowMenu.svelte';
	import SortHeader from '$lib/components/SortHeader.svelte';
	import { TableSort, matches } from '$lib/table.svelte';
	import { watchLive } from '$lib/live';
	import { COMMAND_KINDS, FEED_KINDS, RULE_KINDS } from '$lib/rule-kinds';
	import { MAP_VOTE_DEFAULTS, MAP_VOTE_LIMITS, MAP_VOTE_MENU_TOKEN } from '$lib/map-vote';
	import { SWITCH_COOLDOWN_DEFAULTS, SWITCH_COOLDOWN_MAX } from '$lib/switch-cooldown';
	import { DEFAULT_SCORE_CAP } from '$lib/match';
	import {
		COMMAND_PREFIX,
		commandWord,
		MAX_COMMAND_ALIASES,
		MAX_COMMAND_REPLIES,
		MAX_COMMAND_WORD,
		MAX_STAFF_WORDS,
		SORRY_DEFAULTS,
		SORRY_LIMITS,
		STAFF_CALL_DEFAULTS
	} from '$lib/chat-commands';
	import RulePicker from '$lib/components/RulePicker.svelte';
	import ChatRules from './ChatRules.svelte';
	import { identity } from '$lib/health.svelte';
	import { restartScheduleOf } from '$lib/uptime';
	import { LIVE_NAME_APPEND_DEFAULT, LIVE_NAME_PLACEHOLDERS, liveName } from '$lib/live-name';
	import type {
		DryRunResult,
		MapSelection,
		OutboxView,
		Status,
		TriggerKind,
		TriggerView
	} from '$lib/types';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let id = $derived(data.server.id);
	let admin = $derived(can(data.server.caps, 'automation.manage'));
	let restartNote = $derived.by(() => {
		const s = restartScheduleOf(
			data.server.restartSchedule,
			(identity[data.server.id] ?? data.identity).restartTimeUtc
		);
		if (s.kind === 'uptime')
			return 'The game restarts 24 hours after it started, once the round then in progress ends.';
		const from = s.source === 'config' ? 'RestartTimeUtc in its config' : 'set on the Settings tab';
		return `The game restarts daily at ${s.time} UTC (${from}), once the round then in progress ends.`;
	});
	let path = $derived(`/api/servers/${encodeURIComponent(id)}/triggers`);

	/**
	 * The tab's two lists. A chat command (COMMAND_KINDS) answers what players type and queues no
	 * action, and a server soon has a dozen of them, so they have a list of their own
	 * (ChatRules.svelte) and the Rules list, its counts and Recent actions keep to the rules that act
	 * by themselves, a Map vote among them. Which list shows is in the address (?view=commands), so a
	 * link or a reload lands on the same one. Both are the one read of the server's rules this page's
	 * load makes.
	 */
	type View = 'rules' | 'commands';
	const isChat = (t: { kind: TriggerKind }) => COMMAND_KINDS.includes(t.kind);
	let view = $derived<View>(
		page.url.searchParams.get('view') === 'commands' ? 'commands' : 'rules'
	);
	let rules = $derived(data.triggers.filter((t) => !isChat(t)));
	let chatRules = $derived(data.triggers.filter(isChat));
	const viewHref = (v: View) => `${page.url.pathname}${v === 'commands' ? '?view=commands' : ''}`;
	/** To the list a rule of this kind is on: a chat rule made from Add rule's picker shows there. */
	function showListOf(kind: TriggerKind) {
		const to: View = isChat({ kind }) ? 'commands' : 'rules';
		if (to !== view)
			void goto(viewHref(to), { replaceState: true, noScroll: true, keepFocus: true });
	}

	/** A risk_kick rule's score threshold, 0 when off; rules saved with a level read as 20 or 50. */
	const kickAtScoreOf = (c: Record<string, unknown>): number =>
		typeof c.kickAtScore === 'number'
			? c.kickAtScore
			: c.kickAtLevel === 'high'
				? 50
				: c.kickAtLevel === 'medium'
					? 20
					: 0;

	/** The last actions the rules took and what became of them; refreshed as deliveries happen. */
	let deliveries = $state<OutboxView[]>([]);
	let deliverySearch = $state('');
	const deliverySort = new TableSort<OutboxView>({
		when: { by: (d) => d.createdAt, dir: 'desc' },
		rule: { by: (d) => d.triggerName },
		action: { by: (d) => d.action },
		target: { by: (d) => d.target },
		state: { by: (d) => d.state },
		result: { by: (d) => d.outcome }
	});
	/** Narrow the table to one rule (by name, so a deleted rule's rows still group) or one state. */
	let ruleFilter = $state('');
	let stateFilter = $state<'' | OutboxView['state']>('');
	const STATES: OutboxView['state'][] = [
		'delivered',
		'failed',
		'skipped',
		'unknown',
		'pending',
		'sending'
	];
	// this server's rules but the chat rules, which queue no action, and the names of deleted ones
	// still among the rows
	let ruleNames = $derived(
		[...new Set([...rules.map((t) => t.name), ...deliveries.map((d) => d.triggerName)])].sort()
	);
	/** the server's rules under the chosen name, whose own rows are read from the server */
	let ruleIds = $derived(
		ruleFilter ? rules.filter((t) => t.name === ruleFilter).map((t) => t.id) : []
	);
	/**
	 * Those rules' own rows, the newest 40 of the last week: the server's newest 40, which the page
	 * loads, can hold none of a quiet rule's once a busy one (a Death whisper) acts at every death.
	 * Null while no such rule is chosen.
	 */
	let ruleRows = $state<OutboxView[] | null>(null);
	let ruleRowsFor = '';
	async function refreshRuleRows() {
		const ids = untrack(() => ruleIds);
		const key = ids.join(',');
		ruleRowsFor = key;
		if (!ids.length) {
			ruleRows = null;
			return;
		}
		const query = ids.map((r) => `rule=${encodeURIComponent(r)}`).join('&');
		try {
			const { items } = await api<{ items: OutboxView[] }>(
				'GET',
				`/api/servers/${encodeURIComponent(id)}/outbox?${query}`
			);
			// a later choice wins over an answer that comes back after it
			if (ruleRowsFor === key) ruleRows = items;
		} catch {
			if (ruleRowsFor === key) ruleRows = null;
		}
	}
	$effect(() => {
		void ruleIds;
		void refreshRuleRows();
	});
	let deliveryRows = $derived(
		deliverySort.sorted(
			(ruleRows ?? deliveries).filter(
				(d) =>
					// read by id when it is one of the server's rules, so rows from before a rename show too
					(ruleRows || !ruleFilter || d.triggerName === ruleFilter) &&
					(!stateFilter || d.state === stateFilter) &&
					matches(deliverySearch, d.triggerName, d.action, d.target, d.state, d.outcome)
			)
		)
	);
	let actionsPanel = $state<HTMLElement>();
	/** From a failing rule's row to its deliveries: set the rule filter and bring the table up. */
	function seeActions(t: TriggerView) {
		ruleFilter = t.name;
		stateFilter = '';
		deliverySearch = '';
		actionsPanel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}
	let deliveriesTimer: ReturnType<typeof setTimeout> | undefined;
	/** what the server shows now, for a Live server name rule's preview */
	let liveStatus = $state<Status | null>(null);
	async function refreshDeliveries() {
		if (untrack(() => ruleIds.length)) void refreshRuleRows();
		try {
			deliveries = (
				await api<{ items: OutboxView[] }>('GET', `/api/servers/${encodeURIComponent(id)}/outbox`)
			).items;
		} catch {
			/* shown as empty */
		}
	}
	$effect(() => {
		void id;
		void refreshDeliveries();
		return watchLive(
			[id],
			(v) => {
				const was = liveStatus?.serverName;
				liveStatus = v.status;
				// a Live server name rule's row says what it last wrote: re-read it when the name moves
				if (
					was !== undefined &&
					v.status?.serverName !== was &&
					untrack(() => data.triggers.some((t) => t.kind === 'live_name'))
				)
					void invalidate('warcon:triggers');
			},
			() => {
				clearTimeout(deliveriesTimer);
				deliveriesTimer = setTimeout(() => {
					void refreshDeliveries();
					// a Bounty rule's open bounty is set, claimed and lapsed by its actions
					if (untrack(() => data.triggers.some((t) => t.kind === 'bounty' && t.enabled)))
						void invalidate('warcon:triggers');
				}, 300);
			}
		);
	});
	const stateTone = (s: OutboxView['state']) =>
		s === 'delivered'
			? 'ok'
			: s === 'pending' || s === 'sending'
				? 'info'
				: s === 'skipped'
					? 'warn'
					: 'err';

	// The kinds, as the rule picker groups them ($lib/rule-kinds). `needs` is what a kind must have
	// before it can run here, shown on its card and at the top of its editor; '' when it can.
	const KINDS = RULE_KINDS;
	/** The outbox action as the table shows it: a flag sends nothing to the game, so it reads as one. */
	const actionLabel = (action: string) =>
		action === 'name_flag' ||
		action === 'kill_rate_flag' ||
		action === 'kill_distance_flag' ||
		action === 'afk_watch_flag'
			? 'flag'
			: action === 'panel_ban'
				? 'ban'
				: action === 'afk_round'
					? 'kill everyone'
					: action === 'rule_kill'
						? 'kill'
						: action === 'kill_distance_skip'
							? 'not counted'
							: action === 'bounty_claim'
								? 'claimed'
								: action === 'bounty_lapse'
									? 'lapsed'
									: action === 'bounty_reward'
										? 'reward'
										: action === 'rotation_shuffle'
											? 'shuffle'
											: action === 'restart_skip'
												? 'skip map'
												: action === 'weather_cycle'
													? 'weather'
													: action === 'map_vote_open'
														? 'vote'
														: action === 'map_vote'
															? 'next map'
															: action === 'switch_back'
																? 'move back'
																: action;
	const label = (kind: TriggerKind) => KINDS.find((k) => k.kind === kind)?.label ?? kind;
	const blurb = (kind: TriggerKind) => KINDS.find((k) => k.kind === kind)?.blurb ?? '';
	/** Why a kind cannot run on this server yet, or '' when it can. */
	let needs = $derived((kind: TriggerKind): string => {
		switch (kind) {
			case 'team_kill':
			case 'kill_rate':
			case 'kill_distance':
			case 'name_change':
				return data.feed
					? ''
					: 'Needs the kill feed, which is off on this server. Turn it on under Config.';
			case 'risk_kick':
				return data.steam
					? ''
					: 'Steam lookup is off on this panel, so only the ban-list and watchlist rows can run.';
			case 'seed_reward':
				return canSlotHere || canSlotOrg
					? ''
					: 'Saving needs the Reserved slots capability (or Org reserved slots, for a slot on every server or in a group) as well as Automation.';
			case 'bounty':
				return !data.feed
					? 'Needs the kill feed, which is off on this server. Turn it on under Config.'
					: !canChat
						? 'Saving needs the Chat capability as well as Automation: the bounty is announced to the server.'
						: '';
			case 'death_whisper':
				return !data.feed
					? 'Needs the kill feed, which is off on this server. Turn it on under Config.'
					: !canChat
						? 'Saving needs the Chat capability as well as Automation: the rule whispers players.'
						: '';
			case 'chat_command':
			case 'staff_call':
				return !data.features.chat
					? 'Needs a server that serves the in-game chat (WARDOGS Season 3 on): this one’s build does not.'
					: !canReadChat
						? 'Saving needs the Read chat capability as well as Automation: the rule has the panel read what players type. An owner of the organisation gives it to a role on the Roles tab.'
						: !canChat
							? 'Saving needs the Chat capability as well as Automation: the rule messages players.'
							: '';
			case 'map_vote':
				return !data.features.chat
					? 'Needs a server that serves the in-game chat (WARDOGS Season 3 on): this one’s build does not.'
					: !canReadChat
						? 'Saving needs the Read chat capability as well as Automation: the rule has the panel read what players type. An owner of the organisation gives it to a role on the Roles tab.'
						: !canChat
							? 'Saving needs the Chat capability as well as Automation: the rule messages players.'
							: !canConfig
								? 'Saving needs the Config & settings capability as well as Automation: the rule puts the winner next in the rotation in the config document.'
								: '';
			case 'empty_reset':
			case 'restart_skip':
				return canMatch
					? ''
					: 'Saving needs the Match control capability as well as Automation: the rule changes the map.';
			case 'weather_cycle':
				return canMatch
					? ''
					: 'Saving needs the Match control capability as well as Automation: the rule changes the weather.';
			case 'rotation_shuffle':
				return canConfig
					? ''
					: 'Saving needs the Config & settings capability as well as Automation: the rule rewrites the rotation in the config document.';
			case 'live_name':
				return canConfig
					? ''
					: 'Saving needs the Config & settings capability as well as Automation: the rule writes the server name in the config document.';
			case 'switch_cooldown':
				return canMove
					? ''
					: 'Saving needs the Move capability as well as Automation: the rule moves players back to their team.';
			default:
				return '';
		}
	});
	/**
	 * what a Seeding reward may hand out: a slot on this server (Reserved slots), or on every server
	 * or in one of the organisation's reserved-slot groups (Org reserved slots)
	 */
	let canSlotHere = $derived(can(data.server.caps, 'slots.manage'));
	let canSlotOrg = $derived(can(data.server.caps, 'lists.reserve'));
	/** the organisation's groups, for those who edit its reserved slots; null for everyone else */
	let slotGroups = $derived(data.slotGroups);
	const slotGroup = (id: unknown) => slotGroups?.find((g) => g.id === id) ?? null;
	/** where a rule's slot goes, for its line in the table */
	const slotWhere = (c: Record<string, unknown>, org: string, here: string) =>
		c.scope === 'server'
			? here
			: c.scope === 'group'
				? slotGroups
					? `in ${slotGroup(c.groupId)?.name ?? 'a group that is gone'}`
					: 'in a reserved-slot group'
				: org;
	/** what a rule hands out and where, for its line in the table; `slot`: how it calls a slot */
	const giftWords = (c: Record<string, unknown>, slot: string) => {
		const tier = c.scope === 'group' ? slotGroup(c.groupId)?.tier : null;
		return `${tier ? `queue tier ${tier}` : slot} ${slotWhere(c, 'on every server', 'here')}`;
	};
	/**
	 * what a Kill distance rule may do: flag or kick (Kick), warn (Chat), kill and whisper (Kill and
	 * Chat), ban on this server's list (Bans) or the org's (Org ban list)
	 */
	let canKick = $derived(can(data.server.caps, 'players.kick'));
	let canChat = $derived(can(data.server.caps, 'chat.send'));
	/** a chat rule has the panel read what players type, which is for those who may read it */
	let canReadChat = $derived(can(data.server.caps, 'chat.read'));
	/** Why a Team kill limit's sorry cannot be switched on here, '' when it can: it reads the chat. */
	let sorryNeeds = $derived(
		!data.features.chat ? 'needs Season 3 chat' : !canReadChat ? 'needs Read chat' : ''
	);
	let sorryCan = $derived(!sorryNeeds);
	let canKill = $derived(can(data.server.caps, 'players.kill'));
	/** a Team switch cooldown rule moves players back to their team */
	let canMove = $derived(can(data.server.caps, 'players.move'));
	let canBanHere = $derived(can(data.server.caps, 'bans.manage'));
	/** a Rotation shuffle rule rewrites the rotation in the config document */
	let canConfig = $derived(can(data.server.caps, 'config.apply'));
	/** an Empty-server map reset and a Skip map after restart rule change the map, a Weather cycle
	 *  the weather */
	let canMatch = $derived(can(data.server.caps, 'match.control'));
	let canBanOrg = $derived(can(data.server.caps, 'lists.ban'));
	/** Charges that are placed and set off from anywhere: how far away the killer was says nothing. */
	const PLACED = new Set([
		'id.item.atmine',
		'id.item.claymore',
		'id.item.c4explosive',
		'id.item.ied.explosive'
	]);
	/** A rule's cause choices: the causes the panel names that `offer` keeps, and any the rule holds. */
	const causeChoices = (offer: (cause: string) => boolean, chosen: string[]) => {
		const out = new Map<string, { cause: string; label: string }>();
		for (const c of knownCauses()) if (offer(c.cause)) out.set(c.cause.toLowerCase(), c);
		for (const c of chosen)
			if (!out.has(c.toLowerCase())) out.set(c.toLowerCase(), { cause: c, label: causeLabel(c) });
		return [...out.values()].sort((a, b) => a.label.localeCompare(b.label));
	};
	/**
	 * What a Kill distance rule can watch, in lists: the hand-held weapons but placed charges, the
	 * vehicles' guns, and the vehicles. A cause the rule holds is in the list of its kind, and one no
	 * list offers (a placed charge, a buildable) in the first.
	 */
	const WEAPON_LISTS = [
		['weapon', 'Hand-held'],
		['vehicle weapon', 'Vehicle weapons'],
		['vehicle', 'Vehicles']
	] as const;
	const listOf = (cause: string) => {
		const kind = causeKind(cause);
		return kind === 'vehicle weapon' || kind === 'vehicle' ? kind : 'weapon';
	};
	const weaponChoices = (chosen: string[]) =>
		WEAPON_LISTS.map(([kind, title]) => ({
			kind,
			title,
			choices: causeChoices(
				(c) => causeKind(c) === kind && !PLACED.has(c.toLowerCase()),
				chosen.filter((c) => listOf(c) === kind)
			)
		}));
	/**
	 * A Kill distance rule's text until one is written: a warning (with a kill or not), or the reason
	 * for a kick or ban.
	 */
	const distanceText = (action: string) =>
		action === 'warn' || action === 'kill'
			? '{weapon} is not allowed on this server.'
			: 'Impossible kill: {weapon} from {distance} m.';
	/** Switching between warning and kicking or banning swaps a text still as the rule began it. */
	const swapText = (f: Form, action: string) => {
		if (f.reason === distanceText('warn') || f.reason === distanceText('kick'))
			f.reason = distanceText(action);
	};
	/** Opens a list as it first shows when `open` says so; the reader opens and closes it after that. */
	const openAtFirst = (open: () => boolean) => (node: HTMLDetailsElement) => {
		node.open = untrack(open);
	};
	/**
	 * What a Team kill limit can leave out of its count: things placed that a teammate runs into,
	 * and crashes.
	 */
	const notCountedChoices = (chosen: string[]) =>
		[
			...causeChoices(
				(c) => causeKind(c) === 'buildable' || PLACED.has(c.toLowerCase()),
				chosen.filter((c) => !holds([VEHICLE_CRASH], c))
			),
			{ cause: VEHICLE_CRASH, label: notCountedLabel(VEHICLE_CRASH) }
		].sort((a, b) => a.label.localeCompare(b.label));
	const holds = (list: string[], cause: string) =>
		list.some((c) => c.toLowerCase() === cause.toLowerCase());
	/** A kind that lacks what it needs stays in the picker, greyed, with the reason in a few words. */
	const short = (kind: TriggerKind): string =>
		!needs(kind)
			? ''
			: kind === 'team_kill' ||
				  kind === 'kill_rate' ||
				  kind === 'kill_distance' ||
				  kind === 'name_change' ||
				  ((kind === 'bounty' || kind === 'death_whisper') && !data.feed)
				? 'Needs the kill feed'
				: kind === 'bounty' || kind === 'death_whisper'
					? 'Needs Chat'
					: kind === 'chat_command' || kind === 'staff_call' || kind === 'map_vote'
						? !data.features.chat
							? 'Needs Season 3 chat'
							: !canReadChat
								? 'Needs Read chat'
								: !canChat
									? 'Needs Chat'
									: 'Needs Config & settings'
						: kind === 'risk_kick'
							? 'Needs a Steam key'
							: kind === 'seed_reward'
								? 'Needs Reserved slots'
								: kind === 'switch_cooldown'
									? 'Needs Move'
									: kind === 'rotation_shuffle' || kind === 'live_name'
										? 'Needs Config & settings'
										: kind === 'empty_reset' || kind === 'restart_skip' || kind === 'weather_cycle'
											? 'Needs Match control'
											: '';
	/** A Bounty rule's texts until they are written: a slot is named, an announcement-only rule asks. */
	/** the whispers a rule begins with, by what it hands out: a slot, or a tier of the join queue */
	const SEED_WHISPER = {
		slot: 'Thanks for seeding {server}, {name}: you have a reserved slot until {until}.',
		queue: 'Thanks for seeding {server}, {name}: you have queue priority until {until}.'
	};
	const BOUNTY_WHISPER = {
		slot: 'Bounty claimed. Your reserved slot lasts until {until}.',
		queue: 'Bounty claimed. Your queue priority lasts until {until}.'
	};
	const bountyTexts = (reward: 'slot' | 'none', gift: 'slot' | 'queue' = 'slot') =>
		reward === 'slot'
			? {
					setMessage: 'BOUNTY on {name}: {streak} kills without dying. Kill them for {reward}.',
					claimMessage: "{name} ended {target}'s run of {streak} and takes {reward}.",
					whisper: BOUNTY_WHISPER[gift]
				}
			: {
					setMessage: 'BOUNTY on {name}: {streak} kills without dying. Who ends the run?',
					claimMessage: "{name} ended {target}'s run of {streak}.",
					whisper: ''
				};
	/** Switching the reward swaps the texts still as the rule began them. */
	const swapBounty = (f: Form) => {
		const from = bountyTexts(f.bountyReward === 'slot' ? 'none' : 'slot', giftOf(f));
		const to = bountyTexts(f.bountyReward, giftOf(f));
		for (const k of ['setMessage', 'claimMessage', 'whisper'] as const)
			if (f[k] === from[k]) f[k] = to[k];
	};
	/** What a rule's reward is where the form sends it: some groups give a tier of the join queue. */
	const giftOf = (f: Form): 'slot' | 'queue' =>
		f.slotScope === 'group' && slotGroup(f.slotGroupId)?.tier ? 'queue' : 'slot';
	/** Sending the reward elsewhere swaps a whisper still as the rule began it, to name what it is. */
	const fitWhisper = (f: Form) => {
		const to = giftOf(f);
		const from = to === 'slot' ? 'queue' : 'slot';
		if (f.kind === 'seed_reward' && f.message === SEED_WHISPER[from]) f.message = SEED_WHISPER[to];
		if (f.kind === 'bounty' && f.whisper === BOUNTY_WHISPER[from]) f.whisper = BOUNTY_WHISPER[to];
	};
	/** The Add rule picker is open; `fromPicker`: the editor came from it, so it offers the way back. */
	let picking = $state(false);
	let fromPicker = $state(false);
	function pick(kind: TriggerKind, t?: TriggerView) {
		picking = false;
		open(kind, t);
		fromPicker = true;
	}

	// The status lines count up on their own: a minute clock, only while the page is open.
	let now = $state(Date.now());
	$effect(() => {
		const t = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(t);
	});
	interface Health {
		/** the newest delivery for the rule failed, with nothing delivered since */
		failing: boolean;
		latest: string;
		outcome: string;
		/** deliveries since midnight, or in the loaded window when that is shorter */
		count: number;
	}
	/**
	 * What the loaded deliveries say about each rule. A trigger's own `lastResult` records the
	 * intent ("Kicking 2 players"), not what became of it, so health comes from the outbox rows the
	 * page already has: the server's last 40. A busy rule can push a quiet rule's rows out of that
	 * window, in which case the quiet rule shows its plain "Fired" line, which is honest.
	 */
	let health = $derived.by(() => {
		const byRule = new Map<string, Health>();
		const rows = [...deliveries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		const since = Math.max(new Date(now).setHours(0, 0, 0, 0), windowStart);
		for (const d of rows) {
			if (!d.triggerId) continue;
			const h = byRule.get(d.triggerId);
			const today = Date.parse(d.createdAt) >= since ? 1 : 0;
			if (h) h.count += today;
			else
				byRule.set(d.triggerId, {
					failing: d.state === 'failed',
					latest: d.createdAt,
					outcome: d.outcome,
					count: today
				});
		}
		return byRule;
	});
	/** when the oldest loaded delivery happened; the counts cannot see past it */
	let windowStart = $derived(
		deliveries.reduce((min, d) => Math.min(min, Date.parse(d.createdAt)), Infinity)
	);
	/** the outbox route's page size: fewer rows than that means the window holds everything */
	const OUTBOX_PAGE = 40;
	let coversToday = $derived(
		deliveries.length < OUTBOX_PAGE || windowStart <= new Date(now).setHours(0, 0, 0, 0)
	);
	/** "31 today", or "31 in the last 3 h" when the loaded window is shorter than the day */
	const countLine = (h: Health) =>
		coversToday ? `${h.count} today` : `${h.count} in the last ${fmtSpan(now - windowStart)}`;
	let failingCount = $derived(data.triggers.filter((t) => health.get(t.id)?.failing).length);
	let lastAction = $derived(
		deliveries.reduce<string | null>(
			(max, d) => (!max || d.createdAt > max ? d.createdAt : max),
			null
		)
	);
	let onlyFailing = $state(false);
	let rows = $derived(onlyFailing ? rules.filter((t) => health.get(t.id)?.failing) : rules);
	// The kill feed rules that are on while nothing comes from the feed ($lib/feed-health): they say
	// so on their rows, and one notice above the list names them.
	let feedSilent = $derived(data.feedStatus.state === 'silent');
	const onFeed = (t: { kind: TriggerKind; enabled: boolean }) =>
		feedSilent && t.enabled && FEED_KINDS.includes(t.kind);
	let waitingOnFeed = $derived(data.triggers.filter(onFeed));
	/** "Bounty", "Bounty and Team kills", "Bounty, Team kills and Long shots", "5 rules" */
	let waitingNames = $derived.by(() => {
		const names = waitingOnFeed.map((t) => t.name);
		if (names.length > 3) return `${names.length} rules`;
		return names.length > 1
			? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
			: (names[0] ?? '');
	});
	let feedStarted = $derived(
		data.feedStatus.startedAt ? fmtAgo(data.feedStatus.startedAt, now) : ''
	);

	interface Form {
		id: string | null;
		kind: TriggerKind;
		name: string;
		enabled: boolean;
		message: string;
		onlyFirstVisit: boolean;
		afterFaction: boolean;
		messages: string;
		everyMinutes: number;
		minPlayers: number;
		maxPlayers: number | null;
		afterMinutes: number;
		cooldownMinutes: number;
		vacBans: boolean;
		gameBans: boolean;
		maxBanAgeDays: number;
		maxPingMs: number;
		durationSeconds: number;
		minAccountDays: number;
		privateProfiles: boolean;
		bannedElsewhere: boolean;
		watchlist: boolean;
		kickAtScore: number;
		spareReserved: boolean;
		reason: string;
		leadMinutes: number;
		leadMessage: string;
		repeatMinutes: number;
		leadersAt100: boolean;
		leadersMessage: string;
		endMessage: string;
		startMessage: string;
		warnAt: number;
		warnMessage: string;
		kickAt: number;
		kickReason: string;
		notCounted: string[];
		/** a Team kill limit lets players take a team kill back by saying sorry in chat */
		sorryOn: boolean;
		sorryWords: string;
		sorryPerMatch: number;
		sorrySeconds: number;
		sorryHint: string;
		sorryReply: string;
		sorryRefused: string;
		lowAt: number;
		untilFull: boolean;
		fullAt: number | null;
		minutes: number;
		/** an AFK watch rule's warning, minutes idle; 0 for none */
		warnMinutes: number;
		windowDays: number;
		slotDays: number;
		slotScope: 'server' | 'org' | 'group';
		/** the reserved-slot group, when the slot goes in one */
		slotGroupId: string;
		characters: 'off' | 'latin' | 'ascii';
		extraScripts: string[];
		allowSymbols: boolean;
		minLetters: number;
		builtinWords: boolean;
		blocked: string;
		allowed: string;
		nameAction: 'kick' | 'alert';
		takenOnly: boolean;
		changes: number;
		windowMinutes: number;
		maxKills: number;
		headshotPct: number;
		headshotMinKills: number;
		/** when a Team switch cooldown starts in each match, and the score it starts at */
		cooldownFrom: 'start' | 'score' | 'time';
		startScore: number;
		closedFaction: string;
		teamNames: Record<string, string>;
		balance: boolean;
		gap: number;
		clans: boolean;
		exempt: string;
		watchOnly: boolean;
		causes: string[];
		minDistanceM: number;
		count: number;
		distanceAction: 'flag' | 'warn' | 'kill' | 'kick' | 'ban';
		banDays: number;
		banScope: 'server' | 'org';
		stopAt: number;
		doneMessage: string;
		streak: number;
		bountyReward: 'slot' | 'none';
		setMessage: string;
		claimMessage: string;
		whisper: string;
		/** a Rotation shuffle rule's map ids, in the order they take turns */
		mapOrder: string[];
		/** a Live server name rule's own name and what it appends */
		liveBase: string;
		liveAppend: string;
		/** a Weather cycle rule's rows (its lightings in their turn, then the server's others) and
		 *  the ticked ones */
		lightOrder: string[];
		lightOn: string[];
		random: boolean;
		/** a Chat command's word, its other words (spaces between), its lines and whom they go to */
		command: string;
		aliases: string;
		replies: string;
		replyTo: 'player' | 'everyone';
		cooldownSeconds: number;
		/** a Staff call's words (spaces between) and what it whispers back */
		staffWords: string;
		reportWords: string;
		ack: string;
		usage: string;
		wait: string;
		/** a Map vote's score, seconds, maps and votes needed, and what it says */
		startAt: number;
		voteSeconds: number;
		voteOptions: number;
		minVotes: number;
		openMessage: string;
		tallyMessage: string;
		resultMessage: string;
		noneMessage: string;
	}
	/** WARDOGS' factions, offered for Team balance; a name the game adds later can still be typed. */
	const FACTIONS = ['Lonestar', 'Valkyra', 'Manticore'];
	/** The alphabets a Latin policy can let in, by the name the rule stores and the one people use. */
	const SCRIPTS: [string, string][] = [
		['Cyrillic', 'Cyrillic'],
		['Greek', 'Greek'],
		['Arabic', 'Arabic'],
		['Hebrew', 'Hebrew'],
		['Thai', 'Thai'],
		['Devanagari', 'Devanagari'],
		['Han', 'Chinese'],
		['Hiragana', 'Hiragana'],
		['Katakana', 'Katakana'],
		['Hangul', 'Korean']
	];
	let form = $state<Form | null>(null);
	/**
	 * Placeholder chips insert into the message field the admin last had the caret in, or the first
	 * one in the form; typing `{faction}` by hand is the commonest thing to get wrong.
	 */
	let formEl = $state<HTMLFormElement>();
	let lastField: HTMLInputElement | HTMLTextAreaElement | null = null;
	const GROUP_LABELS: Record<PlaceholderGroupKey, string> = {
		own: 'Rule',
		player: 'Player',
		stats: 'Here',
		org: 'Org',
		server: 'Server'
	};
	const isText = (el: unknown): el is HTMLInputElement | HTMLTextAreaElement =>
		el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text');
	function insert(token: string) {
		const el =
			lastField?.isConnected && !lastField.disabled
				? lastField
				: formEl?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
						'textarea:not([disabled]):not([data-plain]), input[type=text]:not([disabled]):not([name=name]):not([data-plain])'
					);
		if (!el) return;
		const at = el.selectionStart ?? el.value.length;
		el.setRangeText(`{${token}}`, at, el.selectionEnd ?? at, 'end');
		el.dispatchEvent(new Event('input', { bubbles: true }));
		el.focus();
	}
	let picker = $state<MapPicker>();
	let pendingSel = $state<Partial<MapSelection> | null>(null);
	let busy = $state(false);
	let dry = $state<DryRunResult | null>(null);
	let dryBusy = $state(false);
	let dryFor = $state<string | null>(null);

	$effect(() => {
		if (picker && pendingSel) {
			const sel = pendingSel;
			pendingSel = null;
			void picker.setFrom(sel);
		}
	});

	/** A rule's turn: what it names, in its order, then the rest of what the game lists. */
	function turnOf(named: unknown, all: string[]): string[] {
		const seen = new Set<string>();
		const out: string[] = [];
		for (const id of [...(Array.isArray(named) ? (named as string[]) : []), ...all])
			if (!seen.has(id.toLowerCase())) {
				seen.add(id.toLowerCase());
				out.push(id);
			}
		return out;
	}
	/** A Rotation shuffle rule's turn: the maps it names, then the game's other maps. */
	const mapTurn = (named: unknown) =>
		turnOf(
			named,
			data.catalog.maps.map((m) => m.id)
		);
	function moveMap(f: Form, i: number, by: -1 | 1) {
		const list = f.mapOrder.slice();
		[list[i], list[i + by]] = [list[i + by], list[i]];
		f.mapOrder = list;
	}
	/** A Weather cycle rule's lighting a turn earlier or later: its row goes just above the ticked one
	 *  before it, or just below the one after it. */
	function moveLight(f: Form, l: string, by: -1 | 1) {
		const ticked = f.lightOrder.filter((x) => f.lightOn.includes(x));
		const other = ticked[ticked.indexOf(l) + by];
		if (!other) return;
		const list = f.lightOrder.filter((x) => x !== l);
		list.splice(list.indexOf(other) + (by > 0 ? 1 : 0), 0, l);
		f.lightOrder = list;
	}
	/** The maps the server lists that take only some of its lightings (Sabatulo), and which. */
	let limitedMaps = $derived(
		data.catalog.maps
			.filter((m) => limitsLightings(m.id))
			.map((m) => ({
				name: mapLabel(data.catalog, m.id),
				takes: andList(lightingsOn(m.id, data.catalog.lightings).map((l) => l.display))
			}))
			.filter((m) => m.takes)
	);
	/** A new Weather cycle rule's lightings: clear, fog, cloud and rain, where the server has them. */
	const WEATHER_PICKS = ['DayClear', 'DayEarlyFog', 'DayLateGray', 'DayLateRain'];
	function weatherPicks(): string[] {
		const ids = data.catalog.lightings.map((l) => l.id);
		const picked = ids.filter((id) => WEATHER_PICKS.includes(id));
		return picked.length >= 2 ? picked : ids.slice(0, 2);
	}

	/** The editor for a new rule of a kind, an existing rule, or a copy of one (`copy`). */
	function open(kind: TriggerKind, t?: TriggerView, copy = false) {
		fromPicker = false;
		const c = (t?.config ?? {}) as Record<string, unknown>;
		const s = (k: string, d: string) => (typeof c[k] === 'string' ? (c[k] as string) : d);
		const n = (k: string, d: number) => (typeof c[k] === 'number' ? (c[k] as number) : d);
		const b = (k: string, d: boolean) => (typeof c[k] === 'boolean' ? (c[k] as boolean) : d);
		// a new Kill distance rule kicks, or bans for an author who may ban but not kick, or warns for
		// one who may only whisper
		const distanceAction: Form['distanceAction'] =
			c.action === 'flag' ||
			c.action === 'warn' ||
			c.action === 'kill' ||
			c.action === 'kick' ||
			c.action === 'ban'
				? c.action
				: canKick
					? 'kick'
					: canBanHere || canBanOrg
						? 'ban'
						: canChat
							? 'warn'
							: 'kick';
		// a new Bounty rule gives a slot when its author may reserve one, and announces only otherwise
		const bountyReward: Form['bountyReward'] =
			c.reward === 'none' || (!t && !canSlotHere && !canSlotOrg) ? 'none' : 'slot';
		form = {
			id: copy ? null : (t?.id ?? null),
			kind,
			name: t ? (copy ? `${t.name} (copy)` : t.name) : label(kind),
			enabled: t?.enabled ?? true,
			message: s(
				'message',
				kind === 'faction_change'
					? 'You are now fighting for {faction}, {name}.'
					: kind === 'restart_notice'
						? 'Scheduled restart: the server restarts when this round ends. Rejoin in a minute or two.'
						: kind === 'seed_reward'
							? SEED_WHISPER.slot
							: kind === 'two_teams'
								? 'You have been placed on {team}.'
								: kind === 'switch_cooldown'
									? SWITCH_COOLDOWN_DEFAULTS.message
									: kind === 'afk_protection'
										? 'Seeding: everyone was respawned so the idle kick spares you. {players} of {goal} on.'
										: 'Welcome to {server}, {name}! Read the rules with /rules.'
			),
			onlyFirstVisit: b('onlyFirstVisit', false),
			afterFaction: b('afterFaction', false),
			messages: Array.isArray(c.messages)
				? (c.messages as string[]).join('\n')
				: kind === 'death_whisper'
					? 'While you wait, {name}: join our Discord for events and support.\n{killer} got you with the {weapon}. Tell us how the server plays on our Discord.'
					: 'Join our Discord for events and support.\nNo team-killing. Admins are watching.',
			everyMinutes: n(
				'everyMinutes',
				kind === 'afk_protection' ? 3 : kind === 'weather_cycle' ? 30 : 15
			),
			minPlayers: n(
				'minPlayers',
				kind === 'bounty' || kind === 'afk_watch'
					? 20
					: kind === 'map_vote'
						? MAP_VOTE_DEFAULTS.minPlayers
						: 1
			),
			maxPlayers: typeof c.maxPlayers === 'number' ? c.maxPlayers : null,
			afterMinutes: n(
				'afterMinutes',
				kind === 'switch_cooldown' ? SWITCH_COOLDOWN_DEFAULTS.afterMinutes : 20
			),
			cooldownMinutes: n('cooldownMinutes', 30),
			vacBans: b('vacBans', true),
			gameBans: b('gameBans', false),
			maxBanAgeDays: n('maxBanAgeDays', 0),
			maxPingMs: n('maxPingMs', 200),
			durationSeconds: n('durationSeconds', 60),
			minAccountDays: n('minAccountDays', 0),
			privateProfiles: b('privateProfiles', false),
			bannedElsewhere: b('bannedElsewhere', true),
			watchlist: b('watchlist', false),
			kickAtScore: kickAtScoreOf(c),
			// a High ping kick saved before it could spare reserved slots spares nobody, and a new Death
			// whisper whispers everyone until told otherwise
			spareReserved: b(
				'spareReserved',
				kind === 'death_whisper' ? false : kind !== 'ping_kick' || !t
			),
			reason: s(
				'reason',
				kind === 'name_filter'
					? 'Your name is not allowed on this server: {why}.'
					: kind === 'name_change'
						? 'Changing your name mid-game is not allowed here.'
						: kind === 'ping_kick'
							? 'Ping too high for too long.'
							: kind === 'afk_watch'
								? 'AFK: no kill, death or cash earned for {idle} minutes.'
								: kind === 'kill_distance'
									? distanceText(distanceAction)
									: 'Your account does not meet this server’s requirements.'
			),
			leadMinutes: n('leadMinutes', 30),
			leadMessage: s(
				'leadMessage',
				'Scheduled restart in about {minutes} minutes, at the end of the round then in progress.'
			),
			repeatMinutes: n('repeatMinutes', 0),
			leadersAt100: b('leadersAt100', false),
			leadersMessage: s('leadersMessage', ''),
			endMessage: s('endMessage', 'Match over: {faction} wins on {previous} · {scores}'),
			startMessage: s('startMessage', 'New match on {map}. Good luck!'),
			warnAt: n('warnAt', 2),
			warnMessage: s(
				'warnMessage',
				kind === 'afk_watch'
					? '{name}, you look AFK: no kill, death or cash earned for {idle} min. Play on, or you are kicked at {limit} min.'
					: 'Careful, {name}: that was a team kill ({count} this match).'
			),
			kickAt: n('kickAt', 4),
			kickReason: s('kickReason', 'Team killing ({count} this match).'),
			notCounted: Array.isArray(c.notCounted)
				? [...(c.notCounted as string[])]
				: [...TEAM_KILL_NOT_COUNTED],
			// off until switched on: it reads the chat, which needs Read chat and the chat terms
			sorryOn: Array.isArray(c.sorryWords) && c.sorryWords.length > 0,
			sorryWords: (Array.isArray(c.sorryWords) && c.sorryWords.length
				? (c.sorryWords as string[])
				: SORRY_DEFAULTS.words
			).join(' '),
			sorryPerMatch: n('sorryPerMatch', SORRY_DEFAULTS.perMatch),
			sorrySeconds: n('sorrySeconds', SORRY_DEFAULTS.seconds),
			sorryHint: s('sorryHint', SORRY_DEFAULTS.hint),
			sorryReply: s('sorryReply', SORRY_DEFAULTS.reply),
			sorryRefused: s('sorryRefused', SORRY_DEFAULTS.refused),
			lowAt: n('lowAt', 20),
			untilFull: b('untilFull', true),
			fullAt: typeof c.fullAt === 'number' ? c.fullAt : null,
			minutes: n(
				'minutes',
				kind === 'afk_watch'
					? 15
					: kind === 'switch_cooldown'
						? SWITCH_COOLDOWN_DEFAULTS.minutes
						: 60
			),
			// a new AFK watch rule warns first
			warnMinutes: n('warnMinutes', 10),
			windowDays: n('windowDays', 7),
			slotDays: n('slotDays', kind === 'bounty' ? 1 : 7),
			// a rule saved before the scope existed hands out org-wide slots; a new one, this server's
			slotScope:
				c.scope === 'server'
					? 'server'
					: c.scope === 'group'
						? 'group'
						: t
							? 'org'
							: canSlotHere
								? 'server'
								: 'org',
			slotGroupId: typeof c.groupId === 'string' ? c.groupId : '',
			characters: c.characters === 'ascii' || c.characters === 'off' ? c.characters : 'latin',
			extraScripts: Array.isArray(c.extraScripts) ? (c.extraScripts as string[]) : [],
			allowSymbols: b('allowSymbols', false),
			minLetters: n('minLetters', 0),
			builtinWords: b('builtinWords', !t),
			blocked: Array.isArray(c.blocked) ? (c.blocked as string[]).join('\n') : '',
			allowed: Array.isArray(c.allowed) ? (c.allowed as string[]).join('\n') : '',
			// a new Name change rule only alerts until it is told to kick
			nameAction:
				c.action === 'alert' || c.action === 'kick'
					? c.action
					: kind === 'name_change'
						? 'alert'
						: 'kick',
			takenOnly: b('takenOnly', false),
			changes: n('changes', 1),
			windowMinutes: n('windowMinutes', kind === 'name_change' ? 10 : 5),
			maxKills: n('maxKills', 25),
			headshotPct: n('headshotPct', 70),
			headshotMinKills: n('headshotMinKills', 15),
			cooldownFrom: c.from === 'score' || c.from === 'time' ? c.from : 'start',
			startScore: n('score', SWITCH_COOLDOWN_DEFAULTS.score),
			closedFaction: s('closedFaction', ''),
			teamNames:
				c.names && typeof c.names === 'object' ? { ...(c.names as Record<string, string>) } : {},
			// a rule saved before balancing keeps only closing its faction
			balance: b('balance', !t),
			gap: n('gap', 3),
			clans: b('clans', !t),
			exempt: Array.isArray(c.exempt) ? (c.exempt as string[]).join('\n') : '',
			watchOnly: b('watchOnly', false),
			causes: Array.isArray(c.causes)
				? [...(c.causes as string[])]
				: ['Id.Item.Defibrillator.Standard'],
			minDistanceM: n('minDistanceM', 100),
			count: n('count', 2),
			distanceAction,
			banDays: n('banDays', 0),
			// a new rule bans where its author may: this server's list first
			banScope: c.banScope === 'org' ? 'org' : t || canBanHere || !canBanOrg ? 'server' : 'org',
			stopAt: n('stopAt', 20),
			doneMessage: s('doneMessage', 'Thanks for seeding {server}! The match is live.'),
			streak: n('streak', 15),
			bountyReward,
			setMessage: s('setMessage', bountyTexts(bountyReward).setMessage),
			claimMessage: s('claimMessage', bountyTexts(bountyReward).claimMessage),
			whisper: s('whisper', bountyTexts(bountyReward).whisper),
			mapOrder: mapTurn(c.maps),
			// a new rule starts from the name the server shows now
			liveBase: s('base', liveStatus?.serverName ?? ''),
			liveAppend: s('append', LIVE_NAME_APPEND_DEFAULT),
			lightOrder: turnOf(
				Array.isArray(c.lightings) ? c.lightings : weatherPicks(),
				data.catalog.lightings.map((l) => l.id)
			),
			lightOn: Array.isArray(c.lightings) ? [...(c.lightings as string[])] : weatherPicks(),
			random: b('random', false),
			command: s('command', COMMAND_STARTERS[0].command),
			aliases: Array.isArray(c.aliases) ? (c.aliases as string[]).join(' ') : '',
			replies: Array.isArray(c.replies)
				? (c.replies as string[]).join('\n')
				: COMMAND_STARTERS[0].replies,
			replyTo: c.to === 'everyone' ? 'everyone' : 'player',
			cooldownSeconds: n(
				'cooldownSeconds',
				kind === 'staff_call' ? STAFF_CALL_DEFAULTS.cooldownSeconds : 10
			),
			staffWords: (Array.isArray(c.commands)
				? (c.commands as string[])
				: STAFF_CALL_DEFAULTS.commands
			).join(' '),
			reportWords: (Array.isArray(c.reports)
				? (c.reports as string[])
				: STAFF_CALL_DEFAULTS.reports
			).join(' '),
			ack: s('ack', STAFF_CALL_DEFAULTS.ack),
			usage: s('usage', STAFF_CALL_DEFAULTS.usage),
			wait: s('wait', STAFF_CALL_DEFAULTS.wait),
			startAt: n('startAt', MAP_VOTE_DEFAULTS.startAt),
			voteSeconds: n('seconds', MAP_VOTE_DEFAULTS.seconds),
			voteOptions: n('options', MAP_VOTE_DEFAULTS.options),
			minVotes: n('minVotes', MAP_VOTE_DEFAULTS.minVotes),
			openMessage: s('openMessage', MAP_VOTE_DEFAULTS.openMessage),
			tallyMessage: s('tallyMessage', MAP_VOTE_DEFAULTS.tallyMessage),
			resultMessage: s('resultMessage', MAP_VOTE_DEFAULTS.resultMessage),
			noneMessage: s('noneMessage', MAP_VOTE_DEFAULTS.noneMessage)
		};
		// a new Chat command is named after its word
		if (kind === 'chat_command' && !t) form.name = COMMAND_PREFIX + form.command;
		dry = null;
		pendingSel =
			kind === 'empty_reset' && t
				? {
						map: s('map', ''),
						experiences: Array.isArray(c.experiences) ? (c.experiences as string[]) : [],
						lighting: s('lighting', ''),
						zoneAlternator: s('zoneAlternator', '')
					}
				: null;
	}

	const dryLabel = (kind: TriggerKind) =>
		kind === 'restart_notice'
			? 'Preview next cycle'
			: kind === 'rotation_shuffle'
				? 'Preview next shuffle'
				: kind === 'restart_skip'
					? 'Preview next restart'
					: kind === 'name_filter'
						? 'Dry run, past players'
						: kind === 'ping_kick' || kind === 'afk_watch'
							? 'Check dry-run limits'
							: kind === 'chat_command' || kind === 'staff_call'
								? 'Preview what it sends'
								: 'Dry run, last 24 h';
	const lines = (text: string) =>
		text
			.split(/[\n,]/)
			.map((w) => w.trim())
			.filter(Boolean);
	// A cleared number input binds null, not '': an optional count is sent only when it is a number.
	function config(f: Form): Record<string, unknown> {
		switch (f.kind) {
			case 'welcome':
				return {
					message: f.message,
					onlyFirstVisit: f.onlyFirstVisit,
					afterFaction: f.afterFaction
				};
			case 'faction_change':
				return { message: f.message };
			case 'death_whisper':
				return {
					messages: f.messages.split('\n'),
					cooldownMinutes: Number(f.cooldownMinutes),
					minPlayers: Number(f.minPlayers),
					spareReserved: f.spareReserved,
					exempt: f.exempt.split(/[\s,]+/).filter(Boolean)
				};
			case 'broadcast':
				return {
					messages: f.messages.split('\n'),
					everyMinutes: Number(f.everyMinutes),
					minPlayers: Number(f.minPlayers),
					maxPlayers: typeof f.maxPlayers === 'number' ? f.maxPlayers : null
				};
			case 'empty_reset':
				return {
					...(picker?.selection() ?? {}),
					afterMinutes: Number(f.afterMinutes),
					cooldownMinutes: Number(f.cooldownMinutes)
				};
			case 'risk_kick':
				return {
					vacBans: f.vacBans,
					gameBans: f.gameBans,
					maxBanAgeDays: Number(f.maxBanAgeDays),
					minAccountDays: Number(f.minAccountDays),
					privateProfiles: f.privateProfiles,
					bannedElsewhere: f.bannedElsewhere,
					watchlist: f.watchlist,
					kickAtScore: Number(f.kickAtScore) || null,
					spareReserved: f.spareReserved,
					exempt: f.exempt.split(/[\s,]+/).filter(Boolean),
					reason: f.reason
				};
			case 'name_filter':
				return {
					characters: f.characters,
					extraScripts: f.characters === 'latin' ? f.extraScripts : [],
					allowSymbols: f.allowSymbols,
					minLetters: Number(f.minLetters),
					builtinWords: f.builtinWords,
					blocked: lines(f.blocked),
					allowed: lines(f.allowed),
					action: f.nameAction,
					spareReserved: f.spareReserved,
					exempt: f.exempt.split(/[\s,]+/).filter(Boolean),
					reason: f.reason
				};
			case 'name_change':
				return {
					takenOnly: f.takenOnly,
					changes: Number(f.changes),
					windowMinutes: Number(f.windowMinutes),
					action: f.nameAction,
					spareReserved: f.spareReserved,
					reason: f.reason
				};
			case 'ping_kick':
				return {
					maxPingMs: Number(f.maxPingMs),
					durationSeconds: Number(f.durationSeconds),
					spareReserved: f.spareReserved,
					reason: f.reason
				};
			case 'afk_watch':
				return {
					minutes: Number(f.minutes),
					warnMinutes: Number(f.warnMinutes),
					warnMessage: f.warnMessage,
					action: f.nameAction,
					minPlayers: Number(f.minPlayers),
					spareReserved: f.spareReserved,
					exempt: f.exempt.split(/[\s,]+/).filter(Boolean),
					reason: f.reason
				};
			case 'restart_notice':
				return {
					message: f.message,
					leadMinutes: Number(f.leadMinutes),
					leadMessage: f.leadMessage,
					repeatMinutes: Number(f.repeatMinutes),
					minPlayers: Number(f.minPlayers)
				};
			case 'match_broadcast':
				return {
					leadersAt100: f.leadersAt100,
					leadersMessage: f.leadersMessage,
					endMessage: f.endMessage,
					startMessage: f.startMessage,
					minPlayers: Number(f.minPlayers)
				};
			case 'team_kill':
				return {
					warnAt: Number(f.warnAt),
					warnMessage: f.warnMessage,
					kickAt: Number(f.kickAt),
					kickReason: f.kickReason,
					notCounted: f.notCounted,
					// no words is no sorry; the rest is kept for when it is switched on again
					// ticked with the box left empty, it says sorry with the usual words
					sorryWords: f.sorryOn ? f.sorryWords.trim() || SORRY_DEFAULTS.words.join(' ') : '',
					sorryPerMatch: Number(f.sorryPerMatch),
					sorrySeconds: Number(f.sorrySeconds),
					sorryHint: f.sorryHint,
					sorryReply: f.sorryReply,
					sorryRefused: f.sorryRefused
				};
			case 'kill_rate':
				return {
					windowMinutes: Number(f.windowMinutes),
					maxKills: Number(f.maxKills),
					headshotPct: Number(f.headshotPct),
					headshotMinKills: Number(f.headshotMinKills),
					cooldownMinutes: Number(f.cooldownMinutes)
				};
			case 'kill_distance':
				return {
					causes: f.causes,
					minDistanceM: Number(f.minDistanceM),
					count: Number(f.count),
					action: f.distanceAction,
					banDays: Number(f.banDays),
					banScope: f.banScope,
					reason: f.reason,
					cooldownMinutes: Number(f.cooldownMinutes)
				};
			case 'two_teams':
				return {
					closedFaction: f.closedFaction.trim(),
					names: Object.fromEntries(
						Object.entries(f.teamNames).filter(
							([k, v]) => k !== f.closedFaction.trim() && v?.trim()
						)
					),
					message: f.message,
					balance: f.balance,
					gap: Number(f.gap),
					clans: f.clans,
					exempt: f.exempt.split(/[\s,]+/).filter(Boolean),
					watchOnly: f.watchOnly
				};
			case 'switch_cooldown':
				return {
					from: f.cooldownFrom,
					score: Number(f.startScore),
					afterMinutes: Number(f.afterMinutes),
					minutes: Number(f.minutes),
					message: f.message,
					exempt: f.exempt.split(/[\s,]+/).filter(Boolean)
				};
			case 'afk_protection':
				return {
					everyMinutes: Number(f.everyMinutes),
					stopAt: Number(f.stopAt),
					message: f.message,
					doneMessage: f.doneMessage
				};
			case 'seed_reward':
				return {
					lowAt: Number(f.lowAt),
					untilFull: f.untilFull,
					fullAt: typeof f.fullAt === 'number' ? f.fullAt : null,
					minutes: Number(f.minutes),
					windowDays: Number(f.windowDays),
					slotDays: Number(f.slotDays),
					scope: f.slotScope,
					...(f.slotScope === 'group' ? { groupId: f.slotGroupId } : {}),
					message: f.message
				};
			case 'bounty':
				return {
					streak: Number(f.streak),
					minPlayers: Number(f.minPlayers),
					reward: f.bountyReward,
					slotDays: Number(f.slotDays),
					scope: f.slotScope,
					...(f.slotScope === 'group' ? { groupId: f.slotGroupId } : {}),
					setMessage: f.setMessage,
					claimMessage: f.claimMessage,
					whisper: f.whisper
				};
			case 'rotation_shuffle':
				return { maps: f.mapOrder };
			case 'live_name':
				return { base: f.liveBase, append: f.liveAppend };
			case 'restart_skip':
				return {};
			case 'weather_cycle':
				return {
					lightings: f.lightOrder.filter((l) => f.lightOn.includes(l)),
					everyMinutes: Number(f.everyMinutes),
					random: f.random,
					minPlayers: Number(f.minPlayers)
				};
			case 'chat_command':
				return {
					command: f.command,
					aliases: words(f.aliases),
					replies: f.replies.split('\n'),
					to: f.replyTo,
					cooldownSeconds: Number(f.cooldownSeconds)
				};
			case 'staff_call':
				return {
					commands: words(f.staffWords),
					reports: words(f.reportWords),
					ack: f.ack,
					usage: f.usage,
					wait: f.wait,
					cooldownSeconds: Number(f.cooldownSeconds)
				};
			case 'map_vote':
				return {
					startAt: Number(f.startAt),
					seconds: Number(f.voteSeconds),
					options: Number(f.voteOptions),
					minPlayers: Number(f.minPlayers),
					minVotes: Number(f.minVotes),
					openMessage: f.openMessage,
					tallyMessage: f.tallyMessage,
					resultMessage: f.resultMessage,
					noneMessage: f.noneMessage
				};
		}
	}
	/** Command words as typed in one field: spaces or commas between, a "!" in front or not. */
	const words = (text: string) => text.split(/[\s,]+/).filter(Boolean);
	/** The same as players type them, for a rule's one line: "!rules !r". */
	const typedWords = (list: unknown): string =>
		(Array.isArray(list) ? (list as unknown[]) : [])
			.map((w) => COMMAND_PREFIX + (commandWord(w) || String(w).replace(/^!/, '')))
			.join(' ');
	/** A new Chat command starts from one of these: the word, what it answers and to whom. */
	const COMMAND_STARTERS: {
		label: string;
		command: string;
		aliases: string;
		replies: string;
		cooldown: number;
	}[] = [
		{
			label: 'Rules',
			command: 'rules',
			aliases: '',
			replies:
				'No team killing, no cheating, respect the staff, {name}.\nThe full rules are on our Discord.',
			cooldown: 10
		},
		{
			label: 'Discord',
			command: 'discord',
			aliases: 'dc',
			replies: 'Join our Discord for events and support: discord.gg/your-invite',
			cooldown: 10
		},
		{
			label: 'Help',
			command: 'help',
			aliases: 'commands',
			replies: 'Commands on {server}: {commands}',
			cooldown: 10
		},
		{
			label: 'My stats',
			command: 'me',
			aliases: 'stats',
			replies:
				'{name}: {kills} kills, {deaths} deaths, K/D {kd}, {playtime} played here. Rank: {rank}.',
			cooldown: 30
		},
		{
			label: 'Next map',
			command: 'next',
			aliases: 'maps',
			replies: 'Up next: {next_map}, {next_weather}, {next_mode}. In rotation: {rotation}',
			cooldown: 10
		},
		{
			label: 'Score',
			command: 'score',
			aliases: 'balance',
			replies: 'Score: {scores}, first to {cap}. Players: {teams}',
			cooldown: 10
		},
		{
			label: 'Top players',
			command: 'top',
			aliases: '',
			replies: 'Top of {server}: {top}',
			cooldown: 30
		}
	];
	/** Fills a Chat command's form from a starter; the name follows while it is still a word's. */
	function startFrom(f: Form, st: (typeof COMMAND_STARTERS)[number]) {
		if (f.name === COMMAND_PREFIX + f.command || !f.name.trim())
			f.name = COMMAND_PREFIX + st.command;
		f.command = st.command;
		f.aliases = st.aliases;
		f.replies = st.replies;
		f.replyTo = 'player';
		f.cooldownSeconds = st.cooldown;
	}

	/**
	 * The word typed into a Chat command's editor. The rule's name follows it while the name is
	 * still the word's (or a copy's): the Chat commands list shows the word, and its switch, menu
	 * and Delete go by the name, so the two should not part unless the author parts them.
	 */
	function retype(f: Form, word: string) {
		const was = typedWords([f.command]);
		if (!f.name.trim() || f.name === was || f.name === `${was} (copy)`) f.name = typedWords([word]);
		f.command = word;
	}

	/** The editor for a new Chat command, filled from one of the starters. */
	function startCommand(starter: number) {
		open('chat_command');
		if (form) startFrom(form, COMMAND_STARTERS[starter]);
	}

	async function run(fn: () => Promise<unknown>, done: string) {
		busy = true;
		try {
			await fn();
			if (done) toast(done, 'ok');
			await invalidateAll();
			return true;
		} catch (err) {
			toast(errorMessage(err), 'err');
			return false;
		} finally {
			busy = false;
		}
	}
	async function save() {
		const f = form;
		if (!f) return;
		const body = { name: f.name.trim(), enabled: f.enabled, config: config(f) };
		const ok = await run(
			() =>
				f.id ? api('PATCH', `${path}/${f.id}`, body) : api('POST', path, { kind: f.kind, ...body }),
			f.id ? 'Trigger saved.' : 'Trigger added.'
		);
		if (ok) {
			form = null;
			showListOf(f.kind);
		}
	}
	const toggle = (t: TriggerView) =>
		run(
			() => api('PATCH', `${path}/${t.id}`, { enabled: !t.enabled }),
			t.enabled ? `${t.name} is off.` : `${t.name} is on.`
		);
	async function remove(t: TriggerView) {
		if (
			!(await confirmDialog(`Delete the trigger "${t.name}"?`, { okLabel: 'Delete', danger: true }))
		)
			return;
		if (await run(() => api('DELETE', `${path}/${t.id}`), 'Trigger deleted.'))
			if (dryFor === t.id) dry = null;
	}
	/** The result panel is titled with the rule it was run for; 'form' keys a run from the editor. */
	let dryTitle = $state('');
	async function dryRun(
		kind: TriggerKind,
		cfg: Record<string, unknown>,
		key: string,
		title: string
	) {
		dryBusy = true;
		dryFor = key;
		dryTitle = title;
		try {
			dry = (await api<{ result: DryRunResult }>('POST', `${path}/dry-run`, { kind, config: cfg }))
				.result;
		} catch (err) {
			toast(errorMessage(err), 'err');
		} finally {
			dryBusy = false;
		}
	}

	/** A dry run's lines with repeats folded: a broadcast replayed 96 times is one line, ×96. */
	function grouped(items: DryRunResult['items']): { at: string; text: string; n: number }[] {
		const out: { at: string; text: string; n: number }[] = [];
		for (const it of items) {
			const last = out[out.length - 1];
			if (last && last.text === it.text) last.n++;
			else out.push({ at: it.at, text: it.text, n: 1 });
		}
		return out;
	}

	/** The rule as one sentence; the list shows it, and the editor shows it live as "Reads as". */
	function describe(kind: TriggerKind, config: Record<string, unknown>): string {
		const c = config;
		switch (kind) {
			case 'welcome':
				return `"${c.message}"${c.afterFaction ? ' · after faction pick' : ' · on join'}${c.onlyFirstVisit ? ' · first visit only' : ''}`;
			case 'faction_change':
				return `"${c.message}"`;
			case 'death_whisper': {
				const count = Array.isArray(c.messages) ? c.messages.length : 0;
				const exempt = Array.isArray(c.exempt) ? c.exempt.length : 0;
				const spares = [
					c.spareReserved && 'reserved slots',
					exempt && `${exempt} player${exempt === 1 ? '' : 's'}`
				].filter(Boolean);
				return `${count} message${count === 1 ? '' : 's'} · each player at most every ${c.cooldownMinutes} min · at least ${c.minPlayers} on${spares.length ? ` · spares ${spares.join(' and ')}` : ''}`;
			}
			case 'broadcast':
				return `${(c.messages as string[]).length} message${(c.messages as string[]).length === 1 ? '' : 's'} every ${c.everyMinutes} min · ${typeof c.maxPlayers === 'number' ? `${c.minPlayers} to ${c.maxPlayers}` : `at least ${c.minPlayers}`} on`;
			case 'empty_reset':
				return `to ${c.map ? mapLabel(data.catalog, String(c.map)) : 'the chosen map'} after ${c.afterMinutes} min empty`;
			case 'risk_kick': {
				const banAge = c.maxBanAgeDays ? ` in the last ${c.maxBanAgeDays} days` : '';
				const rules = [
					c.vacBans && `VAC ban${banAge}`,
					c.gameBans && `game ban${banAge}`,
					c.minAccountDays &&
						`account under ${c.minAccountDays} days${c.privateProfiles ? ' or private' : ''}`,
					c.bannedElsewhere && 'banned elsewhere in the org',
					c.watchlist && 'watchlist',
					kickAtScoreOf(c) && `risk ${kickAtScoreOf(c)}+`
				].filter(Boolean);
				const exempt = ((c.exempt as string[] | undefined) ?? []).length;
				const spares = [
					c.spareReserved && 'reserved slots',
					exempt && `${exempt} player${exempt === 1 ? '' : 's'}`
				].filter(Boolean);
				return `${rules.join(', ')}${spares.length ? ` · spares ${spares.join(' and ')}` : ''}`;
			}
			case 'name_filter': {
				const also = ((c.extraScripts as string[] | undefined) ?? []).map(
					(x) => SCRIPTS.find(([k]) => k === x)?.[1] ?? x
				);
				const blocked = ((c.blocked as string[] | undefined) ?? []).length;
				const allowed = ((c.allowed as string[] | undefined) ?? []).length;
				const exempt = ((c.exempt as string[] | undefined) ?? []).length;
				const lists = [
					c.builtinWords && 'built-in list',
					blocked && `${blocked} word${blocked === 1 ? '' : 's'}`
				].filter(Boolean);
				const spares = [
					c.spareReserved && 'reserved slots',
					exempt && `${exempt} player${exempt === 1 ? '' : 's'}`
				].filter(Boolean);
				return [
					c.characters === 'ascii'
						? 'ASCII only'
						: c.characters === 'latin'
							? `${['Latin', ...also].join(', ')} letters`
							: '',
					c.characters !== 'off' && c.allowSymbols ? 'emoji and symbols allowed' : '',
					c.minLetters ? `at least ${c.minLetters} letters` : '',
					lists.length
						? `${lists.join(' and ')}${allowed ? `, ${allowed} exception${allowed === 1 ? '' : 's'}` : ''}`
						: '',
					c.action === 'alert' ? 'alert only' : 'kick',
					spares.length ? `spares ${spares.join(' and ')}` : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'name_change':
				return [
					c.takenOnly ? "taking another player's name" : 'any name change',
					Number(c.changes) > 1 ? `${c.changes} changes in ${c.windowMinutes} min` : '',
					c.action === 'kick'
						? `kick${c.spareReserved ? ', flag reserved slots' : ''}`
						: 'alert only'
				]
					.filter(Boolean)
					.join(' · ');
			case 'ping_kick':
				return `ping over ${c.maxPingMs} ms for ${c.durationSeconds} s${c.spareReserved ? ' · spares reserved slots' : ''}`;
			case 'afk_watch': {
				const exempt = ((c.exempt as string[] | undefined) ?? []).length;
				const spares = [
					c.spareReserved && 'reserved slots',
					exempt && `${exempt} player${exempt === 1 ? '' : 's'}`
				].filter(Boolean);
				return [
					`no kill, death or cash earned for ${c.minutes} min of a live match, ${c.minPlayers}+ on`,
					Number(c.warnMinutes) ? `warn at ${c.warnMinutes} min` : '',
					c.action === 'alert' ? 'alert only' : 'kick',
					spares.length ? `spares ${spares.join(' and ')}` : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'restart_notice':
				return `"${c.message}"${c.leadMinutes ? ` · heads-up ${c.leadMinutes} min before` : ''}${c.repeatMinutes ? ` · again every ${c.repeatMinutes} min` : ''} · at least ${c.minPlayers} on`;
			case 'match_broadcast':
				return [
					c.endMessage ? `end: "${c.endMessage}"` : '',
					c.startMessage ? `start: "${c.startMessage}"` : ''
				]
					.filter(Boolean)
					.join(' · ')
					.concat(` · at least ${c.minPlayers} on`);
			case 'team_kill': {
				const left = Array.isArray(c.notCounted)
					? (c.notCounted as string[])
					: TEAM_KILL_NOT_COUNTED;
				const sorry = Array.isArray(c.sorryWords) ? (c.sorryWords as string[]) : [];
				return [
					c.warnAt ? `whisper from ${c.warnAt} team kill${c.warnAt === 1 ? '' : 's'}` : '',
					c.kickAt ? `kick at ${c.kickAt}` : '',
					'per match',
					left.length > 3
						? `${left.length} causes not counted`
						: left.length
							? `${left.map((x) => notCountedLabel(x)).join(', ')} not counted`
							: '',
					sorry.length
						? `${COMMAND_PREFIX}${sorry[0]} takes one back within ${c.sorrySeconds} s, ${c.sorryPerMatch} a match`
						: ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'kill_rate':
				return [
					c.maxKills ? `${c.maxKills} kills` : '',
					c.headshotPct ? `${c.headshotPct}% headshots from ${c.headshotMinKills} kills` : ''
				]
					.filter(Boolean)
					.join(' or ')
					.concat(` in ${c.windowMinutes} min · flag only · again after ${c.cooldownMinutes} min`);
			case 'kill_distance': {
				const causes = (c.causes as string[] | undefined) ?? [];
				const weapons =
					causes.length > 3
						? `${causes.length} weapons`
						: causes.map((x) => causeLabel(x)).join(', ') || 'no weapon';
				const days = Number(c.banDays);
				const act =
					c.action === 'ban'
						? `ban ${c.banScope === 'org' ? 'on every server' : 'here'} ${days ? `for ${days} day${days === 1 ? '' : 's'}` : 'for good'}`
						: c.action === 'kick' || c.action === 'kill'
							? c.action
							: `${c.action === 'warn' ? 'warn' : 'flag'} · again after ${c.cooldownMinutes} min`;
				const far = Number(c.minDistanceM) > 0 ? `from ${c.minDistanceM} m` : 'at any distance';
				return `${weapons} ${far} · ${c.count === 1 ? '1 kill' : `${c.count} kills in a match`} · ${act}`;
			}
			case 'two_teams': {
				const names = Object.entries((c.names as Record<string, string> | undefined) ?? {}).map(
					([k, v]) => `${k} as ${v}`
				);
				const exempt = Array.isArray(c.exempt) ? c.exempt.length : 0;
				return [
					c.watchOnly ? 'Watch only' : '',
					c.closedFaction
						? c.balance
							? `${c.closedFaction} closed`
							: `${c.closedFaction} closed, its players moved to the smaller side`
						: '',
					c.balance ? `sides within ${c.gap ?? 3}${c.clans ? ', clans together' : ''}` : '',
					exempt ? `${exempt} never moved` : '',
					names.length ? names.join(', ') : '',
					c.message ? 'with a whisper' : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'switch_cooldown': {
				const exempt = Array.isArray(c.exempt) ? c.exempt.length : 0;
				return [
					`${c.minutes} min on a side before a switch`,
					c.from === 'score'
						? `once a side reaches ${c.score}`
						: c.from === 'time'
							? `after minute ${c.afterMinutes} of a match`
							: 'from the start of a match',
					'a switch sooner is moved back',
					exempt ? `${exempt} never moved` : '',
					c.message ? 'with a whisper' : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'afk_protection':
				return `kill everyone every ${c.everyMinutes} min while fewer than ${c.stopAt} are on and no side has scored · then off until the server empties or restarts${c.message ? ' · with a broadcast' : ''}${c.doneMessage ? ' · thanks at the start' : ''}`;
			case 'bounty': {
				const days = Number(c.slotDays);
				return [
					`${c.streak} kills without dying, with ${c.minPlayers}+ on`,
					c.reward === 'none'
						? 'announced only'
						: `${giftWords(c, 'reserved slot')} for ${days} day${days === 1 ? '' : 's'}`,
					c.claimMessage ? 'announces the claim' : '',
					c.whisper ? 'whispers the claimer' : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'seed_reward':
				return `${c.minutes} min with ${c.lowAt} or fewer on${c.untilFull === false ? '' : `, staying until ${typeof c.fullAt === 'number' ? `${c.fullAt}+ on` : 'it fills'}`}, within ${c.windowDays} day${c.windowDays === 1 ? '' : 's'} · ${giftWords(c, 'slot')} for ${c.slotDays} day${c.slotDays === 1 ? '' : 's'}${c.message ? ' · with a whisper' : ''}`;
			case 'rotation_shuffle': {
				const maps = Array.isArray(c.maps) ? (c.maps as string[]) : [];
				return `${maps.length ? maps.map((m) => mapLabel(data.catalog, m)).join(', ') : 'The maps'} in turn · zones in turn · a new order every day`;
			}
			case 'live_name':
				return `${c.base} + ${c.append} · at most once a minute`;
			case 'restart_skip':
				return 'Skips the map a restart starts on, when the rotation does not have it';
			case 'weather_cycle': {
				const ls = Array.isArray(c.lightings) ? (c.lightings as string[]) : [];
				const which =
					ls.length > 4
						? `${ls.length} lightings ${c.random ? 'at random' : 'in turn'}`
						: c.random
							? `${ls.map((l) => lightingLabel(data.catalog, l)).join(', ')} at random`
							: ls.map((l) => lightingLabel(data.catalog, l)).join(' → ');
				return `${which} · every ${c.everyMinutes} min · at least ${c.minPlayers} on`;
			}
			case 'chat_command': {
				const also = typedWords(c.aliases);
				const n = Array.isArray(c.replies) ? c.replies.filter((r) => String(r).trim()).length : 0;
				const secs = Number(c.cooldownSeconds) || 0;
				return [
					`${typedWords([c.command])}${also ? ` (also ${also})` : ''}`,
					`${n} line${n === 1 ? '' : 's'} ${c.to === 'everyone' ? 'said to everyone' : 'whispered to the player'}`,
					secs
						? c.to === 'everyone'
							? `at most once every ${secs} s`
							: `each player at most every ${secs} s`
						: ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'staff_call': {
				const calls = typedWords(c.commands);
				const reports = typedWords(c.reports);
				return [
					calls ? `${calls} to Discord` : '',
					reports ? `${reports} with the player named` : '',
					`a player's calls at least ${c.cooldownSeconds} s apart`,
					c.ack ? 'whispers back' : ''
				]
					.filter(Boolean)
					.join(' · ');
			}
			case 'map_vote': {
				const needed = Number(c.minVotes) || 1;
				return [
					`at ${c.startAt} points with ${c.minPlayers}+ on`,
					`${c.options} maps for ${c.seconds} s`,
					`${COMMAND_PREFIX}1 to ${COMMAND_PREFIX}${c.options} in chat`,
					needed > 1 ? `${needed} votes needed` : '',
					'the winner next in the rotation'
				]
					.filter(Boolean)
					.join(' · ');
			}
		}
	}

	/** What a Map vote waits for before it can read the chat, as the Chat commands list words it. */
	const VOTE_WAITS = {
		build: "this server's build does not serve the in-game chat",
		terms: "the game's chat terms have not been accepted on this server (Chat tab)",
		failing: 'the chat cannot be read right now; votes open again once it can'
	} as const;
	const voteWait = (t: TriggerView): keyof typeof VOTE_WAITS | '' =>
		t.kind !== 'map_vote' ? '' : chatWaitOf(t);
	/** What a rule that reads the chat waits for, '' for nothing (or a rule that is off). */
	const chatWaitOf = (t: TriggerView): keyof typeof VOTE_WAITS | '' =>
		!t.enabled
			? ''
			: !data.features.chat
				? 'build'
				: t.chatWait === 'terms' || t.chatWait === 'failing' || t.chatWait === 'build'
					? t.chatWait
					: '';
	/** What a Team kill limit's sorry waits for: the rule whispers and kicks all the same. */
	const SORRY_WAITS = {
		...VOTE_WAITS,
		failing: 'the chat cannot be read right now; a sorry counts again once it can'
	} as const;
	const sorryWait = (t: TriggerView): keyof typeof VOTE_WAITS | '' =>
		t.kind === 'team_kill' &&
		Array.isArray(t.config.sorryWords) &&
		(t.config.sorryWords as string[]).length > 0
			? chatWaitOf(t)
			: '';
</script>

<!-- The tab's two lists, as links: the address says which one shows. The link followed keeps the
     focus, as a button would: this is one page, and the keyboard goes on from where it was. -->
<nav class="join mb-4" aria-label="Automation lists">
	<a
		class="btn {view === 'rules' ? 'btn-primary' : ''}"
		href={viewHref('rules')}
		aria-current={view === 'rules' ? 'true' : undefined}
		data-sveltekit-replacestate
		data-sveltekit-noscroll
		data-sveltekit-keepfocus>Rules · {rules.length}</a
	>
	<a
		class="btn {view === 'commands' ? 'btn-primary' : ''}"
		href={viewHref('commands')}
		aria-current={view === 'commands' ? 'true' : undefined}
		data-sveltekit-replacestate
		data-sveltekit-noscroll
		data-sveltekit-keepfocus>Chat commands · {chatRules.length}</a
	>
</nav>

<!-- A dry run from a row opens above its list, so the rows never change height. -->
{#snippet rowDry()}
	{#if dry && dryFor !== 'form' && !form && isChat(dry) === (view === 'commands')}
		<div class="mb-3 rounded-ctl border border-l-2 border-black border-l-accent bg-ink-900 p-3">
			{@render dryResult(dry, dryTitle)}
		</div>
	{/if}
{/snippet}

{#if view === 'commands'}
	<p class="mb-4 text-[13px] text-mist-400">
		Chat commands answer what players type in the in-game chat of {data.server.demo
			? 'the demo server'
			: 'this server'}: <span class="font-mono">{COMMAND_PREFIX}</span> and a word. What they answer is
		recorded nowhere, not under Recent actions and not in the audit trail: the panel keeps nothing of
		what players type.
	</p>
	<ChatRules
		rules={chatRules}
		serverId={id}
		chat={data.features.chat}
		{canReadChat}
		staffHooks={data.staffHooks}
		{admin}
		{busy}
		{dryBusy}
		{now}
		lacks={needs('chat_command')}
		starters={COMMAND_STARTERS}
		above={rowDry}
		onadd={(kind) => open(kind)}
		onstart={startCommand}
		onedit={(t, copy) => open(t.kind, t, copy)}
		ontoggle={toggle}
		onremove={remove}
		onpreview={(t) => dryRun(t.kind, t.config, t.id, t.name)}
	/>
{:else}
	<p class="mb-4 text-[13px] text-mist-400">
		Rules act on {data.server.demo ? 'the demo server' : 'this server'} as things happen: a join, a kill,
		a quiet hour. Every action is recorded below and in the audit trail as
		<span class="chip">trigger</span>, but for a Death whisper that went, which is only below.
	</p>
{/if}

<!-- The Rules list from here down stays where it is while the other list shows, hidden: what it
     was narrowed to is there again on the way back. -->
<div class="mb-3 flex flex-wrap items-start gap-3" hidden={view !== 'rules'}>
	<div class="min-w-0 grow">
		<span class="label-sm mb-0">Rules</span>
		<div class="mt-0.5 text-[12.5px] text-mist-400">
			{#if rules.length}
				{rules.length} rule{rules.length === 1 ? '' : 's'} · {rules.filter((t) => t.enabled).length} on
				{#if lastAction}· last action <span title={fmtTime(lastAction)}
						>{fmtAgo(lastAction, now)}</span
					>{/if}
				{#if waitingOnFeed.length}
					· <span class="text-warn">{waitingOnFeed.length} waiting on the kill feed</span>
				{/if}
				{#if failingCount}
					· <button
						type="button"
						class="cursor-pointer text-danger underline decoration-danger/50 underline-offset-2 hover:decoration-danger"
						aria-pressed={onlyFailing}
						onclick={() => (onlyFailing = !onlyFailing)}
						>{failingCount} failing{onlyFailing ? ' · show all' : ''}</button
					>
				{/if}
			{:else}
				No {chatRules.length ? 'other ' : ''}rules on this server yet
			{/if}
		</div>
	</div>
	{#if admin}
		<button type="button" class="btn" aria-haspopup="dialog" onclick={() => (picking = true)}
			>Add rule</button
		>
	{/if}
</div>

{#if view === 'rules' && waitingOnFeed.length}
	<div
		class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-warn/30 bg-warn/10 px-3 py-2 text-[13px]"
	>
		<span class="min-w-0 grow basis-105"
			><span class="font-semibold">The kill feed is silent.</span>
			<span class="text-mist-400"
				>Nothing has come from it since the server started {feedStarted}, so {waitingNames} cannot act.</span
			></span
		>
		{#if can(data.server.caps, 'config.apply')}
			<a class="btn btn-sm" href="/server/{encodeURIComponent(id)}/config">Check the kill feed</a>
		{/if}
	</div>
{/if}

{#if view === 'rules'}{@render rowDry()}{/if}

<div class="space-y-2" hidden={view !== 'rules'}>
	{#each rows as t (t.id)}
		{@const h = health.get(t.id)}
		<!-- An off row fades its contents, not the panel: opacity on the panel would fade the ⋯ menu
		     too and trap it under the next row. -->
		<div class="panel py-3.5">
			<div class="flex items-start gap-3">
				<button
					type="button"
					role="switch"
					aria-checked={t.enabled}
					aria-label="{t.name}: {t.enabled ? 'on' : 'off'}"
					class="mt-1 h-[18px] w-8 shrink-0 cursor-pointer rounded-full border border-black transition disabled:cursor-not-allowed {t.enabled
						? 'bg-accent'
						: 'bg-ink-700 opacity-60'}"
					disabled={!admin || busy}
					onclick={() => toggle(t)}
				>
					<span
						class="block h-3 w-3 rounded-full bg-ink-950 transition-transform {t.enabled
							? 'translate-x-[15px]'
							: 'translate-x-[2px]'}"
					></span>
				</button>
				<div class="min-w-0 flex-1 {t.enabled ? '' : 'opacity-60'}">
					<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
						{#if admin}
							<button
								type="button"
								class="cursor-pointer text-left font-semibold hover:text-white"
								onclick={() => open(t.kind, t)}>{t.name}</button
							>
						{:else}
							<span class="font-semibold">{t.name}</span>
						{/if}
						{#if h?.failing}<Badge tone="err">▲ failing</Badge>{/if}
						<span class="chip">{label(t.kind)}</span>
					</div>
					<div class="mt-0.5 line-clamp-2 text-[13px] text-mist-400">
						{#if t.kind === 'live_name'}
							<span class="font-mono text-[12.5px]">{t.config.base}</span> +
							<span class="font-mono text-[12.5px] text-mist-100">{t.config.append}</span> · at most once
							a minute
						{:else}
							{describe(t.kind, t.config)}
						{/if}
					</div>
					{#if t.slotGroupGone}
						<!-- said to everyone who reads the rules: it names no group, only that there is none -->
						<div class="mt-0.5 text-[12px] text-warn">
							The reserved-slot group it gives its slots in is gone, so it gives none. Edit the rule
							to choose where they go.
						</div>
					{/if}
					{#if t.kind === 'bounty' && t.enabled && t.bounty}
						{@const b = t.bounty}
						<div class="mt-0.5 text-[12px] text-mist-100">
							Open: <a
								class="link"
								href="/server/{id}/players/{b.steamId}"
								data-sveltekit-preload-data="tap">{b.name}</a
							>, marked at {b.streak} kills without dying · set
							<span title={fmtTime(b.setAt)}>{fmtAgo(b.setAt, now)}</span>
						</div>
					{/if}
					{#if t.kind === 'afk_protection' && t.enabled && t.phase}
						{@const phase = t.phase}
						<!-- Where it stands: acting while the server seeds, or off since a match went live. -->
						<div class="mt-0.5 text-[12px] {phase.on ? 'text-mist-100' : 'text-warn'}">
							{#if phase.on}
								Active while fewer than {t.config.stopAt} are on
							{:else}
								Paused
								{#if phase.since}<span title={fmtTime(phase.since)}>{fmtAgo(phase.since, now)}</span
									>{/if}: {phase.why} · back on once the server empties or restarts
							{/if}
						</div>
					{/if}
					{#if t.kind === 'live_name'}
						<!-- What it last wrote, why it could not, or that its own name went back once off. -->
						{@const ln = t.liveName}
						<div
							class="mt-0.5 text-[12px] {t.enabled && ln?.refused ? 'text-warn' : 'text-mist-600'}"
						>
							{#if !t.enabled}
								Off{#if ln?.restored && ln.at}
									· name put back to <span class="font-mono text-mist-400">{ln.name}</span>
									<span title={fmtTime(ln.at)}>{fmtAgo(ln.at, now)}</span>{/if}
							{:else if ln?.refused}
								Not written: {ln.refused}{#if ln.since}
									· <span title={fmtTime(ln.since)}>{fmtAgo(ln.since, now)}</span>{/if}
							{:else if ln?.at}
								Now <span class="font-mono text-mist-400">{ln.name}</span> · written
								<span title={fmtTime(ln.at)}>{fmtAgo(ln.at, now)}</span>
							{:else}
								Nothing written yet{#if needs(t.kind)}
									· {needs(t.kind)}{/if}
							{/if}
						</div>
					{:else}
						<!-- One of five shapes, most urgent first: failing, off, waiting on a silent kill feed, fired, never fired. -->
						<div
							class="mt-0.5 text-[12px] {h?.failing
								? 'text-mist-100'
								: onFeed(t)
									? 'text-warn'
									: 'text-mist-600'}"
						>
							{#if h?.failing}
								Latest actions failed · <span class="font-mono text-[11.5px] text-mist-400"
									>{h.outcome}</span
								>
								· <span title={fmtTime(h.latest)}>{fmtAgo(h.latest, now)}</span>
								<button type="button" class="ml-1 btn btn-sm" onclick={() => seeActions(t)}
									>See actions</button
								>
							{:else if !t.enabled}
								Off · {#if t.lastFiredAt}last fired <span title={fmtTime(t.lastFiredAt)}
										>{fmtAgo(t.lastFiredAt, now)}</span
									>{:else}never fired{/if}
							{:else if voteWait(t)}
								<span class="text-warn">Waiting: {VOTE_WAITS[voteWait(t) || 'failing']}</span>
							{:else if onFeed(t)}
								Waiting on the kill feed · nothing since the server started {feedStarted} ·
								{#if t.lastFiredAt}last fired <span title={fmtTime(t.lastFiredAt)}
										>{fmtAgo(t.lastFiredAt, now)}</span
									>{:else}never fired{/if}
							{:else if t.lastFiredAt}
								Fired <span title={fmtTime(t.lastFiredAt)}>{fmtAgo(t.lastFiredAt, now)}</span>
								{#if h?.count}· {countLine(h)}{:else if t.fireCount}· {t.fireCount} action{t.fireCount ===
									1
										? ''
										: 's'} so far{/if}
							{:else}
								Never fired{#if needs(t.kind)}
									· {needs(t.kind)}{/if}
							{/if}
						</div>
						{#if sorryWait(t)}
							<div class="mt-0.5 text-[12px] text-warn">
								{COMMAND_PREFIX}{(t.config.sorryWords as string[])[0]} waits: {SORRY_WAITS[
									sorryWait(t) || 'failing'
								]}
							</div>
						{/if}
					{/if}
				</div>
				{#if admin}
					<RowMenu label="Actions for {t.name}">
						{#if t.kind !== 'live_name'}
							<button
								type="button"
								class="menu-item"
								role="menuitem"
								disabled={dryBusy}
								onclick={() => dryRun(t.kind, t.config, t.id, t.name)}>{dryLabel(t.kind)}</button
							>
						{/if}
						<button type="button" class="menu-item" role="menuitem" onclick={() => open(t.kind, t)}
							>Edit</button
						>
						<button
							type="button"
							class="menu-item"
							role="menuitem"
							onclick={() => open(t.kind, t, true)}>Duplicate</button
						>
						<hr class="my-1 border-black" />
						<button
							type="button"
							class="menu-item text-danger!"
							role="menuitem"
							disabled={busy}
							onclick={() => remove(t)}>Delete</button
						>
					</RowMenu>
				{/if}
			</div>
		</div>
	{:else}
		<div class="flex flex-col items-center gap-3 panel py-7 text-center">
			{#if admin && !onlyFailing}
				<p class="text-mist-100">Most servers start with these two.</p>
				<div class="flex flex-wrap justify-center gap-2">
					<button type="button" class="btn btn-primary" onclick={() => open('welcome')}
						>+ Welcome whisper</button
					>
					<button type="button" class="btn" onclick={() => open('broadcast')}
						>+ Scheduled broadcast</button
					>
				</div>
				<button
					type="button"
					class="cursor-pointer text-[12.5px] text-mist-400 underline decoration-mist-600 underline-offset-[3px] hover:text-mist-100"
					onclick={() => (picking = true)}>Or see all {KINDS.length} kinds of rule</button
				>
			{:else if onlyFailing}
				<p class="text-mist-600">No rule is failing.</p>
			{:else}
				<p class="text-mist-600">
					No {chatRules.length ? 'other ' : ''}rules on this server yet.
				</p>
			{/if}
		</div>
	{/each}
</div>

{#snippet chatNamesNote()}
	<p class="note">
		Weather, game mode and modifiers are said in the game's English unless the owners of
		{data.server.orgName} give them names of their own,
		{#if data.server.manager}
			under <a
				class="text-accent hover:underline"
				href="/orgs/{encodeURIComponent(data.server.orgId)}/messages">Names in chat</a
			> on the organisation's Messages tab.
		{:else}
			under Names in chat on the organisation's Messages tab.
		{/if}
	</p>
{/snippet}

{#snippet placeholders(kind: TriggerKind, texts: string[], said: boolean = false)}
	{@const odd = unfilled(texts, kind, said)}
	<div class="space-y-1 text-[12px] text-mist-600">
		{#each placeholdersFor(kind, said) as g (g.key)}
			<div class="flex items-baseline gap-1">
				<span class="w-16 shrink-0">{GROUP_LABELS[g.key]}</span>
				<div class="flex flex-wrap gap-1">
					{#each g.names as n (n)}
						<button
							type="button"
							class="chip cursor-pointer text-mist-100 transition hover:bg-white/12"
							title="Insert {'{' + n + '}'} at the caret"
							onclick={() => insert(n)}>{'{' + n + '}'}</button
						>
					{/each}
				</div>
			</div>
		{/each}
		{#if odd.length}
			<p class="text-warn">Not filled here: {odd.join(' ')}</p>
		{/if}
	</div>
{/snippet}

<!-- A slot in one of the organisation's reserved-slot groups: offered to those who edit its
     reserved slots (they get the groups by name). Anyone else sees that a rule names a group and
     no more, and cannot save one. (A snippet's parameter takes no bind:group, so this radio follows
     the form's scope by hand; the two beside it are bound to it.) -->
{#snippet slotGroupChoice(f: Form, off: boolean)}
	{@const groups = slotGroups ?? []}
	{@const usable = canSlotOrg && !off && groups.length > 0}
	{#if groups.length || f.slotScope === 'group'}
		<div class="flex flex-wrap items-center gap-2">
			<label class="flex items-center gap-2 {usable ? '' : 'text-mist-600'}"
				><input
					type="radio"
					checked={f.slotScope === 'group'}
					disabled={!usable}
					onchange={() => {
						f.slotScope = 'group';
						if (!slotGroup(f.slotGroupId)) f.slotGroupId = groups[0]?.id ?? '';
						fitWhisper(f);
					}}
				/>
				{slotGroups ? 'in the group' : 'in a reserved-slot group'}</label
			>
			{#if slotGroups}
				<select
					class="input w-auto pr-[30px]"
					aria-label="Reserved-slot group"
					bind:value={f.slotGroupId}
					onchange={() => fitWhisper(f)}
					disabled={!usable || f.slotScope !== 'group'}
					required={f.slotScope === 'group'}
				>
					{#if !slotGroup(f.slotGroupId)}
						<option value={f.slotGroupId} disabled
							>{f.slotGroupId ? 'A group that is gone' : 'Choose a group'}</option
						>
					{/if}
					{#each groups as g (g.id)}
						<option value={g.id}
							>{g.name}{g.tier ? `, queue tier ${g.tier}` : ''}{g.on ? '' : ' (off)'}</option
						>
					{/each}
				</select>
			{/if}
		</div>
	{:else if slotGroups && canSlotOrg && !off}
		<!-- nothing to choose yet: say where groups are made -->
		<p class="basis-full text-[12px] text-mist-600">
			Or in a reserved-slot group, once the organisation has one: they are made on its
			<a
				class="text-accent hover:underline"
				href="/orgs/{encodeURIComponent(data.server.orgId)}/reserved">Reserved slots</a
			> tab.
		</p>
	{/if}
{/snippet}

<!-- What the group chosen means for the slot: nothing while it is off, and only on its servers. -->
{#snippet slotGroupNote(f: Form)}
	{@const g = f.slotScope === 'group' ? slotGroup(f.slotGroupId) : null}
	{#if f.slotScope === 'group' && slotGroups && !g && f.slotGroupId}
		<p class="text-[12px] text-warn">
			The group this rule gave its slots in is gone, so it gives none. Choose where they go.
		</p>
	{/if}
	{#if g?.tier}
		<p class="text-[12px] text-mist-400">
			{g.name} gives queue priority, tier {g.tier}, in place of a slot.
		</p>
	{/if}
	{#if g && !g.on}
		<p class="text-[12px] text-mist-400">
			{g.name} is switched off. The player goes on its list now and gets {g.tier
				? 'the tier'
				: 'a slot'} once it is switched on; the days run from the grant either way.
		</p>
	{:else if g && !g.here}
		<p class="text-[12px] text-mist-400">
			{g.name} is not given to this server. What it gives counts on the servers it is given to.
		</p>
	{/if}
{/snippet}

{#snippet dryResult(r: DryRunResult, title: string)}
	<div class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
		<span class="caps text-accent"
			>{r.kind === 'restart_notice'
				? 'Next cycle'
				: r.kind === 'rotation_shuffle'
					? 'Next shuffle'
					: r.kind === 'restart_skip'
						? 'Next restart'
						: r.kind === 'chat_command' || r.kind === 'staff_call'
							? 'Preview'
							: 'Dry run'} · {title}</span
		>
		{#if r.kind === 'restart_notice'}
			<span
				><b class={r.fires ? 'text-warn' : 'text-ok'}>{r.fires}</b> broadcast{r.fires === 1
					? ''
					: 's'}</span
			>
		{:else if r.kind === 'rotation_shuffle'}
			<span
				><b class={r.fires ? 'text-warn' : 'text-ok'}>{r.fires}</b> shuffle{r.fires === 1
					? ''
					: 's'} before the next restart</span
			>
		{:else if r.kind === 'restart_skip'}
			<span>The map is checked at the first look after the restart</span>
		{:else if r.kind === 'name_filter'}
			<span
				>Everyone who has played here: would have matched <b
					class={r.fires ? 'text-warn' : 'text-ok'}>{r.fires}</b
				>
				name{r.fires === 1 ? '' : 's'}</span
			>
		{:else if r.kind === 'afk_watch' || r.kind === 'switch_cooldown'}
			<span>Nothing to replay</span>
		{:else if r.kind === 'chat_command' || r.kind === 'staff_call'}
			<span>What it would send</span>
		{:else if r.kind === 'death_whisper'}
			<span
				>Replayed the last 24 h on this server: would have whispered <b
					class={r.fires ? 'text-warn' : 'text-ok'}>{r.fires}</b
				>
				time{r.fires === 1 ? '' : 's'}</span
			>
		{:else if r.kind === 'map_vote'}
			<span
				>Replayed the last 24 h on this server: would have opened <b
					class={r.fires ? 'text-warn' : 'text-ok'}>{r.fires}</b
				>
				vote{r.fires === 1 ? '' : 's'}</span
			>
		{:else if r.kind === 'weather_cycle'}
			<span
				>Replayed the last 24 h on this server: would have changed the weather <b
					class={r.fires ? 'text-warn' : 'text-ok'}>{r.fires}</b
				>
				time{r.fires === 1 ? '' : 's'}</span
			>
		{:else if r.kind === 'bounty'}
			<span
				>Replayed the last 24 h on this server: would have set <b
					class={r.fires ? 'text-warn' : 'text-ok'}>{r.fires}</b
				>
				bount{r.fires === 1 ? 'y' : 'ies'}</span
			>
		{:else}
			<span
				>Replayed the last 24 h on this server: would have fired <b
					class={r.fires ? 'text-warn' : 'text-ok'}>{r.fires}</b
				>
				time{r.fires === 1 ? '' : 's'}</span
			>
		{/if}
		<button
			type="button"
			class="ml-auto btn btn-sm btn-ghost"
			aria-label="Close the dry run"
			onclick={() => (dry = null)}>✕</button
		>
	</div>
	{#if r.items.length}
		<ul class="max-h-56 space-y-0.5 overflow-y-auto font-mono text-[12px]">
			{#each grouped(r.items) as it, i (i)}
				<li>
					<span class="text-mist-600">{fmtTime(it.at)}</span>
					{it.text}
					{#if it.n > 1}<span class="text-mist-600">×{it.n}</span>{/if}
				</li>
			{/each}
			{#if r.fires > r.items.length}<li class="text-mist-600">
					… and {r.fires - r.items.length} more
				</li>{/if}
		</ul>
	{/if}
	{#each r.notes as n (n)}<p class="note">{n}</p>{/each}
{/snippet}

{#if picking}
	<RulePicker rules={data.triggers} lacks={short} onpick={pick} onclose={() => (picking = false)} />
{/if}

{#if form}
	{@const f = form}
	<Modal
		title="{f.id ? 'Edit' : 'New'} · {label(f.kind)}"
		wide={f.kind === 'empty_reset' || f.kind === 'name_filter'}
		back={fromPicker
			? {
					label: 'All rules',
					onclick: () => {
						form = null;
						picking = true;
					}
				}
			: undefined}
		onclose={() => (form = null)}
	>
		<form
			class="space-y-3"
			bind:this={formEl}
			onfocusin={(e) => {
				// a bare data-plain is an empty string in the dataset, so look for the attribute itself
				if (isText(e.target) && e.target.name !== 'name' && !e.target.hasAttribute('data-plain'))
					lastField = e.target;
			}}
			onsubmit={(e) => {
				e.preventDefault();
				save();
			}}
		>
			<p class="-mt-2 text-[13px] text-mist-400">{blurb(f.kind)}</p>
			{#if needs(f.kind)}<p class="note mb-0 text-warn">{needs(f.kind)}</p>{/if}
			{#if f.kind === 'staff_call' && !data.staffHooks}
				<p class="note mb-0 text-warn">
					No working Discord webhook takes Staff calls for this server, so a call would reach nobody
					and the player is told nothing. Under Organisation → Webhooks an owner ticks
					<b>Staff calls</b> on one, or mends the one Discord refuses (a test card there shows which).
				</p>
			{/if}
			<!-- Hidden, not unmounted, while the dry run shows: the map picker keeps its choice. -->
			<div class="space-y-3" class:hidden={dry && dryFor === 'form'}>
				<div class="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
					<label class="block"
						><span class="field-label">Name</span><input
							class="input"
							type="text"
							name="name"
							bind:value={f.name}
							maxlength="60"
							required
						/></label
					>
					<label class="flex items-end gap-2 pb-2.5 text-[13px]"
						><input type="checkbox" bind:checked={f.enabled} /> Enabled</label
					>
				</div>

				{#if f.kind === 'welcome'}
					<fieldset class="space-y-2">
						<legend class="field-label">Whisper</legend>
						<input class="input" type="text" bind:value={f.message} maxlength={MAX_CHAT} required />
						{@render placeholders('welcome', [f.message])}
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">When</legend>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.afterFaction} /> Wait until the player has picked
							a faction</label
						>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.onlyFirstVisit} /> Only on a player's first visit
							to this server</label
						>
					</fieldset>
					<p class="note">Sent as a whisper, so only that player sees it.</p>
				{:else if f.kind === 'faction_change'}
					<fieldset class="space-y-2">
						<legend class="field-label">Whisper</legend>
						<input class="input" type="text" bind:value={f.message} maxlength={MAX_CHAT} required />
						{@render placeholders('faction_change', [f.message])}
					</fieldset>
					<p class="note">
						Fires when a player moves from one faction to another, not on their first pick after
						joining.
					</p>
				{:else if f.kind === 'death_whisper'}
					<fieldset class="space-y-2">
						<legend class="field-label">Whispers, one per line, one picked at random</legend>
						<textarea class="min-h-[100px] input" bind:value={f.messages} required></textarea>
						{@render placeholders('death_whisper', [f.messages])}
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">When</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
							At most once every
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1440"
								bind:value={f.cooldownMinutes}
								aria-label="At most once every, minutes"
								required
							/>
							min to each player
						</div>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
							while at least
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1000"
								bind:value={f.minPlayers}
								aria-label="While at least, players"
							/>
							players are on
						</div>
					</fieldset>
					<fieldset class="space-y-2 text-[13px]">
						<legend class="field-label">Never whisper</legend>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.spareReserved} /> players with a reserved slot</label
						>
						<label class="block space-y-1.5 border-t border-black pt-2"
							><span class="block">these players <span class="text-mist-600">(optional)</span></span
							>
							<textarea
								class="input font-mono text-[12.5px]"
								rows="3"
								data-plain
								bind:value={f.exempt}
								placeholder="SteamID64, one per line"></textarea></label
						>
						<p class="text-[12px] text-mist-600">Your staff, say. Up to 100.</p>
					</fieldset>
					<p class="note">
						The kill feed says who died about two seconds after it happens, and a whisper that
						cannot go within 30 seconds is dropped, so it reaches players while they wait to
						respawn. A message naming {'{killer}'}, {'{weapon}'} or {'{distance}'} goes only to deaths
						that have them (a fall has no killer) while another message fits. A name is the player's to
						choose: a link in a killer's name reaches the whisper through {'{killer}'}, and the Name
						filter keeps such names off. Whispers that go are under Recent actions; the audit trail
						keeps those that fail.
					</p>
				{:else if f.kind === 'broadcast'}
					<fieldset class="space-y-2">
						<legend class="field-label">Messages, one per line, sent in turn</legend>
						<textarea class="min-h-[100px] input" bind:value={f.messages} required></textarea>
						{@render placeholders('broadcast', [f.messages])}
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">When</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							Every
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1440"
								bind:value={f.everyMinutes}
								aria-label="Every, minutes"
								required
							/>
							min, with at least
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1000"
								bind:value={f.minPlayers}
								aria-label="At least, players"
							/>
							and at most
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1000"
								bind:value={f.maxPlayers}
								aria-label="At most, players"
								placeholder="any"
							/>
							players on
						</div>
					</fieldset>
					<p class="note">
						Blank for no ceiling; a fill-the-server message can stop once it has. Broadcasts are
						limited to {MAX_CHAT} characters.
					</p>
				{:else if f.kind === 'empty_reset'}
					<fieldset class="space-y-2">
						<legend class="field-label">Reset to</legend>
						<MapPicker bind:this={picker} serverId={id} catalog={data.catalog} />
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">When</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							After the server has been empty for
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1440"
								bind:value={f.afterMinutes}
								aria-label="After empty for, minutes"
								required
							/>
							min, at most once every
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1440"
								bind:value={f.cooldownMinutes}
								aria-label="Cooldown between resets, minutes"
							/>
							min
						</div>
					</fieldset>
					<p class="note">
						Fires when nobody has been on for that long and the server is on a different map or
						mode. With a rotation the target is set as next and the match ended; without one the map
						is requested directly.
					</p>
				{:else if f.kind === 'rotation_shuffle'}
					<div>
						<span class="field-label">Map order</span>
						<ol class="border-t border-white/6">
							{#each f.mapOrder as m, i (m)}
								{@const name = mapLabel(data.catalog, m)}
								<li class="flex items-center gap-2.5 border-b border-white/6 py-2 pr-2 pl-1">
									<span class="w-4 shrink-0 text-right text-[12px] text-mist-600 tabular"
										>{i + 1}</span
									>
									<span class="min-w-0 grow truncate text-[13px]">{name}</span>
									<span class="inline-flex shrink-0 gap-1">
										<button
											type="button"
											class="btn w-9 px-0 pointer-coarse:size-11"
											aria-label="Move {name} up"
											disabled={i === 0}
											onclick={() => moveMap(f, i, -1)}
											><svg
												width="16"
												height="16"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												stroke-linecap="round"
												stroke-linejoin="round"
												aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg
											></button
										>
										<button
											type="button"
											class="btn w-9 px-0 pointer-coarse:size-11"
											aria-label="Move {name} down"
											disabled={i === f.mapOrder.length - 1}
											onclick={() => moveMap(f, i, 1)}
											><svg
												width="16"
												height="16"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												stroke-linecap="round"
												stroke-linejoin="round"
												aria-hidden="true"><path d="M12 5v14M19 12l-7 7-7-7" /></svg
											></button
										>
									</span>
								</li>
							{/each}
						</ol>
						<p class="note">
							Every match a different map, in this order. Each map's control zones take turns too,
							and its times of day come in a new order every day.
						</p>
					</div>
					<div class="space-y-1.5 text-[13px]">
						<span class="field-label">When</span>
						<p>
							Once when you save it, then once a day: in the last round before the scheduled
							restart, so the server comes back up on a new order, or straight after a restart it
							could not see coming.
						</p>
					</div>
					<p class="note">
						The rotation is set to Ordered, since a Random one would play the entries in any order.
						Only the rotation in the config document is written, as Apply on the Map rotation tab
						does. The new order is turned so the map that follows the one on comes next. One rule
						per server.
					</p>
				{:else if f.kind === 'weather_cycle'}
					{@const ticked = f.lightOrder.filter((l) => f.lightOn.includes(l))}
					<fieldset>
						<legend class="field-label">Lightings</legend>
						{#if f.lightOrder.length}
							<ol class="border-t border-white/6">
								{#each f.lightOrder as l (l)}
									{@const name = lightingLabel(data.catalog, l)}
									{@const turn = ticked.indexOf(l)}
									<!-- as tall with the arrows as without, so ticking one moves no row -->
									<li
										class="flex min-h-13 items-center gap-2.5 border-b border-white/6 py-2 pr-2 pl-1 pointer-coarse:min-h-15"
									>
										<span class="w-4 shrink-0 text-right text-[12px] text-mist-600 tabular"
											>{!f.random && turn >= 0 ? turn + 1 : ''}</span
										>
										<label class="flex min-w-0 grow items-center gap-2 text-[13px]"
											><input type="checkbox" value={l} bind:group={f.lightOn} />
											<span class="truncate">{name}</span>
											{#if !data.catalog.lightings.some((x) => x.id === l)}<span
													class="shrink-0 text-[12px] text-warn">not on this server's list</span
												>{/if}</label
										>
										{#if !f.random && turn >= 0}
											<span class="inline-flex shrink-0 gap-1">
												<button
													type="button"
													class="btn w-9 px-0 pointer-coarse:size-11"
													aria-label="Move {name} up"
													disabled={turn === 0}
													onclick={() => moveLight(f, l, -1)}
													><svg
														width="16"
														height="16"
														viewBox="0 0 24 24"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														stroke-linecap="round"
														stroke-linejoin="round"
														aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg
													></button
												>
												<button
													type="button"
													class="btn w-9 px-0 pointer-coarse:size-11"
													aria-label="Move {name} down"
													disabled={turn === ticked.length - 1}
													onclick={() => moveLight(f, l, 1)}
													><svg
														width="16"
														height="16"
														viewBox="0 0 24 24"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														stroke-linecap="round"
														stroke-linejoin="round"
														aria-hidden="true"><path d="M12 5v14M19 12l-7 7-7-7" /></svg
													></button
												>
											</span>
										{/if}
									</li>
								{/each}
							</ol>
						{:else}
							<p class="note mb-0 text-warn">
								This server's lightings could not be read, so there is nothing to pick from. Try
								again once the server answers.
							</p>
						{/if}
						<p class="note">
							Tick two or more. The list is the server's own: rain, say, is there only where the
							server allows it.
							{#each limitedMaps as m (m.name)}
								{m.name} takes {m.takes} only, so on {m.name} the rule passes over the others.
							{/each}
						</p>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Order</legend>
						<label class="flex items-center gap-2"
							><input type="radio" value={false} bind:group={f.random} /> In this order, round and round</label
						>
						<label class="flex flex-wrap items-center gap-2"
							><input type="radio" value={true} bind:group={f.random} /> At random
							<span class="text-mist-600">(never the lighting already on)</span></label
						>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">When</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							Every
							<input
								class="input w-20 text-right"
								type="number"
								min="5"
								max="1440"
								bind:value={f.everyMinutes}
								aria-label="Every, minutes"
								required
							/>
							min, with at least
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1000"
								bind:value={f.minPlayers}
								aria-label="At least, players"
							/>
							players on
						</div>
					</fieldset>
					<p class="note">
						Changes the time of day and weather of the match being played, with no map change or
						restart; the first change comes at once. The next map comes up on its rotation entry's
						own lighting, and the rule changes that at its next turn. A change in order passes over
						the lighting already on. Every change is under Recent actions and in the audit trail;
						Discord hears only of the ones that fail. One rule per server.
					</p>
				{:else if f.kind === 'restart_skip'}
					<div class="space-y-1.5 text-[13px]">
						<span class="field-label">When</span>
						<p>
							At the panel's first look after each restart, from the next restart on. A restarted
							server comes up on a map of the game's own choosing and only then moves on to its
							rotation. When the rotation does not have that map and its modes, the rule ends the
							match, so the rotation's next map comes up at once.
						</p>
					</div>
					<p class="note">
						Left alone: a map the rotation has, a rotation that is off, and a match the panel first
						sees more than ten minutes after the restart with a side already scoring. To skip the
						map the server is on now, use Force end match on the Overview. One rule per server.
					</p>
				{:else if f.kind === 'live_name'}
					<label class="block"
						><span class="field-label">Server name</span><input
							class="input"
							type="text"
							name="base"
							maxlength="100"
							spellcheck="false"
							required
							data-plain
							bind:value={f.liveBase}
						/></label
					>
					<p class="note">The server's name now. It goes back to this when the rule is off.</p>
					<label class="block"
						><span class="field-label">Append</span><input
							class="input font-mono text-[12.5px] pointer-coarse:text-[16px]"
							type="text"
							name="append"
							maxlength="60"
							spellcheck="false"
							required
							bind:value={f.liveAppend}
						/></label
					>
					<div class="space-y-1 text-[12px] text-mist-600">
						{#each [['Rule', LIVE_NAME_PLACEHOLDERS.slice(0, 1)], ['Server', LIVE_NAME_PLACEHOLDERS.slice(1)]] as const as [row, names] (row)}
							<div class="flex items-baseline gap-1">
								<span class="w-16 shrink-0">{row}</span>
								<div class="flex flex-wrap gap-1">
									{#each names as n (n)}
										<button
											type="button"
											class="chip cursor-pointer text-mist-100 transition hover:bg-white/12"
											title="Insert {'{' + n + '}'} at the caret"
											onclick={() => insert(n)}>{'{' + n + '}'}</button
										>
									{/each}
								</div>
							</div>
						{/each}
					</div>
					<p class="note">
						{'{scoreline}'} is each faction's score in the order the game lists them{#if liveStatus?.scores.length}:
							{liveStatus.scores.map((s) => `${s.name} ${s.score}`).join(', ')} now{/if}. It reads
						0-0-0 as a new match starts.
					</p>
					<div class="space-y-1.5 text-[13px]">
						<span class="field-label">When</span>
						<p>
							Whenever the name it fills in changes, at most once a minute. The browser listing
							follows on the server's next heartbeat.
						</p>
					</div>
					<p class="note">
						Only ServerName in the config document is written, as Apply on the Config tab does.
						Switched off or deleted, the rule writes the name back without the appended part. One
						rule per server.
					</p>
				{:else if f.kind === 'restart_notice'}
					<fieldset class="space-y-2">
						<legend class="field-label">Heads-up, before the window opens</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							Send
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1439"
								bind:value={f.leadMinutes}
								aria-label="Heads-up, minutes before"
							/>
							min before <span class="text-mist-600">(0 turns the heads-up off)</span>
						</div>
						<input
							class="input"
							type="text"
							bind:value={f.leadMessage}
							maxlength={MAX_CHAT}
							aria-label="Heads-up message"
							disabled={!Number(f.leadMinutes)}
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Once the window is open</legend>
						<input
							class="input"
							type="text"
							bind:value={f.message}
							maxlength={MAX_CHAT}
							aria-label="Message once the window is open"
							required
						/>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							Repeat every
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1440"
								bind:value={f.repeatMinutes}
								aria-label="Repeat every, minutes"
							/>
							min while the round runs on <span class="text-mist-600">(0 sends it once)</span>
						</div>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Only with at least</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1000"
								bind:value={f.minPlayers}
								aria-label="At least, players"
							/>
							players on
						</div>
					</fieldset>
					{@render placeholders('restart_notice', [f.leadMessage, f.message])}
					<p class="note">
						{restartNote} See Game restart on the Settings tab.
					</p>
				{:else if f.kind === 'match_broadcast'}
					<label class="flex items-center gap-2"><input type="checkbox" bind:checked={f.leadersAt100} /> Show match leaders when a faction reaches 100 points</label>
					{#if f.leadersAt100}<label class="field-label" for="leaders-message">Leaders message</label><textarea id="leaders-message" class="input min-h-28 font-mono" bind:value={f.leadersMessage} maxlength={MAX_CHAT} placeholder="Leave blank for the default message"></textarea><p class="note">Optional placeholders: {'{kills_name}'}, {'{kills}'}, {'{cash_name}'}, {'{cash}'}, {'{streak}'}, {'{streak_name}'}, {'{streak_count}'}, {'{next_map}'}, {'{next_weather}'}. Sent once per match while scores are visible.</p>{/if}
					<fieldset class="space-y-2">
						<legend class="field-label">When a match ends</legend>
						<input
							class="input"
							type="text"
							bind:value={f.endMessage}
							maxlength={MAX_CHAT}
							aria-label="Message when a match ends"
							placeholder="Leave empty to say nothing"
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">As the next one starts</legend>
						<input
							class="input"
							type="text"
							bind:value={f.startMessage}
							maxlength={MAX_CHAT}
							aria-label="Message as the next match starts"
							placeholder="Leave empty to say nothing"
						/>
					</fieldset>
					{@render placeholders('match_broadcast', [f.endMessage, f.startMessage])}
					<fieldset class="space-y-2">
						<legend class="field-label">Only with at least</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1000"
								bind:value={f.minPlayers}
								aria-label="At least, players"
							/>
							players on
						</div>
					</fieldset>
					<p class="note">
						A match ends when the map changes or the faction scores fall back to zero, so a manual
						end or map change counts too; {'{faction}'} is whoever led at that moment (tied factions are
						named together). Sent one poll after the round ends, a second or two on a busy server and
						up to half a minute on a quiet one.
					</p>
				{:else if f.kind === 'risk_kick'}
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Kick when the player is</legend>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.bannedElsewhere} /> banned on another server in
							this organisation</label
						>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.watchlist} /> on the watchlist</label
						>
						<div
							class="grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-black pt-2 sm:grid-cols-[1fr_auto] {data.steam
								? ''
								: 'text-mist-600'}"
						>
							<div class="space-y-1.5">
								<label class="flex items-center gap-2"
									><input type="checkbox" bind:checked={f.vacBans} disabled={!data.steam} /> VAC banned</label
								>
								<label class="flex items-center gap-2"
									><input type="checkbox" bind:checked={f.gameBans} disabled={!data.steam} /> game banned</label
								>
								{#if f.vacBans || f.gameBans}
									<div
										class="flex flex-wrap items-center gap-2 pl-5 {data.steam
											? ''
											: 'text-mist-600'}"
									>
										Only bans from the last
										<input
											class="input w-24 text-right"
											type="number"
											min="0"
											max="36500"
											bind:value={f.maxBanAgeDays}
											disabled={!data.steam}
										/>
										days (0 = since forever)
									</div>
								{/if}
								<div class="flex flex-wrap items-center gap-2">
									on a Steam account under
									<input
										class="input w-20 text-right"
										type="number"
										min="0"
										max="3650"
										bind:value={f.minAccountDays}
										aria-label="Steam account younger than, days"
										disabled={!data.steam}
									/>
									days old <span class="text-mist-600">(0 turns it off)</span>
								</div>
								<label class="flex items-center gap-2 pl-5"
									><input
										type="checkbox"
										bind:checked={f.privateProfiles}
										disabled={!data.steam || !f.minAccountDays}
									/> and treat private profiles, whose age is unknown, as too young</label
								>
							</div>
							<p
								class="max-w-[22ch] text-[12px] text-mist-600 sm:border-l sm:border-ink-700 sm:pl-3"
							>
								From Steam, fetched when a player first appears and refreshed daily.
							</p>
						</div>
						<label class="flex flex-wrap items-center gap-2 border-t border-black pt-2"
							>at advisory risk score
							<input
								class="input w-[80px]"
								type="number"
								min="0"
								max="100"
								bind:value={f.kickAtScore}
							/>
							or more, as the players table shows it (0 is off)</label
						>
					</fieldset>
					<fieldset class="space-y-2 text-[13px]">
						<legend class="field-label">Never kick</legend>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.spareReserved} /> players with a reserved slot</label
						>
						<label class="block space-y-1.5 border-t border-black pt-2"
							><span class="block">these players <span class="text-mist-600">(optional)</span></span
							>
							<textarea
								class="input font-mono text-[12.5px]"
								rows="3"
								data-plain
								bind:value={f.exempt}
								placeholder="SteamID64, one per line"></textarea></label
						>
						<p class="text-[12px] text-mist-600">
							Whatever the rules above find on them: a regular with an old VAC ban, say. Up to 100.
						</p>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Kick reason, shown to the player</legend>
						<input class="input" type="text" bind:value={f.reason} maxlength="200" />
						{@render placeholders('risk_kick', [f.reason])}
					</fieldset>
					<p class="note">Kicks land in the audit trail with the rule that matched.</p>
				{:else if f.kind === 'name_filter'}
					<div class="grid grid-cols-1 items-start gap-x-6 gap-y-3 sm:grid-cols-2">
						<div class="space-y-3">
							<fieldset class="space-y-2 text-[13px]">
								<legend class="field-label">Characters a name may use</legend>
								<select class="input" bind:value={f.characters} aria-label="Character policy">
									<option value="off">Any</option>
									<option value="latin">Latin letters (keeps José, Müller)</option>
									<option value="ascii">ASCII only (what a US keyboard types)</option>
								</select>
								{#if f.characters === 'latin'}
									<div class="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
										<span class="text-mist-400">and also</span>
										{#each SCRIPTS as [value, name] (value)}
											<label class="flex items-center gap-1.5"
												><input type="checkbox" {value} bind:group={f.extraScripts} />
												{name}</label
											>
										{/each}
									</div>
								{/if}
								{#if f.characters !== 'off'}
									<label class="flex flex-wrap items-center gap-2 border-t border-black pt-2"
										><input type="checkbox" bind:checked={f.allowSymbols} /> Allow emoji and symbols
										<span class="text-mist-600">(★ 【 】 and the like)</span></label
									>
								{/if}
								<div class="flex flex-wrap items-center gap-2">
									At least
									<input
										class="input w-20 text-right"
										type="number"
										min="0"
										max="10"
										bind:value={f.minLetters}
										aria-label="Minimum letters in a name"
									/>
									letters <span class="text-mist-600">(0 turns it off; catches ____ and ....)</span>
								</div>
								{#if f.characters !== 'off'}
									<p class="text-[12px] text-mist-600">
										Digits, spaces and keyboard punctuation always pass.
									</p>
								{/if}
							</fieldset>
							<fieldset class="space-y-1.5 text-[13px]">
								<legend class="field-label">When a name matches</legend>
								<label class="flex items-center gap-2"
									><input type="radio" value="kick" bind:group={f.nameAction} /> Kick the player</label
								>
								<label class="flex flex-wrap items-center gap-2"
									><input type="radio" value="alert" bind:group={f.nameAction} /> Alert only
									<span class="text-mist-600">(audit trail and Discord, nobody is kicked)</span
									></label
								>
								<label class="flex items-center gap-2 border-t border-black pt-2"
									><input type="checkbox" bind:checked={f.spareReserved} /> Never players with a reserved
									slot</label
								>
							</fieldset>
							<fieldset class="space-y-2 text-[13px]">
								<legend class="field-label">Never these players (optional)</legend>
								<textarea
									class="input font-mono text-[12.5px]"
									rows="3"
									data-plain
									bind:value={f.exempt}
									aria-label="SteamIDs the rule never acts on, one per line"
									placeholder="SteamID64, one per line"></textarea>
								<p class="text-[12px] text-mist-600">
									To keep your clan tag to your staff, block it as a word (abc for [ABC]) and list
									them here.
								</p>
							</fieldset>
						</div>
						<div class="space-y-3 sm:border-l sm:border-black sm:pl-6">
							<fieldset class="space-y-2 text-[13px]">
								<legend class="field-label">Words a name may not contain</legend>
								<label class="flex flex-wrap items-center gap-2"
									><input type="checkbox" bind:checked={f.builtinWords} /> The built-in English list
									<span class="text-mist-600">(slurs and hate terms; add swearing yourself)</span
									></label
								>
								<textarea
									class="input font-mono text-[12.5px]"
									rows="7"
									data-plain
									bind:value={f.blocked}
									aria-label="Blocked words, one per line"
									placeholder="one word per line"></textarea>
								<p class="text-[12px] text-mist-600">
									Caught through case, leetspeak (n4z1), look-alike letters, stretching and spelling
									out (n.a.z.i). Letters, digits and spaces; 200 at most.
								</p>
							</fieldset>
							<fieldset class="space-y-2 text-[13px]">
								<legend class="field-label">Except</legend>
								<textarea
									class="input font-mono text-[12.5px]"
									rows="3"
									data-plain
									bind:value={f.allowed}
									aria-label="Allowed words, one per line"></textarea>
								<p class="text-[12px] text-mist-600">
									Names or parts of names that would match but are fine here.
								</p>
							</fieldset>
						</div>
					</div>
					{#if f.nameAction === 'kick'}
						<fieldset class="space-y-2">
							<legend class="field-label">Kick reason, shown to the player</legend>
							<input class="input" type="text" bind:value={f.reason} maxlength="200" />
							{@render placeholders('name_filter', [f.reason])}
							<p class="text-[12px] text-mist-600">
								{'{why}'} names the kind of fault ("it uses characters outside the Latin alphabet"), never
								the word.
							</p>
						</fieldset>
					{/if}
					<p class="note">
						Names are checked as players join and whenever they change. Run the dry run before
						turning a word list loose.
					</p>
				{:else if f.kind === 'name_change'}
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Count</legend>
						<label class="flex items-center gap-2"
							><input type="radio" value={false} bind:group={f.takenOnly} /> Every name change</label
						>
						<label class="flex items-center gap-2"
							><input type="radio" value={true} bind:group={f.takenOnly} /> Only a change to another player's
							name</label
						>
						<div class="flex flex-wrap items-center gap-2 border-t border-black pt-2">
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="20"
								bind:value={f.changes}
								aria-label="Act at, name changes"
								required
							/>
							or more changes within
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="120"
								bind:value={f.windowMinutes}
								aria-label="Within, minutes"
								required
							/>
							minutes
						</div>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Then</legend>
						<label class="flex flex-wrap items-center gap-2"
							><input type="radio" value="alert" bind:group={f.nameAction} /> Alert only
							<span class="text-mist-600">(audit trail and Discord, nobody is kicked)</span></label
						>
						<label class="flex items-center gap-2"
							><input type="radio" value="kick" bind:group={f.nameAction} /> Kick the player</label
						>
						{#if f.nameAction === 'kick'}
							<label class="flex items-center gap-2 border-t border-black pt-2"
								><input type="checkbox" bind:checked={f.spareReserved} /> Flag players with a reserved
								slot instead</label
							>
						{/if}
					</fieldset>
					{#if f.nameAction === 'kick'}
						<fieldset class="space-y-2">
							<legend class="field-label">Kick reason, shown to the player</legend>
							<input class="input" type="text" bind:value={f.reason} maxlength="200" />
							{@render placeholders('name_change', [f.reason])}
						</fieldset>
					{/if}
					<p class="note">
						Names come from the kill feed: each time a player kills or dies, the name it shows is
						held against the one the server lists them under. A clan tag put on, taken off or
						swapped is not a change.
					</p>
				{:else if f.kind === 'ping_kick'}
					<fieldset class="space-y-2">
						<legend class="field-label">Kick when ping stays above</legend>
						<div class="flex flex-wrap items-center gap-2 text-[13px]">
							<input
								class="input w-24 text-right"
								type="number"
								min="1"
								max="2000"
								bind:value={f.maxPingMs}
								aria-label="Maximum ping, milliseconds"
								required
							/>
							ms for at least
							<input
								class="input w-24 text-right"
								type="number"
								min="1"
								max="3600"
								bind:value={f.durationSeconds}
								aria-label="High ping duration, seconds"
								required
							/>
							seconds
						</div>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Never kick</legend>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.spareReserved} /> players with a reserved slot</label
						>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Kick reason, shown to the player</legend>
						<input class="input" type="text" bind:value={f.reason} maxlength="200" />
						{@render placeholders('ping_kick', [f.reason])}
					</fieldset>
					<p class="note">
						The timer starts on the first high-ping sample. It resets when ping drops to the limit
						or below, is unavailable, the player leaves, or the player list cannot be sampled on
						time.
					</p>
				{:else if f.kind === 'afk_watch'}
					<fieldset class="space-y-2">
						<legend class="field-label">Idle</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							No kill, death or cash earned for
							<input
								class="input w-20 text-right"
								type="number"
								min="5"
								max="120"
								bind:value={f.minutes}
								aria-label="Idle for, minutes"
								required
							/>
							minutes of a live match
						</div>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							Counted while at least
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1000"
								bind:value={f.minPlayers}
								aria-label="Counted while at least, players on"
								required
							/>
							players are on
						</div>
						<p class="text-[12px] text-mist-600">
							A live match is one a side has scored in, so pre-match and seeding never count. Cash
							is earned with every kill, capture, delivery and spot: someone playing rarely goes
							long without it. Cash spent does not count, since a macro can buy things.
						</p>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Whisper a warning</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							At
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="119"
								bind:value={f.warnMinutes}
								aria-label="Warn at, minutes idle"
							/>
							minutes idle <span class="text-mist-600">(0 turns it off)</span>
						</div>
						<input
							class="input"
							type="text"
							bind:value={f.warnMessage}
							maxlength={MAX_CHAT}
							aria-label="Warning"
							disabled={!Number(f.warnMinutes)}
						/>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Then</legend>
						<label class="flex items-center gap-2"
							><input type="radio" value="kick" bind:group={f.nameAction} /> Kick the player</label
						>
						<label class="flex flex-wrap items-center gap-2"
							><input type="radio" value="alert" bind:group={f.nameAction} /> Alert only
							<span class="text-mist-600">(audit trail and Discord, nobody is kicked)</span></label
						>
					</fieldset>
					<fieldset class="space-y-2 text-[13px]">
						<legend class="field-label">Never act on</legend>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.spareReserved} /> players with a reserved slot</label
						>
						<label class="block space-y-1.5 border-t border-black pt-2"
							><span class="block">these players <span class="text-mist-600">(optional)</span></span
							>
							<textarea
								class="input font-mono text-[12.5px]"
								rows="3"
								data-plain
								bind:value={f.exempt}
								placeholder="SteamID64, one per line"></textarea></label
						>
						<p class="text-[12px] text-mist-600">
							Staff who sit in spawn on purpose, say. Up to 100.
						</p>
					</fieldset>
					{#if f.nameAction === 'kick'}
						<fieldset class="space-y-2">
							<legend class="field-label">Kick reason, shown to the player</legend>
							<input class="input" type="text" bind:value={f.reason} maxlength="200" />
						</fieldset>
					{/if}
					{@render placeholders('afk_watch', [f.warnMessage, f.reason])}
					<p class="note">
						The game's own idle kick goes by input, which a macro fakes; the panel goes by the
						player list. A player's time starts again with any kill, death or cash earned, at a
						match end, when they leave, and when the panel loses sight of the server. A warning or
						kick for someone who plays again before it goes is dropped. While nobody on the server
						earns cash for that long (a host may not report it), the rule holds and says so on its
						row.
					</p>
				{:else if f.kind === 'two_teams'}
					<fieldset class="space-y-2 text-[13px]">
						<legend class="field-label">Balance</legend>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.balance} /> Keep the sides even</label
						>
						{#if f.balance}
							<div class="flex flex-wrap items-center gap-2">
								Sides may differ by up to
								<input
									class="input w-20 text-right"
									type="number"
									min="1"
									max="20"
									bind:value={f.gap}
									aria-label="Most the sides may differ by"
									required
								/>
								players
							</div>
							<label class="flex items-center gap-2"
								><input type="checkbox" bind:checked={f.clans} /> Keep clan tags together</label
							>
							<p class="text-[12px] text-mist-600">
								Nobody playing is moved mid-match. An arrival who would put their side past the gap
								goes to the lighter side, a player who switches onto the bigger side is put back,
								and a new match is evened up{f.clans
									? ', keeping clans together where the numbers allow'
									: ''}.
							</p>
						{/if}
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Closed faction (optional)</legend>
						<input
							class="input w-48"
							type="text"
							list="two-teams-factions"
							bind:value={f.closedFaction}
							maxlength="100"
							aria-label="Closed faction"
							placeholder="None"
							required={!f.balance}
						/>
						<datalist id="two-teams-factions">
							{#each FACTIONS as x (x)}<option value={x}></option>{/each}
						</datalist>
						<p class="text-[12px] text-mist-600">
							Everyone on it is moved to the smaller other side (or their clan's, within the gap).
						</p>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Never move (optional)</legend>
						<textarea
							class="input font-mono text-[12.5px]"
							rows="3"
							data-plain
							bind:value={f.exempt}
							aria-label="SteamIDs never moved, one per line"
							placeholder="SteamID64, one per line"></textarea>
						<p class="text-[12px] text-mist-600">
							Staff who switch sides themselves. A move made from the Players tab is kept anyway.
						</p>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">What players call the sides (optional)</legend>
						{#each FACTIONS.filter((x) => x !== f.closedFaction.trim()) as x (x)}
							<div class="flex flex-wrap items-center gap-2 text-[13px]">
								<span class="w-24">{x}</span>
								<input
									class="input w-40"
									type="text"
									maxlength="40"
									placeholder={x}
									data-plain
									value={f.teamNames[x] ?? ''}
									oninput={(e) => (f.teamNames[x] = e.currentTarget.value)}
									aria-label="Name for {x}"
								/>
							</div>
						{/each}
						<p class="text-[12px] text-mist-600">
							Used for {'{team}'} in the whisper, e.g. Red and Green. Empty keeps the faction name.
						</p>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Whisper once a player is placed (optional)</legend>
						<input class="input" type="text" bind:value={f.message} maxlength={MAX_CHAT} />
						{@render placeholders('two_teams', [f.message])}
						<p class="text-[12px] text-mist-600">
							Sent once per player; they are told again only after two hours away. Empty sends
							nothing.
						</p>
					</fieldset>
					<label class="flex items-center gap-2 text-[13px]"
						><input type="checkbox" bind:checked={f.watchOnly} /> Watch only: list the moves under Actions,
						move nobody</label
					>
					<p class="note">
						Moves go out a few at a time as the player list refreshes, without killing the player.
						{#if f.balance}
							A player who switches onto the bigger side is put back every time. A player asked to
							move three times in ten minutes for any other reason, or put back three times without
							it taking, is left where they are until the ten minutes pass.
						{:else}
							A player asked to move three times in ten minutes is left where they are until the ten
							minutes pass. Players are never moved between the open sides.
						{/if}
						One rule per server.
					</p>
				{:else if f.kind === 'switch_cooldown'}
					<fieldset class="space-y-2 text-[13px]">
						<legend class="field-label">Cooldown</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
							A player stays on a side for
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max={SWITCH_COOLDOWN_MAX.minutes}
								bind:value={f.minutes}
								aria-label="Stays on a side for, minutes"
								required
							/>
							minutes before they may switch
						</div>
						<p class="text-[12px] text-mist-600">
							Counted from when they took the side, or from when the cooldown starts if that is
							later. A switch sooner is moved back. A player's first pick in a match is no switch.
						</p>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Starts in each match</legend>
						<label class="flex items-center gap-2"
							><input type="radio" value="start" bind:group={f.cooldownFrom} /> From the start</label
						>
						<div class="flex flex-wrap items-center gap-2">
							<label class="flex items-center gap-2"
								><input type="radio" value="score" bind:group={f.cooldownFrom} /> Once a side reaches</label
							>
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max={SWITCH_COOLDOWN_MAX.score}
								bind:value={f.startScore}
								aria-label="Starts once a side reaches, points"
								disabled={f.cooldownFrom !== 'score'}
								required={f.cooldownFrom === 'score'}
							/>
							points
						</div>
						<div class="flex flex-wrap items-center gap-2">
							<label class="flex items-center gap-2"
								><input type="radio" value="time" bind:group={f.cooldownFrom} /> After</label
							>
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max={SWITCH_COOLDOWN_MAX.afterMinutes}
								bind:value={f.afterMinutes}
								aria-label="Starts after, minutes of the match"
								disabled={f.cooldownFrom !== 'time'}
								required={f.cooldownFrom === 'time'}
							/>
							minutes of the match
						</div>
						<p class="text-[12px] text-mist-600">
							Until then players switch freely; once it starts, it holds until the match ends. A
							match's minutes count from when the panel saw it begin, as on the Matches tab, or from
							the game's last restart if that is later. To let everyone switch freely, switch the
							rule off.
						</p>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Whisper with the move back (optional)</legend>
						<input
							class="input"
							type="text"
							bind:value={f.message}
							maxlength={MAX_CHAT}
							aria-label="Whisper with the move back"
						/>
						{@render placeholders('switch_cooldown', [f.message])}
						<p class="text-[12px] text-mist-600">
							{'{team}'} is the side they are back on, {'{minutes}'} the minutes before they may switch.
							Empty sends nothing.
						</p>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Never move (optional)</legend>
						<textarea
							class="input font-mono text-[12.5px]"
							rows="3"
							data-plain
							bind:value={f.exempt}
							aria-label="SteamIDs never moved, one per line"
							placeholder="SteamID64, one per line"></textarea>
						<p class="text-[12px] text-mist-600">
							Staff who switch sides themselves. Up to {SWITCH_COOLDOWN_MAX.exempt}. A move made
							from the Players tab, or by a Team balance rule, is never moved back.
						</p>
					</fieldset>
					<p class="note">
						Moves back go out a few at a time as the player list refreshes, without killing the
						player. A player who keeps switching is moved back every time; one moved back three
						times in ten minutes without staying is left where they are. A new match starts everyone
						over. One rule per server.
					</p>
				{:else if f.kind === 'team_kill'}
					<fieldset class="space-y-2">
						<legend class="field-label">Whisper</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							From
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="100"
								bind:value={f.warnAt}
								aria-label="Whisper from, team kills"
							/>
							team kills, on every one after <span class="text-mist-600">(0 turns it off)</span>
						</div>
						<input
							class="input"
							type="text"
							bind:value={f.warnMessage}
							maxlength={MAX_CHAT}
							aria-label="Whisper"
							disabled={!Number(f.warnAt)}
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Kick</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							At
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="100"
								bind:value={f.kickAt}
								aria-label="Kick at, team kills"
							/>
							team kills <span class="text-mist-600">(0 turns it off)</span>
						</div>
						<input
							class="input"
							type="text"
							bind:value={f.kickReason}
							maxlength="200"
							aria-label="Kick reason"
							disabled={!Number(f.kickAt)}
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Say sorry</legend>
						<label class="flex items-center gap-2 text-[13px] {sorryCan ? '' : 'text-mist-600'}"
							><input type="checkbox" bind:checked={f.sorryOn} disabled={!sorryCan && !f.sorryOn} />
							Players take a team kill back by saying sorry in chat{#if !sorryCan}
								<span class="text-mist-600">· {sorryNeeds}</span>{/if}</label
						>
						{#if f.sorryOn}
							<div class="space-y-2">
								<label class="block"
									><span class="field-label">Words</span><input
										class="input font-mono"
										type="text"
										data-plain
										bind:value={f.sorryWords}
										placeholder="sorry sry"
										autocapitalize="off"
										spellcheck="false"
									/>
									<span class="mt-1 block text-[12px] text-mist-600"
										>{COMMAND_PREFIX}sorry · up to {SORRY_LIMITS.words} words, letters and digits</span
									></label
								>
								<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
									Up to
									<input
										class="input w-16 text-right"
										type="number"
										min={SORRY_LIMITS.perMatch.min}
										max={SORRY_LIMITS.perMatch.max}
										bind:value={f.sorryPerMatch}
										aria-label="Team kills taken back a match, at most"
										required
									/>
									a match, within
									<input
										class="input w-20 text-right"
										type="number"
										min={SORRY_LIMITS.seconds.min}
										max={SORRY_LIMITS.seconds.max}
										bind:value={f.sorrySeconds}
										aria-label="Seconds after the team kill"
										required
									/>
									s of the team kill
								</div>
							</div>
							<label class="block"
								><span class="field-label">Tell them at each team kill, blank for none</span><input
									class="input"
									type="text"
									bind:value={f.sorryHint}
									maxlength={MAX_CHAT}
								/>
								<span class="mt-1 block text-[12px] text-mist-600"
									>Alone below the whisper's count, after the whisper from it (one message where
									both fit), never with the kick. Left off the whisper when that already names {'{command}'}
									or a sorry word.</span
								></label
							>
							<label class="block"
								><span class="field-label">Whisper when one is taken back, blank for none</span
								><input
									class="input"
									type="text"
									bind:value={f.sorryReply}
									maxlength={MAX_CHAT}
								/></label
							>
							<label class="block"
								><span class="field-label"
									>Whisper when none is (too late, or none left), blank for none</span
								><input
									class="input"
									type="text"
									bind:value={f.sorryRefused}
									maxlength={MAX_CHAT}
								/></label
							>
							{#if !canChat && (f.sorryHint.trim() || f.sorryReply.trim() || f.sorryRefused.trim())}
								<p class="text-[12px] text-warn">
									These whispers need Chat, which your role does not have: leave all three blank.
								</p>
							{/if}
						{/if}
					</fieldset>
					{@render placeholders(
						'team_kill',
						f.sorryOn
							? [f.warnMessage, f.kickReason, f.sorryHint, f.sorryReply, f.sorryRefused]
							: [f.warnMessage, f.kickReason]
					)}
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Not counted</legend>
						<div class="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
							{#each notCountedChoices(f.notCounted) as w (w.cause)}
								<label class="flex items-center gap-2"
									><input
										type="checkbox"
										checked={holds(f.notCounted, w.cause)}
										onchange={(e) =>
											(f.notCounted = e.currentTarget.checked
												? [...f.notCounted, w.cause]
												: f.notCounted.filter((c) => c.toLowerCase() !== w.cause.toLowerCase()))}
									/>
									{w.label}</label
								>
							{/each}
						</div>
					</fieldset>
					<p class="note">
						Team kills come from the game's kill feed and are counted per player within each match.
						{'{count}'} is all of them, those taken back with a sorry too. {'{command}'} is what to type
						to say sorry, {'{sorries}'} how many a player may take back a match and
						{'{seconds}'} how soon after a team kill a sorry counts. {'{left}'}, what they have left
						this match, is said only in the two whispers back; anywhere else it would be kept with
						the whisper or kick, and say they had said sorry.
					</p>
					{#if f.sorryOn}
						<p class="note">
							A sorry takes back the player's latest team kill this rule counts, if it came in
							within the seconds above: for the rest of the match it brings them no nearer the
							whisper or the kick. A team kill that reaches the kick kicks at once, and no sorry
							takes it back. One typed before the team kill reaches the panel (the feed sends every
							couple of seconds) finds nothing to take back. Taken back or not, it stays a team kill
							everywhere else (Kills tab, match pages, Discord). Nothing a player types is kept, and
							nothing kept says who said sorry: the panel remembers only how many each player took
							back this match, in the worker's memory. A worker restart mid-match forgets that, and
							every team kill of the match counts again. The sorry words are the server's: no Chat
							command can answer them.
						</p>
					{/if}
				{:else if f.kind === 'kill_rate'}
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Flag a player at</legend>
						<div class="flex flex-wrap items-center gap-2">
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1000"
								bind:value={f.maxKills}
								aria-label="Flag at, kills in the window"
							/>
							kills <span class="text-mist-600">(0 turns it off)</span>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							or
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="100"
								bind:value={f.headshotPct}
								aria-label="Flag at, percent headshots"
							/>
							% headshots, from
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1000"
								bind:value={f.headshotMinKills}
								aria-label="Headshot share judged from, kills"
								disabled={!Number(f.headshotPct)}
							/>
							kills <span class="text-mist-600">(0 % turns it off)</span>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							within
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="60"
								bind:value={f.windowMinutes}
								aria-label="Within, minutes"
								required
							/>
							minutes
						</div>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Flag the same player again after</legend>
						<div class="flex flex-wrap items-center gap-2">
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1440"
								bind:value={f.cooldownMinutes}
								aria-label="Flag again after, minutes"
								required
							/>
							minutes
						</div>
					</fieldset>
					<p class="note">
						Counts kills with hand-held weapons from the kill feed. A flag goes to the audit trail
						and Discord; nobody is kicked.
					</p>
				{:else if f.kind === 'kill_distance'}
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Kills with</legend>
						{#each weaponChoices(f.causes) as list (list.kind)}
							{@const ticked = list.choices.filter((w) => holds(f.causes, w.cause)).length}
							<details
								{@attach openAtFirst(
									() => ticked > 0 || (list.kind === 'weapon' && !f.causes.length)
								)}
							>
								<summary class="cursor-pointer text-mist-400"
									>{list.title}{ticked ? ` (${ticked})` : ''}</summary
								>
								<div class="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
									{#each list.choices as w (w.cause)}
										<label class="flex items-center gap-2"
											><input
												type="checkbox"
												checked={holds(f.causes, w.cause)}
												onchange={(e) =>
													(f.causes = e.currentTarget.checked
														? [...f.causes, w.cause]
														: f.causes.filter((c) => c.toLowerCase() !== w.cause.toLowerCase()))}
											/>
											{w.label}</label
										>
									{/each}
								</div>
							</details>
						{/each}
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Catch a player at</legend>
						<div class="flex flex-wrap items-center gap-2">
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="100"
								bind:value={f.count}
								aria-label="Catch at, kills in a match"
								required
							/>
							such kill{Number(f.count) === 1 ? '' : 's'} in a match, from at least
							<input
								class="input w-24 text-right"
								type="number"
								min="0"
								max="20000"
								bind:value={f.minDistanceM}
								aria-label="From at least, metres"
								required
							/>
							m <span class="text-mist-600">(0 is any distance)</span>
						</div>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Then</legend>
						<label class="flex flex-wrap items-center gap-2 {canKick ? '' : 'text-mist-600'}"
							><input
								type="radio"
								value="flag"
								bind:group={f.distanceAction}
								disabled={!canKick}
								onchange={(e) => swapText(f, e.currentTarget.value)}
							/>
							Flag for staff
							<span class="text-mist-600">(audit trail and Discord)</span></label
						>
						<label class="flex flex-wrap items-center gap-2 {canChat ? '' : 'text-mist-600'}"
							><input
								type="radio"
								value="warn"
								bind:group={f.distanceAction}
								disabled={!canChat}
								onchange={(e) => swapText(f, e.currentTarget.value)}
							/>
							Warn
							<span class="text-mist-600">(whisper the player)</span></label
						>
						<label
							class="flex flex-wrap items-center gap-2 {canKill && canChat ? '' : 'text-mist-600'}"
							><input
								type="radio"
								value="kill"
								bind:group={f.distanceAction}
								disabled={!canKill || !canChat}
								onchange={(e) => swapText(f, e.currentTarget.value)}
							/>
							Kill
							<span class="text-mist-600">(and whisper the player)</span></label
						>
						<label class="flex items-center gap-2 {canKick ? '' : 'text-mist-600'}"
							><input
								type="radio"
								value="kick"
								bind:group={f.distanceAction}
								disabled={!canKick}
								onchange={(e) => swapText(f, e.currentTarget.value)}
							/> Kick</label
						>
						<label class="flex items-center gap-2 {canBanHere || canBanOrg ? '' : 'text-mist-600'}"
							><input
								type="radio"
								value="ban"
								bind:group={f.distanceAction}
								disabled={!canBanHere && !canBanOrg}
								onchange={(e) => swapText(f, e.currentTarget.value)}
							/> Ban</label
						>
						{#if f.distanceAction === 'ban'}
							<div class="space-y-1.5 pl-5">
								<div class="flex flex-wrap gap-x-4 gap-y-1">
									<label class="flex items-center gap-2 {canBanHere ? '' : 'text-mist-600'}"
										><input
											type="radio"
											bind:group={f.banScope}
											value="server"
											disabled={!canBanHere}
										/> on this server</label
									>
									<label class="flex items-center gap-2 {canBanOrg ? '' : 'text-mist-600'}"
										><input
											type="radio"
											bind:group={f.banScope}
											value="org"
											disabled={!canBanOrg}
										/> on every server in the organisation</label
									>
								</div>
								<div class="flex flex-wrap items-center gap-2">
									for
									<input
										class="input w-20 text-right"
										type="number"
										min="0"
										max="3650"
										bind:value={f.banDays}
										aria-label="Ban for, days"
										required
									/>
									days <span class="text-mist-600">(0 is for good)</span>
								</div>
							</div>
						{:else if f.distanceAction === 'flag' || f.distanceAction === 'warn'}
							<div class="flex flex-wrap items-center gap-2 pl-5">
								again after
								<input
									class="input w-20 text-right"
									type="number"
									min="1"
									max="1440"
									bind:value={f.cooldownMinutes}
									aria-label="Flag again after, minutes"
									required
								/>
								minutes
							</div>
						{/if}
					</fieldset>
					{#if f.distanceAction !== 'flag'}
						<fieldset class="space-y-2">
							<legend class="field-label"
								>{f.distanceAction === 'warn'
									? 'Warning, whispered to the player'
									: f.distanceAction === 'kill'
										? 'Whispered to the player as they are killed'
										: `${f.distanceAction === 'ban' ? 'Ban reason' : 'Kick reason'}, shown to the player`}</legend
							>
							<input class="input" type="text" bind:value={f.reason} maxlength="200" />
							{@render placeholders('kill_distance', [f.reason])}
						</fieldset>
					{/if}
					<p class="note">
						The distance is the kill feed's, between killer and victim. A ban goes on the ban list
						like one added by hand, and is lifted there.
					</p>
				{:else if f.kind === 'afk_protection'}
					<fieldset class="space-y-2">
						<legend class="field-label">When</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
							Kill everyone every
							<input
								class="input w-20 text-right"
								type="number"
								min="2"
								max="10"
								bind:value={f.everyMinutes}
								aria-label="Every, minutes"
								required
							/>
							min while fewer than
							<input
								class="input w-20 text-right"
								type="number"
								min="2"
								max="1000"
								bind:value={f.stopAt}
								aria-label="Fewer than, players"
								required
							/>
							are on and no side has scored
						</div>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Broadcast after each round, blank for none</legend>
						<input class="input" type="text" bind:value={f.message} maxlength={MAX_CHAT} />
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Broadcast when the match goes live, blank for none</legend>
						<input class="input" type="text" bind:value={f.doneMessage} maxlength={MAX_CHAT} />
					</fieldset>
					{@render placeholders('afk_protection', [f.message, f.doneMessage])}
					<p class="note">
						Everyone on is killed, players included. Off once a side scores or the count is reached,
						until the server has been empty for 10 minutes or restarts. Switching it off stops the
						next round.
					</p>
				{:else if f.kind === 'seed_reward'}
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Counts as seeding</legend>
						<div class="flex flex-wrap items-center gap-2">
							Being on with at most
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1000"
								bind:value={f.lowAt}
								aria-label="Counts as seeding: at most, players on"
								required
							/>
							players on
						</div>
						<label class="flex items-center gap-2"
							><input type="checkbox" bind:checked={f.untilFull} /> and only once the server has filled
							with the player still on</label
						>
						<div
							class="flex flex-wrap items-center gap-2 pl-5 {f.untilFull ? '' : 'text-mist-600'}"
						>
							Filled means at least
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="1000"
								bind:value={f.fullAt}
								aria-label="Filled means at least, players"
								placeholder="limit"
								disabled={!f.untilFull}
							/>
							players <span class="text-mist-600">(blank for the server's own limit)</span>
						</div>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Reward</legend>
						<div class="flex flex-wrap items-center gap-2">
							<input
								class="input w-24 text-right"
								type="number"
								min="1"
								max="129600"
								bind:value={f.minutes}
								aria-label="Seed time needed, minutes"
								required
							/>
							min of seed time within the last
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="90"
								bind:value={f.windowDays}
								aria-label="Counted over the last, days"
								required
							/>
							days earns {giftOf(f) === 'queue' ? 'queue priority' : 'a reserved slot'} for
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="365"
								bind:value={f.slotDays}
								aria-label="Reserved slot lasts, days"
								required
							/>
							days
						</div>
						<div class="flex flex-wrap gap-x-4 gap-y-1">
							<label class="flex items-center gap-2 {canSlotHere ? '' : 'text-mist-600'}"
								><input
									type="radio"
									bind:group={f.slotScope}
									value="server"
									disabled={!canSlotHere}
									onchange={() => fitWhisper(f)}
								/> on this server only</label
							>
							<label class="flex items-center gap-2 {canSlotOrg ? '' : 'text-mist-600'}"
								><input
									type="radio"
									bind:group={f.slotScope}
									value="org"
									disabled={!canSlotOrg}
									onchange={() => fitWhisper(f)}
								/>
								on every server in the organisation</label
							>
							{@render slotGroupChoice(f, false)}
						</div>
						{@render slotGroupNote(f)}
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Whisper on the grant, blank for none</legend>
						<input class="input" type="text" bind:value={f.message} maxlength={MAX_CHAT} />
						{@render placeholders('seed_reward', [f.message])}
					</fieldset>
					<p class="note">
						With the box ticked, seed time stays pending until the server has filled with the player
						still on; leave before that and it is forfeited. Unticked, every low minute counts as it
						passes. A slot on this server only goes on this server's own reserved-slot list; one on
						every server goes on the organisation's, which this server applies at once and the
						others at their next sync. Either lapses on its own and can be earned again. Players who
						already hold a reserved slot here are skipped.
						{#if slotGroups?.length || f.slotScope === 'group'}A slot in a reserved-slot group goes
							on that group's list, and counts where and while the group does: players the group
							already holds are skipped too.{/if}
					</p>
				{:else if f.kind === 'bounty'}
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Who gets a bounty</legend>
						<div class="flex flex-wrap items-center gap-2">
							A player who gets
							<input
								class="input w-20 text-right"
								type="number"
								min="3"
								max="200"
								bind:value={f.streak}
								aria-label="Kills in a row without dying"
								required
							/>
							kills in a row without dying in one match,
						</div>
						<div class="flex flex-wrap items-center gap-2">
							while at least
							<input
								class="input w-20 text-right"
								type="number"
								min="0"
								max="1000"
								bind:value={f.minPlayers}
								aria-label="At least, players on"
							/>
							players are on
						</div>
						<p class="text-[12px] text-mist-600">
							Team kills do not add to a run; any death ends it. One bounty at a time: the next goes
							to whoever is on a run once this one ends.
						</p>
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Reward for the first to kill them</legend>
						<div class="flex flex-wrap items-center gap-2">
							<label
								class="flex items-center gap-2 {canSlotHere || canSlotOrg ? '' : 'text-mist-600'}"
								><input
									type="radio"
									bind:group={f.bountyReward}
									value="slot"
									disabled={!canSlotHere && !canSlotOrg}
									onchange={() => swapBounty(f)}
								/>
								{giftOf(f) === 'queue' ? 'Queue priority' : 'A reserved slot'} for</label
							>
							<input
								class="input w-20 text-right"
								type="number"
								min="1"
								max="365"
								bind:value={f.slotDays}
								aria-label="Reserved slot lasts, days"
								disabled={f.bountyReward !== 'slot'}
							/>
							days
						</div>
						<div class="flex flex-wrap gap-x-4 gap-y-1 pl-5">
							<label
								class="flex items-center gap-2 {canSlotHere && f.bountyReward === 'slot'
									? ''
									: 'text-mist-600'}"
								><input
									type="radio"
									bind:group={f.slotScope}
									value="server"
									disabled={!canSlotHere || f.bountyReward !== 'slot'}
									onchange={() => fitWhisper(f)}
								/> on this server only</label
							>
							<label
								class="flex items-center gap-2 {canSlotOrg && f.bountyReward === 'slot'
									? ''
									: 'text-mist-600'}"
								><input
									type="radio"
									bind:group={f.slotScope}
									value="org"
									disabled={!canSlotOrg || f.bountyReward !== 'slot'}
									onchange={() => fitWhisper(f)}
								/> on every server in the organisation</label
							>
							{@render slotGroupChoice(f, f.bountyReward !== 'slot')}
						</div>
						{#if f.bountyReward === 'slot'}<div class="pl-5">{@render slotGroupNote(f)}</div>{/if}
						<label class="flex items-center gap-2"
							><input
								type="radio"
								bind:group={f.bountyReward}
								value="none"
								onchange={() => swapBounty(f)}
							/> Nothing but the announcement</label
						>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Announce the bounty</legend>
						<input
							class="input"
							type="text"
							bind:value={f.setMessage}
							maxlength={MAX_CHAT}
							aria-label="Announce the bounty"
							required
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Announce the claim, blank for none</legend>
						<input
							class="input"
							type="text"
							bind:value={f.claimMessage}
							maxlength={MAX_CHAT}
							aria-label="Announce the claim"
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Whisper the claimer, blank for none</legend>
						<input
							class="input"
							type="text"
							bind:value={f.whisper}
							maxlength={MAX_CHAT}
							aria-label="Whisper the claimer"
						/>
					</fieldset>
					{@render placeholders('bounty', [f.setMessage, f.claimMessage, f.whisper])}
					<p class="note">
						{'{name}'} is the marked player when the bounty is set and the claimer after;
						{'{target}'} is always the marked player, {'{streak}'} their run{#if f.bountyReward === 'slot'},
							{'{reward}'} “{giftOf(f) === 'queue' ? 'queue priority' : 'a reserved slot'} for {Number(
								f.slotDays
							)}
							day{Number(f.slotDays) === 1 ? '' : 's'}”{/if}. The bounty and the claim are broadcast
						to the whole server.
					</p>
					<p class="note">
						The first enemy to kill the marked player claims it. Team kills, suicides and deaths to
						the environment never end a bounty, so nobody can clear their own or have a friend do
						it. It lapses if the player leaves or the match ends, and saving the rule calls off one
						in progress. A claimer who already holds a slot keeps whichever lasts longer. Kills come
						from the game's kill feed.
					</p>
				{:else if f.kind === 'chat_command'}
					{#if !f.id}
						<div class="flex flex-wrap items-center gap-1.5 text-[12px] text-mist-600">
							<span class="mr-1">Start from</span>
							{#each COMMAND_STARTERS as st (st.command)}
								<button
									type="button"
									class="chip cursor-pointer text-mist-100 transition hover:bg-white/12"
									onclick={() => startFrom(f, st)}>{st.label}</button
								>
							{/each}
						</div>
					{/if}
					<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<label class="block"
							><span class="field-label">Players type</span>
							<span class="flex items-center gap-1.5"
								><span class="font-mono text-mist-400">{COMMAND_PREFIX}</span><input
									class="input font-mono"
									type="text"
									data-plain
									value={f.command}
									oninput={(e) => retype(f, e.currentTarget.value)}
									maxlength={MAX_COMMAND_WORD + 1}
									placeholder="rules"
									autocapitalize="off"
									spellcheck="false"
									aria-label="The word players type"
									required
								/></span
							></label
						>
						<label class="block"
							><span class="field-label"
								>Also answers to <span class="text-mist-600">(optional)</span></span
							><input
								class="input font-mono"
								type="text"
								data-plain
								bind:value={f.aliases}
								placeholder="r regeln"
								autocapitalize="off"
								spellcheck="false"
								aria-label="Other words, spaces between"
							/></label
						>
					</div>
					<fieldset class="space-y-2">
						<legend class="field-label"
							>Reply, up to {MAX_COMMAND_REPLIES} lines, each a message of its own</legend
						>
						<textarea class="min-h-[84px] input" bind:value={f.replies} required></textarea>
						{@render placeholders('chat_command', [f.replies], f.replyTo === 'everyone')}
					</fieldset>
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">Goes to</legend>
						<label class="flex items-center gap-2"
							><input
								type="radio"
								name="replyTo"
								value="player"
								bind:group={f.replyTo}
								onchange={() => {
									if (Number(f.cooldownSeconds) === 60) f.cooldownSeconds = 10;
								}}
							/> the player who typed it, as a whisper</label
						>
						<label class="flex items-center gap-2"
							><input
								type="radio"
								name="replyTo"
								value="everyone"
								bind:group={f.replyTo}
								onchange={() => {
									if (Number(f.cooldownSeconds) < 60) f.cooldownSeconds = 60;
								}}
							/> everyone, as a broadcast</label
						>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 pt-1">
							At most once every
							<input
								class="input w-20 text-right"
								type="number"
								min={f.replyTo === 'everyone' ? 10 : 0}
								max="3600"
								bind:value={f.cooldownSeconds}
								aria-label="At most once every, seconds"
								required
							/>
							s {f.replyTo === 'everyone' ? 'for the whole server' : 'to each player'}
						</div>
					</fieldset>
					<p class="note">
						The panel reads the chat every couple of seconds while this server has a chat rule on,
						and answers a line that is {COMMAND_PREFIX}{commandWord(f.command) || 'word'} in any channel;
						a word is letters and digits, up to {MAX_COMMAND_WORD}, with up to
						{MAX_COMMAND_ALIASES} others. Nothing after the word is repeated back, so a command cannot
						make the server say a player's words. {'{commands}'} lists this server's words,
						{'{teams}'} the players on each side, {'{next_map}'}, {'{next_weather}'}, {'{next_mode}'}
						(its modifiers, or King of the Hill where it has none) and {'{rotation}'} come from the server's
						rotation,
						{'{rank}'} and {'{top}'} from its all-time board by kills, {'{org_rank}'} from that board
						over every server of the organisation (in a whisper only, as the org-wide stats). Said to
						everyone, a player in anonymous mode goes by the name the other players see, and their SteamID,
						ping, stats and rank are left out. A name is one a player chose, said in the server's voice
						whenever they ask, so leave {'{name}'} out of a broadcast or keep such names off with the
						Name filter. A player gets six answers a minute at most.
					</p>
					{@render chatNamesNote()}
					<p class="note">
						Nothing a player types is kept: not the lines that are no command, and not who used this
						one. The rule's row only counts how often it answered.
					</p>
				{:else if f.kind === 'staff_call'}
					<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<label class="block"
							><span class="field-label">Words that call staff</span><input
								class="input font-mono"
								type="text"
								data-plain
								bind:value={f.staffWords}
								placeholder="admin"
								autocapitalize="off"
								spellcheck="false"
							/>
							<span class="mt-1 block text-[12px] text-mist-600"
								>{COMMAND_PREFIX}admin he is stuck under the map at B</span
							></label
						>
						<label class="block"
							><span class="field-label">Words that report a player</span><input
								class="input font-mono"
								type="text"
								data-plain
								bind:value={f.reportWords}
								placeholder="report"
								autocapitalize="off"
								spellcheck="false"
							/>
							<span class="mt-1 block text-[12px] text-mist-600"
								>{COMMAND_PREFIX}report owl shooting teammates at spawn</span
							></label
						>
					</div>
					<fieldset class="space-y-2">
						<legend class="field-label"
							>Whisper back once the call is on its way to Discord, blank for none</legend
						>
						<input
							class="input"
							type="text"
							bind:value={f.ack}
							maxlength={MAX_CHAT}
							aria-label="Whisper back once the call is on its way to Discord"
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">When nothing follows the word, blank for none</legend>
						<input
							class="input"
							type="text"
							bind:value={f.usage}
							maxlength={MAX_CHAT}
							aria-label="Whisper when nothing follows the word"
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">When they call again too soon, blank for none</legend>
						<input
							class="input"
							type="text"
							bind:value={f.wait}
							maxlength={MAX_CHAT}
							aria-label="Whisper when they call again too soon"
						/>
					</fieldset>
					{@render placeholders('staff_call', [f.ack, f.usage, f.wait])}
					<fieldset class="space-y-1.5 text-[13px]">
						<legend class="field-label">How often</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
							One player's calls at least
							<input
								class="input w-20 text-right"
								type="number"
								min="10"
								max="3600"
								bind:value={f.cooldownSeconds}
								aria-label="One player's calls at least, seconds apart"
								required
							/>
							s apart
						</div>
					</fieldset>
					<p class="note">
						What follows the word goes to your Discord as a card: who sent it, with their SteamID
						and a link to their page, what they wrote, the server, map and chat channel. A report is
						looked up among the players on: a SteamID or a whole name at its start names the player;
						the start of a name, or part of one, is a guess and the card says so; nobody when more
						than one fits. The whisper back says the call is on its way, not that anyone has read
						it: a card Discord does not take is not sent again. Up to {MAX_STAFF_WORDS}
						words in all, letters and digits. {'{command}'} is the word they typed, {'{seconds}'} what
						is left of their wait.
					</p>
					<p class="note">
						The card is the one thing typed in chat that the panel passes on, to your own staff
						channel, because the player asked for it. The panel itself keeps none of it: no audit
						row, nothing on the player's page.
					</p>
				{:else if f.kind === 'map_vote'}
					<fieldset class="space-y-2 text-[13px]">
						<legend class="field-label">When</legend>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
							Opens when the side in the lead reaches
							<input
								class="input w-20 text-right"
								type="number"
								min={MAP_VOTE_LIMITS.startAt[0]}
								max={MAP_VOTE_LIMITS.startAt[1]}
								bind:value={f.startAt}
								aria-label="Opens when the side in the lead reaches, points"
								required
							/>
							points, with at least
							<input
								class="input w-20 text-right"
								type="number"
								min={MAP_VOTE_LIMITS.minPlayers[0]}
								max={MAP_VOTE_LIMITS.minPlayers[1]}
								bind:value={f.minPlayers}
								aria-label="With at least, players"
								required
							/>
							players on
						</div>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
							Offers
							<input
								class="input w-20 text-right"
								type="number"
								min={MAP_VOTE_LIMITS.options[0]}
								max={MAP_VOTE_LIMITS.options[1]}
								bind:value={f.voteOptions}
								aria-label="Offers, maps"
								required
							/>
							maps for
							<input
								class="input w-20 text-right"
								type="number"
								min={MAP_VOTE_LIMITS.seconds[0]}
								max={MAP_VOTE_LIMITS.seconds[1]}
								bind:value={f.voteSeconds}
								aria-label="Offers maps for, seconds"
								required
							/>
							s
						</div>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
							A result needs at least
							<input
								class="input w-20 text-right"
								type="number"
								min={MAP_VOTE_LIMITS.minVotes[0]}
								max={MAP_VOTE_LIMITS.minVotes[1]}
								bind:value={f.minVotes}
								aria-label="A result needs at least, votes"
								required
							/>
							vote{Number(f.minVotes) === 1 ? '' : 's'}
						</div>
						<p class="note">
							A match is won at {DEFAULT_SCORE_CAP} points, and the side holding the zone scores one a
							score tick (18 to 30 s, on the Config tab): from {f.startAt}, the match has at least
							{Math.max(0, DEFAULT_SCORE_CAP - Number(f.startAt)) * 18} s to go, so a vote shorter than
							that closes before it ends. One still open when the match is won closes then.
						</p>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">As it opens</legend>
						<input
							class="input"
							type="text"
							bind:value={f.openMessage}
							maxlength={MAX_CHAT}
							aria-label="Said as the vote opens"
							required
						/>
						{#if !MAP_VOTE_MENU_TOKEN.test(f.openMessage)}
							<p class="note mb-0 text-warn">
								Include {'{options}'} or {'{weather}'} to show the numbered maps and their weather.
							</p>
						{/if}
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Halfway, the votes so far, blank for none</legend>
						<input
							class="input"
							type="text"
							bind:value={f.tallyMessage}
							maxlength={MAX_CHAT}
							aria-label="Said halfway, with the votes so far"
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">Once the winner is next</legend>
						<input
							class="input"
							type="text"
							bind:value={f.resultMessage}
							maxlength={MAX_CHAT}
							aria-label="Said once the winner is next"
							required
						/>
					</fieldset>
					<fieldset class="space-y-2">
						<legend class="field-label">With too few votes, blank for none</legend>
						<input
							class="input"
							type="text"
							bind:value={f.noneMessage}
							maxlength={MAX_CHAT}
							aria-label="Said when the vote closes with too few votes"
						/>
					</fieldset>
					{@render placeholders('map_vote', [
						f.openMessage,
						f.tallyMessage,
						f.resultMessage,
						f.noneMessage
					])}
					<p class="note">
						Players vote by typing <span class="font-mono">{COMMAND_PREFIX}1</span>,
						<span class="font-mono">{COMMAND_PREFIX}2</span> and so on in any chat channel, and a
						player's last vote counts. Starting with the next rotation entry, the vote offers the
						first entry for each map other than the one being played. {'{options}'} lists the maps with
						their numbers and configured weather, and their modifiers when they differ.
						{'{tally}'} adds the vote count beside each choice. Until there is a winner, {'{weather}'}
						shows the same menu as {'{options}'}, so your opening can say
						<span class="font-mono">Vote now! {'{weather}'}</span>. In the result, {'{weather}'}
						gives the winning entry’s weather, or “Unspecified” if none is set. {'{winner}'} names the
						map, {'{votes}'} counts its votes and {'{total}'} counts all votes. A tie is drawn. The winner
						swaps places with the entry the server had next in the config document, so the rotation must
						be on and Ordered.
					</p>
					{@render chatNamesNote()}
					<p class="note">
						The panel reads the chat for this rule only around its vote, from five points short of
						its score until the vote closes, and keeps nothing of it: who voted for which map is
						held in memory until the vote closes, and what is recorded (Recent actions, the audit
						trail) is the count for each map. Discord hears only of what fails. A vote opens as the
						score passes yours: a rule switched on, or a panel update, with the score already past
						waits for the next match, and an update while a vote is open ends it with the rotation
						as it was. One rule per server.
					</p>
				{/if}

				<div class="rounded-ctl border border-black bg-ink-950 px-3 py-2 text-[13px]">
					{#if f.kind === 'live_name'}
						{@const base = f.liveBase.trim()}
						{@const name = liveStatus
							? liveName({ base: f.liveBase, append: f.liveAppend }, liveStatus)
							: `${base} ${f.liveAppend.trim()}`}
						<div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
							<span class="caps text-accent">Reads as</span>
							<span class="min-w-0 font-mono text-[12.5px] break-all"
								><span class="text-mist-400">{name.slice(0, base.length)}</span><span
									class="text-mist-100">{name.slice(base.length)}</span
								></span
							>
							<span class="ml-auto text-[12px] text-mist-600 tabular"
								>{Array.from(name).length} characters</span
							>
						</div>
					{:else}
						<span class="mr-2 caps text-accent">Reads as</span>
						<span class="text-mist-100">{describe(f.kind, config(f))}</span>
					{/if}
				</div>
			</div>

			{#if dry && dryFor === 'form'}
				<div class="rounded-ctl border border-black bg-ink-950 p-3">
					{@render dryResult(dry, f.name)}
				</div>
			{/if}

			<div class="flex flex-wrap justify-end gap-2 pt-2">
				<!-- A Live server name rule has its preview above, from what the server shows now. -->
				{#if f.kind !== 'live_name'}
					<button
						type="button"
						class="mr-auto btn"
						disabled={dryBusy}
						onclick={() =>
							dry && dryFor === 'form' ? (dry = null) : dryRun(f.kind, config(f), 'form', f.name)}
						>{dryBusy
							? 'Working…'
							: dry && dryFor === 'form'
								? 'Back to the form'
								: dryLabel(f.kind)}</button
					>
				{/if}
				<button type="button" class="btn" data-close onclick={() => (form = null)}>Cancel</button>
				<button type="submit" class="btn btn-primary" disabled={busy}
					>{f.id ? 'Save' : 'Add rule'}</button
				>
			</div>
		</form>
	</Modal>
{/if}

{#if view === 'rules' && (rules.length || deliveries.length)}
	<div class="mt-4 scroll-mt-4 panel" bind:this={actionsPanel}>
		<div class="mb-3 flex flex-wrap items-center gap-2">
			<span class="label-sm mb-0">Recent actions</span>
			<span class="text-[12.5px] text-mist-600"
				>{ruleRows
					? 'what this rule did in the last 7 days, newest first'
					: 'what the rules did, newest first'}</span
			>
			<div class="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
				<select
					class="input w-auto pr-[30px] {ruleFilter ? 'border-accent' : ''}"
					aria-label="Only this rule"
					bind:value={ruleFilter}
				>
					<option value="">All rules</option>
					{#each ruleNames as name (name)}<option value={name}>{name}</option>{/each}
				</select>
				<select
					class="input w-auto pr-[30px] {stateFilter ? 'border-accent' : ''}"
					aria-label="Only this state"
					bind:value={stateFilter}
				>
					<option value="">Any state</option>
					{#each STATES as s (s)}<option value={s}>{s}</option>{/each}
				</select>
				<input
					class="input w-full sm:w-52"
					type="search"
					placeholder="Filter by action, target, result…"
					aria-label="Filter recent actions"
					bind:value={deliverySearch}
				/>
			</div>
		</div>
		<div class="table-wrap">
			<table>
				<thead>
					<tr>
						<SortHeader sort={deliverySort} key="when">When</SortHeader>
						<SortHeader sort={deliverySort} key="rule">Rule</SortHeader>
						<SortHeader sort={deliverySort} key="action">Action</SortHeader>
						<SortHeader sort={deliverySort} key="target">Target</SortHeader>
						<SortHeader sort={deliverySort} key="state">State</SortHeader>
						<SortHeader sort={deliverySort} key="result">Result</SortHeader>
					</tr>
				</thead>
				<tbody>
					{#each deliveryRows as d (d.id)}
						<tr>
							<td class="whitespace-nowrap">{fmtTime(d.createdAt)}</td>
							<td>{d.triggerName}</td>
							<td class="font-mono text-[12px]">{actionLabel(d.action)}</td>
							<td class="font-mono text-[12px]"
								>{#if isSteamId(d.target)}<a
										class="link"
										href="/server/{id}/players/{d.target}"
										data-sveltekit-preload-data="tap">{d.target}</a
									>{:else}{d.target}{/if}</td
							>
							<td
								><Badge
									tone={stateTone(d.state)}
									title={d.state === 'unknown'
										? 'Sent, no answer from the game. Not retried.'
										: undefined}>{d.state}</Badge
								></td
							>
							<td class="text-mist-400">{d.outcome}</td>
						</tr>
					{:else}
						<tr
							><td colspan="6" class="py-6 text-center text-mist-600"
								>{ruleRows
									? ruleRows.length
										? 'Nothing matches.'
										: 'Nothing from this rule in the last 7 days.'
									: deliveries.length
										? 'Nothing matches.'
										: 'No actions yet.'}</td
							></tr
						>
					{/each}
				</tbody>
			</table>
		</div>
	</div>
{/if}
