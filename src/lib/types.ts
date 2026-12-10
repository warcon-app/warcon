// Shapes shared by pages, API routes and the action registry.
import type { StatusStyle } from './status-styles';
import type { OrgRole } from '$lib/server/access';
import type { BuiltinRole, Capability } from '$lib/capabilities';
import type { BanReason } from '$lib/ban-reasons';
import type { ManualRestart } from '$lib/uptime';
import type { Tier } from '$lib/queue-doc';

export type { OrgRole, Capability, BuiltinRole };

/** A server role of one organisation: a name and what it may do. */
export interface RoleView {
	id: string;
	name: string;
	capabilities: Capability[];
	/** which shipped role it started as; null for roles the org added */
	builtin: BuiltinRole | null;
	sortOrder: number;
	/** what points at it right now: deletion is refused while either is non-zero */
	inUse: { grants: number; invites: number };
	createdAt: string | null;
	updatedAt: string | null;
}

/** A bearer credential owned by an organisation; the token itself is only ever returned on creation. */
export interface ApiKeyView {
	id: string;
	label: string;
	/** the token's prefix and first characters, for telling keys apart */
	hint: string;
	capabilities: Capability[];
	/** null = every server in the org, including ones added later */
	serverIds: string[] | null;
	createdBy: { username: string; name: string } | null;
	createdAt: string | null;
	lastUsedAt: string | null;
	expiresAt: string | null;
	revokedAt: string | null;
}

/** One person's role on one server, as grant lists show it. */
export interface GrantRef {
	serverId: string;
	serverName: string;
	roleId: string;
	roleName: string;
}

export interface ServerInfo {
	id: string;
	orgId: string;
	orgName: string;
	name: string;
	host: string;
	port: number;
	scheme: 'http' | 'https';
	notes: string;
	/** the granted role's name; 'owner' when access comes from running the org */
	roleName: string;
	caps: Capability[];
	/** true when access comes from owning the org: may edit, delete and share the server */
	manager: boolean;
	sortOrder: number;
	demo: boolean;
	/** the org owner's switches for the public pages; see $lib/features for what is actually on */
	publicStatus: boolean;
	publicLeaderboards: boolean;
	/** the public status page also carries the last kills */
	publicKills: boolean;
	/** an owner's own restart time (UTC), used instead of the game's; null: the game decides */
	restartSchedule: ManualRestart | null;
	/** what the site owner allows this server's organisation */
	allowPublicStatus: boolean;
	allowPublicLeaderboards: boolean;
}

export interface CatalogItem {
	id: string;
	display: string;
}
export interface Catalog {
	maps: CatalogItem[];
	lightings: CatalogItem[];
	experiences: CatalogItem[];
}
/** What a server's build serves. Live build CL-499480 (2026-09-11) lacks the last four. */
export interface Features {
	changeTeam: boolean;
	configDocument: boolean;
	/** POST/DELETE /v1/reserved-slots for one SteamID; not the list-taking routes of 0.3.3 on */
	reservedSlots: boolean;
	/** POST /v1/rotation/entries and .../move: add, remove, move, set next map */
	rotationEdit: boolean;
	/** POST /v1/rotation/save */
	rotationSave: boolean;
	/** PATCH /v1/settings: score tick, rotation enabled and mode */
	liveSettings: boolean;
	/** GET /v1/server-id: the join code the WARDOGS backend issued the server (CL-501228+) */
	serverId: boolean;
	/** GET /v1/chat and GET, POST /v1/chat/terms: the in-game chat and its terms (Season 3) */
	chat: boolean;
	/** GET /v1/feed: the game's report on its kill feed (Season 2 on) */
	feed: boolean;
	/** the tiers of the join queue are a setting RCON may change (0.3.3 on) */
	queueTiers: boolean;
}

