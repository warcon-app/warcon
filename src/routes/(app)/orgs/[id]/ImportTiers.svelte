<script lang="ts">
	// Players who were given a tier of the join queue outside the panel on a group's servers: a callout
	// with the count, and the owner's dialog to take them over into the group.
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { api, errorMessage } from '$lib/api';
	import { toast } from '$lib/toast.svelte';
	import { describeSync } from '$lib/lists';
	import Badge from '$lib/components/Badge.svelte';
	import Modal from '$lib/components/Modal.svelte';
	import { matches } from '$lib/table.svelte';
	import type { ListSyncSummary, SlotGroupView, TierCandidate } from '$lib/types';

	let { org, group }: { org: { id: string; name: string }; group: SlotGroupView } = $props();

	let candidates = $state<TierCandidate[]>([]);
	let total = $state(0);
	let importing = $state(false);
	let busy = $state(false);
	let picked = $state<Record<string, boolean>>({});
	let search = $state('');
	/** the candidates the dialog shows; Select all / none act on these */
	let shown = $derived(
		candidates.filter((c) =>
			matches(search, c.name, c.steamId, ...c.servers.map((s) => s.serverName))
		)
	);
	let chosen = $derived(candidates.filter((c) => picked[c.steamId]).map((c) => c.steamId));
	let path = $derived(
		`/api/orgs/${encodeURIComponent(org.id)}/slot-groups/${encodeURIComponent(group.id)}/import`
	);

	async function refresh() {
		try {
			({ candidates, total } = await api<{ candidates: TierCandidate[]; total: number }>(
				'GET',
				path
			));
		} catch (err) {
			console.warn('tiers outside the panel', err);
		}
	}
	$effect(() => {
		void path;
		untrack(() => void refresh());
	});

	function open() {
		picked = Object.fromEntries(candidates.map((c) => [c.steamId, true]));
		search = '';
		importing = true;
	}
	async function run() {
		if (!chosen.length) return;
		busy = true;
		try {
			const res = await api<{ imported: number; sync: ListSyncSummary }>('POST', path, {
				steamIds: chosen
			});
			toast(describeSync(res.sync, `Took ${res.imported} into ${group.name}.`), 'ok', 8000);
			importing = false;
			await invalidateAll();
			await refresh();
		} catch (err) {
			toast(errorMessage(err), 'err');
		} finally {
			busy = false;
		}
	}
</script>

{#if total}
	<div class="callout mb-4 flex flex-wrap items-center gap-3">
		<span
			><b>{total} player{total === 1 ? '' : 's'}</b>
			{total === 1 ? 'was' : 'were'} given queue priority outside the panel on {group.everyServer
				? 'your servers'
				: "this group's servers"}. Take them into {group.name} to manage it from here.</span
		>
		<button class="ml-auto btn btn-sm" onclick={open}>Review and import</button>
	</div>
{/if}

{#if importing}
	<Modal title="Import into {group.name}" wide onclose={() => (importing = false)}>
		<p class="mb-3 text-[13px] text-mist-400">
			These players have queue priority that the panel did not give. Importing puts them in {group.name},
			so they are in tier {group.tier} on every server it is for, and lose it when they leave the group.
			{#if total > candidates.length}The first {candidates.length} of {total} are shown; the rest follow
				once these are in.{/if}
		</p>
		{#if candidates.length > 5}
			<input
				class="mb-3 input w-full sm:w-72"
				type="search"
				placeholder="Filter by name, SteamID, server…"
				aria-label="Filter players"
				bind:value={search}
			/>
		{/if}
		<div class="max-h-[50vh] table-wrap overflow-y-auto">
			<table>
				<thead>
					<tr>
						<th></th>
						<th>Player</th>
						<th>Tier now</th>
					</tr>
				</thead>
				<tbody>
					{#each shown as c (c.steamId)}
						<tr>
							<td
								><input
									type="checkbox"
									aria-label="Import {c.name || c.steamId}"
									bind:checked={picked[c.steamId]}
								/></td
							>
							<td>
								<span class="font-medium">{c.name || c.steamId}</span>
								{#if c.name}<div class="font-mono text-[12px] text-mist-600">{c.steamId}</div>{/if}
								{#if c.inGroup}<div class="text-[12px] text-mist-400">
										in the group already
									</div>{/if}
							</td>
							<td>
								<span class="inline-flex flex-wrap gap-1">
									{#each c.servers as s (s.serverId)}<Badge>{s.serverName} · {s.tier}</Badge>{/each}
								</span>
							</td>
						</tr>
					{:else}
						<tr><td colspan="3" class="py-6 text-center text-mist-600">Nobody matches.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
		<div class="mt-4 flex flex-wrap justify-end gap-2">
			<button
				type="button"
				class="mr-auto btn"
				onclick={() => {
					const all = shown.every((c) => picked[c.steamId]);
					const next = { ...picked };
					for (const c of shown) next[c.steamId] = !all;
					picked = next;
				}}>{shown.every((c) => picked[c.steamId]) ? 'Select none' : 'Select all'}</button
			>
			<button type="button" class="btn" data-close onclick={() => (importing = false)}
				>Cancel</button
			>
			<button type="button" class="btn btn-primary" disabled={busy || !chosen.length} onclick={run}
				>Import {chosen.length}</button
			>
		</div>
	</Modal>
{/if}
