/** A palette laid over the theme, and the colour each of its slots has, set or not. No Obsidian, no Pixi. */
import { hexColor, mixColor } from './colors';
import { automaticRegion, isDark, yearColor } from './mapColors';
import { Colours, REGION_SLOTS, Slot, YEAR_SLOTS } from './palette';
import type { Theme, ThemeColor } from './theme';

const number = (hex: string): number => Number.parseInt(hex.slice(1), 16);

/** How far works outside the literature notes go toward the background. */
export const OUTSIDE_BLEND = 0.5;

/**
 * The theme with the colours set. The Map's regions and the years keep their own scales unless one of their colours is
 * set: then the others of the group take the automatic ones nearest to what they had.
 */
export function applyPalette(theme: Theme, colours: Colours): Theme {
	const dark = isDark(theme.background.color);
	const over = (base: ThemeColor, slot: Slot): ThemeColor => {
		const value = colours[slot];
		return value ? { color: number(value), alpha: base.alpha } : base;
	};
	const node = over(theme.node, 'notes');
	const outside = colours.others ? over(theme.outside, 'others') : colours.notes ? { color: mixColor(node.color, theme.background.color, OUTSIDE_BLEND), alpha: theme.outside.alpha } : theme.outside;
	const any = (slots: readonly Slot[]) => slots.some((slot) => colours[slot]);
	const all = (slots: readonly Slot[]) => slots.map((slot) => number(colours[slot] ?? automaticColour(theme, dark, slot)));
	return {
		...theme,
		node,
		outside,
		focused: over(theme.focused, 'selected'),
		incoming: over(theme.incoming, 'citing'),
		line: over(theme.line, 'links'),
		strings: colours.links ? number(colours.links) : undefined,
		regions: any(REGION_SLOTS) ? all(REGION_SLOTS) : undefined,
		years: any(YEAR_SLOTS) ? all(YEAR_SLOTS) : undefined,
	};
}

/** What a slot looks like when nothing sets it, from the theme alone. */
function automaticColour(theme: Theme, dark: boolean, slot: Slot): string {
	const region = REGION_SLOTS.indexOf(slot);
	if (region >= 0) return hexColor(automaticRegion(region, REGION_SLOTS.length, dark));
	const year = YEAR_SLOTS.indexOf(slot);
	if (year >= 0) return hexColor(yearColor(year / (YEAR_SLOTS.length - 1), dark));
	const own: Partial<Record<Slot, ThemeColor>> = { notes: theme.node, others: theme.outside, selected: theme.focused, citing: theme.incoming, links: theme.line };
	return hexColor((own[slot] ?? theme.node).color);
}

/** What the panel shows in a slot's picker: the colour set, else the automatic one. */
export function slotColour(theme: Theme, colours: Colours, slot: Slot): string {
	if (colours[slot]) return colours[slot];
	// "Other works" follows the notes' colour when only that one is set.
	if (slot === 'others') return hexColor(applyPalette(theme, colours).outside.color);
	return automaticColour(theme, isDark(theme.background.color), slot);
}