export interface FactionScore {
	name: string;
	colorHex: string;
	score: number;
}
export interface Status {
	serverName: string;
	map: string;
	experiences: string[];
	lighting: string;
	alternator: string;
	scoreTick: number | null;
	scoreTickMin: number | null;
	scoreTickMax: number | null;
	scoreCap: number | null;
	matchSeconds: number | null;
	playerCount: number;
	maxPlayers: number;
	scores: FactionScore[];
	rotationNow: number;
	rotationNext: number;
	/** the status document as the server sent it; only on a connection test */
	raw?: Record<string, unknown>;
}
export interface Player {
	name: string;
	steamId: string;
	faction: string | null;
	kills: number;
	deaths: number;
	cash: number;
	ping: number | null;
	/**
	 * The name the other players see in place of this one's own. There only while the player is in
	 * the game's anonymous mode, which Season 3 builds report ($lib/anonymous).
	 */
	hiddenName?: string;
}
/** What the worker last saw on a server: the dashboard, server page and players page render this. */
export interface LiveView {
	serverId: string;
	ok: boolean;
	error: string;
	tier: 'watched' | 'hot' | 'idle' | 'offline';
	/** the build string from GET /v1/capabilities; '' until the worker has read it */
	build: string;
	/** the join code from GET /v1/server-id (CL-501228+); '' when unknown or unserved */
	gameServerId: string;
	/** when the game process started (from GET /v1/health); null until read, or unserved by the build */
	startedAt: string | null;
	/**
	 * MaxReservedSlots from the config document: player slots held back from public joins for
	 * reserved players, on top of `status.maxPlayers`; null until the worker has read it
	 */
	reservedSlots: number | null;
	/**
	 * RestartTimeUtc ("HH:MM", UTC) from the config document as the running process started with
	 * it, and as the document holds it now (in effect from the next restart); null when unset or
	 * not read yet
	 */
	restartTimeUtc?: string | null;
	restartTimeUtcFile?: string | null;
	/**
	 * The last match state the kill feed reported (Season 2 builds; $lib/match-state), null when
	 * none has; read it through currentState
	 */
	matchState?: MatchStateView | null;
	/** set while the listener has asked the panel to slow down (429 with Retry-After) */
	throttledUntil: string | null;
	status: Status | null;
	players: Player[];
	statusAt: string | null;
	playersAt: string | null;
	observedAt: string | null;
}
/** The last match state the kill feed reported ($lib/match-state names them). */
export interface MatchStateView {
	/** the game's name, e.g. MatchState.PreMatch.WaitingForPlayers.PlayerCount */
	state: string;
	/** the map's catalog id as the event named it */
	map: string;
	/** when Warcon received it */
	at: string;
}
/** One kill as the game's feed reported it and Warcon stored it (kills table). */
export interface KillView {
	eventId: string;
	/** when Warcon received it */
	ts: string;
	map: string;
	/** seconds on the match clock */
	eventTime: number;
	/** null: the environment */
	killer: { steamId: string; name: string; faction: string | null } | null;
	victim: { steamId: string; name: string; faction: string | null };
	/** the raw weapon or vehicle tag; $lib/causes labels it */
	cause: string | null;
	distanceM: number | null;
	headshot: boolean;
	suicide: boolean;
	teamKill: boolean;
	tags: string[];
}
/** One trigger action and what became of it. */
export interface OutboxView {
	id: number;
	triggerId: string | null;
	triggerName: string;
	triggerKind: string;
	action: string;
	target: string;
	state: 'pending' | 'sending' | 'delivered' | 'failed' | 'skipped' | 'unknown';
	attempts: number;
	outcome: string;
	createdAt: string;
	doneAt: string | null;
}
export interface RotationEntry {
	map: string;
	experiences: string[];
	lighting: string;
	zoneAlternator: string;
	denied: boolean;
	status: string;
}
export interface Rotation {
	enabled: boolean;
	mode: string;
	nowIndex: number;
	nextIndex: number;
	entries: RotationEntry[];
}
export interface MapSelection {
	map: string;
	experiences: string[];
	lighting: string;
	zoneAlternator: string;
}
export interface Ban {
	steamId: string;
	bannedAtUtc: string;
	bannedBy: string;
	reason: string;
}
/** How the server says one config section (or one key in it) takes effect when applied. */
export interface ConfigSection {
	section: string;
	appliesWhen: string;
	description?: string;
	/** the keys the server's allow-list keeps for this section; anything else is stripped on apply */
	allowedKeys?: string[];
	keyOverrides?: {
		key: string;
		appliesWhen: string;
		description?: string;
		/** false when a launch argument pins the key (live build CL-501228+): shown, not editable */
		writable?: boolean;
		/** the launch argument that pins it, e.g. RCON_FixedServerName or RCONPort */
		lockedBy?: string;
	}[];
}
export interface ConfigDoc {
	revision: string;
	writable: boolean;
	text: string;
	sections: ConfigSection[];
	warnings: unknown[];
}
export interface ConfigResult {
	ok: boolean;
	status: number;
	conflict: boolean;
	revision: string;
	errorCode: string;
	errorMessage: string;
	outcomes: { section: string; state: string; detail?: string }[];
	shadowed: { section: string; key: string; declared: string; effective: string }[];
	stripped: unknown[];
	errors: { line?: number; message?: string }[];
	changed: unknown[];
	conflictDeltas: unknown[];
	warnings: unknown[];
	timingsMs: { total?: number } | null;
}
export interface LogEntry {
	timestampUtc: string;
	peer: string;
	sessionId: string;
	event: string;
	detail: string;
}

