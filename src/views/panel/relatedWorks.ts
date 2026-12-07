import type { Closeness } from '../../analysis/closeness';
import { orderByCloseness } from '../../analysis/closeness';
import type { GraphIndex } from '../../core/graphIndex';
import { counts, WorkFile } from '../../core/model';
import { displayedText } from '../../core/priority';
import { workLabel } from '../../format/labels';

/** What the lists ask of the sheet. */
export interface RelatedHost {
	index: GraphIndex;
	language(): string;
	/** Null when there is neither vector nor map to rank by. */
	closeness(): Promise<Closeness | null>;
	openWork(work: WorkFile, event: MouseEvent): void;
}

export const SIMILAR_COUNT = 10;
export const FIRST_SHOWN = 10;
const MORE_STEP = 50;

const yearOf = (work: WorkFile): number | null => {
	const year = Number(displayedText(work.assertions, 'issued').slice(0, 4));
	return Number.isInteger(year) && year > 0 ? year : null;
};

/** The works this one cites (Earlier) and the works that cite it (Later), each once. */
export function citationsOf(index: GraphIndex, work: WorkFile): { earlier: WorkFile[]; later: WorkFile[] } {
	const earlier = new Map<string, WorkFile>();
	for (const a of work.assertions) {
		if (a.predicate !== 'cites' || !counts(a) || !a.object?.startsWith('work:')) continue;
		const target = index.resolve(a.object.slice('work:'.length));
		if (target && target.id !== work.id) earlier.set(target.id, target);
	}
	const later = new Map<string, WorkFile>();
	for (const { from } of index.citersOf(work.id)) {
		const citer = index.works.get(from);
		if (citer && citer.id !== work.id) later.set(citer.id, citer);
	}
	return { earlier: [...earlier.values()], later: [...later.values()] };
}

/** The Similar, Earlier and Later lists of a work, filled in `box` once the closeness is known; `current` says whether the sheet still shows this work. */
export async function renderRelated(box: HTMLElement, host: RelatedHost, work: WorkFile, current: () => boolean): Promise<void> {
	const closeness = await host.closeness();
	if (!current()) return;
	const { earlier, later } = citationsOf(host.index, work);
	const rank = (works: WorkFile[]): WorkFile[] => {
		const items = works.map((w) => ({ id: w.id, year: yearOf(w), work: w }));
		return orderByCloseness(work.id, items, closeness).map((i) => i.work);
	};
	const similar = closeness ? closeness.nearest(work.id, SIMILAR_COUNT).flatMap((r) => host.index.works.get(r.id) ?? []) : [];
	section(box, host, 'Similar', similar, () => {
		if (!closeness) return 'The map is needed to find similar works: compute it from the command palette.';
		return similar.length === 0 ? 'This work has no place on the map yet.' : closeness.source === 'map' ? 'By place on the map.' : null;
	});
	section(box, host, 'Earlier', rank(earlier), () => (earlier.length === 0 ? 'No cited work is known.' : null));
	section(box, host, 'Later', rank(later), () => (later.length === 0 ? 'No citing work is known.' : null));
}

/** A heading with its count, a muted line when there is something to say (or nothing to list), the entries, and "Show N more" past the first ten. */
function section(box: HTMLElement, host: RelatedHost, title: string, works: WorkFile[], note: () => string | null): void {
	const message = note();
	const el = box.createDiv({ cls: 'sci-graph-related-section' });
	el.createEl('h5', { text: `${title} (${works.length})` });
	if (message) el.createEl('p', { text: message, cls: 'sci-graph-muted' });
	if (works.length === 0) return;
	const list = el.createEl('ul', { cls: 'sci-graph-list sci-graph-related-list' });
	const language = host.language();
	const entry = (work: WorkFile): void => {
		const item = list.createEl('li', { cls: 'sci-graph-related-entry' });
		const link = item.createEl('a', { text: workLabel(work, language), cls: 'sci-graph-link', attr: { href: '#' } });
		link.addEventListener('click', (event) => {
			event.preventDefault();
			host.openWork(work, event);
		});
		const title = displayedText(work.assertions, 'title');
		if (title) item.createSpan({ text: title, cls: 'sci-graph-related-title' });
	};
	works.slice(0, FIRST_SHOWN).forEach(entry);
	if (works.length <= FIRST_SHOWN) return;
	// A much-cited work has thousands of citers: they come a page at a time, not all in one click.
	let shown = FIRST_SHOWN;
	const more = el.createEl('button', { cls: 'sci-graph-related-more' });
	const label = (): void => more.setText(`Show ${Math.min(MORE_STEP, works.length - shown)} more (${works.length - shown} left)`);
	label();
	more.addEventListener('click', () => {
		works.slice(shown, shown + MORE_STEP).forEach(entry);
		shown += MORE_STEP;
		if (shown >= works.length) more.remove();
		else label();
	});
}
