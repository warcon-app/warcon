// Where the reserved slot a rule hands out goes (a Seeding reward's, a claimed Bounty's): this
// server's own reserved list, the organisation's, or one of the organisation's reserved-slot
// groups. The settings only: no database here. Whether the group named is one of the
// organisation's is checked when the rule is saved and again when a slot is written
// (slot-groups.ts), never taken from the settings.
import { ApiError } from './http';

export type SlotScope = 'server' | 'org' | 'group';

/** Where a slot goes, as the settings hold it; `groupId` only with 'group'. */
export interface SlotTarget {
	scope: SlotScope;
	groupId?: string;
}

/** The scope a rule's settings name; anything else is `fallback`, as before groups could be named. */
export const slotScopeOf = (c: unknown, fallback: 'server' | 'org'): SlotScope => {
	const scope = c && typeof c === 'object' ? (c as Record<string, unknown>).scope : undefined;
	return scope === 'server' || scope === 'org' || scope === 'group' ? scope : fallback;
};

/** The group a rule's settings name; '' when they name none. */
export const slotGroupIdOf = (c: unknown): string => {
	const id = c && typeof c === 'object' ? (c as Record<string, unknown>).groupId : undefined;
	return typeof id === 'string' ? id.trim().slice(0, 64) : '';
};

/**
 * A rule's slot settings as they are stored: a slot in a group names the group, and nothing else
 * carries a group's id.
 */
export function validateSlotTarget(c: unknown, fallback: 'server' | 'org'): SlotTarget {
	const scope = slotScopeOf(c, fallback);
	if (scope !== 'group') return { scope };
	const groupId = slotGroupIdOf(c);
	if (!groupId) throw new ApiError(400, 'Choose the reserved-slot group the slots go in.');
	return { scope, groupId };
}

/** The same, from settings already stored (a queued action's included): no group named is no group. */
export const slotTargetOf = (c: unknown, fallback: 'server' | 'org'): SlotTarget => {
	const scope = slotScopeOf(c, fallback);
	return scope === 'group' ? { scope, groupId: slotGroupIdOf(c) } : { scope };
};

/** Said of a rule whose group is no longer one of its organisation's: on the rule and on a slot not written. */
export const SLOT_GROUP_GONE =
	'The reserved-slot group this rule gives its slots in is gone. Choose where its slots go.';