export interface UserView {
	id: string;
	username: string;
	name: string;
	role: 'owner' | 'member';
	disabled: boolean;
	mustChangePassword: boolean;
	/** meets the sign-in rules (two ways in, second factor on any password, ...) */
	authComplete: boolean;
	/** sign-in methods on file, e.g. ["password", "authenticator", "passkey ×2", "discord"] */
	signIn: string[];
	image: string | null;
	createdAt: string | null;
	lastLoginAt: string | null;
	grants: GrantRef[];
	orgs: { orgId: string; orgName: string; role: OrgRole }[];
}

export interface OrgView {
	id: string;
	name: string;
	slug: string;
	memberCount: number;
	serverCount: number;
	/** servers the org may hold right now (its own override, else the instance default) */
	serverLimit: number;
	/** the site owner's per-org override, if any */
	customServerLimit: number | null;
	suspended: { at: string; reason: string } | null;
	/** site-owner allowances for the public surfaces ($lib/features) */
	allowPublicStatus: boolean;
	allowPublicLeaderboards: boolean;
	/** the org's Discord invite link for its public pages; '' = none */
	discordInviteUrl: string;
	createdBy: { username: string; name: string } | null;
	createdAt: string | null;
}

export interface OrgMemberView {
	userId: string;
	username: string;
	name: string;
	image: string | null;
	siteOwner: boolean;
	disabled: boolean;
	role: OrgRole;
	joinedAt: string | null;
	grants: GrantRef[];
}

/** live: usable now; revoked / expired / used (up): why it is not. */
export type InviteStatus = 'live' | 'revoked' | 'expired' | 'used';

export interface InviteView {
	id: string;
	label: string;
	orgRole: OrgRole;
	/** the role granted on every current server at join time; null = none */
	serverRoleId: string | null;
	serverRoleName: string | null;
	maxUses: number | null;
	uses: number;
	expiresAt: string | null;
	revokedAt: string | null;
	createdAt: string | null;
	url: string;
	status: InviteStatus;
	/** the status as a sentence for people, or null while it is live */
	problem: string | null;
}

// ---- player intelligence ------------------------------------------------------------------------

export interface SteamView {
	persona: string;
	avatar: string;
	profileUrl: string;
	public: boolean;
	accountCreatedAt: string | null;
	accountAgeDays: number | null;
	vacBans: number;
	gameBans: number;
	daysSinceLastBan: number | null;
	communityBanned: boolean;
	economyBan: string;
	friendsState: string;
	friendsTotal: number;
	friendsChecked: number;
	bannedFriends: number;
	fetchedAt: string;
	error: string;
}

export interface RiskView {
	score: number;
	level: 'low' | 'medium' | 'high';
	reasons: { code: string; text: string; weight: number }[];
	steamChecked: boolean;
}

/** What the players table shows next to each connected player. */
export interface PlayerMark {
	steamId: string;
	watched: boolean;
	reason: string;
	firstVisit: boolean;
	risk: RiskView;
	/** the Steam profile's name, as the dossier shows it; null without a profile on record */
	steamName: string | null;
	/** kills and deaths over the matches the player finished on this server; null before the first */
	record: { kills: number; deaths: number } | null;
}

export interface PlayerNoteView {
	id: number;
	authorId: string | null;
	authorName: string;
	body: string;
	createdAt: string;
	/** the caller may delete it (author, or admin on this server) */
	deletable: boolean;
}

