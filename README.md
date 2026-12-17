<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/warcon-logo-on-dark.svg">
    <img src="branding/warcon-logo-on-light.svg" alt="Warcon" height="72">
  </picture>
</p>

# Warcon

A self-hostable, multi-server RCON panel for **WARDOGS** dedicated servers. Bun, SvelteKit and
Postgres/TimescaleDB, deployed with Docker Compose. Run it beside your game server, on any VPS, or
on a container host, with the database wherever you like.

It is for anyone who runs a WARDOGS server: a clan with one box, a community with a dozen, or a
host with hundreds. Everybody on the team gets their own login instead of the RCON password, the
panel keeps the history the game throws away, and the worker can act on what it sees. Pick your
way in:

- **Just want to run it?** [docs/getting-started.md](docs/getting-started.md) is the plain-language
  walkthrough: Docker, one `.env` file, done. [Deploy with Docker](#deploy-with-docker) below has
  the detail.
- **Want a look first?** Every install comes with a built-in demo server, so you can click around
  the whole panel before pointing it at a real one.
- **Want to hack on it?** [Local development](#local-development) gets you running in a few
  minutes and [Contributing](#contributing) says what a change needs. Questions and half-formed
  ideas are welcome in the issues.

What is in the box:

- **Multiple servers** in one panel, each with its own encrypted RCON password.
- **Organisations and invite links**: each clan or community is an organisation with its own
  servers, owners and members. An owner pastes an invite link into their Discord; whoever opens it
  signs in with Discord (creating their account on the spot) and joins with the roles the link
  carries. Per-server roles on top: every org starts with `viewer` / `operator` / `admin`, and its
  owners can change what those may do or add roles of their own.
- **Account management**: Better Auth accounts; password resets, forced password change, disable,
  session revocation, login throttling.
- **Full audit trail**: every login, user or server change, and every game-server command, with
  actor, server, target, outcome, upstream status and duration. Filterable and exportable
  (CSV/JSON). The game server's own listener log is shown alongside it; the addresses of its peers
  are shown to the site owner only.
- **Live view**: a worker process watches every server on a cadence that follows what is
  happening: every second or two while someone has it open or people are on it, every half
  minute when it is empty. Pages get each observation as it happens over an event stream, and a
  command you send shows its effect on the next look. Browsers never talk to a game server.
- **Past players**: the Players tab switches between who is on now and everyone who has played on
  that server, searched by name, alias, a name the kill feed showed for them or SteamID64, with
  when they were last on, their sessions and playtime. Anyone who can open the server can look; a
  row's Ban (for people who hold _Bans_) lands the moment the player next joins, and Watch needs
  _Notes_.
- **Arrange the teams**: the Players tab's Teams view shows who is on each side, one column per
  faction. With _Move_, drag players between the columns (or send one to the next side with its
  button, or pick the side from its menu on a phone), or let Shuffle fill them in: _Random_, or
  _Spread by record here_, which deals players out by their K/D over the matches they finished on
  that server (smoothed, so a newcomer counts as about 1). Even up moves the fewest players that
  get the sides within one. Both keep clan tags together when that is ticked, and leave out the
  sides unticked _In shuffle_ (a closed faction). Nothing moves until Save, which moves the players
  one at a time, about three a second, without the kill, and says who was moved, who had left and
  who was on that side already; whoever was not moved stays in the plan. A Team balance rule keeps
  those moves, and evens the sides up again at the next match start as it always does.
- **Analytics**: the worker keeps what the game does not: players online over time, players per
  day and how many of them were new, how long sessions last, cash in play per faction, uptime,
  time per map, wins per team, busiest hours, player playtime and sessions, match history
  with results. Samples are written when something changes plus a heartbeat, and every figure is
  duration-weighted, so a faster cadence never distorts them.
- **Player dossiers**: click any player for their history across the organisation's servers
  (sessions, playtime, names used, K/D), the admin actions taken on them, shared notes and a
  watchlist, and, with a Steam key, their Steam persona, account age and VAC / game-ban record.
- **Connect-time risk**: an advisory score from the Steam Web API, bans on the org's other
  servers, lookalike names of banned players and the watchlist, shown next to each connected
  player. It sees what RCON exposes and nothing more: no aim, position or input telemetry.
- **Automation**: per-server triggers the worker evaluates on every observation, so a welcome
  whisper or a risk kick lands within a couple of seconds of the join. Every action goes through
  an outbox and is recorded as delivered, failed, skipped or unknown, and survives a restart in
  between. Each rule is dry-runnable against the last 24 hours before it is switched on: welcome
  whisper on join or once the player has picked a faction, a whisper on faction change, scheduled
  broadcasts, empty-server map reset, kick-on-connect for VAC bans, brand-new accounts or bans
  elsewhere in the org, a flag for players whose kill rate or headshot share is out of line, and a
  team balance that keeps the sides even without moving anyone mid-match, and can close one
  faction to play two teams.
- **Organisation ban and reserved lists**: ban a player across every server in the organisation
  at once, with a reason and an optional expiry; hand out reserved slots the same way. The worker
  keeps every server in line and shows where each entry stands; bans added outside the panel are
  left alone.
- **Discord mirror and status channels**: an org owner points a channel webhook at the audit trail
  and picks what to mirror (bans, commands, trigger actions, sign-ins…), per server if wanted. A
  webhook can also keep a live status card per server in its channel, edited in place by the
  worker: players online, map art, mode, a score bar per faction and who is on each side.
- **Everything the official console does**: status, scoreboard, kick/ban/kill/whisper/change-team,
  broadcasts, map override, next map, end/restart match, map rotation editing and saving, reserved
  slots, bans, score tick, sponsor image, a live cash-in-play chart for the current match, and the
  full `ServerSettings.ini` config document as a typed form (or the raw file) with validate/apply,
  revision conflict handling and copy/download.
- **A modifier on every map**: the Map rotation tab adds Infantry Only, Hardcore or Limited Gear to
  every rotation entry whose map offers it, or takes it off them all, in one apply. It is there
  where the rotation is edited through the config document (every live build so far), so it needs
  Config & settings. A Season 3 server lists Limited Gear under two ids, `KOTH_LimitedGear` (the
  one the WARDOGS team's notes give) and `LimitedGear`; Warcon offers it once, as
  `KOTH_LimitedGear` unless the entry already has the other, and adding or taking it off counts
  either id.
- **Rotation entries the server would skip, flagged**: a server skips a rotation entry that names a
  map, game mode, modifier or lighting it does not list, and what it lists is its hosting
  provider's to set (`AllowedMaps` and `AllowedExperiences` in the provider's `Game.ini`, which
  `ServerSettings.ini` cannot add to). The Map rotation tab marks such an entry _not listed_ and
  names what is missing, so a host knows what to ask the provider for; it also marks a lighting
  the entry's map does not take (Sabatulo takes four: Day Clear, Day Late Clear, Day Late Gray and
  Day Late Rain), an entry with Limited Gear and no game mode, which starts no match, and an entry
  the server itself reports as denied. The map pickers offer a map only the lightings it takes.
  A server takes new lists when it restarts, so the panel reads them again at the first page
  opened once it has seen the restart (on builds that report their uptime; otherwise within the
  hour), and a map the host has just been given is there then. While a restarted server cannot be
  reached, its pages stay on the lists read before.
- **The game's welcome popup, with a preview**: from Season 3 a server shows each player a popup
  of its own text when they first deploy. The Config tab edits that text beside the popup as
  players will read it, with buttons for its styles, colours and sizes, and names a line the game
  would refuse (too long, a link, a tag it does not keep) before anything is sent. See
  [Welcome popup](#welcome-popup).
- **Map sets**: an organisation keeps whole rotations under a name, say an infantry set and a
  standard one, and the Map rotation tab loads one in place of the server's rotation in one apply,
  then switches back the same way. Owners save a server's rotation as a set, or paste one in from
  a text file. See [Map sets](#map-sets).
- **A new rotation order every day**: the Map rotation tab's **Shuffle** deals the entries out with
  the maps in turn, so no map plays twice in a row, and each map's control zones in turn too; a
  [Rotation shuffle](#automation-triggers) rule does it once a day, so a server does not start on
  the same entries after every restart. Both write the rotation through the config document, so
  they need Config & settings.
- **No start-up map after a restart**: a restarted server comes up on a map of the game's own before
  it follows its rotation; a [Skip map after restart](#automation-triggers) rule ends that match
  when the rotation does not have its map, so an infantry-only rotation starts on an infantry map.
- **The score in the server name**: a [Live server name](#automation-triggers) rule appends the
  match score (or the map, or the player count) to the server's name in the browser, as in
  `Demo Clan #1 | 34-27-30`, and keeps it current, at most once a minute.
- **Weather that changes mid-match**: a [Weather cycle](#automation-triggers) rule changes the
  time of day and weather every so many minutes, in turn or at random, with no map change or
  restart; rain only where the server allows it, and on Sabatulo only the lightings it takes.
- **A vote for the next map**: near the end of a match, a [Map vote](#map-vote) rule shows players
  the maps and weather in their server's rotation (`!1 Ozeti (Day Early Fog) · !2 Sabatulo (Day Late Rain)`).
  Players type their choice in chat, and the winner is put next in the rotation. Needs a Season 3
  server with its chat terms accepted, and an Ordered rotation.
- **Anonymous mode, respected**: a player who hides their name in the game is shown to your staff
  under both names, the hidden one the other players see beside their own, and can be found by
  either. To everyone else the panel says what the game says: rule messages that name another
  player, the Discord status card, a Bounties channel, the public status page and a match's
  public page use the hidden name. Public leaderboards do not hide such a player yet. See
  [Anonymous mode](#anonymous-mode).
- **In-game chat, live**: on Season 3 servers a **Chat** tab shows what players type as they type
  it: the channel, the side, the name the others saw (the hidden name of a player in anonymous
  mode), and where the game's chat filter changed a line, what was typed. It is for those an
  organisation's owners give _Read chat_, once an owner has accepted the game's chat terms for the
  server on that tab, and nothing of it is stored. See [In-game chat](#in-game-chat).
- **Chat commands**: on those servers a [Chat command](#chat-commands) rule answers a word players
  type in chat (`!rules`, `!discord`, `!next`, or one of your own) with your text, whispered to the
  player or said to everyone, and a Staff call rule sends what follows `!admin` or `!report` to
  your Discord and tells the player it is on its way. A Team kill limit can let a player take a
  team kill back with `!sorry`, a couple of times a match. The panel reads the chat for them only
  on a server that has such a rule, and keeps nothing of what anyone types.
- **Group whispers**: one message to everyone on a faction, from the Overview's message box, or to
  the players ticked on the Players tab. The game has no route for it, so Warcon whispers each of
  them in turn and says who got it.
- **Announcements**: one message on every server of the organisation at once, or on the ones
  ticked, from the Dashboard, the Players page or the organisation's Servers tab. Each server gets it
  as a broadcast, with its own row in the audit trail, and the panel says which servers took it.
- **Everyone online on one page**: the Players page lists the players of all the organisation's
  servers in one table, the way each server's Players tab does, with the server beside each of
  them; whisper, move, kill, kick and ban act on that player's server.
- **Demo mode**: a built-in mock game server so you can try everything before pointing it at a real one.

The protocol was reverse-engineered from `rcon.wardogs.com`; see [docs/wardogs-api.md](docs/wardogs-api.md).
The map imagery under `static/maps/` is BULKHEAD's, mirrored from the official console by
`scripts/fetch-map-art.sh` and credited in the footer; it is not under this repository's MIT
licence (see [static/maps/ATTRIBUTION.md](static/maps/ATTRIBUTION.md)). Warcon is a community
tool with no affiliation to BULKHEAD or Team17.

Running a public server? Add it to [wardogservers.com](https://wardogservers.com) so players can find it in
the community server list.

## Screenshots

Taken against the built-in demo server, so the numbers are synthetic.

![Server overview: scores, match control and scoreboard](docs/screenshots/server-overview.png)

| Analytics                                                                     | Players                                      |
| ----------------------------------------------------------------------------- | -------------------------------------------- |
| ![Analytics: players online, uptime, matches](docs/screenshots/analytics.png) | ![Players tab](docs/screenshots/players.png) |

| Audit trail                                                        | Map rotation                                          |
| ------------------------------------------------------------------ | ----------------------------------------------------- |
| ![Audit trail with filters and export](docs/screenshots/audit.png) | ![Map rotation editor](docs/screenshots/rotation.png) |

| Config                                                                           | Game server log                                                      |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| ![Score tick, sponsor image and ServerSettings.ini](docs/screenshots/config.png) | ![The game server's own RCON listener log](docs/screenshots/log.png) |

| Player dossier                                                                   | Automation                                                              |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| ![Player dossier: history, risk, watchlist, notes](docs/screenshots/dossier.png) | ![Automation: triggers with a dry run](docs/screenshots/automation.png) |

| Users and access                              | Servers                                  |
| --------------------------------------------- | ---------------------------------------- |
| ![Users & Access](docs/screenshots/users.png) | ![Servers](docs/screenshots/servers.png) |

More in [docs/screenshots/](docs/screenshots/): the [dashboard](docs/screenshots/dashboard.png), the [players table with watchlist and risk flags](docs/screenshots/players-flags.png), [Discord webhooks on the org page](docs/screenshots/org-webhooks.png), [time per map and most active players](docs/screenshots/analytics-2.png), and the [sign-in page](docs/screenshots/sign-in.png).

## How it works

```
browser ──HTTPS──▶ web (Bun + SvelteKit)            worker ──HTTP──▶ game server :7776 (WDRCON)
                     │  pages, /api/* JSON, Better Auth      │  observes every server on its tier
                     │  live view + SSE from the worker      │  (1–2 s watched/busy, 30 s idle)
                     │  commands → relay → worker's lane     │  sessions, triggers → outbox → delivery
                     └─ Postgres / TimescaleDB ◀─────────────┘  samples, matches, live snapshot, settings
```

One image, three roles: `web` serves the panel, `worker` owns every game request, `migrate`
applies the schema and exits. `WARCON_ROLE=all` (the default outside Compose) does all of it in
one process for the smallest install. Web and worker talk over a small HTTP relay guarded by
`RELAY_SECRET`; the worker holds a lease in the database so exactly one process observes, and
re-checks it inside every write.

The official console calls the game server straight from the browser over plain HTTP, so it cannot
be hosted on HTTPS and every admin needs the raw RCON password. Warcon keeps the password
server-side (AES-GCM encrypted), authenticates admins with its own accounts, checks the role for
every action, and writes an audit row before answering. Nobody reads the password back, owners
included, and changing a server's host, port or scheme asks for it again, since the stored one
would otherwise be sent to the new address.

## Deploy with Docker

New to this? [docs/getting-started.md](docs/getting-started.md) walks through it step by step.

Prerequisites: Docker with Compose.

```bash
git clone <this repo> warcon && cd warcon
cp .env.example .env
# edit .env: set BETTER_AUTH_SECRET and ENCRYPTION_KEY to `openssl rand -base64 32` values,
#            POSTGRES_PASSWORD, and ORIGIN to the URL people will open (http://<host>:3000, or your https domain)
docker compose up -d
```

Compose starts `migrate` (runs once), `warcon` (the web), `worker` and `db` (TimescaleDB); set
`RELAY_SECRET` in `.env` to any long random string. The app reaches `db` through the
`PGHOST`, `PGUSER`, `PGPASSWORD` and `PGDATABASE` variables Compose sets, so `POSTGRES_PASSWORD`
can contain any characters. To use an external Postgres instead, set `DATABASE_URL` in `.env` (it
takes precedence over those) and delete the `db` service together with the `depends_on` block in
`docker-compose.yml`; install the `timescaledb` extension there before the first start if you want
the analytics samples compressed as they age (plain Postgres works too; the samples table then
grows uncompressed, about 1.5 MB per game server per day).

The Admin page's Overview shows the build each process runs, the version and the commit, so an
install on an old build is easy to spot. There is nothing to set: the build reads the commit from
the checkout. Only a build whose source arrives without `.git` needs it passed in, as the
`WARCON_COMMIT` build argument.

Open the URL. The first visit shows the **owner setup** form; after that it is a normal login. Then,
as owner:

1. **Orgs → New organisation**, or rename the **Default** organisation every install starts with.
2. **Servers → Add server**: name, host, port, scheme, RCON password. Use **Test** to check reach.
   The organisation's **Servers** tab then shows them side by side with the live view: reach, map,
   players, and who may open each.
3. **Orgs → your org → New invite link**: pick the role joiners get, copy the link into your
   Discord. People open it, sign in with Discord, and appear under **Members**, where you can adjust
   their per-server roles.

The database lives in the `warcon-db` volume; back it up with `pg_dump`. Migrations are applied
by the `migrate` container before web and worker start (a single `WARCON_ROLE=all` process applies
them itself); web and worker refuse to start while any are pending. Keep `ENCRYPTION_KEY` safe: losing it means re-entering every
server's RCON password. Never change it after servers are added unless you intend to re-enter them.

### Behind a reverse proxy or Cloudflare

Put Caddy, nginx, Traefik, or a Cloudflare Tunnel in front of port 3000 for TLS, then set in `.env`:

```
ORIGIN=https://rcon.example.com   # cookies become Secure, redirects and form posts use this
ADDRESS_HEADER=x-forwarded-for    # the header your proxy puts the client IP in; XFF_DEPTH=1 (default) reads the last hop it appended
```

`ADDRESS_HEADER` and `XFF_DEPTH` are read by SvelteKit's Node adapter, which resolves the client
address for login throttling and the rate limits (it is never stored). Use `x-real-ip` for nginx, `x-forwarded-for` for
Caddy and Traefik, `cf-connecting-ip` for a Cloudflare Tunnel. Only set it when the proxy is the only
way to reach the port; otherwise anyone can spoof their address and dodge the limits.

Have the proxy redirect plain `http://` to `https://` (Caddy does this by default; on Cloudflare turn on
**Always Use HTTPS**). A page served over http has an http origin, and every form post on it is then
rejected as cross-site against the https `ORIGIN`.

### Metrics (Prometheus)

Both processes export Prometheus metrics at `/metrics`, the web on its normal port and the worker
on `WORKER_PORT`, behind the `METRICS_TOKEN` bearer; the endpoint answers 404 until that is set.
Warcon ships no Prometheus or Grafana of its own: point the ones you already run at it. Everything
is counted in memory on paths that already run, never with a query per server, and the few gauges
that need a look at the database or the scheduler are read once per scrape.

```yaml
# prometheus.yml on your monitoring host
scrape_configs:
  - job_name: warcon-web
    authorization: { credentials: <METRICS_TOKEN> }
    static_configs: [{ targets: ['panel.example.com:443'] }]
    scheme: https
  - job_name: warcon-worker
    authorization: { credentials: <METRICS_TOKEN> }
    static_configs: [{ targets: ['10.0.0.5:7700'] }] # the worker's private address
```

With `WARCON_ROLE=all` one process serves both sets, so one job is enough. The web endpoint sits
on the panel's own URL, so it is reachable wherever the panel is. The worker's port is the relay
port: the Compose file keeps it inside the Compose network, so a Prometheus on another machine
cannot see it until you publish it on a private address (add `ports: ['10.0.0.5:7700:7700']` to
the `worker` service, never `0.0.0.0`), or run Prometheus on the same host and Compose network.
The exposition carries fleet-wide figures: keep the token out of URLs and never publish
`/metrics` without it.
[`monitoring/grafana-dashboard.json`](monitoring/grafana-dashboard.json) is a dashboard to import
into your Grafana (Dashboards → New → Import); it expects the two job names above and, for its
database panels, a [postgres_exporter](https://github.com/prometheus-community/postgres_exporter)
scraped as job `postgres`, which is optional.

| Metric                                                                                | What it is                                                                                          |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `warcon_players_online`, `warcon_servers{tier}`                                       | Players on every reachable server and the roster by observation tier (worker).                      |
| `warcon_observations_total{outcome}`, `warcon_observation_seconds`                    | Looks at game servers per second and how long they take (worker).                                   |
| `warcon_servers_behind`, `warcon_observations_stuck`, `warcon_observations_in_flight` | Whether the worker is keeping up: the same figures as the Admin page's Overview tab.                |
| `warcon_deliveries_total{outcome}`, `warcon_outbox_pending`                           | Trigger actions delivered, failed, skipped or unknown, and the queue depth (worker).                |
| `warcon_worker_lease_held`                                                            | 1 on the process that owns observation and delivery.                                                |
| `warcon_http_requests_total{route,method,status}`, `warcon_http_request_seconds`      | Every request by SvelteKit route id (web).                                                          |
| `warcon_feed_posts_total{outcome}`, `warcon_feed_kills_total{result}`                 | Kill feed posts accepted, refused or rejected; events: accepted, skipped, duplicate, other, repeat. |
| `warcon_rate_limited_total{scope}`                                                    | Requests the in-memory limiter refused, by the limit that fired.                                    |
| `warcon_board_reads_total{outcome}`                                                   | Board pages from the minute cache (hit), a read in progress (shared) or read anew (miss).           |
| `warcon_chat_reads_total{outcome}`, `warcon_chat_answers_total{kind}`                 | Reads of servers' chat for their chat rules, and the commands those rules answered (worker).        |
| `warcon_fleet{table}`                                                                 | Row counts of organizations, users, servers, org members, webhooks and triggers (web).              |
| `process_*`, `nodejs_*`                                                               | CPU, memory and event-loop lag of each process.                                                     |

### Configuration (`.env`)

| Var                                                          | Default                | Meaning                                                                                                                                                                           |
| ------------------------------------------------------------ | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                                         | required               | Session signing secret.                                                                                                                                                           |
| `ENCRYPTION_KEY`                                             | required               | Base64 of 32 random bytes; encrypts stored RCON passwords.                                                                                                                        |
| `DATABASE_URL`                                               | unset                  | `postgres://user:pass@host:5432/warcon`. Overrides the `PG*` fields; percent-encode `/ # % ?` in the password.                                                                    |
| `PGHOST` / `PGPORT` / `PGUSER` / `PGPASSWORD` / `PGDATABASE` | set by Compose         | The database as separate fields (no encoding needed). Used when `DATABASE_URL` is unset.                                                                                          |
| `POSTGRES_PASSWORD`                                          | `warcon`               | Password for the bundled `db` service (Compose only).                                                                                                                             |
| `ORIGIN`                                                     | required               | The exact URL people open (scheme, host, port).                                                                                                                                   |
| `ADDRESS_HEADER` / `XFF_DEPTH`                               | unset / `1`            | Behind a proxy: the header carrying the client IP (see above).                                                                                                                    |
| `PORT` / `HOST`                                              | `3000` / `0.0.0.0`     | Listen address.                                                                                                                                                                   |
| `WARCON_ROLE`                                                | `all`                  | `all` serves, migrates and runs the worker in one process; `web` and `worker` split them (Compose does); `migrate` applies migrations and exits.                                  |
| `RELAY_SECRET` / `RELAY_URL` / `WORKER_PORT`                 | unset / unset / `7700` | Split roles only: the secret web and worker share, where the web finds the worker (`http://worker:7700`), and the worker's port.                                                  |
| `METRICS_TOKEN`                                              | unset                  | Bearer for `GET /metrics` (Prometheus) on the web and worker processes; the endpoint answers 404 until it is set. See [Metrics](#metrics-prometheus).                             |
| `POLL_SECONDS` / `POLL_CONCURRENCY`                          | `20` / `128`           | Seeds for two of the runtime settings on a fresh install only; after that the owner edits cadences and budgets under **Admin → Settings** without a restart.                      |
| `APP_NAME`                                                   | `Warcon`               | Name shown in the UI.                                                                                                                                                             |
| `AUDIT_LOG_READS`                                            | `false`                | Also audit read-only calls (status polls etc.). Noisy.                                                                                                                            |
| `ALLOW_ORG_SIGNUP`                                           | `false`                | Anyone may create an account and their own organisation at `/sign-up` (3 orgs per person). For hosted, multi-clan instances.                                                      |
| `MAX_ORGS_PER_USER` / `MAX_SERVERS_PER_ORG`                  | `3` / `10`             | Self-serve limits. The site owner is exempt and can raise the server limit per organisation, or suspend one, from the Orgs page.                                                  |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`                | unset                  | Cloudflare Turnstile challenge on the username-and-password sign-up forms (invite links and `/sign-up`). Recommended with `ALLOW_ORG_SIGNUP`.                                     |
| `ALLOW_DEMO_SERVER`                                          | `true`                 | Allow a server with host `demo` served by the built-in mock.                                                                                                                      |
| `GAME_TLS_INSECURE`                                          | `false`                | Accept self-signed certificates on `https` game servers.                                                                                                                          |
| `SUPPORT_URL`                                                | unset                  | A donation page, linked as "Support <APP_NAME>" in the page footers. Nothing is shown when it is unset or not an `https` URL.                                                     |
| `SETUP_TOKEN`                                                | unset                  | When set, first-run setup requires it.                                                                                                                                            |
| `STEAM_API_KEY`                                              | unset                  | Steam lookups: persona and avatar, account age, VAC and game bans, for dossiers, the risk score and the kick-on-connect trigger. Free at <https://steamcommunity.com/dev/apikey>. |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET`                | unset                  | "Sign in with Discord": invite links create accounts through it, existing accounts can link it. OAuth redirect: `<ORIGIN>/api/auth/callback/discord`. Steam sign-in needs no key. |

### Roles

Every server belongs to an **organisation**. People are members of organisations, either as
**org owner** or **member**, and members get a per-server role. The **site owner** (the account
from first-run setup, plus anyone it promotes under Admin → Users) runs the whole panel.

A server role is a named set of **capabilities**. Every organisation starts with three, `viewer`,
`operator` and `admin`, holding what the table shows. Its owners can change any of them on the
org's **Roles** tab (a change applies at once to everyone holding the role), reset a built-in to
what it shipped with, and add roles of their own, say a `Trial staff` that may kick but not ban.
**Reorder** on the same tab sets the order of the roles (drag a row, or move it with its arrows),
which the tab's columns and every role picker follow; a new role goes in last. Org owners and the
site owner hold every capability on every server in scope.

| Capability         | Unlocks                                                                                                                                                                                                                            | viewer | operator | admin |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | ----- |
| View               | what is happening on the server: status, players, kills, rotation, who is banned and who holds a reserved slot, analytics, leaderboards, player stats. Every role has it.                                                          | ✓      | ✓        | ✓     |
| Read chat          | the in-game chat on the server's Chat tab (Season 3), live, once an owner has accepted the game's chat terms; nothing of it is kept. No built-in role starts with it, and an API key cannot hold it                                |        |          |       |
| Chat               | broadcast; whisper one player, several, or everyone on a faction; pick from the organisation's saved messages                                                                                                                      |        | ✓        | ✓     |
| Kick               | kick a player; the rules that kick or flag players                                                                                                                                                                                 |        | ✓        | ✓     |
| Kill               | kill a player's character; AFK protection, and a Kill distance watch that kills                                                                                                                                                    |        | ✓        | ✓     |
| Move               | move a player to another team, which kills them so they respawn on it (a move to the side they are on is refused); arrange the teams on the Players tab, which moves without the kill; a Team balance or Team switch cooldown rule |        | ✓        | ✓     |
| Match control      | end/restart match, change map, next map, weather                                                                                                                                                                                   |        | ✓        | ✓     |
| Live rotation      | add, remove and reorder rotation entries on the running server                                                                                                                                                                     |        | ✓        | ✓     |
| Notes & watchlist  | read and add player notes (delete your own), watch and unwatch, the reason a player is watched                                                                                                                                     |        | ✓        | ✓     |
| Bans               | ban and unban on the server, from a dossier too, and see who placed its bans; a Kill distance watch that bans here                                                                                                                 |        |          | ✓     |
| Reserved slots     | reserve and unreserve on this server, with a note and an expiry, and read the notes; a Seeding reward rule that hands out slots here                                                                                               |        |          | ✓     |
| Org ban list       | the organisation's ban list, enforced on every server; sync; who placed a ban, and Unban org-wide, in a dossier; a Kill distance watch that bans everywhere                                                                        |        |          | ✓     |
| Org reserved slots | the organisation's reserved-slot list, handed out on every server; sync; a player's entry on it in the dossier; a Seeding reward rule that hands out slots everywhere or in a reserved-slot group                                  |        |          | ✓     |
| Others' notes      | delete anyone's note                                                                                                                                                                                                               |        |          | ✓     |
| Save rotation      | save the rotation, rotation mode on and off                                                                                                                                                                                        |        |          | ✓     |
| Config & settings  | read, validate and apply the config document; score tick, sponsor image, connection test, the game's raw status                                                                                                                    |        |          | ✓     |
| Automation         | see the triggers and what they did; create, edit, dry-run and delete them; a player's Seeding reward progress                                                                                                                      |        |          | ✓     |
| Audit trail        | everyone's actions on the server in the audit log, not just your own; the game server's own RCON log                                                                                                                               |        |          | ✓     |
| Raw RCON           | any /v1 route on the game server directly, except the config document and the chat                                                                                                                                                 |        |          | ✓     |

_Read chat_ is the one capability no built-in role starts with, `admin` included, and the one an
API key can never hold: what players type is shown to the people an organisation's owners choose,
under the game's own chat terms (see [In-game chat](#in-game-chat)). The rules that answer what
players type have the panel read the chat, so saving one needs it too (see
[Chat commands](#chat-commands)).

View is what is happening on the server and nothing about how it is run. The config document, the
triggers, staff notes on players and the game's RCON log each need the capability that manages
them, in the panel and for API keys alike; where the server listens (its RCON host and port) and
the notes on the Servers page are shown to the organisation's owners only.

No role reads the server's credentials. The config document leaves the panel with the RCON
`Password`, its `PasswordHash`, the kill feed `Token` and each of the game's kill feed endpoints
(`EventFeedEndpoints`, address and token together) shown as `(hidden)`, for every role, org owners
and API keys included; so is any other `(…)` value with a password or token among its fields.
Leave `(hidden)` as it is and validate and apply put the server's current value back; type over it
to change the value. A copied or downloaded document carries the placeholder too, so it is not a
backup of those lines. Raw RCON does not serve `/v1/config`;
the `config`, `configValidate` and `configApply` actions are the way to the document. Nor does it
serve `/v1/audit`: the `serverLog` action does, with the peers' addresses blank for everyone but
the site owner, API keys included. Nor `/v1/chat` and its terms: the server's Chat tab is the way
to those, for those who hold _Read chat_. Nor `/v1/capabilities`, where builds from 0.3.3 list every
setting of the config document with its value: the `capabilities` action and the connection test say
what the build is and which routes it serves, and leave the settings out.

Beyond server roles, an **org owner** adds, edits and removes the org's servers, manages members,
roles, per-server grants and invite links and Discord webhooks, writes the
[saved messages](#saved-messages) and the [map sets](#map-sets), and sees the org's audit trail. The
**site owner** creates and deletes organisations, manages every account, and sees the whole trail.

Members see the audit trail for their own actions plus everything on servers where their role
includes _Audit trail_. Existing installs keep their access on upgrade: every grant is mapped to
the matching built-in role of its organisation. _Org lists_ has since been split into _Org ban
list_ and _Org reserved slots_, so an org can hand out one without the other: every role, and
every API key over the whole organisation, that held it was given both; a key limited to some
servers, which could never open the org lists, was given neither. _Kick, kill, move_ has since been
split into _Kick_, _Kill_ and _Move_: every role and API key that held it was given all three, and
its old id, `players.moderate`, is refused when a role or key is saved.

### Self-service sign-up

Invite links always let a newcomer create an account: with Discord or Steam (the provider's
identity becomes the account), with a passkey, or, behind a link, with a username and password
(8 sign-ups per IP address per half hour; add a [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/)
widget with `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` to keep bots off the username forms).
With `ALLOW_ORG_SIGNUP=true`, `/sign-up` additionally
lets anyone create an organisation of their own and become its owner, up to three per person, and
**Discord** and **Steam** on the sign-in page create an account for a user who has none
and send them to `/sign-up`; the site owner still sees and can rename or delete every org. Leave
it off for a single-clan install.

### Sign-in methods and recovery

The panel holds no email address, so nobody is ever sent a reset link. Instead every account is
expected to be able to survive losing one thing. The rules, checked on the **Account** page:

- **Two independent ways in.** A passkey, a linked Discord or Steam account, a password with an
  authenticator app, and a saved recovery key each count as one.
- **A second factor on any password.** A password on its own is never enough; turn on the
  authenticator app (TOTP, with backup codes) or drop the password and rely on passkeys and
  providers. Passkeys and provider sign-ins are two factors by themselves and never ask for a code.
- **Owners hold a linked provider or a recovery key.** An organisation owner can reset a member's
  methods under Admin → Users, but nobody resets an owner, so an owner needs a way back in that
  does not depend on one device.

The **recovery key** is a 40-character secret shown once; the panel stores only its hash. Using it
at `/recover` signs the account in once, discards the key, and lands on the account page to set
things up again. New accounts start with a passkey or a provider (the password form sits behind a
link). Existing accounts keep working: a banner asks for the missing pieces. How hard the panel
pushes is the site owner's **Settings → Sign-in rules** choice: _Advise only_ (the default: the
banner and nothing more), _Require for privileged accounts_ (site owners, organisation owners and
anyone whose server role can ban, change config, run automation, use raw RCON or read the in-game
chat must comply; guests and viewers are left alone), or _Require for everyone_. Where required,
an account that still falls short after its grace period (14 days for owners, 30 for members,
both editable, counted from the first sign-in after this release) is limited to its account page
until it does.

When every method is gone, whoever runs the box resets the account from a shell (the container
image has it too):

```sh
bun run auth:reset -- <username>           # local checkout
docker compose run --rm migrate bun ./build/reset-auth.js <username>   # Compose
```

It removes the authenticator app, passkeys and recovery key, keeps Discord and Steam links, signs
every session out, and prints a temporary password that must be changed at the next sign-in.

Passkeys need the panel to be served over `https` at the exact `ORIGIN` (the WebAuthn relying
party id is its hostname); `http://localhost` works for development. Steam sign-in uses Steam's
OpenID and needs no key; `STEAM_API_KEY` only improves the username and avatar of accounts it
creates. Better Auth's own `/api/auth/*` routes stay closed to browsers: passkey ceremonies go
through `/api/passkeys/*`, and codes, recovery keys and Steam through the panel's own pages.

### Saved messages

Each organisation keeps a list of **saved messages**: ready-made lines its staff send often, such
as a rules reminder, a restart warning or where to find the community's Discord. Wherever a chat
line is typed (the Overview's _Message to_, a whisper from the Players tab, to one player or to
those ticked, the whisper on a player's page, and an announcement), **Saved messages** beside the
box opens the list,
with a search from six messages on. Picking one puts its text in the box, where it can still be
changed; nothing goes out until it is sent. A saved message is sent as written: placeholders such as
`{name}` belong to [automation rules](#placeholders) and are not filled in here.

The organisation's owners write them on its **Messages** tab: a name and a text for each, up to 50,
each text at most 256 characters (the most the game takes in one line), in the order the lists show
them. **Save** keeps the whole list, and the tab says when it was last saved and by whom. Everyone
who can chat on a server (_Chat_) sees the list there, API keys with _Chat_ included; only an owner
changes it, never a key, and every save is in the organisation's audit trail with the list it
saved.

### Names in chat

The rules that tell players about maps say each weather, game mode and modifier in the game's own
English by default: `Sabatulo (Day Late Rain)`, `Infantry Only`. An organisation
can give each its own name, so a Spanish-speaking community's Map vote can offer
`!1 Sabatulo (Lluvia) · !2 Ozeti (Solo infantería, Niebla)`. The names are used in:

- a [Map vote](#map-vote)'s numbered maps (`{options}`, `{tally}`, and `{weather}` until there is a
  winner) and its result's `{weather}`;
- a [Chat command](#chat-commands)'s `{next_weather}` and `{next_mode}`, so a `!nextmap` reply can
  read `Up next: Sabatulo, Lluvia, Equipo limitado`. `{next_mode}` gives the next entry's
  modifiers, or the game mode where it has none: every map is King of the Hill, so the King of the
  Hill box is what a plain match is called (`Up next: Ozeti, Despejado, Estándar`).

Only the words in chat change. The servers play the same maps, weather, modes and modifiers, and the
panel's own pages keep the game's names. Map names are not part of it.

The organisation's owners set them under **Names in chat** on its **Messages** tab: a box for each
of the game's lightings, for an entry that names none (_None set_, said `Unspecified`), for King of
the Hill and for each modifier, up to 32 characters, blank for the game's name. Limited Gear is one box,
whichever of its two ids an entry uses. **Save** keeps them all, and the tab says when they were
last saved and by whom. Only an owner changes them, never a key, and every save is in the
organisation's audit trail with the names it saved. A vote keeps the names it opened with; a Chat
command's reply takes new ones within a minute.

### Map sets

A **map set** is a whole rotation kept under a name, such as an infantry set and a standard King of
the Hill one, for any of the organisation's servers. On a server's **Map rotation** tab, pick one
under _Map set_ and **Load** it: its entries take the place of the rotation in the table, and
**Apply to server** writes them to the server's config document like any other rotation edit, so
nothing changes until then and **Discard** goes back. To switch back, load the other set. The note
under the table names the set a server's rotation is, also after a Shuffle has put it in another
order. A set is its entries only: whether the rotation is on, and Ordered or Random, stay as each
server has them.

The organisation's owners keep the sets. **Save as…** on the Map rotation tab keeps the entries in
the table (unapplied edits included) as a new set, or, given the name of one that exists, in place
of its entries. The organisation's **Map sets** tab lists them, with how many entries each has on
each map and its modifiers, and makes or changes one from its lines as `ServerSettings.ini` has
them, one entry a line (`.RotationEntries=(Map="Kavkazi",Experiences="Bakurani_KOTH_02+KOTH_InfantryOnly",…)`),
so a rotation kept in a text file, or the output of the community rotation builder, can be pasted
in as it is; headings, comments and the section's other keys are passed over, and a line that sets
an entry the panel cannot read is named, with the reason, before anything is saved. The lines are
read as the server reads its file, so the set plays what they would: `!RotationEntries=ClearArray`
starts the list again, `+` adds an entry only once, and `-` takes one out. **Copy lines**
gives a set's lines back. An organisation keeps up to 20 sets of up to 300 entries each, names
unique ignoring case. Each map, game mode, time of day and control zone is one of the game's ids
(letters, digits, `_`, `.` and `-`), as the game's own pickers name them.

Loading a set is a config apply, so it needs _Config & settings_ on the server, as the rest of the
tab's document editing does, and it is there on builds that edit the rotation through the config
document (every live build so far). Whoever holds _Config & settings_ on a server sees the sets
there, API keys with it included; only an owner saves, renames or deletes one, never a key, and
each change is in the organisation's audit trail with the set's name and size.

### Welcome popup

From Season 3 (12 November 2026) the game has a welcome popup of its own: a server shows each
player its text in a popup, once, when they first deploy. It is not the
[Welcome whisper](#automation-triggers) rule, which is the panel's and whispers a line of chat; a
server can have both.

The popup is four keys of the config document, beside the team balance ones
(`[/Script/WDGame.WDGameStateSession]`), which the game reads when a match starts, so a change
shows from the next match. The **Config** tab's form has them under **Welcome popup**:

- **Show the popup** (`bServerWelcomeMessageEnabled`), **Close countdown**
  (`ServerWelcomeMessageCloseDelaySeconds`: seconds the popup's Close button stays locked, 0 to
  60, so players read it first) and **Skip for streamers**
  (`bServerWelcomeMessageSkipForStreamers`: players with streamer mode on do not get it);
- **Text** (`ServerWelcomeMessageLines`): a text box with one line for each line of the popup,
  beside the popup as players will read it. An empty line leaves a gap, a long line wraps inside
  the popup, and the popup scrolls when the text is taller than it.

The text is written in the game's own markup:

| Write                                                      | For                                                                                                       |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `<Header>Welcome to Dogpile</>`                            | the popup's title style                                                                                   |
| `<Bold>No cheating</>`, `<Italic>Have fun</>`              | bold, italic                                                                                              |
| `<text color="#FF4D4D" size="20" fontface="Bold">RULES</>` | a look of one's own: any mix of a colour as `#RRGGBB`, a size from 8 to 24 and a face, `Bold` or `Italic` |
| `&lt;` `&gt;` `&amp;` `&quot;`                             | the characters `<` `>` `&` `"` themselves                                                                 |

Every tag is closed by `</>`, whatever its name, and several can stand on one line
(`Keep chat in <text color="#7FD6FF">English</> and be respectful`). A tag does not go inside
another, and a Header takes no colour or size: a coloured title is
`<text size="20" fontface="Bold" color="#FF4D4D">SERVER RULES</>`. Nothing in the popup can be
clicked: a link, like any other tag, shows as typed.

**Header**, **Bold**, **Italic**, **Colour**, **Size** and **Plain** write the tags around the
selection, or around the whole line the caret is on, and keep to those rules: a tag the selection
cuts through is closed before it and opened again after it, bold on coloured text keeps the
colour, and a colour on a Header makes it that coloured title. Ctrl+B and Ctrl+I do bold and
italic, and undo steps back over a style as over anything typed. The preview draws plain text at
14 and a Header at 20, as the official console does; the game has its own font, so it shows sizes
and colours against each other, not the popup to the pixel.

Sent over RCON, a document is refused by the game when its popup has more than 128 lines, a line
with more than 128 visible characters (tags do not count, and `&lt;` counts as one), a tag with
attributes that is not `<text>` (a link, an image, a Header with a colour), a `<text>` attribute
other than `color`, `size` and `fontface`, or a size that is not a whole number from 8 to 24. (In
a file edited on the host nothing is refused: the game cuts a line at the limit and shows such a
tag as typed.) The editor marks such a line as it is typed and says what is wrong with it, and
**Apply to server** names it and asks before sending text that has been changed with one in it:
the game has the last word on its own rules, and its refusal is shown line by line.
**Keep as typed** rewrites a refused tag with `&lt;` and `&gt;`, so that it reads as it was typed
and the game takes it. Where a server's status reports limits of its own, those are the ones
checked against.

The editor also notes what the game takes and then shows as typed, which is seldom what was
meant: a tag closed by name as in HTML (`</Bold>`), one left open, one inside another, one whose
quotes turned curly on the way through a chat message, a style the popup does not have, a colour
that is not `#RRGGBB`. **Close with </>** and **Straighten quotes** put the first and the fourth
right. A `<` that was never a tag (`<3`, `a < b`) shows as typed too, as it was meant to.

In the file, each line of the popup is one `.ServerWelcomeMessageLines=` line under a
`!ServerWelcomeMessageLines=ClearArray`, so a blank line, or the same line twice, stays as it was
written. A line the game's reader would not read back whole (one that starts with a quote, has a
space at either end, ends in a backslash, or holds `//`, a brace or a bar) goes in quotes, with
its own quotes and backslashes escaped by a backslash, as the official console writes it; the
**Raw file** view shows the lines that way.

The popup needs _Config & settings_, like the rest of the document, and nothing more. An API key
with it sets the popup the same way, through the `config` and `configApply`
[game actions](#game-actions): read the document, change those keys, send it back with its
revision. The limits a server reports are in the answer of `status` asked with `raw=1`, under
`raw.welcomeMessage`, which is for _Config & settings_ too.

A server not yet on Season 3 has no popup, and drops these keys when a file with them is applied.
The form says so above the fields when a server shows no sign of one: no limits in its status,
none of the keys in its config.

### Announcements

**Announce**, on the Dashboard, the Players page and an organisation's Servers tab, sends one
message to several of the organisation's servers at once: a broadcast on each, the same as one sent
from a server's Overview. It lists the organisation's servers on which you hold _Chat_, all ticked,
with how many are on each; untick those that should not get it. A server where your role does not
include Chat is not offered (the dialog says how many there are), and an announcement goes to one
organisation's servers, so someone who can see several picks one. The organisation's
[saved messages](#saved-messages) are there to pick from.

Each server answers for itself. The dialog marks each one sent or not sent, with the reason (a
server that cannot be reached, say), and those that did not take it stay ticked, so **Send again**
goes to them alone. Every server keeps its broadcast in its own audit trail, and in its Discord
channels, as one sent from its Overview would be. The rows of one announcement carry the same id in
their detail, which tells them from another sending of the same text, and a search of the trail for
the message finds them. Each server counts as one of the 120 game actions a minute a person or key
may send.

### Players online

The **Players** page in the header lists everyone on the organisation's servers in one table: each
server's Online now table, with a Server column and a filter by server, and the same flags
(watched, risk, new), reserved slots, faction and score. Each row acts on its own server with what
you may do there: whisper, move, kill, kick and ban show where your role includes them, and players
ticked on several servers get one group whisper per server. The page follows the header's
organisation scope and shows one organisation at a time, with a picker when you can see several.
A server whose last look failed is named above the table, and its players are left out until it
answers again. Anyone who can open a server sees its players here, as on its own Players tab, and
nothing its own tab would not show them.

### Anonymous mode

A player can hide their name in the game's options. The other players then see a name the game made
up for them (one short word, and two players can share one) on the scoreboard, in the kill feed and
in the chat. Season 3 servers (build CL-533689 on) tell the panel both names and whether the hidden
one is in use; older builds say nothing of it, and nothing changes there.

**Staff see both.** Wherever the panel lists who is on (a server's Players tab and its Teams view,
the Overview board, the Players page), a player in anonymous mode carries an _anon_ mark and the
name the others see for them, and the filter finds them by it: it is the name a report made in the
game will give you. Each session keeps the hidden name it was played under, so past players are
found by it too, on the server's Players tab and the organisation's Players page, and a player's
page lists the hidden names they were seen under and when. A match keeps the hidden name each
player played it under, and its page in the panel shows it under their own. The chat tab shows
both names on each line. A player's own name, their SteamID and their history are where they
always were: anonymous mode hides a player from other players, not from the people who run the
server.

**Everyone else sees what the game shows them.** What the panel says to people who are not staff
names a player in anonymous mode by the hidden name, and gives no way from it to who they are:

- Rule messages that name another player: a Bounty's broadcasts (where their `{steamid}` is left
  blank and their stats, `{kills}` and the rest, read `…`: a public board would give them away),
  a Match broadcast's `{mvp}` and `{top}`, a Death whisper's `{killer}`, a Team kill limit's
  `{victim}`. A whisper to the player themself still uses their own name and stats, and the audit
  trail and Recent actions keep the name: those are yours.
- The Discord status card and the cards a Bounties channel gets.
- The public status page: its roster and its last kills, with no link to a career page.
- A match's public page, for good: whoever played any of the match hidden is on its scoreboard,
  in its awards and in its kills under the hidden name, with no link and no SteamID, whatever
  they did afterwards. Matches that ended before the panel knew of the mode stay as they were.
- A public career, where it would point at them: its last matches leave out the ones its player
  played hidden (each is on its own page under the hidden name, with the same figures), and its
  most killed and nemeses leave out anyone who is in the mode, or was when last seen. The panel's
  own career and dossier show all of it.

**Where a server's leaderboards are public, this does not yet keep a hidden player hidden.** The
public leaderboard and careers still count everything a player does in the mode under their own
name, as they did before the game said who was anonymous. The board lists everyone seen in the
last minute or two, so whoever is on it but not on the roster under that name is one of the
server's hidden players; and a hidden player's totals, best streak and kill-feed record move as
they play, by the figures of their hidden line. Until the public boards and careers count open
play only, which is the next piece of work, keep a server's leaderboards private if its players
rely on the mode. A server with only its status page public shows the hidden names and nothing to
set them against.

An API key with View is your own tool and gets both names. A JSON webhook carries a player's own
name and SteamID and says nothing of the mode, so do not post what it sends where other players
read it.

### Player dossiers, risk and the watchlist

Every player name in the panel links to a dossier: sessions, playtime, seed time, kills and deaths
on each of the organisation's servers, the names they have used, every ban that holds them, the
admin actions taken on them (kicks, bans, whispers, trigger actions), notes admins have left, and a
watchlist flag with a reason. Notes and the watchlist are shared by every server in the
organisation; roles with _Notes & watchlist_ can write them, and a note can be deleted by its author
or a role with _Others' notes_. A [Discord webhook](#discord-webhooks) ticked for _Watched players
joining_ posts each time a watched player joins one of the organisation's servers.

The **bans** box lists every ban that holds the player on the servers you can open: the
organisation's list (once: it holds them on every server), each server's own list, and a ban the
game holds on its own list, with the reason and when it lifts. Who placed a panel ban is shown, as
on the Bans tab, to people who hold _Bans_ on that server or may edit the org's ban list (a ban on
the game's own list shows the name the game keeps, as the Bans tab does), and each ban has
an **Unban** for people who may lift it: _Bans_ there for a server's own list or the game's, _Org ban
list_ for the organisation's. **Ban…** opens the ban dialog whether or not the player is on: this
server only with _Bans_, every server with _Org ban list_, with a length and the organisation's
quick reasons. Whisper and Kick need the player on the server.

**Admin actions on this player** names each action and says what it was about: the reason a kick
or ban was given, what a whisper said, how long a ban or reserved slot lasts. A rule's row keeps
its own short line ("Kicked …: 3 team kills this match"), never the text a rule sent. The table
holds the newest 50 rows you may read in the audit trail; **All in the audit trail** opens them
all, with the trail's filters by action and by person.

With a [Seeding reward](#automation-triggers) switched on for the server, people with _Automation_
there see where the player stands with it: the seed time banked on that server over the rule's
window against the minutes it asks for and what is left, or the reserved slot they hold, which the
rule passes over them for. With seed time banked only once the server fills, a seed in progress
shows once it is banked.

On servers with the [kill feed](#kill-feed), the dossier also lists the names the feed showed for
the player that were not the one the server listed them under, newest first: _In the kill feed as_.
The game's player list keeps the name a player joined with (a clan tag changed mid-game aside), so a
player who renames mid-game to hide, often as another player, shows only there. A name that was
another player's on the server at the time is in brass and opens that player's page; the five
newest show, the rest a press away, with a link to the player's kills. A name they also played under
as their own there is left out. Past players and the
organisation's Players find a player by those names too, and show which one the search found. Only
the servers the reader can open are read. The names are recorded as kills come in, kept for good,
and filled once from the kill history, in the background, after the upgrade that adds them.

With a Steam key, the Players tab shows a player's Steam name under an in-game name that does not
already hold it (a streamer's hidden name, say), and its filter finds players by that name too.

With `STEAM_API_KEY` set, the dossier also shows the Steam persona, account age (public profiles
only), VAC and game bans, refreshed daily and on demand, and what its friends list shows, looked
at weekly. The **advisory risk score** is worked out when someone looks, for that reader: a ban on
another server, or games recorded there, count only if the reader can open that server. A ban
counts whether the panel placed it (a server's own list, or the organisation's, which holds the
player everywhere and so counts only on the dossier) or the game holds it on its own list. The score
is bounded to 0–100. Recent bans weigh more than old ones; multiple banned friends, a private
profile or friends list, local bans, name resemblance, and the watchlist add evidence. Extreme
win rate, K/D, and headshot percentage across recorded games add smaller weights only after
minimum match/kill counts. Headshot percentage uses kill-feed games only; the other totals use the
panel's match and session history. A _Kick on connect risk_ rule that kicks at a risk score judges
everyone on the server against the whole organisation. Its line in the audit trail and on Discord
says _banned on another server of this organisation_ or _Name resembles a banned player_, never
which server, why, or whom: the server's staff need not be able to open that server, and its
dossier shows the details to people who can.
At most 200 Steam friends are checked per account, and a partial count is labelled as such;
the friends lookups keep to a fifth of the 100,000 calls a day Steam allows a key.
Steam provides no documented profile-comments read endpoint to this panel, so comments are not
scored. Missing data is not treated as clean data or as proof of cheating. The score is a pointer
for an admin to look closer, not a verdict: the RCON API exposes no aim, position or input data.

### Organisation ban and reserved lists

Each organisation keeps a **ban list** and a **reserved-slot list** in the panel, under the
**Ban list** and **Reserved slots** tabs of the organisation page, and pushes them to every one of
its servers. Each server's own **Bans** and **Reserved slots** tabs show what that server holds,
mark the entries the organisation put there, and link to the organisation lists. The Reserved
slots tab is a roster: who holds a slot, whether they are playing right now, the note and expiry
on their entry, and how many player slots the server holds back for them. Its form reserves a
slot **on this server only**, with a note and an expiry, through a reserved-slot list of the
server's own: the panel applies it at once and withdraws it when the expiry comes, and the
roster marks these _here_. The organisation's Reserved
slots tab has the same shape across every server: the roster with who is playing where, how far
the list has been applied on each server, and the form that hands out a slot everywhere. Ban a player from the
Players tab or a dossier and choose _every server in the organisation_ (the default, when you may
edit the org list) or _this server only_. A ban on this server only goes on a ban list of the
server's own, marked _here_ on its Bans tab with the reason, who placed it and when it lifts. The
panel enforces its bans itself: the worker removes a banned player the moment it sees them on
the server, with the organisation's ban message, and writes nothing to the game's own ban list or
files. Select a ban the panel holds and choose **Edit**
to change its reason or expiry; who placed it and when stay as they are. Org owners can edit
both org lists; anyone whose role on one of the org's servers includes _Org ban list_ or _Org
reserved slots_ can edit that list, and either one opens the org's Players and Servers tabs.
_Bans_ on a server covers its own ban list and _Reserved slots_ its own slots. A ban can carry a
reason and an expiry, a reserved slot a note and an expiry. Everyone who can open the server sees who is banned, why and until when, so
write a reason as something the player could be told; who placed a ban is shown to people who hold
_Bans_ on the server or may edit the org's ban list, and the note on a reserved slot to people who
hold _Reserved slots_ on the server or may edit the org's reserved-slot list.

An org owner can set a **ban message** on the Ban list tab: the text a banned player is shown,
built from the reason and facts about the ban, for example
`{reason} | Expires {expires} | Appeal: discord.gg/yours | {uid}`. The placeholders are `{reason}`,
`{duration}` (`Perm`, `7d`, `36h`), `{expires}` and `{banned}` (UTC, `never` for a permanent ban),
`{uid}` (a short id shown in the ban list's ID column and found by its filter) and `{admin}` (the
name of whoever placed the ban: the game shows its ban list to everyone who can open the server,
so use it only if that name may be public). The message applies to org bans and to bans on one
server's own list, from the moment it is saved; the list keeps the bare reason, and a ban already
on a server keeps the text it was placed with, also when its reason or expiry is edited later.
The default, `{reason}`, sends the reason alone.

An org owner can also set the ban dialog's **quick reasons** on the Ban list tab: the buttons under
Reason when anyone in the organisation places a ban, from any page. Each has a short name for the
button, the reason it fills in and, if you like, a length (permanent, 1, 3, 7, 14 or 30 days) that
it sets in Expires, shown beside its name (`7d`, `Perm`); one with no length leaves Expires as the
admin has it. An organisation keeps up to 20, in the order the buttons show. Until its owners save
a list of their own it offers the six built in (Cheating, Team killing, Toxic behaviour, Racism /
hate speech, Ban evasion, Griefing), and **Reset to the built-in six** puts those back. The quick
reasons reach only people who can place a ban there (_Bans_ on the server, or the org's ban list),
and ban list editors who are not owners see them on the Ban list tab without changing them. Bans
already placed keep their reasons.

Each entry shows where it stands on every server: **applied** by the panel, **pending** the next
sync, **failed** (hover for the reason), or **local**. Local means the player was already
banned (or reserved) on that server by someone working outside the panel. The panel never removes
what it did not add, so removing an org entry lifts it only where the panel applied it, and a
local ban stays until an owner imports it into the org list or unbans it on that server.

Bans and reserved slots that your servers already hold show up on the list pages as candidates to
**import**: an owner reviews them, and importing puts them on the org list, marks them as managed
on the servers that have them, and applies them to the rest. On a server's Bans tab a local ban can be
promoted the same way (owners), or added to the org list while this server's own copy stays local
(ban list editors). A dossier shows the player's slot on the org's reserved-slot list to that
list's editors, who can hand one out or withdraw it there; an org ban shows in its bans box, where
the ban list's editors can lift it, and its Ban… places one.

A ban or reserved slot with an **expiry** is lifted by the panel when the time comes: the entry
moves to the list's history as expired; an expired ban stops being enforced at once, and an
expired slot is removed from every server the panel applied it to at the next sync. With
**Members get a reserved slot** on (an owner's switch on the Reserved slots tab), every member of
the organisation who linked a SteamID on their Account page is reserved a slot on all its servers,
skipped while the org has them banned. A **Seeding reward** rule (see [Automation](#automation-triggers))
hands out expiring entries the same way, on the seeded server's own list or the organisation's,
to players who stayed while a server was low; the entry names the rule that added it. A **Kill
distance watch** that bans adds a ban the same way, on the server's own list or the organisation's,
for good or until an expiry, and it is lifted there like any other.

Bans are enforced by the panel, not by the game. The worker holds each server's bans (the
organisation's list and the server's own) and, every time it looks at the server's players (every
two seconds on a server with people on it, up to thirty on an empty one), removes anyone who is
banned, showing them the ban message as it reads at that moment. A ban, an unban, an edit or an
expiry therefore takes effect at once and on every server, whether or not the player is connected,
and no settings file is touched. Each removal is in the audit trail under `system` as
`ban.enforce`. Two things follow. Bans only hold while Warcon is running and can reach the server:
if you stop the panel, nobody is kept out. And bans the game holds in its own list (placed with
the in-game console, another RCON tool, the `ban` action of the API, or by an older Warcon) are
not the panel's: the Bans tab shows them as _local_ with **Unban**, the panel never adds to or
lifts them, and on hosts that keep them in `ServerSettings.ini` they come back at a restart until
you take them out of the file. To move one to the panel, ban the player in the panel and remove
the local ban.

Reserved slots are synced to the game twice over: right away when a list is edited (the toast
says on how many servers the change landed, and which are unreachable and will be retried), and on
every poll, where the poller re-applies anything missing. A reserved slot is a queue skip:
the game takes the list at any length, and `MaxReservedSlots` only sets how many player slots
are held back for the people on it (a 100-slot server with 2 held back reports 98 to the public;
the panel shows the split). On live builds
the panel writes `DefaultReservedPlayerIds` in the config document (the reserved-slot routes that
came with 0.3.3 are not used yet): every change a server needs goes in one revision-checked write, and if
someone else saves the document meanwhile the panel reads it again and makes its changes to theirs.
Builds before 0.3.3 read the list at start, so on those a slot taken out stays until the server's next restart
(the Reserved slots tab badges it _leaves at restart_), where 0.3.3 takes both at once; a slot given back before then is written
back and stays. The panel plans against the document, not the running list, and counts a slot as
applied once the document holds it. The rules that spare reserved slots (Kick on connect risk, Name
filter, Name change watch, High ping kick) and the Seeding reward's check for a slot already held go
by the document too: a slot given in the panel counts at once, and one withdrawn stops counting,
without waiting for the restart. The listener takes a request of 64 KB at most, roughly a
thousand reserved players on top of a typical file: a slot that would not fit waits, marked
failed with "The server's config document is full", and goes in when there is room. Removals
always go in; a server's own slots go in before the organisation's, then its groups', and members'
slots last. A
failure is shown and recorded as a short reason of the panel's (unreachable, refused by the server
with its status, read-only document), never the game's own words. Every run that changes something, or fails,
is in the audit trail under `system` as `lists.sync`, and reaches Discord webhooks that mirror
bans. **Sync now** on a list page pushes everything on demand.

#### Reserved-slot groups

Beside its reserved-slot list an organisation can keep **groups**: more reserved-slot lists, each
kept on its own, for a clan, a team of streamers or an event, and switched on and off. A group has
a name, its players (each with a note and an expiry, as on the org list), and the servers it is
for: every server of the organisation (servers added later too) or the ones chosen. While it is
**on**, its players get a slot on those servers as if they were on the org list, or a tier of the
join queue in its place ([Queue priority](#queue-priority)); while **off**, the group has no effect
on any server. A group is switched on until it is switched off, or for
some hours, or until a time, or set ahead to be on from one time until another (up to a year
ahead); setting it again replaces the window it had. A window opens and closes by itself, picked
up by each server's sync within the minute, and nothing is written when it does. A new group
starts off, so its players can be filled in before an event. Taking a group away switches it off
for good and frees its name; its players and history stay in the audit trail.

Groups live on the organisation's **Reserved slots** tab, in a strip above it: the organisation's
own list, then each group with its number of players and a mark for on (green), set for later (a
clock) or off, and **+ New group** (a name, and every server or the ones ticked). A group's tab is
laid out like the organisation's list, with its players, where they stand on its servers and the
form to add one, under a bar that says whether it is on and where: **Switch off**, **Switch on…**
or **Switch on now** (for a window set ahead), **Change…** (off, on until switched off, for 2
hours to 7 days, until a time, or later from one time until another, in your local time),
**Servers…**, **Gives…**, **Rename** and **Remove**. While a group is off its players' servers read _group
off_. On a server's Reserved slots tab a group's slot reads _org_, followed by the group's name for
those who may read its note.

A player on the org list and in a group, or in two groups, holds one slot, which stays while any
of them wants it. On the live builds, which read the reserved list at start, a group switched off
leaves its slots running until each server's next restart; the group says how many are still
running. Groups are for the people who edit the org's reserved slots (owners, roles with _Org
reserved slots_ on any of its servers, and keys over every server that carry it), who make,
rename, rescope, switch and take them away. Everyone else who can open a server sees a group's
slot as one of the organisation's; whose group it is shows only where a slot's note does. Members'
slots, import and a Kill distance watch's bans keep to the organisation's own lists. So do the
Seeding reward and the Bounty rule, unless the rule is set to give its slots **in a group** (see
[Automation](#automation-triggers)): the player then goes on that group's list with the rule's
expiry, added by the rule, and holds a slot where and while the group does, so a group that is off
holds them, their days still running, until it is switched on. A group a rule gives its slots in cannot be removed until
the rule is pointed somewhere else; the refusal names the server the rule is on. Each change is in
the audit trail (`list.group.create`, `.update`, `.switch`, `.archive`, and `list.add` /
`list.remove` / `list.update` naming the group) and reaches Discord webhooks that mirror bans.

#### Queue priority

From 0.3.3 the game's join queue has five tiers. When a server is full, players in tier 1 are let in
first, then tiers 2 to 5, then everyone else, first come first served within a tier; players with a
reserved slot still go ahead of them all. The game shows a waiting player their tier and their place.

A group gives its players either a reserved slot or one of those tiers: **Its players get**, when the
group is made, or **Gives…** on its bar later. Everything else about the group works the same, so
"VIP" can be tier 1 on every server, "Supporters" tier 2 with a month's expiry, and "Seeders" tier 4
filled by the Seeding reward. The strip of groups marks those that give a tier. A player in two such
groups has the better tier; one with a reserved slot as well keeps both, and the slot decides while
it lasts. When a group that is on is changed from slots to a tier, or to another tier, its servers
take the one off and put the other on in the same sync. A rule that gives its reward in a group
(Seeding reward, Bounty) gives what the group gives. Its messages are yours, so changing a group from
slots to a tier, or back, names the servers with such a rule: check what it tells players there.

A server's Reserved slots tab lists who has which tier on it, the best first, with a search by name
or SteamID, where it comes from and until when. That is View, as who holds a slot is; which group it
is shows to those who may read a slot's note.

A player given a tier outside the panel (another tool, the file itself) is marked _local_ and left
alone, whatever a group of theirs gives, as a slot placed outside the panel is. On a group that is
on, the organisation's owners are offered those players under **Review and import**: the ones they
pick go into the group and have its tier from then on.

Tiers are part of the server's config file, which the panel writes whole and the game takes up to
64 KB of. That is room for some 700 players beside a long rotation, fewer beside a long reserved list,
and the last 8 KB of it are left for reserved slots. When more are wanted, the better tiers go in
first and the others are marked failed, with the reason, until there is room; nobody already in is
taken out for them. A server on an older build has no tiers: the group's players wait there, the page
says _This server takes no queue priority_, and they get theirs at the first sync after it updates.
After each change the panel reads the server's list back, so a tier it did not keep is marked failed
too.

### Automation (triggers)

The **Automation** tab on each server holds rules the poller evaluates on every sample. Admins
create them; every action they take is in the audit trail under the `trigger` category with the
rule that fired (a Death whisper's only when it fails, see its row; what a Chat command or a Staff
call answers is recorded nowhere, see [Chat commands](#chat-commands)), and can be mirrored to Discord. A rule acts with nobody at the controls, so
saving or dry-running one needs, besides _Automation_, the capability for what it does: _Chat_ for
the rules that message players (a Kill distance watch that warns among them), _Match control_ for
the map reset, the skip after a restart and the Weather cycle, _Kick_ for the rules that kick, the Kill rate watch, the Name change watch, the
AFK watch (with _Chat_ as well when it warns) and a Kill distance watch that flags or kicks, _Move_ for Team balance and the
Team switch cooldown (each with _Chat_ as well when it whispers), _Kill_ for AFK protection (with _Chat_ as well when it
broadcasts) and for a Kill distance watch that kills (with _Chat_ as well, for the whisper that
comes with it), for a Kill distance watch that bans _Bans_ (on this server) or _Org
ban list_ (on every server), for the Seeding reward _Reserved slots_ or _Org reserved slots_ (see
its row), for a Bounty _Chat_, with _Reserved slots_ or _Org reserved slots_ as well when it
gives a slot, and for the Rotation shuffle and the Live server name _Config & settings_, since they
write the config document. A Chat command and a Staff call need _Read chat_, since the panel reads
the chat for them, and _Chat_ for what they send back: an API key cannot hold _Read chat_, so no
key saves, changes or previews one. A Map vote needs _Read chat_, _Chat_ and _Config & settings_:
it reads the chat, says its maps and result, and puts the winner next in the config document. A custom role or API key with _Automation_ alone can read the rules and
delete them, all but a Live server name rule: deleting it writes the server name back, so it needs
_Config & settings_, as switching it off does.

**Add rule** opens a picker of every kind, grouped by when it acts (Messages, Chat commands, On
join, In play, Seeding and rewards, Server), with a search over the names and descriptions; picking one opens its
editor. A server holds one Seeding reward, Team balance, Team switch cooldown, AFK protection, Bounty, Rotation shuffle,
Live server name, Skip map after restart, Weather cycle, Staff call and Map vote rule at most, so once it has one, picking that kind
opens the rule it has.

The tab has two lists, **Rules** and **Chat commands**, and a switch between them at its top. The
Chat command and Staff call rules are on the second, one line each however many a server has: the
words players type, the first line of the answer, whom it goes to and the wait, and how often it
has answered, with a rule's own switch and menu; the Staff call first, then the commands in the
order of their words, and a search once there are more than eight lines. A rule's name shows
beside its word where the two differ, and a new command is named after its word as it is typed.
**Add command** there opens the Chat command editor, and a chat rule made from **Add rule** shows
there too. They are the same rules behind the same checks, listed apart: the Rules list, its
counts and Recent actions keep to the other rules (a chat rule queues no action, so it never had
a row under Recent actions). The address says which list is open
(`…/automation?view=commands`), so a link or a reload lands on the same one.

| Trigger                | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Welcome whisper        | Whispers a message to each joiner (optionally only on their first visit), which can tell them their all-time stats, on the server or across the organisation (see [Placeholders](#placeholders)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Death whisper          | When the [kill feed](#kill-feed) reports a player killed, whispers them one of up to 20 messages at random (never the one they had last) while they wait to respawn: a community's Discord, say, told at a moment that interrupts no fight. Each player hears from a rule at most once every N minutes (30 by default, 1 to 1440), and a restart of the panel keeps the count. Never a player on the rule's own list of SteamIDs (up to 100), nor, when ticked, one with a reserved slot (then nobody until the panel has read the server's reserved list), and nobody while fewer than M players are on (1 by default). Every death counts, whatever caused it. The message can say who killed them, with what and from how far (see [Placeholders](#placeholders)), and one that does goes only to deaths that have them while another message fits (a fall has no killer); `{killer}` carries a name the killer chose, so a link in it reaches the whisper too, which the Name filter can keep off the server. A whisper that cannot go within 30 seconds is dropped. Whispers that go are under Recent actions and nowhere else: the audit trail and Discord hear only of those that fail, since a row at nearly every death would bury a player's kicks and bans on their page. Several rules can run on one server, each with its own count. Its dry run replays the last 24 hours of the kill feed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Chat command           | Answers a word a player types in the in-game chat, `!` and the word (`!rules`), in any channel, with one to four lines of your own, each a message of its own: whispered to that player, or said to everyone as broadcasts. For a server whose build serves the chat (Season 3 on) and whose chat terms are accepted. A word is letters and digits, up to 20, in any case, and a rule can answer up to five other words the same way; a word has one answer on a server, so a rule is not switched on (or saved switched on) while another chat rule that is on answers one of its words. A player is answered by a rule at most once every N seconds (10 by default; said to everyone, the whole server once every N seconds, 60 by default and never under 10). All the chat rules together answer one player six times a minute and send one server eight messages a look and sixty a minute; an answer that does not fit is let go whole and can be asked for again. The reply takes the placeholders of any message to a player and its own: `{commands}`, `{teams}`, `{next_map}`, `{next_weather}`, `{next_mode}`, `{rotation}`, `{rank}`, `{top}` and, whispered, `{org_rank}` (see [Placeholders](#placeholders)). Nothing after the word is repeated back, so a command cannot make the server say a player's words; said to everyone, a player in anonymous mode goes by the name the other players see (`A player` where the game gives none), and their SteamID, ping, stats and rank are left out; a name is the player's to choose, so a reply said to everyone that carries `{name}` says it in the server's voice whenever they ask (leave it out there, or keep such names off with the Name filter). A new rule can start from Rules, Discord, Help, My stats, Next map, Score or Top players. A command is answered within a few seconds or not at all, and nothing of it is kept: see [Chat commands](#chat-commands). Its preview shows what it would send. Several rules can run on one server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Staff call             | Sends what a player types after one of its words to the organisation's Discord and whispers them that it is on its way: `!admin he is stuck under the map at B`. For a server whose build serves the chat and whose chat terms are accepted. Two lists of words, six in all: words that call staff (`admin` on a new rule) and words that report a player (`report`), where what follows is looked up among the players on: a SteamID or a whole name at its start names the player; the start of a name, or part of one of three characters or more, is a guess, and the card says so and what it was guessed from; never the caller, and nobody when more than one player fits. The card goes to every [Discord webhook](#discord-webhooks) with **Staff calls** ticked for the server: who sent it, with their SteamID and a link to their page in the panel, what they wrote as the other players saw it, or as they typed it where the game's chat filter left no command of the line (as plain text: no markdown, mention or link of theirs works), the player a report names, the server, map, players on and chat channel; a caller in anonymous mode is marked, with the name the others see. Three whispers, each optional, with the player's and the server's placeholders, `{command}` and `{seconds}`: once the call is on its way to Discord, when nothing follows the word, and when the player calls again within N seconds of their last call (60 by default, 10 to 3600). On its way is all the panel knows: the card is posted a moment later, and one Discord does not take is not sent again (the webhook's row under Organisation → Webhooks shows what Discord answered). With no webhook ticked for the server, or only one Discord has answered is gone (401 or 404; it counts again once it has a new address or a test card gets through), a call reaches nobody: the player is told nothing, and the rule's row and editor say so. The card is the one thing typed in chat that the panel passes on, at the player's own asking; the panel itself keeps none of it. One rule per server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Map vote               | Near the end of a match, has the players vote for the next map in chat. Once the side in the lead reaches N points (90 by default) with at least M players on (10 by default), the server is told up to K maps (3 by default, 2 to 5) with their numbers and configured weather, such as `!1 Ozeti (Day Early Fog) · !2 Sabatulo (Day Late Rain)`, and for S seconds (120 by default, 30 to 300) players type a number in any channel; a player's last vote counts. Halfway the votes so far can be said; when the time is up, or the match is won first, the map with the most votes (a tie is drawn) is put next in the rotation and said. The maps come from the server's own rotation as the vote opens: the entry it has next first, then the first entry of each other map as the rotation has it, never the map being played. Needs the chat terms accepted and the rotation on and Ordered. See [Map vote](#map-vote). One rule per server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Scheduled broadcast    | Rotates through a list of messages every N minutes while at least M players are on, and optionally only until a ceiling, so a fill-the-server message stops once it has.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Empty-server map reset | After the server has been empty for N minutes on a different map or mode, sets the chosen map as next and ends the match (or requests it directly when there is no rotation).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Skip map after restart | After a restart the game puts the server on a map of its own (standard Bakurani on Season 2, hosts report) and moves on to the rotation only once that match ends, so an infantry-only rotation still opens on a standard match. From 0.3.3 servers start on an entry of their rotation, which the rule leaves alone. At the first look after each restart the rule reads the server's rotation and, when the map and modes the server came up on are not an entry of it (the time of day counts where the entry names one; the control zone does not), ends that match, as Force end match on the Overview does: the game moves on to its rotation's next entry, and its place in the list moves with it. It leaves alone a server that came up on a map its rotation has, a rotation that is off (ending the match would only load the same map again), and a match the panel first sees more than ten minutes after the restart with a side already scoring (the worker was down at the time, say). It acts from the next restart after it is switched on, never on the run already going. A skip names the map it skipped and the one next, in the audit trail and on Discord; one it left alone stays under Recent actions as skipped, with the reason. Ending the match by hand as well, or from another tool, can end two matches in a row. Its preview shows when the next restart is due and what the server came up on this time. One rule per server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Kick on connect risk   | Kicks players who match rules: VAC ban or game ban (optionally only within the last N days), Steam account younger than N days (optionally private profiles too), banned on another server in the org, or on the watchlist; or whose advisory risk score is at or above a set number from 1 to 100 (medium starts at 20, high at 50; the players table badges 20 and up). Joiners and players reconnecting are judged at once, and everyone on is judged again every minute (a player whose kick did not land, every five). Nobody is judged until the server's reserved slots have been read. Reserved-slot players can be spared, and so can up to 100 players listed by SteamID64 (a regular with an old VAC ban, say), whatever the rule finds on them; its dry run counts the listed players it would have kicked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Name filter            | Kicks joiners whose name breaks the rule, or with _Alert only_ just records them (audit trail and Discord). A character policy: any, Latin letters (keeps José and Müller, optionally with Cyrillic, Greek, Arabic, Hebrew, Thai, Devanagari, Chinese, Japanese or Korean beside them) or ASCII only; digits, spaces and keyboard punctuation always pass, emoji and symbols only when allowed, and a name can be required to hold N letters. Blocked words: a built-in English list of slurs and hate terms, your own words (up to 200) and exceptions for names that would match but are fine. Words are caught through case, leetspeak, look-alike letters, stretching and spelling out (`n.a.z.i`). The kick reason's `{why}` says what kind of fault it was, never the word. Reserved-slot players can be spared, and so can up to 100 players listed by SteamID64, whatever their name. A rule that spares reserved slots acts on nobody until the server's reserved slots have been read (on the worker's first look after a start), so a name changed while the worker was down is let by. To keep your clan tag to your staff, block the tag as a word (`abc` for `[ABC]`, which also finds `[4BC]` and `[A B C]`, and the letters inside other names, which the exceptions are for), list the staff, and spare reserved slots only if nobody else holds one. Checked at the join and again whenever the name changes, clan tag included: the game can show the tag a moment after the player is in. A kick rule also checks a player who reconnects. Its dry run checks everyone who has played on the server, under each name they used, and counts the names it spares.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Name change watch      | Flags a player who changes their name mid-game, or with _Kick_ kicks them (a reserved slot can be flagged instead). The game's player list keeps the name a player joined with (a clan tag changed mid-game aside), while the [kill feed](#kill-feed) names both players of every kill as the others see them: each time a player kills or dies, the rule holds the name the feed shows against the one the list has for them. Counts every change, or only a change to the name of another player on the server. Names are compared as they read: case, spacing, punctuation, symbols, invisible characters, look-alike letters, I/l/1 and 0/O are no disguise, nor is a clan tag in brackets dropped or added to a copied name (names of five letters or more); a player's own name with a clan tag put on, taken off or swapped is not a change. Acts at N changes within M minutes (up to two hours): an alert flags a player once a window, a kick acts at every count, and a kicked player who comes back under the taken name goes again. In the kick reason `{name}` is the name the feed showed and `{previous}` the one they are listed under. Flags go to the audit trail and Discord with the name they are listed under and their SteamID (the post opens the player's page). Changing or switching it off drops what it had queued. Needs the kill feed; the worker's memory of names starts over when it restarts. The dry run holds the day's kills against the names of the sessions open at each.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| High ping kick         | Kicks a player whose reported ping remains above a configurable limit for a configurable number of seconds. Normal or unavailable ping, leaving, or interrupted player-list polling resets the timer. Reserved-slot players can be spared (a new rule spares them): such a rule kicks nobody until the server's reserved slots have been read, and then whoever stayed over the limit meanwhile. Historical ping is not stored, so this rule cannot be replayed in a dry run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| AFK watch              | Warns, then kicks, a player who goes N minutes of a live match without a kill, a death or cash earned (15 by default, 5 to 120): someone sitting in spawn with a macro that keeps the game's own idle kick, which goes by input, off them. Cash is earned with every kill, capture, delivery and spot, so a player at work rarely goes long without it; cash spent does not count, since a macro can buy things. The panel sees nothing else of what a player does. Only a live match counts: a side has scored, and at least the rule's count are on (20 by default, AFK protection's line, so seeding never counts). A player's time starts again with any kill, death or cash earned, when the match ends or is not live, when they leave (a reconnect starts from nothing), and when the panel loses sight of the server; a worker restart starts every clock again, so no one is kicked on time the panel did not watch. The rule acts only while it sees cash earned on the server: if nobody on it has earned any within its minutes (a host may not report cash), it holds whatever falls due and says so on its row. An optional whisper warns them first, at N minutes (`{idle}` is how long they have been idle, `{limit}` when the rule acts), once a stretch; with _Alert only_ the rule records them (audit trail and Discord) instead of kicking. A warning or kick goes only if the player has not played since it was decided, and switching the rule off drops what it has not sent. Spares reserved-slot holders by default (such a rule acts on nobody until the server's reserved slots have been read) and the SteamIDs on its own list (up to 100), staff idle on purpose, say. Kills, deaths and cash are not kept look by look, so it cannot be replayed in a dry run: set it to _Alert only_ first to see whom it would kick.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Team kill limit        | Whispers a player from N team kills in one match, and kicks them at M; leaving and rejoining does not start the count over. Team kills by what the rule leaves out are not counted and still show as team kills everywhere else: barbed wire unless unticked (a player who runs into a teammate's wire is reported as killed by whoever built it), any other buildable or placed charge ticked, and vehicle crashes when ticked (when a vehicle blows up, a helicopter flown into the ground say, the game reports everyone aboard as killed by its driver or pilot; a teammate who blows a vehicle up with a charge, rocket or gun is still counted). Needs the [kill feed](#kill-feed); acted on as each kill arrives, not per poll. Players can also be let take a team kill back by saying sorry in the in-game chat (ticked on the rule; `!sorry` and `!sry` to start with, up to four words): a sorry takes back the player's latest team kill the rule counts, if it came in within N seconds (60), at most M a match (2), so for the rest of the match it brings them no nearer the whisper or the kick. Each team kill the rule counts and does not kick for tells the player they can (a text of the rule's own: alone below the whisper's count, added to the whisper from there, two messages where both do not fit in one; left off a whisper that already names the word). A team kill that reaches the kick kicks at once, and no sorry takes it back; one typed before the team kill reaches the panel (the feed sends every couple of seconds) finds nothing to take back. Taken back, it is still a team kill everywhere else, and in every count the panel says or keeps: `{count}`, Recent actions and the rule's line count all of them, so nothing kept tells who said sorry. The player is whispered whether it was taken back, in two texts of the rule's own, the only place `{left}` (the sorries they have left this match) is filled; `{sorries}` (how many a match) and `{seconds}` go anywhere ("Type !sorry within {seconds} s if it was an accident"). Nothing typed is kept: the worker remembers how many each player took back this match, and a worker restart mid-match (a deploy) forgets that, so every team kill of the match counts again; the dry run counts as if nobody said sorry. A sorry is read as the [chat commands](#chat-commands) are, so it needs Season 3 chat with its terms accepted; saving the rule with it needs _Read chat_ (and _Chat_ for the whispers back), which no API key holds, and its words are the server's: no Chat command can answer them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Kill rate watch        | Flags a player, never kicks, when their kills with hand-held weapons in the last N minutes reach a count, or their share of headshots over those kills reaches a percentage once they have at least M; vehicles, their guns and buildables are not counted. The flag goes to the audit trail and the Discord mirror (the post opens the player's page in the panel), and the same player is flagged again only after a cooldown. Needs the [kill feed](#kill-feed), which has no position or aim, so a flag is a reason to look, not proof. The windows are kept in the worker's memory and start over when it restarts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Kill distance watch    | Acts on a player whose kills with the chosen weapons come from at least N metres away, M of them in one match: a defibrillator or a fist reaches a few metres, so the same kill from across the map is a player the game did not stop. The weapons are offered in three lists, as the kill feed names them: hand-held (a new rule starts with the defibrillator; charges that are placed and set off from anywhere are not offered), the vehicles' guns (a Humvee's M249 or minigun turret, the L81 mortar's shells), and the vehicles themselves (a roadkill, or a vehicle blown up with its crew inside: the L81 mortar in this list is not its shells). From 0 m every kill with them counts, one the feed sends without a distance too, so a server can act on each kill with a weapon or a vehicle it does not allow: an infantry-only server can act on whoever kills from a Humvee's turret. It flags them (audit trail and the Discord mirror, whose post opens the player's page), warns them (the rule's text whispered to them, mirrored the same way; a blank text says the weapon is not allowed on this server), kills them and whispers them the rule's text (so a server can answer each Humvee kill with the killer's death: the feed only reports kills, so a player who drives one without killing anybody is not seen), kicks them, or bans them for N days or for good on this server's own ban list or the organisation's, like a ban by hand: every server the ban reaches takes its lists again at once and removes them at its next look, and the ban is lifted from the list. A shorter ban already on that list is made to last as long. A killed, kicked or banned player is left alone for a minute while that lands, so a roadkill of three is one kill; one who does it again after that, that match, is acted on at their next such kill. A flag or a warning comes again in the same match only after the rule's cooldown, and at their first such kill in the next. A warning, a kill and a kick need the player still on when they are sent, and a kill goes within half a minute or not at all (one sent later would land on them doing something else, or on the next map). A kill the game refuses (no living character, presumably) still sends the whisper; with that refused too, the action fails. Two rules that kill on the same weapon each kill. To warn first and kick after, make two rules on the same weapons, the kick's count higher. Needs the [kill feed](#kill-feed), whose distance is between killer and victim; acted on as each kill arrives, and counted per match as the Team kill limit counts. A kill that comes within a minute of the killer's own death is not counted: the player is dead, so it is a round already on its way, and the game credits a vehicle's shell that lands after the vehicle was destroyed to the gunner's own weapon, from wherever the gunner is by then (an M4 kill from 2,300 m). The audit trail notes each kill left out this way, with how long after the death it came; Discord is not told. Editing, switching off or deleting the rule starts the counts over and drops what it had queued. The counts are kept in the worker's memory and start over when it restarts. The rule believes the feed: whoever holds a server's feed token can make it act, so keep bans on every server for rules on servers whose host you trust. |
| Team balance           | Keeps the open sides within a set number of players of each other (3 by default), closes one faction, or both. Nobody who is playing is moved mid-match: balancing places a player when they arrive (on the side they picked while that keeps within the gap, else on the lighter one), puts back a player who switches onto a side more than the gap bigger than the one they left, and evens everyone up when a new match starts (a map change or the scores starting over). Whoever is on when the rule is switched on or changed, after the worker restarts, when the server comes back from being out of reach, or after two minutes (three looks, at a slower player list cadence) without a look at the player list, counts as placed until the next match, so it never reshuffles the match it walks in on; starting over also forgets who was told and the asks. The side a player was placed on is kept for ten minutes away, so leaving and rejoining on the bigger side is put back too. Optional: keep clan tags together (a short tag in brackets at the front of the name; a preference that yields to the gap; when a new match is evened up, players whose clan is mostly on the other side move first, then those with the fewest clanmates beside them), and SteamIDs it never moves (staff who switch sides themselves). A move made from the Players tab or the API, or by a Team switch cooldown rule, is kept, not put back; one made anywhere else (the game's own console, another balancer) is put back like a switch, so run no other balancer beside it. Right after a match end, placing waits up to 30 seconds from the players' return (the list is empty while the next map loads) while a quarter or more of them have not picked a side, and whom it moves is not decided by list order. Everyone on the closed faction is moved to the smaller other side (or their clan's, within the gap). Every move is the game's own move, sent without the kill the Players tab's Move adds. Moves go out a few at a time as the player list refreshes, so a full server's sort takes about half a minute; moves in flight count toward their side, and one not seen landed within 30 seconds is decided again; a queued move goes out only while the rule still holds that decision, so a retry, a new match or a person moving the player drops it. A player who switches onto the bigger side is put back every time; a player asked to move three times in ten minutes for any other reason, or put back three times without it taking, is left where they are until the ten minutes pass. Watch only lists each move it would make under Actions, as skipped, and moves nobody. Optional names for the sides (e.g. Red and Green) and a whisper, `{team}`, sent once to each player it moves (again after two hours away). One rule per server; changing or switching it off drops its queued moves. Its moves reach Discord only when they fail. What it remembers is the worker's: a restart forgets the moves in flight, who was told, the asks and the sides. A rule saved before balancing existed only closes its faction until balancing is ticked. Nothing to dry-run: faction moves are not in the session history; use Watch only.                                                                                                                                                           |
| Team switch cooldown   | Keeps a player on a side for N minutes before they may switch (10 by default, 1 to 180): a switch sooner is moved back to the side they left, so players cannot hop to the winning side or back and forth to stack a match. It starts in each match from the start, once a side reaches a score (50 by default), or N minutes into the match (15 by default, counted from when the panel saw the match begin, as the Matches tab dates it, and never from before the game last started); until then players switch freely, and once it starts it holds until the match ends. A player's minutes count from when they took their side, or from when the cooldown started if that is later, so when it starts mid-match everyone waits the full cooldown from then. A first pick in a match is no switch, nor is the game's holding side between matches; leaving and rejoining on the other side is a switch (the side is kept for three hours away). A move made from the Players tab or the API, or by a Team balance rule, is the player's side from that moment, not a switch, so the two rules never move one player back and forth; the SteamIDs on its own list (up to 100) are never moved, staff who switch sides themselves, say. The move back is the game's own move, sent without the kill the Players tab's Move adds, a few at a time as the player list refreshes; an optional whisper goes with it (`{team}`, the side they are back on, and `{minutes}`, how long before they may switch). A player who keeps switching is moved back every time; a move back not seen landed within 30 seconds is asked again, and a player moved back three times in ten minutes without being seen back is left on the side they took, which is theirs from then. A queued move back goes only while the player is still on the side they switched to and the rule still holds that decision: going back themselves, a new match, someone else moving them, or changing or switching off the rule drops it. A new match starts everyone over. What it remembers is the worker's: after a restart, or when the rule is switched on or changed, whoever is on has their side from then. To let everyone switch freely, switch the rule off. One rule per server. Nothing to dry-run: faction switches are not in the session history.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Match broadcast        | Announces the result when a match ends and the map as the next one starts, either message optional, with at least N players on (the game shows nobody on while the next map loads, so the announcement waits up to three minutes for the players to be back). A match ends when the map changes or the faction scores fall back to zero (a faction reached the cap, or an admin ended the round; live builds send no score cap or match clock, so Warcon assumes the game's default of 100), so `{faction}` is whoever led at that moment, tied factions named together. Besides the server's placeholders, `{score}` and `{scores}` of the match that ended, `{previous}` (its map), and from the players' lines of it `{mvp}` (the most kills, tied players named together) and `{top}` (the top three with their kills). Sent one poll after the round ends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Restart notice         | Broadcasts a heads-up N minutes before the server's scheduled restart and a message once it is due, optionally repeated every N minutes while the round drags on (for three hours at most: a window open longer is [overdue](#game-restart)), with at least N players on. The restart itself lands when the round in progress ends. Follows the server's [game restart](#game-restart) schedule. Besides the server's placeholders, `{minutes}` (to the restart window).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Seeding reward         | Time a player spends on with at most N players counts as seed time, by default banked only once the server has filled (a count the rule sets, else the limit the server reports) with the player still on, so staying until the threshold and leaving, or a few minutes on an empty server, earns nothing (a switch on the rule counts every low minute instead); M minutes of it over the sessions that ended in the last D days earns a reserved slot for E days, with an optional whisper: on this server only (its own reserved-slot list, which needs the Reserved slots capability) on every server in the organisation (the org list, which needs Org reserved slots), or in one of the organisation's [reserved-slot groups](#reserved-slot-groups) (that group's list, which needs Org reserved slots too, and is offered to those who hold it), chosen on the rule. The seeded server applies it at once and, for an org-wide slot, the other servers at their next sync; it lapses on its own and can be earned again; players who already hold a slot here are skipped. A slot in a group counts where and while the group does: one that is switched off keeps the player on its list until it is switched on (the slot's days run from the grant either way), one given to other servers gives the slot there, and the editor says so; players the group already holds are skipped as well, and a rule whose group is no longer there gives no slots and says so on its row. Seed time is kept on each session, so the dossier (a total, per server and per session, and the player's progress toward the reward for _Automation_ holders), the leaderboard's Seed time column and the dry run show it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| AFK protection         | While the server seeds (someone on, fewer than the rule's count, 20 by default, and no side has scored), kills everyone on every N minutes (3 by default, 2 to 10), so the game's idle kick, which also runs while a server waits for its players, does not remove the seeders. The panel cannot tell who is idle, so players are killed too. Set the count no higher than the players the server's match starts at. A side scoring or the count being reached turns it off until the server has sat empty for 10 minutes or the game restarts, so a dip below the count mid-match, or the empty list of a map change, never starts it again; switched off and on, it starts from what the server shows then, so switching it on during a match nobody has scored in yet takes that match for seeding until the first score. Switching it off drops a round not yet sent. Its row says whether it is active or paused, and why. Optional broadcasts after each round and once when the match it kept the seeders for goes live (`{goal}` is the count it turns off at). A round is one action in the trail, kept off Discord unless it fails; it goes only within 30 seconds of being decided, while the last look still showed the server seeding, and players who left since are passed over. One rule per server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Bounty                 | Puts a bounty on a player who gets N kills in a row without dying in one match (15 by default) while at least M players are on (20 by default), and announces it to the server. A run is the match page's Best streak: a kill of another player adds to it, a team kill or a suicide does not, and any death ends it. One bounty is open at a time; once it ends, the next goes to whoever is on a run of N or more, at their next kill. The first enemy to kill the marked player claims it: the claim can be announced and the claimer whispered, and they get a reserved slot for D days on this server, on every server in the organisation or in one of its [reserved-slot groups](#reserved-slot-groups) (as a Seeding reward's), or nothing but the announcement. A team kill, a suicide or the environment never ends a bounty, nor a kill between players whose sides the panel has not seen, so nobody clears their own or has a friend do it. It lapses when the marked player leaves (gone past the minute's leave grace, so the empty list of a map change is no leave), when the match ends, or when the panel has lost sight of the server for a few looks (its daily restart is one such time), and runs start over when the panel sees the match end. A claimer who already holds a slot on that list keeps whichever lasts longer. The open bounty shows on the rule's row and outlives a worker restart, which forgets the runs (one from a match that ended meanwhile lapses at the next kill of its player); saving the rule or switching it off calls it off. A **Bounties** box on a [Discord webhook](#discord-webhooks) posts a card when one is set, claimed or lapses, with names and never a SteamID, for a players' channel. Needs the [kill feed](#kill-feed), acted on as each kill arrives; like every feed rule it believes the feed, and a friend on the other side can claim a bounty. The dry run replays the day's kills against the player counts of the server's samples. One rule per server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Rotation shuffle       | Puts the rotation in a new order once a day. An Ordered rotation of every map, time of day and control zone starts from the top after each restart, so the server plays the same entries every day; a Random one can put a map on several times in a row. The maps take turns in the order the rule sets, every match a different map (Ozeti, Bakurani, Zestafona, Ozeti…); among each map's own entries its control zones take turns and its times of day come in a new order. Whole rounds of the maps run for as long as the rest can still be kept apart, so a map with fewer entries drops out only near the end of the list, and a map with more than half the entries plays in runs as even as they can be. The rule writes the rotation in the config document (its entries, and the mode set to Ordered; against the revision read, once more after a conflict) once when it is saved, then once a run: in the last round before the server's [game restart](#game-restart) (timed from the uptime the header shows), so the server comes back up on the new order starting with the map that follows the one on, or straight after a restart it could not see coming (a set restart time, a crash, one from the host's panel). Where a live server goes next when its rotation is rewritten mid-match has not been seen, so the new order is turned, by less than a round, to put the map that follows the one on wherever the server may take its next entry from; the server's rotation is then read back, and turned once more if it does not have that map next. The result names the maps and the next one, and a refusal is told in the panel's own words. A rotation that is switched off, or has fewer than two entries, is left alone, and a shuffle the server refuses is not sent again before the next one is due. Its preview shows when the next shuffle is due. One rule per server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Weather cycle          | Changes the time of day and weather of the match being played every N minutes (30 by default, 5 to 1440) while at least M players are on (1 by default), with no map change or restart: the game's own lighting route, `PUT /v1/world/lighting`, which the `setWeather` action sends. It goes through the lightings it is given in its order, round and round, or picks one of them at random; either way never the one already on, so every change shows. The first change comes as soon as it is switched on. A new map comes up on its rotation entry's own lighting, and the rule changes that at its next turn. The editor lists the lightings the server reports (rain is there only where the server allows it), and the server's list is read again just before each change: a lighting it does not list is not sent, and stays under Recent actions as skipped, with the reason. While the server is on a map that takes only some of the lightings (Sabatulo takes Day Clear, Day Late Clear, Day Late Gray and Day Late Rain), the rule passes over the others, and makes no change there if it has none of them; a change decided just before the server moved to such a map is held back, and stays under Recent actions as skipped. Every change is under Recent actions and in the audit trail, with the lighting it left and the one it set, and a refusal is told in the panel's own words; Discord hears only of the ones that fail. Switching the rule off, or editing it, drops a change it has not sent. Its dry run replays the last 24 hours of samples. One rule per server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Live server name       | Appends a short live part to the server's name in the browser: `Demo Clan #1 \| Infantry Only` with `\| {scoreline}` appended reads `Demo Clan #1 \| Infantry Only \| 34-27-30`. `{scoreline}` is each faction's score in the order the game lists them, joined by dashes (0-0-0 as a new match starts); `{map}`, `{players}` and `{max}` are the map, the player count and the limit. Nothing a player types goes in, and the name is written on one line. Whenever the name the server shows differs, the worker changes that one line of the config document (ServerName, against the revision read; a conflict waits for the next try), which the game applies at once: at most once a minute, and the same name again at most every ten minutes. The writes are not actions: none shows under Recent actions, in the audit trail or on Discord. The rule's line shows the name it last wrote and when, or why it could not, in the panel's own words (a name pinned by `-RCON_FixedServerName` on the server's command line cannot be changed from the panel; that, a read-only document or a build without the route is tried again every ten minutes). Switched off or deleted, the rule puts the name back without the appended part, within a minute, as long as the config document still holds the name it last wrote: a name someone set since stands (a worker restarted in between has forgotten it: set the name on the Config tab). While it is on, the Config tab shows the name read-only, and an Apply that meets only the rule's change of the name goes through over it. The editor shows what the name reads as now. One rule per server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

**Dry run** replays the last 24 hours of the server's own history (joins, player counts, empty
stretches, cached Steam data) against a rule and lists what it would have done, so you can tune a
rule before enabling it. Joins are detected one poll apart, so a welcome arrives `POLL_SECONDS`
after someone connects, or after they pick a faction when the rule is set to wait for that (players
choose a side after joining, so a whisper on join can land while they are still in the menu); the
first poll after a restart or an outage never fires join rules, since everyone present looks like a
joiner then.

**Recent actions**, under the rules, lists what they did and how each went, newest first: the
server's last 40 actions, or, with one rule picked, that rule's own from the last 7 days, so a busy
rule (a Death whisper acts at nearly every death) cannot hide a quiet one's.

#### Placeholders

Every message and kick reason a rule sends can carry placeholders, filled as it goes out, in any
case; the editor's chips insert them at the caret and list any the message will not fill. Every
message has the server's; one to or about a player (the Welcome and Faction change whispers, the
Team kill and AFK watch whispers, the Death whisper, the Team balance, Team switch cooldown and Seeding reward whispers, a Bounty's messages, a Chat command's reply, and every kick or ban reason) has
the player's and their stats as well; a Staff call's whispers have the player's, without the stats. A placeholder with nothing to fill in a message (a player's in
a broadcast) is left empty; anything else in braces is sent as typed.

| Placeholders | What they say                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server       | `{server}`, `{map}` (as players know it: Zestafona, not NorthAmerica), `{players}` on, `{max}` players, `{scores}` (`Valkyra 45 · Lonestar 30`), `{cap}` (the score cap, 100 on today's builds), `{uptime}` (since the game started)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Player       | `{name}` (or `{player}`), `{faction}`, `{steamid}`, `{ping}` (ms)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Here         | `{kills}`, `{deaths}`, `{kd}` (or `{kdr}`), `{playtime}`, `{matches}`, `{wins}`, `{winrate}`, `{seeded}` (seed time): the player's line on this server's all-time leaderboard, from the matches that have ended and their sessions here; 0 for a player new to it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Org          | `{org_kills}`, `{org_deaths}`, `{org_kd}` (or `{org_kdr}`), `{org_playtime}`, `{org_matches}`, `{org_wins}`, `{org_winrate}`, `{org_seeded}`: the same over every server of the organisation, never another organisation's. Not in a Kill distance rule's text, which can be a ban reason that staff of other servers read, nor in a Bounty's or in a Chat command's reply said to everyone, which the whole server reads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| A rule's own | Faction change `{previous}` (the side they left); Death whisper `{killer}`, `{weapon}`, `{distance}` (metres), each empty where it does not apply (no killer on a fall or a suicide, no weapon on a fall, no distance on a vehicle explosion), so a message using one goes to such a death only when no other message fits; Restart notice `{minutes}` (to the restart window); Match broadcast, see its row; Name filter `{why}`; Name change `{previous}` (the name they are listed under; `{name}` is the one the feed showed); Team kill `{victim}`, `{count}` (this match, every one), `{command}` (what to type to say sorry, `!sorry`), `{sorries}` (how many a player may take back with a sorry a match), `{seconds}` (how soon after a team kill a sorry counts), `{left}` (sorries left this match: in the sorry whispers only); Team balance `{team}`; Team switch cooldown `{team}` (the side they are back on), `{minutes}` (before they may switch); Kill distance `{weapon}`, `{distance}` (… when the feed sent none), `{count}`; Seeding reward `{minutes}` (seeded), `{until}`, `{days}`; AFK protection `{goal}`; AFK watch `{idle}` (minutes without a kill, death or cash earned), `{limit}` (the minutes it acts at); Bounty `{target}` (the marked player; `{name}` is them when it is set and the claimer after), `{streak}` (their run), `{reward}` (`a reserved slot for 1 day`, blank for none), `{days}`, `{until}`; Chat command `{commands}` (the words this server answers: `!rules !discord !admin`), `{teams}` (the players on each side: `Lonestar 34 · Valkyra 33 · Manticore 31`), `{next_map}` and `{rotation}` (the map up next, and the rotation's maps in the order they first come up; read from the game at most once a minute, and again as soon as a Map vote or Rotation shuffle rewrites it, `…` when it does not say), `{next_weather}` and `{next_mode}` (the weather of the entry up next, `Unspecified` when it names none, and how it is played: its modifiers, `Infantry Only + Limited Gear`, or the game mode where it has none, `King of the Hill`, each in the organisation's [names in chat](#names-in-chat) where it has them), `{rank}` (the player's place on this server's all-time board by kills, `unranked` under its hour of playtime) and `{top}` (that board's first three, with their kills); Staff call `{command}` (the word the player typed, `!admin`) and `{seconds}` (left before their next call) |

A Chat command's reply whispered to the player also takes `{org_rank}`: their place on the
all-time board by kills of every server of the organisation, `unranked` under its hour of
playtime, never counting another organisation's servers. Their own totals are read each time and
the other players' as the board stood up to a minute before (`…` for that minute when it could not
be read). Like the org-wide stats it is not filled in a reply said to everyone, and goes as typed
there.

So `Welcome {player}: {kills} kills here, {org_kills} on all our servers` reaches a regular as
`Welcome [ABC] Night Owl: 1234 kills here, 2000 on all our servers`. The stats are read only for a
message that uses them, once per player each time it goes out; should the read fail, the message
goes with `…` in their place. What became of a rule's whisper or kick is told in the panel's own
words under Recent actions, in the audit trail and on Discord (`Whispered [ABC] Night Owl.`,
`Refused: the player is not on the server.`), never the game's, so what it tells a player reaches
that player alone. A dry run shows `…` for the stats and for whatever else it does not replay.

A message other players will read about someone in the game's [anonymous mode](#anonymous-mode)
names them as the game does: in a Bounty's broadcasts `{name}` and `{target}` are the hidden name,
`{steamid}` is empty and the player's stats read `…`; a Death whisper's `{killer}`, a Team kill
limit's `{victim}` and a Match broadcast's `{mvp}` and `{top}` are the hidden name too.

### In-game chat

Season 3 servers (build CL-533689 on) serve the in-game chat over RCON, and Warcon shows it on the
server's **Chat** tab: each line as it is typed, newest first, with its time, its channel (Team,
Global, Squad, Proximity, Vehicle), the side and the name the other players saw. A player in the
game's anonymous mode shows under their hidden name with an _anon_ mark; a line the game's chat
filter changed is marked _filtered_; a ping callout ("Attack here") is marked _ping_. Click a line
for the rest: the player's own name with a link to their page, their hidden name, their SteamID
where the game gives one, and what they typed beside what was shown. The lines can be filtered by
channel, and by name, text or SteamID.

**The game's chat terms come first.** A server shows its chat only once its chat terms have been
accepted for it, and until then it holds back its event feed as well: no kills reach the panel, so
the [kill feed](#kill-feed) and the rules that go by it stand still (the Config tab's Kill feed
card says so). The Chat tab shows the terms as the server sends them, and an owner of the
organisation accepts them there, for the version shown. That is the organisation's own agreement,
so it is for its owners, in person (and for the site owner, who can do anything on any server): no
role can be given it and no API key can do it. The audit trail records who accepted which version,
and each refused attempt by a person or key that can see the server. Whether a server keeps an
acceptance across a restart has not been seen yet.

**Who reads it.** _Read chat_ is a capability of its own. An organisation's owners hold it, as
they hold every capability (so does the site owner, on every server), and give it to a role on the
**Roles** tab; no built-in role starts with it, `admin` included, and an API key cannot hold it.
The Chat tab is there for those who hold it, on servers whose build serves the chat. Taken from a
role again, it closes that role's open Chat tabs at their next read. Where the site's sign-in
rules are _Require for privileged accounts_, an account that reads chat is one of those.

**Nothing is kept.** The lines are read from the game through the panel every four seconds while
a Chat tab is open and showing (a request to the game per tab each time, a few when many lines are
waiting; they take their turn behind commands and rules, and the tab waits longer between tries
while reads fail) and live in that browser tab alone. The panel writes them to no table, puts
nothing of them in the audit trail or on Discord, and they are gone when the tab closes. The game
itself keeps only the last lines of the map being played. Raw RCON does not serve the chat routes.
From 0.3.3 the game also posts each line to every endpoint of the server's [kill feed](#kill-feed);
the panel drops those lines as they arrive. A server whose file lists other services there sends them
its players' chat too.

#### Chat commands

The one other reader of a server's chat is the panel itself, for the rules that answer what
players type: a **Chat command** and a **Staff call** (see [Automation](#automation-triggers);
the Automation tab lists them under **Chat commands**), for a [Map vote](#map-vote), which
counts the votes typed in it, and for a Team kill limit that lets players say sorry (`!sorry`
takes their latest team kill back). A Staff call's card can ping roles in
the channel it goes to: see [Discord webhooks](#discord-webhooks).
While a server has such a rule switched on, players on it and its chat terms accepted, the worker
reads the chat after its look at the server, every two seconds (_Chat rules: chat_ under **Admin →
Settings**; one more request to the game server each time), and answers in that same look, so a
command is answered within a few seconds. A server without such a rule has its chat read by nobody
but the people on its Chat tab, and the chat of a suspended organisation's servers is not read for
its rules either.

**What is read, and what is kept.** A line that is not `!` and one of that server's words is
dropped where it is read: no log line, no counter, nothing passed on. A command is answered and
forgotten: nothing under Recent actions, in the audit trail or on Discord says who typed what, and
the rule's row counts how often it answered and when, no more. What a player sends with a Staff
call goes to the organisation's own Discord, because they asked for staff, and nowhere else.
Between two reads the worker holds the number of the last line it read and when each rule last
answered whom, never a line (a Staff call's card waits in memory for the moment until Discord
takes it). One trace is the game's to keep, not the panel's: the game server's own RCON log (the
**Server log** tab, for whoever holds _Audit trail_, API keys included) lists the panel's
requests, a whisper to a SteamID among them. It shows that the panel whispered a player and when,
as it does for any rule's whisper, and never what the player typed.

**Answered at once or never.** The worker acts only on lines typed after it knew where the chat
stood. After it starts or takes over, after the first of a server's chat rules is switched on,
after the game restarts or starts numbering its lines again, after a read that came too long after
the one before it (15 seconds, or longer where the site reads less often than every few seconds:
a server out of reach, say) or that brought a full page of lines, it first finds the place again:
it asks the game for its newest line, reads from there, and goes on once such a read brings
nothing. What was typed before that is not answered. So a deploy or an outage never brings a burst
of late answers, and nothing is answered twice. A game that does not say what its newest line is,
or says a number that cannot be so, has its chat counted as unreadable rather than guessed at. A
read that fails does not fail the look at the server; it is tried again, less often each time up
to once a minute, and after three failures in a row the Chat commands list says the chat cannot
be read. While the server's chat terms are not accepted the rules wait, the list says so, and the
worker asks again once a minute. An answer the game refuses is said on the rule's line, in the
panel's own words.

**Who sets them up.** Saving, changing, switching on or previewing one of these rules needs _Read
chat_ as well as _Automation_ and _Chat_ (a Staff call that whispers nothing back needs no
_Chat_): an organisation's owners, and the roles they have given it. An API key cannot hold _Read
chat_, so no key does any of that (a key with _Automation_ still lists the rules and may delete
one, which stops the reading). The game's chat terms are the organisation's own agreement, shown
on the Chat tab: it is for the owners who accepted them to decide whether rules that answer
players sit within the terms their server sends.

#### Map vote

A **Map vote** rule (see [Automation](#automation-triggers)) has the players choose the next map in
chat near the end of each match.

**How a vote goes.** At each look the worker checks the match: as the score of the side in the
lead passes the rule's, from one look to the next, short of the 100 a match is won at, with enough
players on and the chat being read, it opens a vote. A worker that starts, or a rule switched on,
with the score already past waits for the next match, so a deploy never brings a second vote in
one match. The opening goes through the outbox like any rule's action and reads the server's
rotation. Put either `{options}` or `{weather}` in the opening to show the numbered maps and
their weather, as in `Vote now! {weather}`. While the vote is open, players vote by typing `!`
and an option's number in any channel. Each player's last vote counts, with no whisper back.
Halfway through, the rule broadcasts the vote counts (`{tally}`) unless its text for that message
is blank. When the time is up, or the match is won
first, the vote closes: with at least the votes the rule needs, the map with the most (a tie is
drawn among the tied) is put next and the result is said (`{winner}`, `{votes}`, `{total}`); with
fewer, the rotation goes on as it was and the rule's text for that is said, unless blank. A vote a
new match overtakes, or one whose rule is given new settings, is dropped with nothing changed (a
rename changes nothing). One vote a match. An opening text too long for the maps after it gives
way, never the list of maps. Every text takes the server's placeholders as well.

**What it offers.** The maps come from the rotation as the vote opens: going round the list from
the entry the server has next, the first entry of each map, leaving out the map being played and
any entry the server refuses, up to the rule's count. The entry the server had next comes first
(unless it is on the map being played), so the players can keep it. A vote picks the whole entry,
including its game mode, modifiers, control zone and lighting. Both `{options}` and `{tally}` show
each map's configured weather when its entry specifies one. When the options have different
modifiers, players see those too, as in `!1 Ozeti (Infantry Only, Day Early Fog) · !2 Sabatulo (Day Late Rain)`.
`{weather}` also shows that numbered menu in the halfway and too-few-votes messages. In the
winning result, `{weather}` gives the winning entry's weather, or `Unspecified` if none is set.
The weather and modifiers are said in the organisation's own words where its owners have named
them ([Names in chat](#names-in-chat)), read as the vote opens; its halfway and result messages
keep those.

**How the winner is put next.** Live builds change the rotation only through the config document,
so the rule writes it there: the winning entry swaps places with the entry the server had next,
each found in the document by what it is, and every entry stays in the list. Nothing is written
when the document lacks either, and nothing for a match that has ended: the server already on
another entry, even of the same map. Where a live server goes next when its rotation is rewritten
mid-match has not been seen: a swap puts the winner next whether the server keeps its place in the
list or follows the entry being played, and the rotation is read back; should the server say
another place comes next, the winner is swapped into that place, once. The result is said only
once the server shows the winner next, and the rule's line says what the server shows. A rotation
that is off or Random has no vote, and the rule's line says why: the rule does not switch a
rotation to Ordered.

**What is kept.** Nothing a player typed. While a vote is open the worker holds in memory each
voter's SteamID and the number they chose, so that a player counts once, and forgets them when the
vote closes, or when the rule is switched off or deleted; a panel update during a vote forgets the
vote with them, and nothing is put next for it. Under Recent actions and in the audit trail are
the opening (the maps offered), the votes so far and the result, as counts for each map, never who
voted; Discord hears only of what fails.

**When the chat is read.** For this rule, only around its vote: from five points short of the
rule's score until the score is reached, so that the vote opens knowing the chat can be read, and
then until the vote closes; a few minutes a match, a read every two seconds as for the chat
commands (above), each read dropping every line that is not a vote. A server with a Chat command
or a Staff call on has its chat read all the time for those, and the vote takes its votes from the
same reads. The rule does not open a vote while the chat cannot be read (the chat terms not
accepted, the reads failing, the organisation suspended).

**Who sets it up.** _Read chat_, _Chat_ and _Config & settings_ as well as _Automation_: no API key
can save one. Its numbers are words a Chat command cannot take while it is on (`!1` to `!3` with
three maps). Its dry run replays the last 24 hours of samples for when a vote would have opened,
and shows its texts with example maps and weather.

### Kill feed

WARDOGS can push every kill to an HTTP endpoint: with `[WDServerFeed] Url` and `Token` set in
`ServerSettings.ini`, the game process POSTs each kill (killer, victim, weapon or vehicle,
distance, headshot and other context) a second or two after it happens. Warcon is that endpoint.
On the server's **Config** tab an org owner clicks **Configure**: Warcon mints a token,
writes both keys into the config document and applies; the game reads them at its next restart
(its scheduled one, see [game restart](#game-restart), or a manual restart). `Url` is the
panel's origin alone: the game appends `/api/ingest/events` to it by itself. The card shows when
the last batch arrived, so a config that did not take is visible.

Since Season 2 (build CL-516586) the game ignores `[WDServerFeed]` and drops it on any apply. It
reads its feed from the RCON block instead, as a switch and a list of endpoints, keys RCON cannot
write: they must be in the file on the host. On those servers **Configure** mints the token and
shows the lines to paste under `[/Script/WDRCON.WDRCONSettings]` in `ServerSettings.ini`, then
restart the server:

```ini
bEventFeedEnabled=True
+EventFeedEndpoints=(Url="https://your-panel.example/api/ingest/events",Token="wkf_…")
EventFeedServerName="Your server"
```

Unlike `[WDServerFeed]`, the game posts to this `Url` exactly as written, so it carries the path.
Lines copied from the card before 15 October 2026 named the origin alone and never arrive: copy
the line again and restart the server. The list can hold other endpoints beside Warcon's. After **Replace token**, paste the new line in
place of the old one. `EventFeedServerName` is the name the game sends with each batch; Warcon
goes by the token, so keep one such line if the file already has it.

A token is not a working feed, so the panel checks what actually arrives. A Season 2 server posts
its match state within a minute or two of starting, with nobody on, and reads its feed lines only
at that start. So when a server with a token has sent nothing in the five minutes after its game
last started, the feed is **silent**: the Config card says so in amber, with what to check on the
host (the section, the Url's path, a restart since the lines went in, the new line after
**Replace token**); the Automation tab names the kill feed rules that are on (Team kill limit,
Kill rate, Kill distance, Name change watch, Bounty, Death whisper) in a notice above the list and on each of
their rows, since none of them can act; and the Overview's kill feed panel marks where the game
started, with older kills dated. For the org's owners, a token made or replaced after the game
started shows as **waiting** instead: the game cannot have it until it restarts. While a server is
down, or before the panel has read when it started, nothing is judged. A feed that stops in the
middle of a run is still shown on the Overview as no events for so many minutes with players on.

Season 2 also reports on its own feed, and those who may apply the config see that report on the
card under **What the game reports**, read when the card opens and on **Read again**: whether the
feed was switched on when the server started and, for each endpoint it posts to, the scheme and
host (never the full Url or the token), whether it is healthy, the last answer it had, how many
batches went or were dropped and when the last one went through. It names every service the
server posts to, which is why it stays with the config. The host is all the game gives, so the
card reads the fault from what this panel answered: 405 is a page of the panel (a Url that names
the site alone), 404 a wrong path under `/api/ingest/`, 403 a wrong path elsewhere under `/api`,
401 a token the panel does not know (a line from before **Replace token**). A silent feed's
warning then names that fault instead of the general checks, as it does when the feed is off in
the file, lists no endpoint, lists only other services, gets no answer at all, or is taken in under
another server's token (the panel accepts the posts while nothing comes in for this server).

From Season 3 the report also says when the game itself is holding the feed back: a server sends
no events at all, kills included, until its chat terms have been accepted, which an owner of the
organisation does on the server's Chat tab (see [In-game chat](#in-game-chat)). A silent feed's
warning then says so rather
than faulting the lines in the file (a feed switched off in the file is still told first), and
**What the game reports** shows the feed as held back whatever the panel's own verdict is.

Season 2 also posts the match's state as it changes, the match's result when it ends, and players
joining and leaving. The state shows on the server's Overview as **Match** (loading the map,
waiting for players, playing, match over), which the status alone cannot tell; a state from before
the game last restarted is not shown. The result is the game's own: its winner and final scores go
on the match in place of what Warcon saw at its last look before the end (a point or two behind,
or the other side in a close finish), and so into the match history, the players' wins and the
Match broadcast rule. Warcon still decides from its own looks where one match ends and the next
begins; a result that arrives up to two minutes after that look corrects the match it closed, and
one naming other factions than the scoreboard's is not used. Every state and result is also kept
as it came (the `match_events` table: when it arrived, the game's match clock and match id, the
winner as the game named it and the scores), the game's own record of its matches; a state the
same as the last one kept is counted (`repeat` in `warcon_feed_kills_total`) rather than kept again.
Joins and leaves are counted (`other`, see [Metrics](#metrics-prometheus)) and not used: Warcon
reads who is on from the server, as on every build.

What the feed adds: a live kill feed on the server's Overview tab, a **Kills** tab with the whole
history (filter by killer, victim, either side, weapon or vehicle, kind of kill and minimum
distance, with a count, older pages and new kills arriving live; the filter lives in the URL, so a
view can be shared), a **Combat** section on Analytics (kills per bucket, weapons, longest kills,
top killers with headshot share and team kills), a Combat card on every player dossier (weapons,
most-killed, nemeses, recent kills and deaths), the names players showed in it that were not their
own (on their dossiers and in the Players searches), the team-kill trigger and the Bounty rule. Team kills are
inferred: Warcon uses the factions it observed for both players
at that moment. Kills are history and are
never pruned (a TimescaleDB hypertable with compression where the extension is installed). The
demo server feeds itself once its feed is turned on.

The 0.3.3 build of the game (CL-548173) sends some fields under scrambled names: a kill's and a
match result's, and in the answers of the server itself players' ping, the factions' colours, the
rotation entries it will not play and when the game banned someone. Warcon knows them for that
build. Should an update scramble them otherwise they are taken as missing rather than guessed at: a
kill, or a result without its scores, is skipped, and the High ping kick sees no ping. The log then
says so (`renamed fields`), with the fields' names and no player's: once an hour for a server, for
ten servers at most.

The feed identifies its server by the token alone (the body's `serverId` changes with every
reboot), so each server has its own. The token is stored encrypted, like the RCON password, and
shown to org owners only. `POST /api/ingest/events` is the one `/api` route that takes neither a
session nor an API key, and it is exempt from the CSRF header for the same reason a bearer is.
Configs written by earlier versions hold `Url=<origin>/api/feed/events`, which the game turns into
a path Warcon does not serve. Click **Configure** again (the game reads the new `Url` at its next
restart), or have the proxy in front of the panel rewrite `/api/feed/events/api/ingest/events` to
`/api/ingest/events` until then. It has to be a rewrite, not a redirect: the game follows a 301 or
302 as a GET, which the feed refuses.

### Discord webhooks

A webhook is one Discord channel, and each one carries what is ticked for it. On the
organisation's overview an owner adds channel webhooks (in Discord: channel settings →
Integrations → Webhooks → copy URL) and chooses what to mirror: bans (including org list changes), game commands and chat (what staff whisper and broadcast included), trigger
actions, player notes and watchlist changes, management changes, sign-ins, team kills from the
[kill feed](#kill-feed), watched players joining (with why they are watched, a poll after they
connect; the post opens their page in the panel), bounties set, claimed and lapsed (a card for a
players' channel: who, the run, the reward and the server, never a SteamID; see the Bounty rule
under [Automation](#automation-triggers)), staff calls (what a player sends staff with `!admin` or
`!report` through a Staff call rule: who, what they wrote, whom a report names and where, for a
staff channel); for every server or a subset. A separate team-kill channel is a second
webhook with only that box ticked; the server's **Settings** tab connects one in a click. Events are batched: a burst goes as one message, or a few when it holds more than Discord takes in one. The URL
(which lets anyone post to the channel) is stored encrypted with `ENCRYPTION_KEY` and never shown
again. **Test** posts a message right away; delivery failures show on the org page.

A whisper sent by hand, to one player or a group, says on its card what it said, as the audit trail
keeps it: whoever reads a channel with _Game commands and chat_ ticked reads what staff whisper, as
they read broadcasts. A whisper refused for want of _Chat_ posts without its words, and a rule's
whisper never shows its text.

Trigger actions can be narrowed to some kinds of rule: untick _Every kind of rule_ under them and
tick the kinds, grouped as on the Automation tab, so a channel for kicks and bans leaves out the
welcome whispers and scheduled broadcasts. A rule added later posts to every webhook that carries
its kind. Team balance, AFK protection, Weather cycle, Death whisper and Map vote post only what fails; the audit trail keeps every action
whatever goes to Discord, but for a Death whisper that went. The Live server name rule, the Chat command and the Staff call take no actions, so they are not offered: a Staff call's cards go to the webhooks with _Staff calls_ ticked.

**Roles pinged for staff calls.** A webhook with _Staff calls_ ticked can ping Discord roles when
a call arrives: under the box, an owner pastes a role's ID, or up to five with spaces between (in
Discord: Server settings → Roles → ⋯ on the role → Copy Role ID, with Developer Mode on under
Advanced; the mention as Discord writes it, `<@&…>`, is taken too). The message that carries the
call then opens with those roles' mentions and the words "A player is calling staff." (a phone's
notification shows a message's text and not its cards). A webhook pings at most once in five
minutes, all of its roles at once: the first call brings staff, and calls that follow sooner
arrive without a ping, so a busy server is not a stream of them. The count is the worker's own
and starts at a ping Discord confirmed, so a restart of the worker, or a message Discord took and
did not answer for, can let one more through; two webhooks into one channel each keep their own
count. The roles are the only thing any message of the panel's can ping: Discord is told to act
on those roles and on no other mention, so nothing a player types or calls themselves
(`@everyone`, a role, a person) notifies anyone, and no other card pings at all. A call is never
lost to its ping: a message Discord refuses with the ping in it is sent again without, and the
webhook's row on the organisation page says the ping was refused. The roles belong to the
webhook, so only the organisation's owners choose who is pinged; whoever sets up the Staff call
rule on a server does not. A change of roles reaches the worker within half a minute. **Test**
names the roles inside its card, where Discord shows each by name (or as unknown, when the ID is
not one of that server's) and notifies nobody. Whether a ping reaches a person is Discord's to
decide: each member's notification settings there apply.

Posts carry the name and picture the webhook has in Discord (the channel's settings →
Integrations → Webhooks). A status card keeps the name it was posted under: after renaming the
webhook, delete the card and Warcon posts it again under the new name.

A webhook can also keep a **live status card** for each server it covers (tick _Keep status
cards in the channel_ on the org page, or open the server's **Settings** tab, paste a webhook and
tick the card, team kills, or both; pin what it posts). Three card styles: **banner** (the default) with the wide map art and a
column of players per faction, **compact** with a map thumbnail, faction counts and the top
three, and **scoreboard** with one ranked table across the factions. The worker edits each card
in place; the banner shows: players online out of the slots
with a bar, map, lighting, mode and zone, a ten-square score bar per faction in the faction's
colour racing to the cap (the card's own colour bar follows the leader), match time, three columns of who is on each side with kills and deaths,
the wide map art, and a relative "updated" stamp Discord keeps current on its own. An unreachable
server shows red with the error and when it was last seen. Edits go out when something changed,
at least 30 seconds apart (longer when many servers share one webhook), plus a refresh every five
minutes, inside Discord's webhook limit. A card someone deleted from the channel is posted again;
pausing the webhook, switching the option off or changing the URL removes the cards, and a server
the webhook stops covering loses its card. Map art and the icon need `ORIGIN` to be https for the
pictures to show.

Each webhook sets how often its cards are edited (**refresh**, 30 seconds to 5 minutes, one
minute by default; the spacing that keeps a shared webhook under Discord's limit still applies
on top) and which **links** its cards carry: the server's public status page, its public
leaderboard, and the panel. The card's title opens the first link and the rest sit on a line
under the body. A public link goes out only while that page is on for the server (see
[Public pages](#public-pages)), so a card never sends people to the sign-in wall; the panel link
is off by default, for staff channels. The server's **Settings** tab has these controls next to
the card style, with the public page switches under them.

### JSON webhooks

For your own systems (a memberships database, a donor bot), an org owner adds a **JSON webhook**
on the organisation's overview (ten at most): an HTTPS address Warcon POSTs signed JSON to for each
event ticked on it, for every server or a subset. The one event so far is a
[Seeding reward](#automation-triggers) grant, sent once the slot is on the list:

```json
{
	"event": "seed_reward.granted",
	"id": "seed_reward.granted:0b6f3c2e-5d8a-4c17-9e42-7a1d6b3f8c90",
	"at": "2026-09-25T21:14:03.120Z",
	"org": { "id": "…", "name": "Example Clan" },
	"server": { "id": "…", "name": "Example Clan #1" },
	"player": { "steamId": "76561198100000101", "name": "Ghostpepper" },
	"slot": { "scope": "server", "expiresAt": "2026-10-02T21:14:03.120Z", "days": 7 },
	"rule": { "id": "…", "name": "Seeding reward" },
	"seedMinutes": 64
}
```

Every event starts with `event`, `id` and `at`; `id` is unique per event (its name and what it is
about) and stays the same on every attempt. `slot.scope` is `server` for a slot on that server's own
list and `org` for one on every server of the organisation; for a rule that gives its slots in a
[reserved-slot group](#reserved-slot-groups) it is `group`, and `slot.group` holds that group's
`id` and `name`; where the group gives [queue priority](#queue-priority) and not a slot, `slot.tier` is
its tier, 1 to 5. **Send test** posts a `ping` event with
`event`, `id`, `at` and `org`.

Every request carries `X-Warcon-Event`, `X-Warcon-Delivery` (the event's `id`) and
`X-Warcon-Signature: t=<unix seconds>,v1=<hex>`, where `v1` is the HMAC-SHA256 of `<t>.<body>`,
the body exactly as received, under the webhook's **signing secret**. The secret is shown once,
when the webhook is added (Edit can make a new one); check every request with it:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function fromWarcon(rawBody, header, secret, toleranceS = 300) {
	const { t, v1 } = Object.fromEntries(header.split(',').map((kv) => kv.split('=')));
	if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > toleranceS) return false;
	const want = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
	return want.length === v1.length && timingSafeEqual(Buffer.from(want), Buffer.from(v1));
}
```

A 2xx answer is a delivery. No answer within five seconds, a 429 or a 5xx is sent again after 1, 5
and 30 minutes, then 2, 6, 12 and 24 hours; any other answer is final, and redirects are not
followed. After the last wait (about two days in all) the POST is given up and its webhook paused:
what was waiting for it is skipped, and nothing more is queued for it until an owner enables it
again. A webhook is also paused when whoever added it stops being an owner (removed, made a member,
or their account disabled or deleted). POSTs go out on a queue of their own, oldest first and one at
a time per webhook, and while one waits for its retry the webhook's others wait behind it, so a
receiver that is slow or down never holds up another webhook or the servers' own automation.
Delivery is at least once: after a timeout, or a panel restart in the middle of a send, the same
`id` can arrive twice, so dedupe on it. The address must be https and public: a private-network
address is for the site owner only (as a game server is) and a link-local one for nobody, checked
when it is saved and again before every send. The address and the secret are stored encrypted with
`ENCRYPTION_KEY`; the panel shows the address's host, when the last delivery went through and the
last result as a status code or a short reason, never what the receiver answered.

### Leaderboards and careers

Every server page has a **Leaderboards** tab: a board over this server or every server of the
organisation you can see, ranked by kills, deaths, K/D, kills per hour of playtime, playtime,
seed time (time on with the server low, as a [Seeding reward](#automation-triggers) counts it),
matches played, wins, win rate, cash or cash per minute of playtime, over a [season](#seasons), 7,
30 or 90 days or all time,
paged, with sortable headers. A **playtime floor** (an hour by default) keeps a ten-minute visit off the top of the
K/D board. Every stat is summed from the player's line of each match: the worker records one
row per player per match with the game's own kill and death counters over that match, the
player's time on and side, the change in their cash, and, on servers with a [kill feed](#kill-feed),
the feed's headshots, team kills, suicides, vehicle kills, longest shot and best kill and death
streaks. A match counts once it has ended (the match in progress is on the live page), and the
result (win, loss, draw) is read from the match's winner and final scores against the side the
player played; a match with no winner and nobody scoring, or one abandoned by a restart, has no
result. Playtime and seed time come from player sessions; kills per hour and cash per minute leave
seed time out; cash is summed over sessions, each banked across its matches like kills, so money
spent in a match lowers it. Cash per minute divides that cash by the whole time of the sessions it
came from: a session that began before a range or season counts all of its cash there, so all of
its time too, though Playtime shows only the time inside. Names link to the dossier.
A page of a board is read at most once a minute for the same servers and settings, so a match
that just ended can take up to a minute to appear (a stats purge shows at once). All time is read
from each player's totals per server, which the database keeps as sessions close and matches end,
plus the sessions still open; 7, 30 and 90 days from the same totals kept per UTC day, plus the
part of the range's first day and the sessions still open, so a range still starts to the second
(now minus 7 days), not at a midnight.

#### Seasons

A board shows one season at a time, or a range: the **Showing** menu above it lists the official
WARDOGS seasons, the organisation's own, and the 7, 30 and 90-day and all-time ranges. A season
is a name and a start, and runs until the next season of its kind starts. The official ones ship
with Warcon, each from the moment it launched: Season 1 from the early-access release on
10 September 2026, Season 2 from 15 October 2026 at 16:00 UTC, Season 3 from 12 November 2026 at
08:00 UTC. A new one is added when Bulkhead announces it, and starts on its real date even when it
is added late. An org owner adds the organisation's own on its **Seasons** tab, each from midnight
UTC on a day still to come; a season that has started can be renamed but not moved or deleted, so
its standings stay put, and to end one early you start the next. Nothing is reset or deleted: a
season's board is a window over the history Warcon keeps anyway, so a past season's board is still
there and read-only by nature.

The Seasons tab also sets what the organisation's boards **open on**, in the panel and on the
public pages: the current official season (the default), the organisation's current season (the
official one while none of its own runs), the last 30 days, or all time. Anyone looking can pick
another season or range from the menu. A season still running reads like a range, up to now. A
finished one reads up to its end, shows no Last seen column, and has its **winners** above the
board: the top three on kills, K/D (at least ten matches in the season), playtime and wins. A
match counts in the season it ended in. Playtime counts the time inside the season: a session
still going when a season ends gives it the time up to the end, and its seed time and cash count
where it ends, as they do for the ranges. Cash per minute follows the cash: such a session's time
goes with it to the season it ended in.

The Seasons tab also picks the **public board columns**: an owner unticks the columns the
organisation's public boards leave out (each server's and the organisation's), and sees the header
row visitors will get. Rank, player and kills always show, since a board opens ranked by kills; a
link that sorts by a column left out ranks by kills instead. Every column shows until an owner
changes it, and a column added to the board later shows too. This tidies the page and hides
nothing: the panel's board and its export keep every column, and the board's JSON every number.

**Export CSV** on the tab downloads the board as it is set (scope, range, sort, playtime floor),
from the top and every page of it, up to 10,000 players: rank, SteamID, name, playtime and seed
time in minutes, kills, deaths, K/D, kills per hour, the feed's columns, matches, wins, losses,
draws, win rate, cash, cash per minute and when last seen. Names that start like a spreadsheet formula are written
as text. The file is UTF-8; Excel shows a 17-digit SteamID rounded unless that column is
imported as text.

Each dossier has a **Career** section: rank on the all-time kills board for this server and the
organisation, the current win or loss streak, matches with wins, losses and draws, K/D, kills per
minute, headshot rate and best streak, the organisation's last ten seasons (the player's matches,
results, kills, deaths and K/D in each, and for a finished season the places they won on this
server's board, also shown as badges at the top), a table per map and per faction (matches,
wins, K/D), and the last ten matches with map, faction, result, time on, kills, deaths and the
change in cash, each opening its match page. Everything is read at page load; the ranks from each
player's totals per server, the matches from the player's own rows.

Every server page has a **Matches** tab: the match history, newest first, with the map, when it
started, how long it ran, the winner with the final scores (the game's own where its feed reports
them, see [Kill feed](#kill-feed); "abandoned" for a match a restart closed without a result) and
how many played. A match that has ended opens to its page: the
final scores, the score of each faction over the match (from the analytics samples), awards
judged at read time (most kills, best K/D at ten kills or more, longest shot, best streak,
richest match; none for a match under twenty minutes), a sortable scoreboard of every player's
line and the match's kill feed. Both are public too under the leaderboards switch, at
`/s/<id>/matches`; there a player who played the match in the game's
[anonymous mode](#anonymous-mode) goes by their hidden name, which the panel's page shows under
their own.

An org owner can **purge a server's stats** at the foot of its Settings tab: every recorded kill,
match, match row and match event of the server is deleted, for good, after typing the server's
name back.
Player sessions stay, since they are presence rather than stats. Careers and boards for the
server start again from the next match, and the match in progress is recorded from the purge on.
The purge is audited with the counts.

### Game restart

A WARDOGS server restarts itself when the round in progress ends, once its restart time has come.
The header's restart countdown, the status cards' "Restarts after this round" and the Restart
notice and Rotation shuffle rules follow that time, which Warcon takes from the first of these:

1. **A time set here.** An org owner can tick _Set the restart time myself_ under **Game restart**
   on the server's Settings tab and give a daily time in UTC. It is used instead of the server's
   own setting, for a host that restarts the server from its own panel at a set time.
2. **The server's config.** `RestartTimeUtc=HH:MM` (UTC) in the
   `[/Script/WDGame.WDServerLifecycleSubsystem]` section of `ServerSettings.ini` restarts the game
   daily at that time. The game reads it when it starts, so a change applies from the next
   restart: Warcon reads it with its hourly look at the server's settings and reads the settings
   again just after each restart, keeps the time the running server started with apart from what
   the file says now, and the panel shows a change waiting for the next restart. Set it on the Config tab.
3. **24 hours up**, the game's default when neither is set.

Under **Game restart** everyone who can open the server sees which of the three applies, when
the next window opens and when the server last started, in UTC and in their own time; an owner
typing a time of their own sees it in their own time as well.

A round runs well under an hour, so a window still open three hours on, with the server up all
along, is no long round: the server does not restart at that time. Most often the time was given
in local time where the panel takes UTC: a host that restarts at 5am CET (04:00 UTC) with 05:00
set here opens the window an hour after every restart. The header then says the restart is
**overdue** instead of "after this round" (an org owner's opens Settings), the status cards drop
"Restarts after this round", a Restart notice stops repeating its message, and **Game restart**
says so beside the time the server last started, which is the time to set.

### Public pages

Two pages of a server can be opened to anyone with the address. An org owner **switches each on**
per server on the server's **Settings** tab, which shows the addresses to copy (the server's edit
dialog carries the same switches); nothing is public until then.
The site owner can **close** either page for a whole organisation from the org's page, next to
the server limit, which shuts every such page in it at once.

- **Live status** at `/s/<server id>`: map, mode, player count, join code and each team's players
  under its score with kills and deaths, refreshed every twenty seconds. A second switch under it
  adds the last twenty kills from the [kill feed](#kill-feed) (weapon, distance, names only).
- **Leaderboards and careers** at `/s/<server id>/leaderboard` and `/s/<server id>/players/<SteamID>`:
  the same board and career as the panel, over this server or the organisation's servers whose
  leaderboards are public too, less any [columns its owners left out](#seasons), with the player's
  kill-feed record (headshots, longest shot, weapons, most killed, nemeses). While this is on,
  names on the live page open the career.

Public pages never show pings, the build or the panel's own error text (an unreachable server
says only that it could not be reached), and read Steam personas from the cache only. The status
page shows in-game names alone, and a player in the game's [anonymous mode](#anonymous-mode) is on
it under the hidden name the other players see, in the roster and in the kills, with no link to
their career; a match's public page names whoever played it hidden the same way, and a public
career neither lists such a match nor names such a player among its most killed and nemeses. The
leaderboard itself still counts hidden play under the player's own name, which gives a hidden
player away: see [Anonymous mode](#anonymous-mode) before opening the leaderboards of a server
whose players use it. With leaderboards public, a player's SteamID is public too: it
is the address of their career, and the board, the live page's names and a career's most killed
and nemeses link by it; the board also shows the in-game cash. A public board goes twenty pages
deep (the top thousand); the panel's has no ceiling. A page that is off answers 404, so a closed page looks like no
page. An org owner can set the organisation's **Discord invite** link (discord.gg or
discord.com/invite), shown as a button on its public pages. Each page has a JSON twin under
`/api/public/servers/<id>`, rate limited per address and cacheable for a few seconds.

### Accounts and personal data

An account holds a username, display name, password hash if a password is set, the encrypted
authenticator secret and backup codes if the app is on, passkey public keys, the hash of a
recovery key, sessions (with the browser), the Discord id and avatar URL when Discord
is linked, and a SteamID64 when Steam is linked or the person enters one on the Account page (so
an organisation can hand them a reserved slot). Every sign-in and action is written to the audit
trail with the actor's name and browser. IP addresses are not kept: the panel reads a request's
address to throttle sign-ins and rate limit, in memory, and the login and sign-up lockouts store only a keyed
hash of it. No email address is ever asked for. Nothing else is collected, and nothing leaves
the panel.

Anyone can delete their own account from the **Account** page (right to erasure): password
accounts confirm with the password, the rest by typing their username after a recent sign-in.
Deletion removes the account, its credentials, passkeys, sessions, server roles and organisation
memberships at once. Audit entries the person caused stay for the record but lose their name and
browser, and entries that named them lose the username. The only owner of an organisation, or the only site owner, must
hand over first, so nothing is left without an owner. The site owner can delete anyone from the
Users tab of the Admin page under the same rules.

Analytics store the Steam id and in-game name of every player seen on a server, for a year (see
[Notes and limits](#notes-and-limits)). With `STEAM_API_KEY` set the panel also caches what the
Steam Web API says about each player it sees (persona, avatar, account creation date, ban
counts), and admins can leave notes and watchlist flags on players. If you host the panel for
other people, publish a privacy notice that says so, along with the audit retention you choose.

### Site owner controls

The **Admin** page (site owner only) has three tabs. **Overview** is the whole install at a
glance, refreshed every five seconds: players online, servers reachable, organisations and users,
kill feed and observation rates, the worker's tiers, queue and memory, the web process's request
and error figures, the database's size table by table, players seen today, this month and ever
(a tally cached for five minutes, with a Recount button), servers by game build, and whether the
[Prometheus endpoint](#metrics-prometheus) is on. **Users** manages every account and **Settings**
the runtime settings (cadences, delivery, retention). The old `/users` and `/settings` addresses
redirect to their tabs.

The Orgs page shows every organisation with its creator, member and server counts against its
limit, and status. From there (or from an org's own page) the site owner can raise or lower an
org's server limit and **suspend** it: members lose access to its servers, owners cannot add
servers or mint links, and invite links stop working, until it is restored. Deleting an org removes
its servers from the panel; the accounts stay. The org's page is also where the site owner can
**close** the [public pages](#public-pages) (status page, leaderboards and careers) for that
organisation; they are allowed for every organisation unless closed there.

### Bots and API keys

A Discord bot or a script talks to the same `/api` routes as the panel, with an organisation
**API key** instead of a session. An org owner mints one on the org page under **API keys**: a
label, the capabilities it carries (the same list roles use, see [Roles](#roles), but for _Read
chat_, which is for people), which servers it may touch (or every server the org has, now and
later), and an optional expiry. The token is shown
once; only its hash is stored. Everything a key changes is audited under `<label> (API key)`, and
so is every game action it is refused (game reads too, where `AUDIT_LOG_READS` is on). Revoking a
key on the org page ends it at once; a suspended organisation's keys stop working with it.

The rest of this section is the API as a key sees it. The example answers come from the built-in
demo server.

#### Calling the API

Send the token as a bearer to the address you open the panel at (its `ORIGIN`). A key needs no
cookie and no `X-Requested-With` header, and works on `/api` routes only; a page answers it with a
redirect to sign-in. Request bodies are JSON, sent with `Content-Type: application/json` (anything
else is a 415).

```sh
ORIGIN=https://panel.example.com
KEY=wck_…
# the servers the key covers: id, name, orgId, and the key's capabilities on each
curl -s "$ORIGIN/api/servers" -H "Authorization: Bearer $KEY"
# a reserved slot on every server of the organisation
curl -s -X POST "$ORIGIN/api/orgs/$ORG_ID/lists/reserve/entries" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"steamId":"76561198000000000","reason":"donor"}'
```

Server and organisation ids come from `GET /api/servers` (`id`, `orgId`). `GET /api/orgs` lists
the organisations a person runs and is empty for a key, and a key without _View_ sees no servers,
so a key that carries only an org list takes its org id from the panel: the org page's address
ends in it (`/orgs/<id>`). Players are named by their SteamID64 (17 digits, as a string), and times
are ISO 8601 in UTC.

Every answer is JSON with `ok`. A refusal has an HTTP status to match and an `error`:

```json
{
	"ok": false,
	"error": {
		"message": "This needs 'Bans' on Demo One; your role 'API key' does not include it.",
		"code": "forbidden"
	}
}
```

Act on the status and `error.code`; the message is written for people and can change.

| Status | `error.code`                                            | When                                                                                                                                                |
| ------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | mostly none                                             | a field is missing or out of range; the message says which                                                                                          |
| 401    | `invalid_api_key`, `api_key_revoked`, `api_key_expired` | the token is not one the panel knows, or it is no longer valid                                                                                      |
| 403    | `forbidden`                                             | the key can see the server but lacks the capability; the message names it                                                                           |
| 403    | `api_key_forbidden`                                     | a route no key may use (below)                                                                                                                      |
| 403    | `suspended`                                             | the organisation is suspended                                                                                                                       |
| 404    | `not_found`                                             | nothing there, or nothing the key may see: a server of another organisation or outside the key's servers, and every server for a key without _View_ |
| 409    | `duplicate`                                             | the player is already on that list                                                                                                                  |
| 409    | `same_side`                                             | `changeTeam` to the side the player is already on                                                                                                   |
| 429    | `rate_limited`                                          | too many calls; the message says how many seconds to wait (there is no `Retry-After` header)                                                        |
| 502    | `unreachable`, or the game's own                        | a game action could not reach the game server, or the game refused the stored RCON password                                                         |

#### What a key can do

On each server it covers a key holds its capabilities, and nothing more: it has no role in the
organisation. _View_ is the way in to a server; a key without it cannot see any. The organisation's
ban and reserved-slot lists are open to a key over every server that carries _Org ban list_ or _Org
reserved slots_; a key held to some servers cannot be given either. Whatever it carries, a key
manages nothing, and these answer it 403: the organisation's settings, members, roles, invite
links, webhooks and keys; adding, editing and deleting servers; the kill feed token; purging stats;
importing into the org lists; and every site owner route.

Answers name capabilities by id:

| Id                     | In the panel       |
| ---------------------- | ------------------ |
| `server.view`          | View               |
| `chat.send`            | Chat               |
| `players.kick`         | Kick               |
| `players.kill`         | Kill               |
| `players.move`         | Move               |
| `match.control`        | Match control      |
| `rotation.edit`        | Live rotation      |
| `players.notes`        | Notes & watchlist  |
| `players.notes.manage` | Others' notes      |
| `bans.manage`          | Bans               |
| `slots.manage`         | Reserved slots     |
| `lists.ban`            | Org ban list       |
| `lists.reserve`        | Org reserved slots |
| `rotation.save`        | Save rotation      |
| `config.apply`         | Config & settings  |
| `automation.manage`    | Automation         |
| `audit.read`           | Audit trail        |
| `rcon.raw`             | Raw RCON           |

#### Reading a server

`GET /api/live` answers what the panel last saw on each server the key covers, or on those named in
`?ids=a,b` (ids the key cannot see are left out); `?org=<id>` narrows it to that organisation's,
for a list of servers too long for a URL, and `?slim=1` leaves out each server's `players`. It is
what the panel's own pages show and costs
the game server nothing. By default the panel reads the players every two seconds and the status
every five while people are on, and looks at an empty server every thirty seconds; `observedAt`
says when it last looked. `restartTimeUtc` is the daily restart time the running server started
with and `restartTimeUtcFile` the one its config holds now, from the next restart (see
[Game restart](#game-restart)); null when not set. Poll this rather than the game actions. `GET /api/servers/:id/summary`
answers the same for one server, with the key's capabilities there (its `ok` is the server's, as in
the live view).

```json
{
	"ok": true,
	"live": {
		"fd359609-3d96-4e99-9963-22971c78d0d5": {
			"serverId": "fd359609-3d96-4e99-9963-22971c78d0d5",
			"ok": true,
			"error": "",
			"tier": "hot",
			"build": "++Wardogs+Demo-CL-501228",
			"gameServerId": "fae6015d-8dba-45c2-a792-50910fa21c12",
			"startedAt": "2026-09-24T12:50:27.202Z",
			"reservedSlots": 2,
			"restartTimeUtc": null,
			"restartTimeUtcFile": "08:00",
			"throttledUntil": null,
			"status": {
				"serverName": "Warcon Demo Server [fd3596]",
				"map": "Kavkazi",
				"experiences": ["Bakurani_KOTH_01"],
				"lighting": "DayLateClear",
				"alternator": "ZoneAlternator.Factory.Circle",
				"scoreTick": 24,
				"scoreTickMin": 18,
				"scoreTickMax": 30,
				"scoreCap": 100,
				"matchSeconds": 130,
				"playerCount": 13,
				"maxPlayers": 30,
				"scores": [
					{ "name": "Valkyra", "colorHex": "#D86060", "score": 73 },
					{ "name": "Lonestar", "colorHex": "#5B95D8", "score": 55 },
					{ "name": "Manticore", "colorHex": "#7BC462", "score": 62 }
				],
				"rotationNow": 0,
				"rotationNext": 1
			},
			"players": [
				{
					"name": "Ghostpepper",
					"steamId": "76561198100000101",
					"faction": "Valkyra",
					"kills": 5,
					"deaths": 4,
					"cash": 750,
					"ping": 16
				}
			],
			"statusAt": "2026-09-24T13:00:59.215Z",
			"playersAt": "2026-09-24T13:00:58.213Z",
			"observedAt": "2026-09-24T13:00:59.215Z"
		}
	}
}
```

`ok` false means the last look did not reach the server, and `error` says why; `statusAt` and
`playersAt` say when the status and the players were last read. `gameServerId` is the join code.
Live builds report no `scoreCap` or `matchSeconds`, so those are null there. A player's `kills`,
`deaths` and `cash` are the in-game scoreboard's, which starts again every match. A player in the
game's [anonymous mode](#anonymous-mode) also has `hiddenName`, the name the other players see in
place of `name` (Season 3 builds; absent for everyone else): use it for anything you show to
people who are not your staff.

`GET /api/live/events?ids=a,b` is the same as a stream of server-sent events: `live` (the object
above, at every look), `kills` (`{"type": "kills", "serverId": …, "kills": […]}`, as the kill
feed brings them) and `outbox` (what automation rules did, only on servers where the key holds
_Automation_), with a `: ping` comment every 15 seconds. The stream ends after five minutes;
connect again. While it is open its servers are looked at every second, as for a panel tab left
open, so hold it only while something needs updates that fast, or add `passive=1`: the servers
keep their usual cadence. It takes `org` and `slim` as above; `slim=1` sends `live` events only.

#### Game actions

Actions are the commands and reads that go straight to the game server:
`GET /api/servers/:id/rcon/:action` for reads, with any parameters in the query, and `POST` with the
parameters as a JSON body for anything that changes the game (a `GET` of one of those is a 405;
`POST` works for reads too). Each call goes to the game server there and then. `GET /api/actions`
lists every action with the capability it needs.

```sh
curl -s -X POST "$ORIGIN/api/servers/$SERVER_ID/rcon/broadcast" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"message":"Restart in 5 minutes"}'
```

```json
{
	"ok": true,
	"action": "broadcast",
	"role": "API key",
	"result": { "message": "Announcement sent to 13 player(s)." },
	"durationMs": 1
}
```

`result` is the game server's answer. When the game refuses, `ok` is false, the status is the
game's (a 401 or a 5xx from it becomes a 502), and `error` carries the game's `code` and
`upstreamStatus`:

```json
{
	"ok": false,
	"action": "kick",
	"error": {
		"message": "Player not found: 76561198100009999",
		"code": "player_not_found",
		"upstreamStatus": 404
	}
}
```

| Action                              | Needs             | Parameters                                                                                                         |
| ----------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| `status`, `players`, `rotation`     | View              | none                                                                                                               |
| `bans`                              | View              | none (the game's own ban list; see [Bans and reserved slots](#bans-and-reserved-slots))                            |
| `reserved`                          | View              | `document=1` also reads the config document's list                                                                 |
| `serverId`                          | View              | none (the join code)                                                                                               |
| `health`, `capabilities`, `sponsor` | View              | none                                                                                                               |
| `maps`, `lightings`, `catalog`      | View              | none                                                                                                               |
| `experiences`                       | View              | `map` (optional: the experiences that map offers)                                                                  |
| `alternators`                       | View              | `map`                                                                                                              |
| `broadcast`                         | Chat              | `message`                                                                                                          |
| `whisper`                           | Chat              | `steamId`, `message`                                                                                               |
| `whisperMany`                       | Chat              | `message`, and either `faction` or `steamIds` (a list, up to 200)                                                  |
| `kick`                              | Kick              | `steamId`, `reason` (optional)                                                                                     |
| `kill`                              | Kill              | `steamId`                                                                                                          |
| `changeTeam`                        | Move              | `steamId`, `faction`; the player is killed so they respawn on that side, unless `kill` is `false` (the move alone) |
| `endMatch`, `restartMatch`          | Match control     | none                                                                                                               |
| `changeMap`, `setNextMap`           | Match control     | `map`, and optionally `experiences` (a list), `lighting`, `zoneAlternator`                                         |
| `setWeather`                        | Match control     | `lighting`                                                                                                         |
| `rotationAdd`                       | Live rotation     | as `changeMap`                                                                                                     |
| `rotationRemove`                    | Live rotation     | `index`                                                                                                            |
| `rotationMove`                      | Live rotation     | `index`, `direction` (`up` or `down`)                                                                              |
| `rotationReorder`                   | Live rotation     | `from`, `to`                                                                                                       |
| `ban`                               | Bans              | `steamId`, `reason` (optional)                                                                                     |
| `unban`                             | Bans              | `steamId`                                                                                                          |
| `reservedAdd`, `reservedRemove`     | Reserved slots    | `steamId`                                                                                                          |
| `rotationSave`                      | Save rotation     | none                                                                                                               |
| `rotationSettings`                  | Save rotation     | `rotationEnabled`, `rotationMode` (`ordered` or `random`)                                                          |
| `settings`                          | Config & settings | `scoreTick` (1 to 600), `rotationEnabled`, `rotationMode`                                                          |
| `config`                            | Config & settings | none (the config document, credentials as `(hidden)`)                                                              |
| `feed`                              | Config & settings | none (the game's report on its kill feed, Season 2 builds; see [Kill feed](#kill-feed))                            |
| `configValidate`, `configApply`     | Config & settings | `text`; apply also `revision`, `force`, `fullApply`                                                                |
| `serverLog`                         | Audit trail       | `limit` (1 to 500, default 50)                                                                                     |
| `raw`                               | Raw RCON          | `method`, `path` (a `/v1` route), `body`                                                                           |

`message` is cut at 256 characters, the most the game takes in a whisper or broadcast, and
`reason` at 200; rotation indexes count from 0. A SteamID goes as a string: as a JSON number it
loses its last digits, so it is refused.

The panel takes a request of 512 KB at most (`BODY_SIZE_LIMIT`); a longer one is a 413 `too_large`.

`whisperMany` reads who is on and whispers each of them in turn, so a faction means whoever is on
it at that moment. It answers the SteamIDs in three lists: `sent`, `absent` (not on the server, or
gone before their turn) and `unsent`. A refusal from the game ends the run, as do ten seconds, and
`stopped` says which, with `retryAfterMs` when the game asked the panel to slow down. Each whisper
is sent once, so sending to `unsent` again reaches the rest. With no one to whisper it answers 404
`no_recipients`, and past 300 players a minute on one server 429 `rate_limited`.

The organisation's [saved messages](#saved-messages) are not an action:
`GET /api/servers/:id/saved-messages` answers them, in their order, to a key holding _Chat_ on the
server (`{"ok": true, "messages": [{"name": "Restart soon", "text": "Restart in 5 minutes."}]}`).
Send one as the `message` of `broadcast`, `whisper` or `whisperMany`. Only the organisation's owners
change them, never a key.

The organisation's [map sets](#map-sets) are not an action either:
`GET /api/servers/:id/map-sets` answers them, by name, to a key holding _Config & settings_ on the
server (`{"ok": true, "mapSets": [{"id": "…", "name": "Infantry", "entries": [{"map": "Kavkazi",
"experiences": ["Bakurani_KOTH_02", "KOTH_InfantryOnly"], "lighting": "DayClear", "zoneAlternator":
""}]}]}`). Loading one is a `configApply` of the document with its entries as the rotation's. Only
the organisation's owners change them, never a key.

An announcement is a `broadcast` on several servers of one organisation at once, and not an action
either:

```sh
curl -s -X POST "$ORIGIN/api/orgs/$ORG_ID/broadcast" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"message":"Restart in 5 minutes","serverIds":null}'
```

```json
{
	"ok": true,
	"sent": 1,
	"failed": 1,
	"results": [
		{
			"serverId": "…",
			"serverName": "Demo One",
			"ok": true,
			"message": "Announcement sent to 15 player(s)."
		},
		{
			"serverId": "…",
			"serverName": "Demo Two",
			"ok": false,
			"message": "Could not reach the game server (connection refused).",
			"code": "unreachable"
		}
	]
}
```

`serverIds` lists the servers, or is `null` for every server of the organisation on which the key
holds _Chat_; anything else is a 400 `bad_scope`. A server the key cannot see is a 404 and one it
may not chat on a 403, and either sends nothing, as does a 429 when the servers do not fit in what
is left of the key's game actions this minute (each server named is one, sent or refused; at most
120 at once).
Otherwise every server is tried at the same time: `results` says how each took it, `ok` is true
when at least one did, and when none did the answer is a 502 `not_sent` with the same `results`.

The reads answer:

- `status`: the `status` object of the live view, read fresh; `players`: `{"players": […]}` as in
  the live view.
- `rotation`: `enabled`, `mode`, `nowIndex`, `nextIndex` and `entries`, each with `map`,
  `experiences`, `lighting`, `zoneAlternator`, `denied` and `status`.
- `bans`: `{"bans": [{"steamId", "bannedAtUtc", "bannedBy", "reason"}]}`; `reserved`:
  `{"reserved": [SteamIDs]}`.
- `maps`, `lightings` and `experiences`: `{"maps": [{"id", "display"}]}` and so on; `catalog` all
  three at once. The ids are what `changeMap` and `setWeather` take. `alternators`:
  `{"alternators": [{"tag", "display"}]}`, the tags `zoneAlternator` takes.
- `capabilities`: the routes the server's build serves, and `features`, which of the optional
  actions it has (`changeTeam`, `reservedSlots`, `rotationEdit`, `rotationSave`, `liveSettings`,
  `serverId`, `configDocument`, `feed`).

Not every build of the game serves every action; one it lacks answers with the code `no_route`.
`experiences` with a `map` answers on every build: where the game has no list for each map (from
0.3.3) it is the whole list, less the game modes named for other maps. `alternators` is empty on a
build that lists none. `reservedAdd` and `reservedRemove` edit the config document on every live
build so far: the game takes the change up at once from 0.3.3, and at its next restart before that
(the answer then says so, with `pendingRestart`). `POST /api/servers/:id/test` (_Config & settings_) is the panel's connection
test: it reaches the server and answers its `status`, `capabilities` and join code (`serverId`).

#### Bans and reserved slots

Ban and reserve through the panel's lists rather than the `ban` and `reservedAdd` actions:

| Route                                                                                                       | Needs                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/orgs/:orgId/lists/:kind/entries`                                                                 | _Org ban list_ (`kind` is `ban`) or _Org reserved slots_ (`reserve`), on a key over every server                                                                                           |
| `PATCH` and `DELETE /api/orgs/:orgId/lists/:kind/entries/:steamId`                                          | the same                                                                                                                                                                                   |
| `GET /api/orgs/:orgId/lists/:kind/entries`                                                                  | the same; `?includeRemoved=1` adds entries that were lifted                                                                                                                                |
| `GET /api/orgs/:orgId/lists`                                                                                | either list: the lists the key edits, their entry counts, the last sync on each server                                                                                                     |
| `POST /api/orgs/:orgId/lists/sync`                                                                          | either list: push the lists to every server now                                                                                                                                            |
| `POST /api/servers/:id/lists/ban/entries`, `PATCH` and `DELETE /api/servers/:id/lists/ban/entries/:steamId` | _Bans_ on that server: the server's own ban list                                                                                                                                           |
| `POST /api/servers/:id/lists/reserve/entries`, `DELETE /api/servers/:id/lists/reserve/entries/:steamId`     | _Reserved slots_ on that server: the server's own slots                                                                                                                                    |
| `GET /api/servers/:id/lists/state`                                                                          | View: every ban and slot on the server by SteamID, which list it comes from, why and until when                                                                                            |
| `GET /api/servers/:id/lists/queue`                                                                          | View: who has which tier of the join queue, the best first, 100 at a time: `?q=` (a name or SteamID), `offset`, `limit` (500 at most); `counts` has the players of each tier, tier 1 first |

A list is answered newest first, 2,000 entries at a time: `total` says how many there are,
`?offset=2000` gives the ones after those, and `?steamId=` one player's.

An add takes `{"steamId": "…", "reason": "…", "expiresAt": "2026-10-01T00:00:00Z"}`. `reason`
(the note, on a reserved slot) is up to 200 characters; `expiresAt` is at least ten seconds and at most
ten years ahead, and left out for a permanent entry. A `PATCH` takes either or both, and
`"expiresAt": null` makes an entry permanent. A player already on the list is a 409 `duplicate`,
one who is not on it a 404. An add or a removal is applied at once, and its answer's `sync` says
how it went (`ok`, `added`, `removed`, `failed`, `error`): for the server's own list on that
server, for an org list once per server under `sync.servers`.

[Reserved-slot groups](#reserved-slot-groups) take the same _Org reserved slots_ on a key over every
server; a key held to some servers cannot open them:

| Route                                                                    | Does                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/orgs/:orgId/slot-groups`                                       | the groups: `id`, `name`, `tier`, `on`, `onFrom`, `onUntil`, `everyServer`, `servers`, `entryCount`, `leaving` (slots a server keeps until its restart)                                                                                                                |
| `POST /api/orgs/:orgId/slot-groups`                                      | a new group, off: `{"name": "Clan event", "servers": "every"}` or `"servers": ["<serverId>", …]`, and `"tier": 1` to 5 for one that gives [queue priority](#queue-priority) (null or left out: a reserved slot); a name the org has (in any case) is a 409 `duplicate` |
| `PATCH /api/orgs/:orgId/slot-groups/:groupId`                            | `name`, `servers`, `tier`, or several of them                                                                                                                                                                                                                          |
| `DELETE /api/orgs/:orgId/slot-groups/:groupId`                           | takes the group away: off for good, its entries and history kept; a 409 `in_use` while a rule gives its slots in it                                                                                                                                                    |
| `PUT /api/orgs/:orgId/slot-groups/:groupId/switch`                       | `{"on": false}`; `{"on": true}`, with `"until"` to end it then; `{"on": true, "from": …, "until": …}` for a window ahead                                                                                                                                               |
| `GET`, `POST /api/orgs/:orgId/slot-groups/:groupId/entries`              | its players, as the org list's entries (`?includeRemoved=1`), and an add as for the org list                                                                                                                                                                           |
| `PATCH`, `DELETE /api/orgs/:orgId/slot-groups/:groupId/entries/:steamId` | as for the org list                                                                                                                                                                                                                                                    |
| `GET`, `POST /api/orgs/:orgId/slot-groups/:groupId/import`               | players given a tier outside the panel on the group's servers, and `{"steamIds": […]}` to take them into the group; an owner's, in person                                                                                                                              |

`GET /api/orgs/:orgId/lists` answers the groups as `groups` beside `lists`, which holds the
organisation's default lists only. A group id that is not one of the organisation's groups not
yet taken away is a 404 `Group not found.`

The panel enforces its bans itself: it removes a banned player from every server the list covers
the moment it sees them, with the organisation's ban message, whether or not they were on when the
ban was placed (see [Organisation ban and reserved lists](#organisation-ban-and-reserved-lists)).
The `ban` action writes to the game's own ban list instead, which the panel never lifts or expires
and shows as _local_, and the live game accepts it only for a player who is connected.
`reservedAdd` likewise puts a slot on the server outside the lists.

#### Players and statistics

These need _View_ on the server unless the table says otherwise.

| Route                                                    | Answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/servers/:id/players/seen`                      | everyone who has played on the server: `q` (name, alias, a hidden name from anonymous mode, a name the kill feed showed for them, or SteamID; each player's `hiddenNames` and `feedNames` are those names), `since` (days), `flag` (`banned`, `watched` or `online`), `sort` (`lastSeen`, `firstSeen`, `minutes`, `sessions`, `kills`, `deaths`, `name`), `dir`, `offset`, `limit` (up to 100)                                                                                                                                                                                                       |
| `GET /api/servers/:id/players/:steamId`                  | the dossier: names, the hidden names they played under in anonymous mode (`hiddenNames`), the names the kill feed showed that were not theirs (`feedNames`), sessions, totals per server with seed time, every ban in force (`bans`), risk, the kill feed's summary, the admin actions you may read with a kick's reason and a whisper's text; notes and why a player is watched only with _Notes & watchlist_; the Seeding reward's progress (`seedReward`) only with _Automation_                                                                                                                  |
| `GET /api/servers/:id/players/:steamId/career`           | rank, streak, results by map and faction, the last ten matches, the organisation's last ten seasons with the places won                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/servers/:id/players/marks?ids=a,b`             | watched, first visit, risk score, Steam name (`steamName`) and kills and deaths over the matches finished on this server (`record`, null before the first) for up to 200 SteamIDs                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /api/servers/:id/kills`                             | the stored kill feed, newest first (see [Kill feed](#kill-feed)): `killer`, `victim`, `player` (a SteamID, or part of a name), `kind` (`headshot`, `teamKill`, `suicide`, `vehicle`, `environment`), `cause`, `minM` (metres), `match`, `limit` (up to 200); `count=1` adds the total. For the next page, send the last kill's `ts` as `before` and its `eventTime` as `beforeTime`                                                                                                                                                                                                                  |
| `GET /api/servers/:id/matches?page=`                     | the match history, fifty a page, newest first; the match in progress has no `endedAt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/servers/:id/matches/:matchId`                  | a match that has ended: each player's line (with `hiddenName` for one who played it in anonymous mode), the score timeline, awards                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/servers/:id/leaderboard`                       | `scope` (`server` or `org`), `range` (`current`, the default: what the organisation's boards open on; `s:<key>`, a season by its key from `seasons`; `7d`, `30d`, `90d`, `all`), `sort` (`kills`, `deaths`, `kd`, `perHour`, `playtime`, `seeded`, `matches`, `wins`, `winRate`, `cash`, `cashPerMin`), `dir`, `page` (fifty a page), `minMinutes` (default 60). The answer's `when` says what was read (the range, the season, whether it has finished), `seasons` lists the organisation's seasons that have started, newest first, and `winners` holds a finished season's top three per category |
| `GET /api/servers/:id/leaderboard/export`                | the same query as the board, as a CSV file of every row from the top (up to 10,000; `page` is ignored); ten a minute                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /api/servers/:id/analytics?range=`                  | population, uptime, wins per team (`wins`) and, with a kill feed, combat, over `24h`, `7d` or `30d`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /api/servers/:id/analytics/periods?range=&tz=`      | per hour over `24h`, per day over `7d` and `30d`, oldest first, the last one running: `ts`, `players`, `newPlayers` (here for the first time), `sessions` (that ended in it), `avgSessionS`, `medianSessionS`; days and hours start in `tz`, such as `Europe/Berlin` (UTC when missing or unknown), sent back with `unit`                                                                                                                                                                                                                                                                            |
| `GET /api/orgs/:orgId/players`                           | either org list: the organisation's players on the servers the key can see, with the filters of `players/seen` and `server`; `limit` up to 200                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /api/steam/profiles?ids=a,b`                        | Steam name and avatar for up to 100 SteamIDs, as `{"<steamId>": {"name", "avatar"}}` (null for one Steam does not know; no `ok`); 404 `steam_disabled` when the panel has no Steam key                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/servers/:id/players/:steamId/steam`           | asks Steam about the player again and answers the dossier                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /api/servers/:id/players/:steamId/notes`           | _Notes & watchlist_: `{"body": "…"}` adds a note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `DELETE /api/servers/:id/players/:steamId/notes/:noteId` | _Notes & watchlist_: the key's own notes; anyone's with _Others' notes_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `PUT /api/servers/:id/players/:steamId/watch`            | _Notes & watchlist_: `{"watched": true, "reason": "…"}` puts the player on the organisation's watchlist, `false` takes them off                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

A kill, as the kills route and the event stream carry it (`ts` is when the panel received it,
`eventTime` the seconds on the match clock, `killer` is null for the environment):

```json
{
	"eventId": "A1B5F452-4303-444B-AC04-984F47A6D27F",
	"ts": "2026-09-24T13:00:59.233Z",
	"map": "Kavkazi",
	"eventTime": 130.91799926757812,
	"killer": { "steamId": "76561198100000107", "name": "KillustratorPro", "faction": "Lonestar" },
	"victim": { "steamId": "76561198100000110", "name": "Dutchie", "faction": "Manticore" },
	"cause": "Id.Item.WEPN_029",
	"distanceM": 118.33999633789062,
	"headshot": false,
	"suicide": false,
	"teamKill": false,
	"tags": []
}
```

#### Automation and audit

| Route                                          | Needs                                                                                                                                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/servers/:id/triggers`                | _Automation_                                                                                                                                                                                                     |
| `POST /api/servers/:id/triggers`               | _Automation_, and what the rule does (_Chat_ to send messages, _Kick_ to kick, and so on; the refusal names it): `{"kind", "name", "enabled", "config"}`; a chat rule needs _Read chat_, which no key holds      |
| `PATCH /api/servers/:id/triggers/:triggerId`   | the same; `{"enabled": false}` switches a rule off                                                                                                                                                               |
| `DELETE /api/servers/:id/triggers/:triggerId`  | _Automation_                                                                                                                                                                                                     |
| `POST /api/servers/:id/triggers/dry-run`       | as for `POST`: `{"kind", "config"}`, and the answer is what the rule would have done over the last 24 hours                                                                                                      |
| `GET /api/servers/:id/outbox`                  | _Automation_: the last 40 actions the rules took, and how each went; `rule` (a rule's id, up to ten) narrows them to those rules' own from the last 7 days                                                       |
| `GET /api/audit`                               | the key's own actions, and every row on servers where it holds _Audit trail_: `server`, `actor`, `category`, `action`, `outcome`, `q`, `from`, `to`, `limit` (up to 500); the next page is `before=<nextBefore>` |
| `GET /api/audit/export?format=csv` (or `json`) | the same rows as a file, up to 10,000                                                                                                                                                                            |

A rule's `config` is what the Automation tab's form saves for its kind, so the quickest way to a
valid one is to make the rule in the panel and read it back. A Seeding reward's or a Bounty's
`"scope"` is `"server"`, `"org"`, or `"group"` with the `"groupId"` of one of the organisation's
reserved-slot groups (from `GET /api/orgs/:orgId/slot-groups`); any other id is a 404.

#### Limits

| Calls                                                                        | Limit                                                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| game actions                                                                 | 120 a minute per key, `raw` at most 30 of them; an announcement counts one per server        |
| `GET /api/servers/:id/players/seen`                                          | 60 a minute per key                                                                          |
| `GET /api/servers/:id/analytics/periods`                                     | 30 a minute per key                                                                          |
| `GET /api/steam/profiles` and `POST /api/servers/:id/players/:steamId/steam` | 60 and 20 a minute per key, counted together                                                 |
| `POST /api/servers/:id/test`                                                 | 20 a minute per key                                                                          |
| tokens the panel refuses                                                     | 20 a minute from one address; then a 429 for each further bad token (good keys keep working) |

Other routes have no limit of their own. The live view changes at most every second, so polling it
faster than that gains nothing.

#### Without a key

A server whose public pages are on has JSON anyone can read, no key needed:
`GET /api/public/servers/:id` (the status page), and while its leaderboards are public
`.../leaderboard` (the leaderboard query above, twenty pages at most), `.../matches`,
`.../matches/:matchId` and `.../players/:steamId` (a career). Each answers 404 while its page is
off, and one address may make 120 of these requests a minute. A player who played a match in the
game's [anonymous mode](#anonymous-mode) is in that match's JSON under their hidden name, their
line's `steamId` a stand-in such as `anon-1`, not a SteamID, and that match is not in their
career's `last`. See [Public pages](#public-pages).

#### Stability

This is the API the panel's own pages call, and it carries no version number: fields are added as
the panel grows, and a route can change between releases. Read the fields you use and ignore the
rest.

### Invite links

An org owner mints a link on the org page: it carries the org role joiners get (`member` or
`owner`), an optional default server role applied to every server the org has at that moment, an
optional expiry and an optional use limit. Opening `<ORIGIN>/join/<token>` shows the org name and a
**Continue with Discord** button; a Discord user without an account gets one (username derived from
their Discord handle), an existing user simply signs in, and either way they land back on the link
to confirm the join. People who already have a username can use that instead. Links can be revoked
at any time; whoever already joined keeps their access until an owner removes them.

### Reaching the game server

Warcon talks to the game's RCON listener over HTTP from its own process, so the panel can run
anywhere that can reach `Port` (default 7776) on each game host. Enable the listener in
`ServerSettings.ini` under `[/Script/WDRCON.WDRCONSettings]`, then connect however suits your setup:

- **Direct.** Set `BindAddress=0.0.0.0` (or the host's public address) and add the server in Warcon
  with scheme `http`. Restrict the port to Warcon's IP in whatever firewall the game host already
  has: the hosting provider's panel, `ufw`, a cloud security group. The RCON password is sent as a
  bearer token on every request, so the firewall is what keeps it private.
- **Private network.** Over WireGuard, Tailscale, or a provider LAN, bind the listener to the
  private address and use plain `http`.
- **TLS proxy on the game host.** Keep `BindAddress=127.0.0.1` and put Caddy (or nginx) in front of
  it; add the server with scheme `https` and port `443`. Caddy fetches a certificate for a public
  DNS name by itself.

      rcon.game1.example.com {
          reverse_proxy 127.0.0.1:7776
      }

  For a self-signed certificate set `GAME_TLS_INSECURE=true`. This applies to every `https` server,
  not just the one that needs it.

- **Same host as the game server.** Keep `BindAddress=127.0.0.1`. From Compose, uncomment the
  `extra_hosts` line in `docker-compose.yml` and use host `host.docker.internal`, or run the
  container with `network_mode: host`.

Only the site owner can register a private target (loopback, `host.docker.internal`, RFC 1918,
a VPN address). Servers added by org owners must resolve to a public address, and every server is
re-checked before each request, so a hostname that later points somewhere internal is refused
rather than fetched. Link-local addresses (`169.254.0.0/16`, `fe80::/10`) are refused for everyone.
Refused targets are recorded on the audit page. The raw action is limited to `/v1/` paths on the
server's own port, and the connectivity test and raw action are rate limited per user.

A game server is added to the panel once: a host and port already on it, in any organisation and
over either scheme, is refused (the demo target aside). The refusal names the server holding the
address only when it is in your own organisation. If someone else added your server, change its
RCON password and ask the site owner to remove their copy. To give another group a hand in running
it, invite them to the organisation that holds it, with the role they need on that server.

The ini comments say a non-loopback `BindAddress` expects TLS and `PasswordHash=`; the official web
console connects over plain `http` regardless, and so can Warcon.

## Local development

Prerequisites: [Bun](https://bun.sh) 1.4.4+ (earlier releases have the Brotli decoder flaw
CVE-2026-111497, reachable through any game server's answer) and a Postgres (the TimescaleDB
image is easiest).

```bash
bun install
docker run -d --name warcon-pg -p 5432:5432 -e POSTGRES_USER=warcon -e POSTGRES_PASSWORD=warcon \
  -e POSTGRES_DB=warcon timescale/timescaledb:2.30.0-pg18
cp .env.example .env      # set the two secrets, ORIGIN=http://localhost:5173, DATABASE_URL=postgres://warcon:warcon@127.0.0.1:5432/warcon
bun run dev               # http://localhost:5173 (single process: web + worker in-process)
bun run check             # svelte-check
bun run build && bun run start   # production build, http://localhost:3000 (set ORIGIN to match)
```

Before you push, run what CI runs: `scripts/ci.sh` goes through the same steps in the same order
(install, lint, check, the suites against a throwaway database, the production build and the smoke
test of that build; `--docker` adds the image build) with nothing from `.env`, since CI has none,
and stops at the first step CI would fail on. It needs the `warcon-pg-test` container the tests use
(`CI_DB` names another server) and port 5199 free. To have every push run it first:
`git config core.hooksPath .githooks`.

To run the split roles locally after `bun run build`: `bun run db:migrate`, then
`WARCON_ROLE=worker RELAY_SECRET=… bun run worker` in one terminal and
`WARCON_ROLE=web RELAY_SECRET=… RELAY_URL=http://127.0.0.1:7700 bun run start` in another.
`/api/health` on the web (and `/health` on the worker) answers a plain liveness check for anyone
(a monitor or the container healthcheck reads only `ok`); the worker's tiers, in-flight count,
"behind" and "stuck" figures and the delivery queue are added only for the site owner's own session
or a caller presenting `METRICS_TOKEN`, since they are fleet-wide. The Admin page's Overview tab
shows the same figures to the owner.

The schema is defined in [src/lib/server/db/schema.ts](src/lib/server/db/schema.ts). After changing
it, run `bun run db:generate` to write a new migration into `drizzle/`; the app applies pending
migrations at startup. Add a server with host `demo`, port `1`, password `demo` to use the mock game
server.

## Contributing

Issues, questions and pull requests are all welcome, and none of them needs to be polished. A
report that says "this looked wrong on my server" with a screenshot is useful.

**Contributing right now.** Warcon is early and moving fast: whole areas get rewritten in a week,
and features are pulled when they turn out to be the wrong idea. That makes it a good time to shape
it and a bad time to sit on a large branch. Feature ideas are wanted, and an issue that says what
you run and what you wish the panel did is as valuable as code. Bug reports, small fixes and tests
land quickly and survive rewrites. For anything bigger, open an issue first so it can be matched
against what is already in flight. What will not happen while this is true is a rewrite held back
to keep a pull request mergeable, so a change that lands before the code around it moves may be
reworked afterwards. That is not a judgement on the work.

What a change needs before it is merged:

- It works, and where the code is testable it has a test. Tests sit next to the code as
  `*.test.ts` and run with `bun test`.
- A new route, page load or game action has a line in the permission matrices under
  [src/test](src/test): they ask every route as every kind of person and key, and fail when one
  is missing. They need a Postgres to make a throwaway database on, named by
  `TEST_DATABASE_URL` (see `.env.example`); without it they are skipped locally, and CI runs them.
- CI passes: `bun run lint` (Prettier), `bun run check` (svelte-check), `bun test`,
  `bun run build` and the smoke test of the build, the steps [ci.yml](.github/workflows/ci.yml)
  runs; `scripts/ci.sh` runs them here first.
- The commit message says what behaviour changed, in plain words. Small whole commits are easier
  to review than one large one.
- It keeps data: analytics roll up rather than get pruned, and history stays.
- It considers per-server cost. A hosted install runs hundreds of servers on one worker, so a query
  per server per observation is hundreds of queries a second; servers a feature does not apply to
  should cost nothing.

Use whatever tools help you write it, including AI assistants; you do not need to declare which.
The change is what gets reviewed: does it work, is it tested, does the message say what it does.
You are the author of what you submit, so understand it and be ready to answer questions about it.
Warcon takes the same position the Linux kernel does, put plainly by Linus Torvalds in
[July 2026](https://lore.kernel.org/linux-media/CAHk-=wi4zC+Ze8e+p3tMv8TtG_80KzsZ1syL9anBtmEh5Z40vg@mail.gmail.com/):
AI is a tool like any other, contributions are judged on technical merit, and arguing against
other people using it is not a conversation this project will have.

The protocol notes in [docs/wardogs-api.md](docs/wardogs-api.md) describe what the game server
exposes; anything not in there is unknown to Warcon as well.

## Supporting Warcon

Warcon is free and open source. If it helps your community, you can support it through
[GitHub Sponsors](https://github.com/sponsors/xCausxn).

## Layout

```
src/hooks.server.ts            startup (role, gateway, worker in-process for `all`), session lookup, Better Auth handler, CSRF header check
src/worker/worker.ts           the worker process entry (WARCON_ROLE=worker); runtime.ts serves the relay; migrate.ts = bun run db:migrate
scripts/build-worker.ts        bundles the worker with Bun (shims $env and $app), run by bun run build
scripts/ci.sh                  what CI runs, step for step, on this machine; scripts/smoke.sh is its end-to-end pass over a fresh instance
src/lib/server/env.ts          process config + the database connection
src/lib/server/db/schema.ts    every table, as Drizzle definitions (source of truth for migrations)
src/lib/server/db/index.ts     Bun SQL client + Drizzle + migration runner
drizzle/                       generated SQL migrations (bun run db:generate) + TimescaleDB setup
src/lib/server/auth.ts         Better Auth config (username, admin, two-factor, passkey plugins; Drizzle adapter)
src/lib/enrolment.ts           the sign-in rules (two ways in, second factor on passwords); server/enrolment.ts applies them
src/lib/server/steam-openid.ts Steam sign-in (OpenID 2.0); recovery.ts recovery keys; auth-plugin.ts sessions for both
src/lib/capabilities.ts        the capability vocabulary and the built-in role defaults (client-safe)
src/lib/server/access.ts       global and org roles, per-server capability access, accessible servers, login throttling
src/lib/server/roles.ts        an organisation's editable server roles (built-ins seeded per org)
src/lib/server/apikeys.ts / apikeys-core.ts   organisation API keys for bots: mint, resolve bearers, revoke (db) / token format and scope (pure)
src/lib/server/users.ts        account management on top of Better Auth (create, disable, reset, grants)
src/lib/server/orgs.ts         organisations: members, per-server roles, invite links, joining
src/lib/server/servers.ts      server records, reachability test, per-server grants
src/lib/server/lists.ts        organisation ban and reserved-slot lists and each server's own reserved slots: entries, per-server standing, views
src/lib/server/lists-plan.ts / lists-sync.ts   what to add or remove on a server (pure) / the per-server sync run and API fan-out
src/lib/server/actions.ts      every panel action -> capability + /v1 call(s)
src/lib/queue-doc.ts           the join queue's tiers as the config document holds them (pure, tested)
src/lib/server/rcon-run.ts     /api/servers/:id/rcon/:action dispatcher with audit rows
src/lib/server/announce.ts     an announcement: one broadcast on several of an org's servers, each checked and audited
src/lib/server/rcon.ts         WardogsClient (Bearer auth, JSON/text calls, demo routing)
src/lib/server/renamed.ts      the fields a build of the game sends under scrambled names, and the log line for ones not known
src/lib/server/transport.ts    fetch to the game server
src/lib/server/poller.ts       the worker's scheduler: tiers, phases, concurrency budget, roster, housekeeping, stats
src/lib/server/poller-schedule.ts  the scheduler's maths (phase per server, next due, budget) — pure
src/lib/server/feed-core.ts    the kill feed's batch format and parsing — pure
src/lib/server/feed.ts         feed tokens, batch ingest into `kills` (open match and factions attached), the stored feed
src/lib/server/feed-events.ts  what the worker does with a batch: publish to browsers, run the team-kill rules, the demo's own feed
src/lib/server/observe.ts      one observation: status/players, session diff, trigger evaluation, one fenced transaction, live snapshot, samples
src/lib/server/sessions.ts     player presence in memory, batched session writes (join, leave, heartbeat)
src/lib/server/outbox.ts       trigger delivery loop: claim with a lease, send through the lane, record the outcome
src/lib/server/rollups.ts      hourly sample rollups behind the long ranges
src/lib/server/dispatcher.ts   one lane per game server: one request in flight, humans ahead of the worker
src/lib/server/leadership.ts   the worker lease and the fenced transaction every worker write uses
src/lib/server/live.ts / events.ts / interest.ts   live snapshot rows, the in-process event bus, watch leases
src/lib/server/gateway.ts      the web↔worker seam; gateway-local.ts (same process), gateway-remote.ts + relay.ts (HTTP)
src/lib/server/settings.ts     owner-editable runtime settings (site_settings): keys, bounds, hot reload
src/lib/server/players.ts      dossiers, notes, watchlist, per-player marks (risk) for the players table
src/lib/leaderboard.ts / server/leaderboards.ts   board and career maths (pure) / the queries over kills, sessions and matches
src/lib/features.ts            which public pages a server has: the site owner's allowance and the server's switch (pure)
src/lib/server/public.ts       the public surface: 404 gates, the public status shape, per-address limits
src/lib/server/steam.ts        Steam Web API lookups cached in steam_profiles
src/lib/server/risk.ts         advisory risk score and name resemblance (pure)
src/lib/server/trigger-rules.ts / triggers.ts   trigger settings and verdicts (pure) / evaluation into intents, dry runs
src/lib/server/webhooks.ts     Discord webhook records; webhook-delivery.ts batches audit rows to Discord
src/lib/server/analytics.ts    analytics queries per server and range
src/lib/server/audit.ts        audit writer/query with secret redaction
src/lib/server/mockgame.ts     in-process imitation of the WDRCON API for demo/testing
src/lib/config-doc.ts / config-fields.ts   ServerSettings.ini parser and line-level setter (pure, tested) / the keys the config form manages
src/lib/welcome-text.ts / welcome-doc.ts   the game's welcome popup: its markup, limits and preview (pure, tested) / its lines in the config document
src/lib/components/            Modal, MapPicker, PopulationChart, CashChart, ConfigForm, WelcomeEditor, Toasts, badges…
src/routes/(auth)/             /sign-in (+ /verify), /setup, /join/[token], /recover (form actions)     src/routes/sign-out
src/routes/api/passkeys/       WebAuthn ceremonies relayed to Better Auth; src/routes/auth/steam/ the Steam callback
src/routes/(app)/              dashboard, /players, /server/[id]/{,players,players/[steamId],bans,rotation,config,automation,analytics,leaderboard,log,settings}, /audit, /orgs, /orgs/[id]/{,bans,reserved,seasons}, /admin/{,users,settings}, /servers, /account
src/routes/(public)/           /s/[id]{,/leaderboard,/players/[steamId]}: the public pages, no session
src/routes/api/                JSON API (below)
docs/wardogs-api.md            the reverse-engineered game-server API
```

### API cheatsheet

All `/api` calls need either the session cookie (mutations then also need
`X-Requested-With: warcon`) or, on the routes a key may use, an organisation API key as
`Authorization: Bearer wck_…` ([Bots and API keys](#bots-and-api-keys) is the guide for bots).
Sign-in, setup, password change and session revocation are SvelteKit form actions on their pages,
which call Better Auth server-side behind the login lockout and the audit trail. Of Better Auth's
own `/api/auth/*` routes only the OAuth callback is reachable over HTTP; everything else answers 404.

```
GET/POST /api/orgs  PATCH/DELETE /api/orgs/:id   PATCH {name} | {discordInviteUrl} | {boardOpens: official|custom|30d|all} | {boardHidden: [column]} | {membersReserved} | {banMessage} | {banReasons: [{label,reason,days}] | null} | {savedMessages: [{name,text}]} | {chatNames: {weather, modes, modifiers}} | site owner: {serverLimit, suspended, reason, allowPublicStatus, allowPublicLeaderboards}
GET/POST /api/orgs/:id/seasons {name,startsAt}  PATCH/DELETE .../:seasonId {name?,startsAt?}   the official seasons and the organisation's own, what its boards open on and the columns its public boards leave out (`hidden`) (owners; a start is still to come, and a started season's stays put)
POST /api/orgs/:id/map-sets {name,entries[]}  PATCH/DELETE .../:setId {name?,entries?}   the organisation's map sets: whole rotations for its servers' Map rotation tabs (owners; 409 name_taken on a name in use, ignoring case)
GET  /api/orgs/:id/members  PATCH/DELETE /api/orgs/:id/members/:userId {role}  PUT .../:userId/grants {grants:[{serverId,roleId}]}
GET/POST /api/orgs/:id/roles {name,capabilities[]}  PATCH/DELETE .../:roleId {name?,capabilities?}  POST .../:roleId/reset  PUT .../order {ids[]} (every role once, else 409 stale)
GET/POST /api/orgs/:id/keys {label,capabilities[],serverIds[]|null,expiresDays}  DELETE .../:keyId   (POST returns the token once)
GET/POST /api/orgs/:id/json-webhooks {label,url,events[],serverIds[]|null,enabled}  PATCH/DELETE .../:webhookId {…, signing:"new"}  POST .../:webhookId/test   (POST, and PATCH with signing, return the secret once)
GET/POST /api/orgs/:id/invites {label,orgRole,serverRoleId,expiresDays,maxUses}  DELETE /api/orgs/:id/invites/:inviteId
GET/POST /api/users  PATCH/DELETE /api/users/:id  PUT /api/users/:id/grants {grants:[{serverId,roleId}]}
GET/POST /api/servers {orgId,...}  PATCH/DELETE /api/servers/:id  POST /api/servers/:id/test   (PATCH also {publicStatus, publicLeaderboards, publicKills}, org owners, within the site owner's allowance; a PATCH that changes host, port or scheme must carry password, or it is 400 password_required)
GET/PUT /api/servers/:id/grants {grants:[{userId,roleId}]}   GET /api/servers/:id/summary
GET  /api/servers/:id/saved-messages                    the organisation's saved messages, in order (Chat; its owners change them with PATCH /api/orgs/:id)
GET  /api/servers/:id/map-sets                          the organisation's map sets, by name, with their entries (Config & settings; its owners change them under /api/orgs/:id/map-sets)
POST /api/orgs/:id/broadcast {message,serverIds[]|null}  an announcement: a broadcast on each server named, or (null) on every server of the org the caller may chat on (Chat on each)
GET|POST /api/servers/:id/rcon/:action   (GET for reads with query params, POST JSON for mutations)
GET  /api/servers/:id/analytics?range=24h|7d|30d       includes `combat` from the kill feed when the server has one
GET  /api/servers/:id/analytics/periods?range=7d&tz=Europe/Berlin   players, new players and session lengths per hour (24h) or per day in that zone
GET  /api/servers/:id/kills?before=<iso>&beforeTime=<s>&limit=50&count=1&match=<matchId>   the stored kill feed, newest first; `count=1` adds the total, `match` narrows it to one match; `kills` frames on /api/live/events carry new ones
GET  /api/servers/:id/matches?page=1                    match history, newest first, fifty a page   GET /api/servers/:id/matches/:matchId   a match that ended: lines, score timeline, awards
POST /api/servers/:id/stats/purge {name}                 deletes the server's kills, matches and match rows (org owners; the name must be the server's; sessions stay)
     &killer=&victim=&player=&cause=&kind=&minM=            filters: a SteamID exactly, else part of a name; the raw cause tag; kind headshot|teamKill|suicide|vehicle|environment; metres at least
GET/POST/DELETE /api/servers/:id/feed                   the kill feed setup: token and URL (POST mints or replaces, owners only), and whether it arrives (state)
POST /api/ingest/events                                 where the game posts: [WDServerFeed] Url is the origin, the game adds this path (Authorization: Bearer wkf_…); not a panel route
GET  /api/servers/:id/cash?since=<iso>                  cash-in-play samples since a moment (24 h at most), seeds the dashboard chart
GET  /api/servers/:id/players/marks?ids=a,b&names=…     watchlist / first-visit / risk / record here per connected player
GET  /api/servers/:id/players/:steamId                  dossier   POST .../steam (refresh Steam data)   GET .../career   rank, streak, results by map and faction, the last ten matches
GET  /api/servers/:id/leaderboard?scope=server|org&range=current|s:<season>|7d|30d|90d|all&sort=kills|deaths|kd|perHour|playtime|matches|wins|winRate|cash|cashPerMin&dir=desc|asc&page=1&minMinutes=60
GET  /api/servers/:id/leaderboard/export?<same query>   the board as CSV, every row from the top, up to 10,000
POST /api/servers/:id/players/:steamId/notes {body}     DELETE .../notes/:noteId   PUT .../watch {watched,reason}
GET/POST /api/servers/:id/triggers {kind,name,enabled,config}   PATCH/DELETE .../:triggerId   POST .../dry-run {kind,config}
GET/POST /api/orgs/:id/webhooks {label,url,events,triggerKinds[]|null,serverIds,staffRoleIds[]|null,enabled,statusEnabled,statusStyle,statusIntervalS,linkStatus,linkLeaderboard,linkPanel}   PATCH/DELETE .../:webhookId   POST .../:webhookId/test
GET  /api/public/servers/:id   .../leaderboard (same query as above, page 20 at most)   .../players/:steamId      the public pages' JSON: no session, 404 while the page is off, limited per address
GET  /api/orgs/:id/lists                                 the org lists the caller edits (kinds), with counts, and the caller's role on them; for ban list editors, the ban message and quick reasons
GET/POST /api/orgs/:id/lists/:kind/entries {steamId,reason,expiresAt}   PATCH {reason,expiresAt} / DELETE .../entries/:steamId   (kind = ban | reserve, needing Org ban list or Org reserved slots; ?includeRemoved=1)
POST /api/orgs/:id/lists/sync                            push the lists to every org server now
GET/POST /api/orgs/:id/slot-groups {name,servers,tier}   reserved-slot groups (Org reserved slots)   PATCH {name,servers,tier} / DELETE (take away) .../slot-groups/:groupId
PUT  /api/orgs/:id/slot-groups/:groupId/switch {on,from,until}   switch a group on or off, or set its window
GET/POST /api/orgs/:id/slot-groups/:groupId/entries      a group's players   PATCH {reason,expiresAt} / DELETE .../entries/:steamId
GET/POST /api/orgs/:id/slot-groups/:groupId/import {steamIds}   players given a tier outside the panel, to take into the group (owners)
GET  /api/servers/:id/lists/queue?q=&offset=&limit=      who has which tier of the join queue (View)
GET  /api/orgs/:id/lists/import                          server entries not on the org list   POST {entries:[{kind,steamId,reason}]} adopts them (owner)
GET  /api/servers/:id/players/seen?q=&since=&flag=&sort=&dir=&offset=&limit=   everyone who has played on this server, by name, alias, kill-feed name or SteamID (View; 60 a minute)
GET  /api/servers/:id/lists/state                        which bans / reserved slots here come from the org lists or this server's own   POST .../lists/sync
POST /api/servers/:id/lists/ban/entries {steamId,reason,expiresAt}       ban on this server only, placed on sight if the player is away (Bans)   PATCH {reason,expiresAt} / DELETE .../entries/:steamId
POST /api/servers/:id/lists/reserve/entries {steamId,reason,expiresAt}   reserve on this server only (Reserved slots)   DELETE .../entries/:steamId
GET  /api/actions                     lists actions with the capability each needs
GET  /api/audit?server=&actor=&action=&outcome=&q=&from=&to=&before=&limit=
GET  /api/audit/export?format=csv|json GET /api/audit/meta
GET  /api/steam/profiles?ids=a,b      GET /api/health
```

Actions, by the capability each needs: `capabilities status health serverId players maps lightings
experiences alternators catalog rotation bans reserved sponsor` (View) ·
`broadcast whisper whisperMany` (Chat) · `kick` (Kick) · `kill` (Kill) · `changeTeam` (Move) · `endMatch restartMatch
changeMap setWeather setNextMap` (Match control) · `rotationAdd rotationRemove rotationMove
rotationReorder` (Live rotation) · `ban unban` (Bans) · `reservedAdd reservedRemove` (Reserved
slots) · `rotationSave rotationSettings` (Save rotation) · `config feed settings configValidate configApply` (Config &
settings) · `serverLog` (Audit trail) · `raw` (Raw RCON). `chatTerms` and `chat` need _Read chat_,
which a key cannot hold, and `chatTermsAccept` is for an owner of the organisation, in person
(`owner: true` in `GET /api/actions`): the three serve the panel's Chat tab (see
[In-game chat](#in-game-chat)) and answer a key 403.

## Notes and limits

- Analytics are derived from observation: player sessions are accurate to the cadence in force
  (a second or two on a busy server). A player missing from the list for under a minute is still
  in their session (the game reports nobody while a new map loads), and a leave is dated to the
  last time they were seen. Match boundaries are inferred from map changes, the
  faction scores falling back to zero and, on builds that send one, the match clock. Nothing is
  deleted: raw samples, their hourly rollups (behind the 30-day charts), sessions and matches are
  kept for good. On TimescaleDB, samples older than two weeks are compressed in place.
- On the Analytics charts per day, a player is new on the day their first session on that server
  began, as far back as the panel has watched it: in the first weeks after a server is added, its
  regulars count as new once each. A session counts on the day it ended, with its whole length, so
  one still running counts on none yet. Days are the viewer's own (the browser's time zone); over
  24 hours the charts go by the hour.
- Several `web` processes can share one database and one worker; the worker's lease makes exactly
  one process observe, and a second worker takes over within seconds if the first stops renewing.
  Run `WARCON_ROLE=all` as a single replica only: two `all` processes would each keep their own
  live view and lanes, and browsers on the one that does not hold the lease would see nothing live.
- Apart from the kill feed, the game has no push API. Freshness is the observation cadence, which the owner sets; the
  defaults (1 s players / 2 s status while watched, 2 s / 5 s while busy) are lighter on the game
  than the old per-browser polling was.
- Password hashing is Better Auth's default scrypt, which runs natively via `node:crypto` on Bun.
- Sessions are looked up in the database on every request (no cookie cache), so disabling a user
  or revoking a session takes effect immediately.
- Discord creates accounts only through an invite link, or anywhere it is offered when
  `ALLOW_ORG_SIGNUP` is on (`/sign-up` and the sign-in page); Better Auth's public sign-up and
  social sign-in endpoints are closed either way. Password accounts can link Discord from their
  Account page, and accounts created through Discord can set a password there to sign in by
  username as well.
- Upgrading an existing install: the migration creates one organisation named "Default" holding
  every server, with existing owners as its owners and everyone else as members. Rename it on the
  Orgs page.
- The demo server's state lives in process memory and resets on restart. Its players' SteamIDs are
  arbitrary, so with a Steam key some resolve to unrelated real accounts and others to "Not found".
- The risk score and the kick-on-connect trigger see only what this page describes. They cannot
  see aim, position, input or IP addresses; anything claiming to detect aimbots from the RCON API
  is guessing.
- Each player's totals per server (the all-time boards, career ranks, the placeholders' stats and
  the risk score's record of matches) and per server per UTC day (the 7, 30 and 90-day boards) are
  kept by triggers in the database, in the same transaction as whatever closes a session, ends a
  match or changes either afterwards, so a hand repair of a session, a match or a match row keeps
  them right by itself. Start such a repair with `SELECT player_totals_lock('<server id>');` and
  keep the default READ COMMITTED isolation (the triggers refuse any other). A closed session's
  `last_seen` must equal its `left_at` (the panel closes sessions so, and the ranged boards rely on
  it): the triggers refuse an edit that breaks that, so a repair that moves when a session ended
  sets both, and the migration that adds the day totals stops, before it locks anything, if a
  database already holds such a session: set one to the other first (for instance
  `UPDATE player_sessions SET last_seen = left_at WHERE left_at <> last_seen;`, which keeps the time
  the boards count playtime to) and deploy again. A bulk load (a backfill of history; a `TRUNCATE`
  of `player_sessions`, `matches` or `match_players`, which fires no trigger) runs in one
  transaction that disables the `player_totals_*` triggers on those tables, loads, runs
  `SELECT player_totals_rebuild();` (both kinds of totals; it refuses to run over a closed session
  that breaks the rule) and enables them again: writers wait for it, readers do not.
- Matches played before the panel kept a row per player per match got their rows once, from the
  sessions, which cannot split a session's kills and deaths between the matches it spanned. The
  migration that recounts that history from the kill feed gives those rows the feed's kills and
  deaths where the feed saw the whole match, keeps whatever a session's own counters held beyond
  the feed on another of its matches (nobody's totals go down), and gives a row that held none of
  the match's teams the feed's side, so the boards' kills, deaths and results for that history
  change once. A session it cannot place keeps what it had, and an install that upgrades from
  before match rows existed straight past it keeps the sessions' numbers, as its worker has
  written no row yet to tell that history by. It works out the new counts first, then holds
  sessions, matches and match rows against writes while it writes them and rebuilds the totals as
  a bulk load does: on a busy install a minute or two in which observation waits.
- Audit rows are never deleted by the panel. Prune them with SQL if you need to. Deleting an
  account pseudonymises its rows rather than removing them (see
  [Accounts and personal data](#accounts-and-personal-data)).
