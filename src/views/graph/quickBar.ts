import { setTooltip } from 'obsidian';
import { type LayoutStyle, LAYOUT_STYLES } from '../../workers/layout';
import { type Side, SIDES } from './graphModel';
import type { PanelHost } from './panels';

/** The controls used all the time, on the graph beside the menu icons: the style, how many works are visible. Each keeps this one place. */
export function buildQuickBar(parent: HTMLElement, host: PanelHost, syncs: (() => void)[]): void {
	const bar = parent.createDiv({ cls: 'sci-graph-quick' });

	// Two rows: the slider, then the style menu under the slider, as wide as it.
	const top = bar.createDiv({ cls: 'sci-graph-quick-row' });

	// Not Obsidian's slider component, which prints its raw value beside it: the tooltip says what it means.
	const range = top.createEl('input', { type: 'range', cls: 'slider sci-graph-quick-visible', attr: { min: '0', max: '100', step: '0.5' } });
	const describe = () => setTooltip(range, host.visibleSummary());
	range.addEventListener('input', () => {
		host.setPercent(Number(range.value));
		describe();
	});

	const select = bar.createEl('select', { cls: 'dropdown sci-graph-quick-style', attr: { 'aria-label': 'Style' } });
	for (const [value, name] of Object.entries(LAYOUT_STYLES)) select.createEl('option', { value, text: name });
	select.addEventListener('change', () => host.setStyle(select.value as LayoutStyle));

	// The Map only: which works it shows, hiding the others where they are.
	const side = bar.createEl('select', { cls: 'dropdown sci-graph-quick-side', attr: { 'aria-label': 'Cited or citing works' } });
	for (const [value, name] of Object.entries(SIDES)) side.createEl('option', { value, text: name });
	side.addEventListener('change', () => host.setSide(side.value as Side));

	syncs.push(() => {
		side.toggleClass('is-hidden', host.style() !== 'map');
		side.value = host.side();
		select.value = host.style();
		if (range.doc.activeElement !== range) range.value = String(host.percent());
		describe();
	});
}