export interface DossierSession {
	id: number;
	serverId: string;
	serverName: string;
	name: string;
	/** the name the other players saw in place of `name`, when the session was (at least partly)
	 *  played in anonymous mode; null otherwise */
	hiddenName: string | null;
	faction: string | null;
	joinedAt: string;
	lastSeen: string;
	leftAt: string | null;
	minutes: number;
	/** minutes of this session with the player count at or under the server's seeding threshold */
	seedMinutes: number;
	kills: number;
	deaths: number;
	cash: number;
}

/** A player's kill-feed record across some servers: what the dossier and a public career show. */
export interface CombatSummary {
	kills: number;
	deaths: number;
	headshots: number;
	teamKills: number;
	/** times this player was team-killed */
	teamKilled: number;
	suicides: number;
	avgDistanceM: number | null;
	longestM: number | null;
	causes: { cause: string; kills: number }[];
	victims: { steamId: string; name: string; kills: number }[];
	nemeses: { steamId: string; name: string; deaths: number }[];
}
export interface PlayerCombat extends CombatSummary {
	/** the last kills and deaths involving the player, newest first */
	recent: (KillView & { serverId: string; serverName: string })[];
}
export interface DossierView {
	steamId: string;
	name: string;
	names: string[];
	/** the names the other players saw for them while they played in the game's anonymous mode
	 *  ($lib/anonymous), newest first, each with the sessions it was seen in */
	hiddenNames: { name: string; firstSeen: string; lastSeen: string; sessions: number }[];
	/** the names the kill feed showed for them that were not the ones the server listed them under,
	 *  newest first, on the servers the viewer can open; `holder` is another listed player whose name
	 *  it read as */
	feedNames: { name: string; holder: string | null; lastSeen: string }[];
	/** how many there are in all: the list holds the newest 200 at most */
	feedNamesTotal: number;
	online: { serverId: string; serverName: string } | null;
	steamEnabled: boolean;
	steam: SteamView | null;
	risk: RiskView;
	watch: { watched: boolean; reason: string; updatedByName: string; updatedAt: string | null };
	/** every ban that holds the player on the servers the viewer can open */
	bans: PlayerBanView[];
	/** how many servers the organisation runs (for "banned on N of M") */
	orgServerCount: number;
	/**
	 * the player's reserved slot on the organisation's list when the viewer edits that list, and
	 * which of the organisation's lists the viewer edits
	 */
	orgLists: {
		reserve: ListEntryView | null;
		canBan: boolean;
		canReserve: boolean;
	};
	/** the org's quick reasons and ban message for the ban dialog; null unless the viewer may ban
	 *  here (Bans) or on the org's list */
	banDialog: { reasons: BanReason[]; message: string } | null;
	summary: {
		sessions: number;
		minutes: number;
		/** of the minutes, those with the server low, as a Seeding reward counts them */
		seedMinutes: number;
		kills: number;
		deaths: number;
		firstSeen: string | null;
		lastSeen: string | null;
	};
	/** from the kill feed, across the org's servers the viewer can see; null when none has one */
	combat: PlayerCombat | null;
	perServer: {
		serverId: string;
		serverName: string;
		sessions: number;
		minutes: number;
		seedMinutes: number;
		kills: number;
		deaths: number;
		lastSeen: string;
	}[];
	recent: DossierSession[];
	notes: PlayerNoteView[];
	actions: DossierAction[];
	/** where the player stands with this server's Seeding reward; null unless the viewer holds
	 *  Automation here and the server has the rule switched on */
	seedReward: SeedRewardProgress | null;
}

/** A ban that holds a player on a server the viewer can open, as the dossier lists it. */
export interface PlayerBanView {
	/** org: the organisation's ban list; server: one server's own list; game: the game's own list */
	source: 'org' | 'server' | 'game';
	/** the server it holds them on; null for the organisation's list, which holds them on every
	 *  server that takes it */
	serverId: string | null;
	serverName: string;
	reason: string;
	/** when it was placed, where known */
	addedAt: string | null;
	/** when the panel lifts it; null for one with no end (the game's own list keeps none) */
	expiresAt: string | null;
	/** who placed it: a panel ban's author only for those who manage bans on that server or edit
	 *  the org's ban list; the game's own name for one on its list */
	by: string;
	/** may the viewer lift it from the dossier (the route it calls checks again) */
	canUnban: boolean;
}

