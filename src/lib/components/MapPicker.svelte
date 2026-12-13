<script lang="ts">
	import { untrack } from 'svelte';
	import { rconGet, errorMessage } from '$lib/api';
	import { toast } from '$lib/toast.svelte';
	import {
		experiencesOn,
		expLabel,
		isMod,
		lightingLabel,
		lightingsOn,
		mapId,
		mapLabel,
		modifierChoices,
		sameMap,
		zoneLabel
	} from '$lib/format';
	import MapArt from './MapArt.svelte';
	import MapTeamSettings from './MapTeamSettings.svelte';
	import type { Catalog, CatalogItem, MapSelection } from '$lib/types';

	let {
		serverId,
		catalog,
		disabled = false,
		canManageTeams = false
	}: { serverId: string; catalog: Catalog; disabled?: boolean; canManageTeams?: boolean } = $props();

	let map = $state('');
	let mode = $state('');
	let lighting = $state('');
	let zone = $state('');
	let mods = $state<string[]>([]);
	let modes = $state<CatalogItem[]>([]);
	let modOptions = $state<CatalogItem[]>([]);
	let zones = $state<{ tag: string; display: string }[]>([]);
	/** the map whose game modes and modifiers are the ones listed */
	let listedFor = $state<string | null>(null);
	let seq = 0;

	// A map that takes only some of the lightings (Sabatulo) is offered those alone, and a lighting
	// it does not take gives way to one it does when the map is picked. A server that lists none of
	// them is offered its whole list rather than an empty one.
	let lightings = $derived.by(() => {
		const own = lightingsOn(map, catalog.lightings);
		return own.length ? own : catalog.lightings;
	});
	function fitLighting() {
		if (!lightings.some((l) => l.id === lighting)) lighting = lightings[0]?.id ?? '';
	}

	async function loadMap(keep?: Partial<MapSelection>) {
		const my = ++seq;
		const m = map;
		fitLighting();
		// A failed read leaves the picker on the server's whole list, which the page has already: an
		// empty one would send, or save in a rule, a map with no game mode.
		let failure = '';
		let [exps, alts] = await Promise.all([
			rconGet<{ experiences: CatalogItem[] }>(serverId, 'experiences', { map: m }).then(
				(d) => d.experiences,
				(err) => {
					failure = errorMessage(err);
					return experiencesOn(m, catalog.experiences);
				}
			),
			rconGet<{ alternators: { tag: string; display: string }[] }>(serverId, 'alternators', {
				map: m
			}).then(
				(d) => d.alternators,
				() => []
			)
		]);
		if (my !== seq) return;
		const read = !failure || exps.length > 0;
		if (!read) toast(failure, 'err');
		// The control zone of the entry being edited stays where the server lists none for its map.
		if (!alts.length && keep?.zoneAlternator && sameMap(keep.map ?? '', m))
			alts = [{ tag: keep.zoneAlternator, display: '' }];
		modes = exps.filter((x) => !isMod(x.id));
		// one box per modifier: a live server lists Limited Gear under two ids
		modOptions = modifierChoices(exps, keep?.experiences);
		zones = alts;
		listedFor = read ? m : null;
		const wanted = (keep?.experiences || []).find((i) => !isMod(i));
		mode = wanted && modes.some((x) => x.id === wanted) ? wanted : (modes[0]?.id ?? '');
		mods = (keep?.experiences || []).filter((i) => modOptions.some((x) => x.id === i));
		zone =
			keep?.zoneAlternator && zones.some((z) => z.tag === keep.zoneAlternator)
				? keep.zoneAlternator
				: '';
	}

	$effect(() => {
		untrack(() => {
			map = catalog.maps[0]?.id ?? '';
			lighting = catalog.lightings[0]?.id ?? '';
			void loadMap();
		});
	});

	export function selection(): MapSelection {
		return { map, experiences: [mode, ...mods].filter(Boolean), lighting, zoneAlternator: zone };
	}

	export async function setFrom(entry: Partial<MapSelection>) {
		// a live status has the map's name, the catalog its id
		const named = mapId(entry.map ?? '');
		if (catalog.maps.some((m) => m.id === named)) map = named;
		if (entry.lighting && catalog.lightings.some((l) => l.id === entry.lighting))
			lighting = entry.lighting;
		await loadMap(entry);
	}
</script>

<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
	<div class="sm:col-span-2 lg:col-span-4">
		<MapArt
			{map}
			{lighting}
			variant="wide"
			alt="{mapLabel(catalog, map)}, {lightingLabel(catalog, lighting)}"
		/>
	</div>
	<label class="block">
		<span class="label-sm">Map</span>
		<select class="input" bind:value={map} onchange={() => loadMap()} {disabled}>
			{#each catalog.maps as m (m.id)}<option value={m.id}>{mapLabel(catalog, m.id)}</option>{/each}
		</select>
	</label>
	<div>
		<label class="block">
			<span class="label-sm">Game mode</span>
			<select class="input" bind:value={mode} {disabled}>
				{#each modes as e (e.id)}<option value={e.id}>{e.display}</option>{/each}
			</select>
		</label>
		{#if map && listedFor === map && !modes.length}
			<p class="note text-warn">
				This server lists no game mode for {mapLabel(catalog, map)}.
			</p>
		{/if}
	</div>
	<div>
		<label class="block">
			<span class="label-sm">Time of day &amp; weather</span>
			<select class="input" bind:value={lighting} {disabled}>
				{#each lightings as l (l.id)}<option value={l.id}>{l.display}</option>{/each}
			</select>
		</label>
		{#if lightings.length < catalog.lightings.length}
			<p class="note">
				{mapLabel(catalog, map)} takes these {lightings.length} only.
			</p>
		{/if}
	</div>
	<label class="block">
		<span class="label-sm">Control zone</span>
		<select class="input" bind:value={zone} {disabled}>
			<option value="">Default</option>
			{#each zones as z (z.tag)}<option value={z.tag}>{z.display || zoneLabel(z.tag)}</option
				>{/each}
		</select>
	</label>
	<div class="sm:col-span-2 lg:col-span-4">
		<span class="label-sm">Modifications</span>
		<div class="flex flex-wrap gap-x-5 gap-y-2">
			{#each modOptions as e (e.id)}
				<label class="inline-flex items-center gap-2 text-[13px]">
					<input type="checkbox" value={e.id} bind:group={mods} {disabled} />
					{expLabel(catalog, e.id)}
				</label>
			{:else}
				<span class="text-mist-600">None for this map.</span>
			{/each}
		</div>
	</div>
</div>

{#if canManageTeams}<MapTeamSettings {serverId} selection={{ map, experiences: [mode, ...mods].filter(Boolean), lighting, zoneAlternator: zone }} disabled={disabled || !map || !mode} />{/if}
