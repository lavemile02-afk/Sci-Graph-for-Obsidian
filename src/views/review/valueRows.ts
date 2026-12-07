import type { ValueRow, WorkRows } from '../../core/sheetViews';
import { renderMarkup } from '../markup';

/** What the rows of the review do: a decision on one value, and opening the note at its quote. */
export interface RowActions {
	decide(row: ValueRow, status: 'established' | 'rejected'): void;
	open(row: ValueRow, event: MouseEvent): void;
}

/** The values of an extraction by work then section; each with its quote in the passage it comes from (extraction spec 5.2). */
export function renderGroups(el: HTMLElement, groups: readonly WorkRows[], actions: RowActions): void {
	const box = el.createDiv({ cls: 'sci-graph-values' });
	if (groups.length === 0) box.createDiv({ text: 'Nothing left to decide in this session.', cls: 'sci-graph-muted' });
	for (const work of groups) {
		box.createEl('h5', { text: work.label });
		for (const section of work.sections) {
			renderMarkup(box.createDiv({ cls: 'sci-graph-values-section' }), section.path);
			for (const row of section.rows) renderRow(box, row, actions);
		}
	}
}

function renderRow(el: HTMLElement, row: ValueRow, actions: RowActions): void {
	const line = el.createDiv({ cls: `sci-graph-value sci-graph-value-${row.status}` });
	const head = line.createDiv({ cls: 'sci-graph-value-head' });
	head.createSpan({ text: row.slot, cls: 'sci-graph-value-slot' });
	renderMarkup(head.createSpan(), row.text);
	if (row.quote) {
		const quote = line.createDiv({ cls: 'sci-graph-value-quote', attr: { title: 'Open the note at this quote' } });
		const { context } = row;
		if (context) quote.appendText(context.before);
		quote.createEl('mark', { text: context?.hit ?? row.quote });
		if (context) quote.appendText(context.after);
		quote.addEventListener('click', (event) => actions.open(row, event));
	}
	const bar = line.createDiv({ cls: 'sci-graph-value-bar' });
	const state = row.stale ? `${row.status}, out of date` : row.status;
	bar.createSpan({ text: state, cls: 'sci-graph-muted' });
	if (row.status === 'superseded') return;
	const button = (text: string, status: 'established' | 'rejected'): void => {
		const b = bar.createEl('button', { text });
		b.disabled = row.status === status;
		b.addEventListener('click', () => {
			b.disabled = true;
			actions.decide(row, status);
		});
	};
	button('Accept', 'established');
	button('Reject', 'rejected');
}

/** A concept the free labels of the sheets call for (extraction spec 3.4), as the review lists it. */
export interface ProposalLine {
	key: string;
	label: string;
	/** The labels of the works whose entities carry it. */
	works: string[];
}

export function renderProposals(el: HTMLElement, lines: readonly ProposalLine[], decide: (key: string, verdict: 'accepted' | 'rejected') => Promise<void>): void {
	if (lines.length === 0) return;
	const box = el.createDiv({ cls: 'sci-graph-episode sci-graph-proposed' });
	box.createDiv({ text: 'Proposed concepts', cls: 'sci-graph-episode-name' });
	box.createDiv({ text: 'Free labels that return in several works. Accepting one makes it a concept, without a note, and links the entities that carry it.', cls: 'sci-graph-muted' });
	for (const line of lines) {
		const row = box.createDiv({ cls: 'sci-graph-value' });
		row.createDiv({ text: `${line.label} · ${line.works.length} works`, cls: 'sci-graph-value-head' });
		row.createDiv({ text: line.works.join('; '), cls: 'sci-graph-muted' });
		const bar = row.createDiv({ cls: 'sci-graph-value-bar' });
		for (const [text, verdict] of [['Accept', 'accepted'], ['Reject', 'rejected']] as const) {
			const button = bar.createEl('button', { text });
			button.addEventListener('click', () => {
				button.disabled = true;
				void decide(line.key, verdict);
			});
		}
	}
}
