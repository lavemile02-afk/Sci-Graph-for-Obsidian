import { debounce, setIcon, Setting, SliderComponent } from 'obsidian';
import type { LayoutStyle } from '../../workers/layout';
import { buildQuickBar } from './quickBar';
import { buildGroups, GroupHost } from './groupPanel';
import { buildPalette, PaletteHost } from './palettePanel';
import type { GraphFilters, Side } from './graphModel';
import { COLOR_BY, type ColorBy } from './graphHost';
import { MAP_POINTS } from './mapDetail';

/** Which controls of the panels the view reads and changes. */
export interface PanelHost extends GroupHost, PaletteHost {
	readonly container: HTMLElement;
	style(): LayoutStyle;
	setStyle(style: LayoutStyle): void;
	percent(): number;
	setPercent(percent: number): void;
	visibleSummary(): string;
	side(): Side;
	setSide(side: Side): void;
	filters(): GraphFilters;
	/** A filter changed: the graph is built again. */
	filtersChanged(): void;
	hideIsolated(): boolean;
	setHideIsolated(on: boolean): void;
	setFilterText(text: string): void;
	labelSlider(): number;
	setLabelSlider(value: number): void;
	forces(): { repel: number; linkDistance: number };
	forcesChanged(): void;
	restartLayout(): void;
	pointScale(): number;
	setPointScale(scale: number): void;
	points(): string;
	setPoints(choice: string): void;
	colorBy(): ColorBy;
	setColorBy(value: ColorBy): void;
	yearRange(): [number, number] | null;
	yearLimit(): number | null;
	setYearLimit(year: number | null): void;
	fit(): void;
	toggleReadingList(): void;
	panelChanged(): void;
	playIdle(): void;
}

const EDGE_SOURCES: [string, string][] = [['bibliography', 'Reference lists'], ['openalex', 'OpenAlex'], ['crossref', 'Crossref'], ['user', 'You'], ['agent', 'Agents']];
const WORK_SOURCES: [string, string][] = [['bibliography', 'Reference lists'], ['note', 'Notes'], ['openalex', 'OpenAlex'], ['crossref', 'Crossref'], ['user', 'You'], ['agent', 'Agents']];

/** What refreshes the controls that depend on the graph shown. */
export interface Panels {
	sync(): void;
	insetOf(width: number): number;
}

/** The column of buttons at the right of the graph, and the two panels it opens. */
export function buildPanels(host: PanelHost): Panels {
	const side = host.container.createDiv({ cls: 'sci-graph-side' });
	const toolbar = side.createDiv({ cls: 'sci-graph-toolbar' });
	const button = (icon: string, label: string) => {
		const el = toolbar.createDiv({ cls: 'clickable-icon', attr: { 'aria-label': label } });
		setIcon(el, icon);
		return el;
	};
	const settingsButton = button('settings', 'Open graph settings');
	const displayButton = button('shapes', 'Open display');
	button('maximize', 'Fit the graph to the view').addEventListener('click', () => host.fit());
	button('list-ordered', 'Reading list').addEventListener('click', () => host.toggleReadingList());
	const makePanel = () => side.createDiv({ cls: 'sci-graph-controls is-collapsed' });
	const settingsPanel = makePanel();
	const displayPanel = makePanel();
	const panels = [
		{ panel: settingsPanel, button: settingsButton, icon: 'settings' },
		{ panel: displayPanel, button: displayButton, icon: 'shapes' },
	];
	const setOpen = (which: HTMLElement | null) => {
		for (const p of panels) {
			const open = p.panel === which;
			p.panel.toggleClass('is-collapsed', !open);
			setIcon(p.button, open ? 'x' : p.icon);
			p.button.toggleClass('is-active', open);
		}
		// For the style sheet: in a narrow view an open panel takes the quick bar's room.
		side.toggleClass('has-open-panel', which !== null);
		host.panelChanged();
	};
	for (const p of panels) p.button.addEventListener('click', () => setOpen(p.panel.hasClass('is-collapsed') ? p.panel : null));
	// On the view, not its document: it follows the view into a detached window.
	host.container.addEventListener(
		'pointerdown',
		(e: PointerEvent) => {
			const target = e.target as Node | null;
			if (!target || toolbar.contains(target)) return;
			if (panels.some((p) => !p.panel.hasClass('is-collapsed') && !p.panel.contains(target))) setOpen(null);
		},
		{ capture: true },
	);

	const syncs: (() => void)[] = [];
	// After the panels: in the row it sits left of them, so an open panel never covers it.
	buildQuickBar(side, host, syncs);
	buildSettings(settingsPanel, host, syncs);
	buildDisplay(displayPanel, host, syncs, () => setOpen(null));
	for (const item of [...settingsPanel.querySelectorAll<HTMLElement>('.setting-item'), ...displayPanel.querySelectorAll<HTMLElement>('.setting-item')]) {
		if (item.querySelector('.setting-item-description')?.textContent?.trim()) item.addClass('sci-graph-setting-stacked');
	}
	return {
		sync: () => {
			for (const sync of syncs) sync();
		},
		insetOf: (width) => {
			const open = panels.find((p) => !p.panel.hasClass('is-collapsed'));
			const bar = toolbar.offsetWidth;
			return open && open.panel.offsetWidth + bar < width / 2 ? open.panel.offsetWidth + bar + 16 : bar;
		},
	};
}

function checks(parent: Setting, list: [string, string][], choices: () => Record<string, boolean>, changed: () => void): void {
	for (const [source, name] of list) {
		const label = parent.controlEl.createEl('label', { cls: 'sci-graph-choice' });
		const box = label.createEl('input', { type: 'checkbox' });
		box.checked = choices()[source] !== false;
		label.appendText(name);
		box.addEventListener('change', () => {
			choices()[source] = box.checked;
			changed();
		});
	}
}