/** One row of the dossier's admin actions: the trail row, with the parts of it the table shows. */
export interface DossierAction {
	id: number;
	ts: string;
	actorName: string;
	action: string;
	serverName: string;
	outcome: string;
	message: string;
	/** the reason a hand-sent kick or ban gave */
	reason: string;
	/** what a hand-sent whisper said */
	text: string;
	/** the list a list row is about */
	list: ListKind | 'queue' | null;
	/** how long a ban or slot added or changed lasts: null when the row says nothing of it,
	 *  `{ until: null }` for one with no end */
	length: { until: string | null } | null;
}

/** One of the organisation's reserved-slot groups, as a rule that hands out slots may name it. */
export interface RuleSlotGroup {
	id: string;
	name: string;
	/** switched on now: off, its slots count nowhere until it is switched on */
	on: boolean;
	/** given to the server the rule is on */
	here: boolean;
	/** the tier of the join queue it gives in place of a slot; null for a slot */
	tier: Tier | null;
}

/** Where a player stands with a server's Seeding reward, as the rule adds it up. */
export interface SeedRewardProgress {
	/** the rule's terms: `minutes` of seed time over the last `windowDays` earn a slot for
	 *  `slotDays`, here, on every server of the org, or in one of its reserved-slot groups */
	minutes: number;
	windowDays: number;
	lowAt: number;
	untilFull: boolean;
	slotDays: number;
	scope: 'server' | 'org' | 'group';
	/** the reserved-slot group a rule with that scope gives its slots in, and the player's entry in
	 *  it if it holds them already (`until` null for one with no end); null for any other rule, for
	 *  a group that is gone, and for whoever does not edit the organisation's reserved slots */
	group: { name: string; tier: Tier | null; held: { until: string | null } | null } | null;
	/** seed time banked on this server in the window */
	seconds: number;
	/** a reserved slot the player holds here, which the rule passes over them for; `until` when
	 *  the panel lifts it, null for one with no end or one the game holds on its own list */
	holdsSlot: { until: string | null } | null;
}

// ---- automation ---------------------------------------------------------------------------------

export type TriggerKind =
	| 'welcome'
	| 'faction_change'
	| 'broadcast'
	| 'empty_reset'
	| 'risk_kick'
	| 'ping_kick'
	| 'restart_notice'
	| 'team_kill'
	| 'seed_reward'
	| 'match_broadcast'
	| 'name_filter'
	| 'kill_rate'
	| 'two_teams'
	| 'switch_cooldown'
	| 'kill_distance'
	| 'afk_protection'
	| 'afk_watch'
	| 'name_change'
	| 'bounty'
	| 'rotation_shuffle'
	| 'live_name'
	| 'restart_skip'
	| 'weather_cycle'
	| 'death_whisper'
	| 'chat_command'
	| 'staff_call'
	| 'map_vote';

export interface TriggerView {
	id: string;
	kind: TriggerKind;
	name: string;
	enabled: boolean;
	config: Record<string, unknown>;
	lastFiredAt: string | null;
	lastResult: string;
	fireCount: number;
	createdAt: string | null;
	/** an AFK protection rule's standing: acting while the server seeds, or off since a match went live */
	phase?: { on: boolean; since: string | null; why: string } | null;
	/** a Bounty rule's open bounty: on whom, the run that set it, and when */
	bounty?: { steamId: string; name: string; streak: number; setAt: string } | null;
	/**
	 * on a rule that gives its slots in a reserved-slot group which is no longer one of the
	 * organisation's (as its rule list reads it): it gives none until it is pointed elsewhere
	 */
	slotGroupGone?: boolean;
	/**
	 * a Live server name rule's last write (the name and when) and why the latest try wrote nothing
	 * ('' when it did); `restored` once its own name went back after it was switched off
	 */
	liveName?: {
		name: string;
		at: string | null;
		refused: string;
		since: string | null;
		restored: boolean;
	} | null;
	/**
	 * a chat rule's standing ($lib/rule-kinds CHAT_KINDS): what it waits for before it can read the
	 * chat ('' when it reads it): the game's chat terms to be accepted, a build that serves the chat,
	 * or a read that keeps failing to succeed; null until the worker has looked
	 */
	chatWait?: '' | 'terms' | 'build' | 'failing' | null;
}

export interface DryRunResult {
	kind: TriggerKind;
	from: string;
	to: string;
	fires: number;
	items: { at: string; text: string }[];
	notes: string[];
}

