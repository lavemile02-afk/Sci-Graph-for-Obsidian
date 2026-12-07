import { Setting } from 'obsidian';
import { PaletteName, PALETTES, PaletteState, REGION_SLOTS, Slot, SLOTS, YEAR_SLOTS } from './palette';

/** What the palette's controls of the settings panel need of the view. */
export interface PaletteHost {
	palette(): PaletteState;
	/** The palette was changed: kept, and every graph takes it. */
	paletteChanged(): void;
	/** What a slot looks like now, set or automatic. */
	colourOf(slot: Slot): string;
}

const POINT_SLOTS: readonly Slot[] = ['notes', 'others', 'selected', 'citing', 'links'];

/** The "Colors" part of the settings panel: a ready-made palette, and each of its colours by hand. */
export function buildPalette(body: HTMLElement, host: PaletteHost, syncs: (() => void)[]): void {
	new Setting(body).setName('Colors').setDesc('Of every graph. A color changed by hand is kept with its palette.').setHeading();
	let select: HTMLSelectElement | null = null;
	// Under its name: beside it, the longest palette's name would cut it.
	new Setting(body).setName('Palette').setClass('sci-graph-setting-stacked').addDropdown((d) => {
		select = d.selectEl;
		d.addOptions(Object.fromEntries(Object.entries(PALETTES).map(([name, p]) => [name, p.label]))).onChange((value) => {
			host.palette().name = value as PaletteName;
			host.paletteChanged();
		});
	});
	const details = body.createEl('details', { cls: 'sci-graph-palette' });
	details.createEl('summary', { text: 'Edit the colors' });
	const swatches: [Slot, HTMLInputElement][] = [];
	const row = (name: string, desc: string, slots: readonly Slot[]) => {
		const setting = new Setting(details).setName(name).setDesc(desc);
		for (const slot of slots) {
			const input = setting.controlEl.createEl('input', { type: 'color', attr: { 'aria-label': SLOTS[slot] } });
			input.addEventListener('change', () => {
				const state = host.palette();
				(state.edits[state.name] ??= {})[slot] = input.value;
				host.paletteChanged();
			});
			swatches.push([slot, input]);
		}
	};
	for (const slot of POINT_SLOTS) row(SLOTS[slot], '', [slot]);
	row('Regions', 'Map colored by region: these in turn, around the map.', REGION_SLOTS);
	row('Years', 'Map colored by year: oldest, middle, recent.', YEAR_SLOTS);
	let reset: HTMLButtonElement | null = null;
	new Setting(details).addButton((b) => {
		reset = b.buttonEl;
		b.setButtonText('Reset this palette').onClick(() => {
			delete host.palette().edits[host.palette().name];
			host.paletteChanged();
		});
	});
	syncs.push(() => {
		const state = host.palette();
		if (select) select.value = state.name;
		if (reset) reset.disabled = Object.keys(state.edits[state.name] ?? {}).length === 0;
		// Reading the colours asks the theme: only while they are seen.
		if (details.open) for (const [slot, input] of swatches) input.value = host.colourOf(slot);
	});
	details.addEventListener('toggle', () => {
		if (details.open) for (const [slot, input] of swatches) input.value = host.colourOf(slot);
	});
}
