import type { MarkedValue, SheetPanel } from '../../core/sheetViews';
import type { ValueAnchor } from '../../core/sheets';
import { renderMarkup } from '../markup';

/** Opens the note at the quote of a value. */
export type OpenQuote = (anchor: ValueAnchor, event: MouseEvent) => void;

const ROLE_NAMES: Record<string, string> = {
	context: 'Context',
	objective: 'Objective',
	method: 'Method',
	'site-data': 'Site and data',
	result: 'Results',
	interpretation: 'Interpretation',
	limitation: 'Limitations',
	recommendation: 'Recommendations',
	other: 'Other',
};

const FACET_NAMES: Record<string, string> = {
	object: 'Objects studied',
	place: 'Places',
	period: 'Periods',
	process: 'Phenomena and processes',
	property: 'Properties and variables',
	method: 'Methods, instruments and models',
	concept: 'Concepts',
	other: 'Other',
};

/**
 * What the sections of a work's note said, as accepted or still suggested (extraction spec 3.5): study type,
 * questions and limits, summaries by role in the order of the note, entities by facet. A value's quote shows when
 * the pointer rests on it, and as a line under it when it is clicked, with a link that opens the note there.
 */
export function renderSheetPanel(el: HTMLElement, panel: SheetPanel, open: OpenQuote): void {
	const box = el.createDiv({ cls: 'sci-graph-extraction' });
	box.createEl('h5', { text: 'Extracted from the note' });
	if (panel.studyType) {
		const line = box.createDiv({ cls: 'sci-graph-extraction-line' });
		line.createSpan({ text: 'Study type: ' });
		renderValue(line, panel.studyType, open);
	}
	renderList(box, 'Research questions', panel.questions, open);
	renderList(box, 'Limits', panel.limits, open);
	if (panel.summaries.length > 0) box.createEl('h6', { text: 'Summaries' });
	for (const { role, items } of panel.summaries) {
		box.createDiv({ text: ROLE_NAMES[role] ?? role, cls: 'sci-graph-extraction-group' });
		const list = box.createEl('ul', { cls: 'sci-graph-list' });
		for (const item of items) {
			const li = list.createEl('li');
			if (item.path) renderMarkup(li.createDiv({ cls: 'sci-graph-muted' }), item.path);
			renderValue(li, item, open);
		}
	}
	if (panel.entities.length > 0) box.createEl('h6', { text: 'Entities' });
	for (const { facet, items } of panel.entities) renderList(box, FACET_NAMES[facet] ?? facet, items, open, true);
}

function renderList(el: HTMLElement, title: string, items: readonly MarkedValue[], open: OpenQuote, group = false): void {
	if (items.length === 0) return;
	if (group) el.createDiv({ text: title, cls: 'sci-graph-extraction-group' });
	else el.createEl('h6', { text: title });
	const list = el.createEl('ul', { cls: 'sci-graph-list' });
	for (const item of items) renderValue(list.createEl('li'), item, open);
}

/** The value with its mark (suggested or established); its quote is the title, and a click shows it. */
function renderValue(el: HTMLElement, value: MarkedValue, open: OpenQuote): void {
	const line = el.createSpan({ cls: 'sci-graph-extraction-value' });
	const text = line.createSpan();
	renderMarkup(text, value.text);
	line.createSpan({ text: value.established ? 'established' : 'suggested', cls: `sci-graph-extraction-mark sci-graph-extraction-${value.established ? 'established' : 'suggested'}` });
	if (!value.quote) return;
	const { quote, anchor } = value;
	text.addClass('sci-graph-extraction-has-quote');
	text.setAttr('title', quote);
	let shown: HTMLElement | null = null;
	text.addEventListener('click', () => {
		if (shown) {
			shown.remove();
			shown = null;
			return;
		}
		shown = el.createDiv({ cls: 'sci-graph-extraction-quote' });
		shown.createSpan({ text: `“${quote}” ` });
		if (anchor) shown.createEl('a', { text: 'Open in the note', attr: { href: '#' } }).addEventListener('click', (event) => {
			event.preventDefault();
			open(anchor, event);
		});
	});
}