// ---- webhooks -----------------------------------------------------------------------------------

export interface WebhookView {
	id: string;
	label: string;
	urlHint: string;
	events: string[];
	/** with Automation ticked, the kinds of rule it carries; null is every kind */
	triggerKinds: TriggerKind[] | null;
	serverIds: string[] | null;
	/** the Discord roles a Staff call's card pings in this channel (their IDs); empty is no ping */
	staffRoleIds: string[];
	enabled: boolean;
	/** keeps a live status card per covered server in the channel, edited in place */
	statusEnabled: boolean;
	statusStyle: StatusStyle;
	/** seconds between edits of one card, 30-300 */
	statusIntervalS: number;
	/** which links the card carries (each public one only while that page is on for the server) */
	linkStatus: boolean;
	linkLeaderboard: boolean;
	linkPanel: boolean;
	statusSentAt: string | null;
	lastSentAt: string | null;
	lastStatus: number | null;
	lastError: string;
	createdAt: string | null;
}

/** A JSON webhook as its org's owners see it: never the address or the signing secret. */
export interface JsonWebhookView {
	id: string;
	label: string;
	/** the address's host, and port when not 443 */
	urlHint: string;
	events: string[];
	serverIds: string[] | null;
	enabled: boolean;
	/** the last delivery that got a 2xx */
	lastSentAt: string | null;
	lastStatus: number | null;
	/** '' after a delivery, else a fixed phrase */
	lastError: string;
	createdAt: string | null;
}

// ---- organisation lists (bans and reserved slots pushed to every server) ------------------------

export type ListKind = 'ban' | 'reserve';

export interface ListView {
	id: string;
	kind: ListKind;
	name: string;
	entryCount: number;
}

/**
 * How one entry stands on one server: applied by Warcon, failed to apply, still pending, or
 * present on the server but added outside the panel (local).
 */
export type ListEntryState = 'applied' | 'failed' | 'pending' | 'local';

export interface ListServerStateView {
	serverId: string;
	serverName: string;
	state: ListEntryState;
	error: string;
}

export interface ListEntryView {
	id: string;
	kind: ListKind;
	steamId: string;
	/** last name seen on the org's servers, else the Steam persona, else null */
	name: string | null;
	reason: string;
	expiresAt: string | null;
	/** true once expiresAt has passed and the poller has not yet lifted it */
	expired: boolean;
	addedByName: string;
	addedAt: string;
	removedAt: string | null;
	removedByName: string;
	removal: 'manual' | 'expired' | null;
	/** derived from org membership (members-reserved), not an entry someone added */
	member: boolean;
	servers: ListServerStateView[];
}

export interface ListSyncServer {
	serverId: string;
	serverName: string;
	/** the server was reached and the plan ran */
	ok: boolean;
	added: number;
	removed: number;
	failed: number;
	/** still running in the background when the request returned */
	pending: boolean;
	error: string;
	/** what waits on this server, and why, though the run went well; '' when nothing does */
	note: string;
}

export interface ListSyncSummary {
	servers: ListSyncServer[];
}

/** How one server took an announcement (POST /api/orgs/:id/broadcast). */
export interface AnnounceResult {
	serverId: string;
	serverName: string;
	ok: boolean;
	/** the game's answer when it was sent, else why it was not */
	message: string;
	/** the refusal's code ('unreachable', 'rate_limited', …) when it was not sent */
	code?: string;
}

export interface AnnounceAnswer {
	sent: number;
	failed: number;
	results: AnnounceResult[];
}

export interface OrgListsView {
	role: 'owner' | 'editor';
	/** the lists the reader edits; `lists` holds only these */
	kinds: ListKind[];
	membersReserved: boolean;
	/** what a banned player is shown, see $lib/ban-message; null unless the reader edits the ban list */
	banMessage: string | null;
	/** the buttons under Reason in the ban dialog, see $lib/ban-reasons; null as for banMessage */
	banReasons: BanReason[] | null;
	servers: {
		id: string;
		name: string;
		/** last successful sync run; null = never */
		syncedAt: string | null;
		/** why the last run could not reach or finish on the server */
		lastError: string;
	}[];
	/** the org's default lists of the kinds the reader edits */
	lists: ListView[];
	/** the org's reserved-slot groups; empty unless the reader edits reserved slots */
	groups: SlotGroupView[];
}

