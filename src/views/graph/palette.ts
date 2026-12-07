/**
 * The colours of the graph the user may choose (PROTOCOL 4, "Palette"): ready-made palettes, and each colour by hand
 * over the one chosen. A colour not set stays automatic: the theme's, or the Map's own scales. No Obsidian, no Pixi.
 */

export const SLOTS = {
	notes: 'Notes',
	others: 'Other works',
	selected: 'Selected, and what it cites',
	citing: 'Works citing it',
	links: 'Links and strings',
	region1: 'Region 1',
	region2: 'Region 2',
	region3: 'Region 3',
	region4: 'Region 4',
	region5: 'Region 5',
	region6: 'Region 6',
	region7: 'Region 7',
	region8: 'Region 8',
	yearOld: 'Oldest years',
	yearMiddle: 'Middle years',
	yearRecent: 'Recent years',
};
export type Slot = keyof typeof SLOTS;
const isSlot = (key: string): key is Slot => key in SLOTS;

export const REGION_SLOTS: readonly Slot[] = ['region1', 'region2', 'region3', 'region4', 'region5', 'region6', 'region7', 'region8'];
export const YEAR_SLOTS: readonly Slot[] = ['yearOld', 'yearMiddle', 'yearRecent'];

/** "#rrggbb" by slot. */
export type Colours = Partial<Record<Slot, string>>;

/** No palette colours the links and strings: they stay light on a dark theme and dark on a light one (owner). */
function preset(label: string, [notes, selected, citing]: string[], regions: string[], years: string[]): { label: string; colours: Colours } {
	const colours: Colours = {};
	const set = (slot: Slot, value: string | undefined) => {
		if (value) colours[slot] = value;
	};
	set('notes', notes);
	set('selected', selected);
	set('citing', citing);
	REGION_SLOTS.forEach((slot, i) => set(slot, regions[i]));
	YEAR_SLOTS.forEach((slot, i) => set(slot, years[i]));
	return { label, colours };
}

/** "Other works" is left to every palette's notes colour, blended with the background as in the automatic one. */
export const PALETTES = {
	automatic: { label: 'Automatic', colours: {} as Colours },
	// Okabe & Ito (2008), made to be told apart with any colour vision.
	okabe: preset('Okabe-Ito (colour-blind safe)', ['#56b4e9', '#e69f00', '#cc79a7'], ['#e69f00', '#56b4e9', '#009e73', '#f0e442', '#0072b2', '#d55e00', '#cc79a7', '#999999'], ['#0072b2', '#009e73', '#f0e442']),
	// P. Tol's "bright" scheme.
	bright: preset('Bright', ['#66ccee', '#ee6677', '#ccbb44'], ['#4477aa', '#ee6677', '#228833', '#ccbb44', '#66ccee', '#aa3377', '#ee7733', '#bbbbbb'], ['#4477aa', '#66ccee', '#ccbb44']),
	pastel: preset('Pastel', ['#a9c4eb', '#f2a65a', '#e59ac4'], ['#f4a6a6', '#f6c99f', '#efe29b', '#b7dca0', '#9ed9cf', '#a6c8ee', '#c3b2e8', '#eab0d5'], ['#a6c8ee', '#b7dca0', '#efe29b']),
	ocean: preset('Ocean', ['#4cc9f0', '#ffb703', '#f4845f'],['#2a9d8f', '#4cc9f0', '#4361ee', '#90be6d', '#00b4d8', '#7b6fd6', '#64dfb0', '#3a86c8'], ['#4361ee', '#2a9d8f', '#90e0b0']),
	ember: preset('Ember', ['#f4a261', '#4cc9f0', '#c77dff'],['#e76f51', '#f4a261', '#e9c46a', '#d64550', '#f77f00', '#c9547a', '#ffb4a2', '#bc7c3c'], ['#9d2b4b', '#e76f51', '#e9c46a']),
	graphite: preset('Graphite', ['#b4b4b4', '#e69f00', '#56b4e9'],['#8f8f8f', '#c4c4c4', '#707070', '#a9a9a9', '#dcdcdc', '#838383', '#b6b6b6', '#999999'], ['#6a6a6a', '#9c9c9c', '#d8d8d8']),
};
export type PaletteName = keyof typeof PALETTES;
const isPaletteName = (value: unknown): value is PaletteName => typeof value === 'string' && value in PALETTES;

export interface PaletteState {
	name: PaletteName;
	/** The colours changed by hand, kept for each palette: choosing another one loses none. */
	edits: Partial<Record<PaletteName, Colours>>;
}

export const defaultPalette = (): PaletteState => ({ name: 'automatic', edits: {} });

const isHex = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/** As saved, with what is not a palette, a slot or a colour left out. */
export function paletteFrom(stored: unknown): PaletteState {
	const { name, edits } = (stored ?? {}) as { name?: unknown; edits?: Record<string, Record<string, unknown>> };
	const kept: PaletteState['edits'] = {};
	for (const [palette, colours] of Object.entries(edits ?? {})) {
		if (isPaletteName(palette)) kept[palette] = Object.fromEntries(Object.entries(colours ?? {}).filter(([slot, value]) => isSlot(slot) && isHex(value)));
	}
	return { name: isPaletteName(name) ? name : 'automatic', edits: kept };
}

/** The colours set: the palette's, under those changed by hand. */
export const coloursOf = (state: PaletteState): Colours => ({ ...PALETTES[state.name].colours, ...state.edits[state.name] });
