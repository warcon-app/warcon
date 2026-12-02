<script lang="ts">
	// The organisation's names in chat: what its servers' rules call each weather, the game mode and
	// each modifier in game (a Map vote's maps, a Chat command's {next_weather} and {next_mode}),
	// in place of the game's English. A box per name, blank for the game's own; saved together.
	// Owners only, as the page.
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import { api, errorMessage } from '$lib/api';
	import { fmtAgo, fmtTime } from '$lib/format';
	import { toast } from '$lib/toast.svelte';
	import { oneLine } from '$lib/saved-messages';
	import {
		chatNameRows,
		chatNamesKey,
		cleanChatNames,
		MAX_CHAT_NAME,
		modeLine,
		modifierNames,
		weatherName,
		type ChatNameGroup,
		type ChatNameRow,
		type ChatNames
	} from '$lib/chat-names';

	let {
		org,
		names,
		savedAt,
		savedBy
	}: {
		org: { id: string };
		names: ChatNames;
		savedAt: string | null;
		savedBy: string | null;
	} = $props();

	const GROUPS: { group: ChatNameGroup; title: string }[] = [
		{ group: 'weather', title: 'Weather' },
		{ group: 'modes', title: 'Game mode' },
		{ group: 'modifiers', title: 'Modifiers' }
	];

	type Row = ChatNameRow & { value: string };
	const rowsOf = (saved: ChatNames): Row[] =>
		chatNameRows(saved).map((r) => ({
			...r,
			value: Object.hasOwn(saved[r.group], r.key) ? saved[r.group][r.key] : ''
		}));

	let rows = $state<Row[]>(untrack(() => rowsOf(names)));
	// Back to what is saved when that changes, not whenever the page reloads its data, which would
	// throw away what is being typed.
	let shown = untrack(() => chatNamesKey(names));
	$effect(() => {
		const now = chatNamesKey(names);
		if (now === shown) return;
		shown = now;
		rows = rowsOf(names);
	});

	/** What Save sends: each group's names by id, a blank box left out (the game's name). */
	let sent = $derived.by(() => {
		const out: Record<ChatNameGroup, Record<string, string>> = {
			weather: {},
			modes: {},
			modifiers: {}
		};
		for (const r of rows) {
			const name = oneLine(r.value, MAX_CHAT_NAME);
			if (name) out[r.group][r.key] = name;
		}
		return out;
	});
	let checked = $derived.by((): { names: ChatNames; problem: string } => {
		try {
			return { names: cleanChatNames(sent), problem: '' };
		} catch (err) {
			return { names: names, problem: (err as Error).message };
		}
	});
	// by what they say: the database gives the names back in an order of its own
	let changed = $derived(chatNamesKey(sent) !== chatNamesKey(names));
	let count = $derived(Object.values(sent).reduce((n, g) => n + Object.keys(g).length, 0));
	let busy = $state(false);

	/** How a Map vote and a next-map reply read with the names as typed. */
	let example = $derived.by(() => {
		const n = checked.names;
		return {
			vote: `!1 Sabatulo (${weatherName(n, 'DayLateRain')}) · !2 Ozeti (${modifierNames(n, ['KOTH_InfantryOnly']).join(', ')}, ${weatherName(n, 'DayEarlyFog')})`,
			next: `Sabatulo, ${weatherName(n, 'DayLateRain')}, ${modeLine(n, ['Moscow_KOTH_01', 'KOTH_LimitedGear'])} · Ozeti, ${weatherName(n, 'DayClear')}, ${modeLine(n, ['Madrid_KOTH_01'])}`
		};
	});

	async function save() {
		if (busy || checked.problem || !changed) return;
		busy = true;
		try {
			await api('PATCH', `/api/orgs/${encodeURIComponent(org.id)}`, { chatNames: sent });
			toast('Names in chat updated.', 'ok');
			await invalidateAll();
		} catch (err) {
			toast(errorMessage(err), 'err');
		} finally {
			busy = false;
		}
	}
</script>

<div class="panel">
	<span class="label-sm">Names in chat</span>
	<p class="note mt-0 mb-4 max-w-[900px]">
		What the panel calls each weather, the game mode and each modifier in the lines its rules say on
		your servers: a Map vote's maps, its result's {'{weather}'}, and a Chat command's
		{'{next_weather}'} and {'{next_mode}'}. {'{next_mode}'} gives the modifiers, or the game mode where
		there are none, so King of the Hill is what a plain match is called. Only the words in chat change:
		the servers play the same maps, weather and modes, and the panel's own pages keep the game's names.
		Leave a box blank for the game's name.
	</p>

	<form
		onsubmit={(e) => {
			e.preventDefault();
			void save();
		}}
	>
		<div class="grid gap-x-8 gap-y-5 lg:grid-cols-3">
			{#each GROUPS as g (g.group)}
				<fieldset class="min-w-0">
					<legend class="field-label">{g.title}</legend>
					<div class="space-y-1.5">
						{#each rows as row (row.group + ' ' + row.key)}
							{#if row.group === g.group}
								<label
									class="grid grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] items-center gap-2 text-[13px]"
								>
									<span class="truncate text-mist-400" title={row.key}>{row.label ?? row.game}</span
									>
									<input
										class="input"
										type="text"
										placeholder={row.game}
										maxlength={MAX_CHAT_NAME}
										aria-label="{g.title}: {row.label ?? row.game}"
										bind:value={row.value}
									/>
								</label>
							{/if}
						{/each}
					</div>
				</fieldset>
			{/each}
		</div>

		<div class="mt-5 rounded-ctl border border-black bg-ink-950 px-3 py-2 text-[13px]">
			<div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
				<span class="caps text-accent">A Map vote reads</span>
				<span class="min-w-0 font-mono text-[12.5px] break-words">{example.vote}</span>
			</div>
			<div class="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
				<span class="caps text-accent">Up next reads</span>
				<span class="min-w-0 font-mono text-[12.5px] break-words">{example.next}</span>
			</div>
		</div>

		<div class="mt-4 flex flex-wrap items-center gap-2 border-t border-white/5 pt-3.5">
			<span class="text-[12.5px] {checked.problem ? 'text-danger' : 'text-mist-400'}">
				{#if checked.problem}
					{checked.problem}
				{:else}
					{count ? `${count} named` : "The game's names"}
					{#if savedAt}
						· last saved <span title={fmtTime(savedAt)}>{fmtAgo(savedAt)}</span>
						{#if savedBy}by {savedBy}{/if}
					{/if}
				{/if}
			</span>
			<span class="ml-auto inline-flex flex-wrap justify-end gap-2">
				<button
					type="button"
					class="btn btn-ghost"
					disabled={busy || !changed}
					onclick={() => (rows = rowsOf(names))}>Undo changes</button
				>
				<button
					type="submit"
					class="btn btn-primary"
					disabled={busy || !!checked.problem || !changed}>Save</button
				>
			</span>
		</div>
	</form>
</div>