function buildSettings(body: HTMLElement, host: PanelHost, syncs: (() => void)[]): void {
	const changed = debounce(() => host.filtersChanged(), 600, true);
	new Setting(body).setName('Filter').addSearch((search) => search.setPlaceholder('Author, year or title').onChange((value) => host.setFilterText(value.trim().toLowerCase())));
	new Setting(body).setName('Minimum citations').setDesc('For a work without a note to be shown.').addSlider((s) => {
		s.setLimits(1, 10, 1).setValue(host.filters().minCitations).onChange((value) => {
			host.filters().minCitations = value;
			changed();
		});
	});
	const citing = new Setting(body).setName('Works citing your notes').setDesc('Works that a catalogue says cite your literature notes.').addToggle((t) => t.setValue(host.filters().citingWorks).onChange((on) => {
		host.filters().citingWorks = on;
		host.filtersChanged();
	}));
	// The Map always holds them: its own control, beside the style, hides them.
	syncs.push(() => citing.settingEl.toggleClass('is-hidden', host.style() === 'map'));
	new Setting(body).setName('Hide works without citations').setDesc('Those that cite none of the works shown and are cited by none.').addToggle((t) => t.setValue(host.hideIsolated()).onChange((on) => host.setHideIsolated(on)));
	checks(new Setting(body).setName('Citations from').setDesc('Where the citations drawn are stated.'), EDGE_SOURCES, () => host.filters().edgeSources, changed);
	const status = new Setting(body).setName('Citations that are').setDesc('Accepted or proposed by a source.');
	checks(status, [['established', 'Established'], ['suggested', 'Suggested']], () => host.filters().statuses, changed);
	checks(new Setting(body).setName('Works known from').setDesc('Works without a note, by what says what they are.'), WORK_SOURCES, () => host.filters().workSources, changed);
	buildGroups(body, host);
	buildPalette(body, host, syncs);
	new Setting(body).setName('Labels').setDesc('Far left, only the largest works are named; far right, small ones too, when close enough.').addSlider((s) => s.setLimits(0, 100, 1).setValue(host.labelSlider()).onChange((value) => host.setLabelSlider(value)));
	// The Map has no forces: none of them is shown there.
	const force = (name: string, min: number, max: number, step: number, key: 'repel' | 'linkDistance') => {
		const setting = new Setting(body).setName(name).addSlider((s) => {
			s.setLimits(min, max, step).setValue(host.forces()[key]).onChange((value) => {
				host.forces()[key] = value;
				host.forcesChanged();
			});
		});
		syncs.push(() => setting.settingEl.toggleClass('is-hidden', host.style() === 'map'));
	};
	force('Repel force', 10, 300, 10, 'repel');
	force('Link distance', 20, 200, 10, 'linkDistance');
	const restart = new Setting(body).addButton((b) => b.setButtonText('Restart layout').onClick(() => host.restartLayout()));
	syncs.push(() => restart.settingEl.toggleClass('is-hidden', host.style() === 'map'));
}

function buildDisplay(body: HTMLElement, host: PanelHost, syncs: (() => void)[], close: () => void): void {
	let point: SliderComponent | null = null;
	let syncing = false;
	new Setting(body).setName('Point size').setDesc('For this style.').addSlider((s) => {
		point = s;
		s.setLimits(0.25, 3, 0.05).setValue(host.pointScale()).onChange((value) => {
			if (!syncing) host.setPointScale(value);
		});
	});
	let points: HTMLSelectElement | null = null;
	const detail = new Setting(body).setName('Points before zooming').setDesc('Large maps: how many works without a note are drawn before zooming in. Fewer is lighter for a slower computer.').addDropdown((d) => {
		points = d.selectEl;
		d.addOptions(MAP_POINTS).setValue(host.points()).onChange((value) => host.setPoints(value));
	});
	syncs.push(() => {
		detail.settingEl.toggleClass('is-hidden', host.style() !== 'map');
		if (points) points.value = host.points();
	});
	let colorBy: HTMLSelectElement | null = null;
	new Setting(body).setName('Color by').setDesc('For this style. Region needs a map; until there is one, the color groups are used.').addDropdown((d) => {
		colorBy = d.selectEl;
		d.addOptions(COLOR_BY).setValue(host.colorBy()).onChange((value) => host.setColorBy(value as ColorBy));
	});
	syncs.push(() => {
		if (colorBy) colorBy.value = host.colorBy();
	});
	const timeline = new Setting(body).setName('Timeline').setDesc('All years.');
	let year: SliderComponent | null = null;
	let movingYear = false;
	const describe = (limit: number | null) => timeline.setDesc(limit === null ? 'All years.' : `Published up to ${limit}.`);
	timeline.addSlider((s) => {
		year = s;
		s.setLimits(1900, 2030, 1).onChange((value) => {
			if (movingYear) return;
			const last = host.yearRange()?.[1];
			const limit = value === last ? null : value;
			host.setYearLimit(limit);
			describe(limit);
		});
	});
	syncs.push(() => {
		syncing = true;
		point?.setValue(host.pointScale());
		syncing = false;
		const range = host.yearRange();
		if (!range) return;
		year?.setLimits(range[0], range[1], 1);
		// (`setValue` fires `onChange`, as a user's move would.)
		movingYear = true;
		year?.setValue(host.yearLimit() ?? range[1]);
		movingYear = false;
	});
	new Setting(body)
		.setName('Idle animation')
		.setDesc('Pulses of colour run along the links. A click on the graph stops it; switch and delay in the plugin settings.')
		.addButton((b) => b.setButtonText('Play').onClick(() => {
			close();
			host.playIdle();
		}));
}
