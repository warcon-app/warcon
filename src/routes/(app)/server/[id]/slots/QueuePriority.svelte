<script lang="ts">
	// Who has which tier of this server's join queue: what the organisation's groups give, and what
	// was set outside the panel. The server does the searching and hands over a page at a time, since
	// a game takes thousands of players.
	import { untrack } from 'svelte';
	import { api, qs, errorMessage } from '$lib/api';
	import { fmtNum, fmtTime } from '$lib/format';
	import { toast } from '$lib/toast.svelte';
	import { STATE_TONE } from '$lib/lists';
	import { TIERS } from '$lib/queue-doc';
	import Badge from '$lib/components/Badge.svelte';
	import type { QueueTierView, ServerQueueView } from '$lib/types';

	let {
		serverId,
		takes,
		groupsHref,
		online
	}: {
		serverId: string;
		/** the server's build has tiers (game 0.3.3 on) */
		takes: boolean;
		/** the organisation's groups, for those who may edit them; null for everyone else */
		groupsHref: string | null;
		/** who is on the server right now, by SteamID, with the name they are playing under */
		online: Record<string, string>;
	} = $props();

	const PAGE = 50;
	let q = $state('');
	let rows = $state<QueueTierView[]>([]);
	let counts = $state<number[]>([]);
	let total = $state(0);
	let loading = $state(true);
	let anyone = $derived(counts.some((n) => n > 0));

	/** the newest request wins: a slow answer to an earlier search never lands over a later one */
	let asked = 0;
	export async function load(offset = 0) {
		const mine = ++asked;
		loading = true;
		try {
			const d = await api<ServerQueueView>(
				'GET',
				`/api/servers/${encodeURIComponent(serverId)}/lists/queue${qs({ q: q.trim(), offset, limit: PAGE })}`
			);
			if (mine !== asked) return;
			// someone given a better tier since moves everyone after them down a place, so a page can
			// start with a player the last one ended with
			rows = [
				...new Map([...(offset ? rows : []), ...d.entries].map((r) => [r.steamId, r])).values()
			];
			counts = d.counts;
			total = d.total;
		} catch (err) {
			if (mine === asked) toast(errorMessage(err), 'err');
		} finally {
			if (mine === asked) loading = false;
		}
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const loadSoon = () => {
		clearTimeout(timer);
		timer = setTimeout(() => void load(), 300);
	};
	$effect(() => {
		void serverId;
		untrack(() => void load());
		return () => clearTimeout(timer);
	});
</script>

{#if anyone}
	<div class="mt-4 panel">
		<div class="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
			<span class="label-sm mb-0!">Queue priority</span>
			<span class="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
				{#each TIERS as tier (tier)}
					{#if counts[tier - 1]}<span
							><span class="text-mist-400">Tier {tier}</span>
							<b>{fmtNum(counts[tier - 1])}</b></span
						>{/if}
				{/each}
			</span>
			<input
				class="input w-full sm:ml-auto sm:w-[320px]"
				type="search"
				placeholder="Find by name or SteamID…"
				aria-label="Find a player in the join queue's tiers"
				bind:value={q}
				oninput={loadSoon}
			/>
		</div>
		<div class="table-wrap">
			<table>
				<thead>
					<tr>
						<th>Tier</th>
						<th>Player</th>
						<th>SteamID64</th>
						<th>Source</th>
						<th>Expires</th>
					</tr>
				</thead>
				<tbody>
					{#each rows as r (r.steamId)}
						{@const name = online[r.steamId] ?? r.name}
						<tr class={r.state === 'pending' || r.state === 'failed' ? 'opacity-70' : ''}>
							<td class="tabular"><b>{r.tier}</b></td>
							<td>
								<span class="inline-flex min-w-0 items-center gap-2.5">
									<span
										class="size-2 shrink-0 rounded-full {r.steamId in online
											? 'bg-ok ring-[3px] ring-ok/25'
											: 'bg-ink-700'}"
										title={r.steamId in online ? 'Playing now' : 'Not on the server right now'}
									></span>
									<a
										href="/server/{encodeURIComponent(serverId)}/players/{r.steamId}"
										data-sveltekit-preload-data="tap"
										class="truncate font-medium hover:text-accent hover:underline {name
											? ''
											: 'text-mist-400 italic'}"
										title="Open dossier">{name ?? 'Not seen here yet'}</a
									>
								</span>
							</td>
							<td class="font-mono text-[12.5px] text-mist-400">{r.steamId}</td>
							<td>
								{#if r.state === 'local'}
									<Badge title="Given outside the panel, which leaves it alone">local</Badge>
								{:else}
									<Badge tone={STATE_TONE[r.state]}
										>org{r.state === 'applied' ? '' : ` · ${r.state}`}</Badge
									>
									<!-- the group it comes from, for staff (null for everyone else) -->
									{#if r.group}<span class="ml-1 text-[12.5px] text-mist-400">{r.group}</span>{/if}
								{/if}
							</td>
							<td class="whitespace-nowrap text-mist-400"
								>{#if r.expiresAt}{fmtTime(r.expiresAt)}{:else}<span class="text-mist-600">—</span
									>{/if}</td
							>
						</tr>
					{:else}
						<tr
							><td colspan="5" class="py-6 text-center text-mist-600"
								>{loading ? 'Searching…' : 'Nobody matches that.'}</td
							></tr
						>
					{/each}
				</tbody>
			</table>
		</div>
		{#if rows.length < total}
			<div class="mt-3 text-center">
				<button class="btn btn-sm" disabled={loading} onclick={() => load(rows.length)}
					>Show more</button
				>
			</div>
		{/if}
		<p class="note">
			When the server is full, tier 1 is let in first, then tiers 2 to 5, then everyone else.
			Players with a reserved slot go ahead of them all. Tiers come from the organisation's
			{#if groupsHref}<a class="link" href={groupsHref}>groups</a>{:else}groups{/if}; a <Badge
				>local</Badge
			> one was given outside the panel, which leaves it alone.
		</p>
	</div>
{:else if takes && groupsHref && !loading}
	<div class="mt-4 panel">
		<span class="label-sm">Queue priority</span>
		<p class="text-[13px] text-mist-400">
			Nobody has a tier of the join queue here. A <a class="link" href={groupsHref}>group</a> can give
			its players one: when the server is full, tier 1 is let in first, then tiers 2 to 5, then everyone
			else.
		</p>
	</div>
{/if}