/**
 * A reserved-slot group: a list of the org's beside its default one, on in a window (switched on
 * and off by hand or set ahead), on every server or chosen ones.
 */
export interface SlotGroupView {
	id: string;
	name: string;
	/** the tier of the join queue it gives its players (1 is let in first); null: a reserved slot */
	tier: Tier | null;
	/** on right now */
	on: boolean;
	/** when the window opens; null when it is open since it was switched on, or there is none */
	onFrom: string | null;
	/** when it closes, or closed; null while on until switched off */
	onUntil: string | null;
	/** on every server of the org, now and later; else the servers chosen */
	everyServer: boolean;
	servers: { id: string; name: string }[];
	entryCount: number;
	/** its players whose slot was taken out of a server's document and that server keeps until it restarts */
	leaving: number;
	createdAt: string;
}

export interface ImportCandidate {
	kind: ListKind;
	steamId: string;
	name: string | null;
	servers: { serverId: string; serverName: string; reason: string; bannedBy: string }[];
}

/**
 * A player given a tier of the join queue outside the panel, whom a group's owner may take over:
 * the servers of the group's that have them, and in which tier.
 */
export interface TierCandidate {
	steamId: string;
	name: string | null;
	/** in the group already, and left in the tier the server had them in until taken over */
	inGroup: boolean;
	servers: { serverId: string; serverName: string; tier: Tier }[];
}

/** One ban as the server's Bans page shows it. */
export interface BanState {
	state: ListEntryState;
	managed: boolean;
	/** the list a managed ban comes from: the organisation's, or this server's own */
	scope: 'org' | 'server';
	/** the reason on the list entry */
	reason: string;
	/** who added the entry; blank unless the reader manages bans here or edits the org's ban list */
	addedByName: string;
	addedAt: string | null;
	/** when the panel lifts the ban; null for a permanent one (or one not managed) */
	expiresAt: string | null;
}

/** One reserved slot as the server's Reserved slots page shows it. */
export interface ReservedSlotState {
	state: ListEntryState;
	managed: boolean;
	/** last name seen on the org's servers, else the Steam persona, else null */
	name: string | null;
	/** the note on the list entry, if any */
	note: string;
	/** a slot the org hands its members, not an entry someone added */
	member: boolean;
	/** the list a managed slot comes from: the organisation's, or this server's own */
	scope: 'org' | 'server';
	/** the organisation's group the slot comes from, for staff (as the note); null otherwise */
	group: string | null;
	/** when the panel lifts the slot; null for a permanent one (or one not managed) */
	expiresAt: string | null;
}

/** One player's tier of a server's join queue, as its Reserved slots page shows it. */
export interface QueueTierView {
	steamId: string;
	/** last name seen on the org's servers, else the Steam persona, else null */
	name: string | null;
	/** the tier they have there; while it waits to be put there, the one they are to have */
	tier: Tier;
	state: ListEntryState;
	/** the organisation's group it comes from, for staff; null otherwise, and for a local one */
	group: string | null;
	/** when the panel lifts it; null for a permanent one (or one the panel did not give) */
	expiresAt: string | null;
}

/** Who has which tier of a server's join queue: the best tiers first, a page at a time. */
export interface ServerQueueView {
	/** players per tier, tier 1 first, whatever was searched for */
	counts: number[];
	/** how many match the search (all, without one) */
	total: number;
	entries: QueueTierView[];
}

/** Per-server view of which bans and reserved slots the org lists manage; for the players page. */
export interface ServerListsState {
	/** may edit the organisation's ban list ('Org ban list' on a server of the org, or an owner) */
	canEditOrgBans: boolean;
	/** may edit the organisation's reserved-slot list ('Org reserved slots', or an owner) */
	canEditOrgSlots: boolean;
	/** owners may import (adopt) local entries into the org list */
	orgOwner: boolean;
	orgId: string;
	/** the org's ban message, for those who manage bans here or edit the org's ban list; else null */
	banMessage: string | null;
	/** the org's quick reasons for the ban dialog, to the same people as banMessage; else null */
	banReasons: BanReason[] | null;
	bans: Record<string, BanState>;
	reserved: Record<string, ReservedSlotState>;
	sync: {
		syncedAt: string | null;
		lastError: string;
	} | null;
}
