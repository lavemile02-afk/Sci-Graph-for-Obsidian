import { debounce, Menu, Notice, setIcon, setTooltip } from 'obsidian';
import { filterReadingList, ReadingRow, ReadingSide } from '../../analysis/readingList';
import { breather } from '../../core/cooperative';
import { counted } from '../../format/plural';
import { CatalogueBannerHost, renderCatalogueBanner } from '../catalogueBanner';

/** What the reading list asks of the plugin. */
export interface ReadingHost extends CatalogueBannerHost {
	/** The whole list, best first. */
	rows(pause: () => Promise<void>): Promise<ReadingRow[]>;
	open(id: string, event: MouseEvent | KeyboardEvent): void;
	/** The work's free PDF, else its DOI or URL page. */
	link(id: string): { url: string; label: string } | null;
	copyReference(id: string): void;
	/** Asks, then removes from this list only; `done` once it is written. */
	remove(id: string, done: () => void): void;
	restore(done: () => void): void;
	exportNote(rows: ReadingRow[]): void;
	citingListedAt(): number | null;
	listCiting(refresh: boolean): void;
	searchCrossref(ids: string[]): void;
}

/** What the list asks of its graph. */
export interface ReadingView {
	/** Whether the work has a point to show. */
	onGraph(id: string): boolean;
	/** Highlights the work as hovering its point does; the camera does not move. */
	preview(id: string | null): void;
	/** The rows shown changed, or the panel opened or closed: their points must be visible, and the fit leaves its width free. */
	changed(): void;
}

const PAGE = 50;
const NAMES = 10;
const SIDES: Record<ReadingSide, string> = { all: 'All', cited: 'Cited by my notes', citing: 'Cites my notes' };

/** The reading list (`analysis/readingList.ts`), a panel floating over the graph. */
export class ReadingPanel {
	private readonly el: HTMLElement;
	private open = false;
	private rows: ReadingRow[] | null = null;
	private side: ReadingSide = 'all';
	private fromYear: number | null = null;
	private count = PAGE;
	private token = 0;
	/** The works of the rows shown: the graph keeps their points visible. */
	listed: ReadonlySet<string> = new Set();

	constructor(container: HTMLElement, private readonly host: ReadingHost, private readonly view: ReadingView) {
		this.el = container.createDiv({ cls: 'sci-graph-reading is-hidden' });
		this.el.addEventListener('mouseleave', () => view.preview(null));
	}

	/** The width the fit leaves free on the left: none when the panel takes most of the view. */
	inset(width: number): number {
		const taken = this.open ? this.el.offsetLeft + this.el.offsetWidth : 0;
		return taken < width / 2 ? taken : 0;
	}

	toggle(open = !this.open): void {
		if (open === this.open) return;
		this.open = open;
		this.el.toggleClass('is-hidden', !open);
		if (open) {
			this.render();
			void this.refresh();
		} else {
			this.token++;
			this.rows = null;
			this.view.preview(null);
		}
		this.list();
	}

	/** The corpus or the graph changed: ranked again, only while open. */
	async refresh(): Promise<void> {
		if (!this.open) return;
		const token = ++this.token;
		const rows = await this.host.rows(breather());
		if (token !== this.token) return;
		this.rows = rows;
		this.render();
		this.list();
	}

	private filtered(): ReadingRow[] {
		return filterReadingList(this.rows ?? [], this.side, this.fromYear);
	}

	private list(): void {
		this.listed = new Set(this.open ? this.filtered().slice(0, this.count).map((r) => r.node.id) : []);
		this.view.changed();
	}

	/** A filter or the page changed. */
	private show(): void {
		this.render();
		this.list();
	}

	private render(): void {
		const el = this.el;
		const scroll = el.scrollTop;
		el.empty();
		const head = el.createDiv({ cls: 'sci-graph-reading-head' });
		this.renderTitle(head);
		this.renderFilters(head);
		renderCatalogueBanner(el.createDiv({ cls: 'sci-graph-catalogue-banner' }), this.host);
		if (!this.rows) {
			el.createDiv({ text: 'Reading the graph…', cls: 'sci-graph-reading-note' });
			return;
		}
		const list = this.filtered();
		if (list.length === 0) el.createDiv({ text: this.rows.length === 0 ? 'No work outside your literature notes yet.' : 'No work passes these filters.', cls: 'sci-graph-reading-note' });
		list.slice(0, this.count).forEach((row, i) => this.renderRow(el, row, i + 1));
		if (list.length > this.count) {
			el.createEl('button', { text: `Show more (${(list.length - this.count).toLocaleString()} left)` }).addEventListener('click', () => {
				this.count += PAGE;
				this.show();
			});
		}
		el.scrollTop = scroll;
	}

	private renderTitle(head: HTMLElement): void {
		const line = head.createDiv({ cls: 'sci-graph-reading-title' });
		line.createSpan({ text: 'Reading list' });
		const button = (icon: string, label: string, run: (event: MouseEvent) => void) => {
			const el = line.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
			setIcon(el, icon);
			el.addEventListener('click', run);
		};
		button('more-horizontal', 'More', (event) => this.menu(event));
		button('x', 'Close the reading list', () => this.toggle(false));
	}

	private renderFilters(head: HTMLElement): void {
		const line = head.createDiv({ cls: 'sci-graph-reading-filters' });
		const select = line.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Which works' } });
		for (const [value, text] of Object.entries(SIDES)) select.createEl('option', { value, text });
		select.value = this.side;
		select.addEventListener('change', () => {
			this.side = select.value as ReadingSide;
			this.count = PAGE;
			this.show();
		});
		const year = line.createEl('input', { type: 'number', attr: { placeholder: 'From year', 'aria-label': 'From year' } });
		year.value = this.fromYear === null ? '' : String(this.fromYear);
		const apply = debounce(() => {
			const typed = Number.parseInt(year.value, 10);
			// A year half typed is no filter yet.
			const next = typed >= 1000 ? typed : null;
			if (next === this.fromYear) return;
			this.fromYear = next;
			this.count = PAGE;
			this.show();
		}, 600, true);
		year.addEventListener('input', () => apply());
	}

	private menu(event: MouseEvent): void {
		const menu = new Menu();
		const item = (title: string, icon: string, run: () => void) => menu.addItem((i) => i.setTitle(title).setIcon(icon).onClick(run));
		const shown = this.filtered();
		item('Export as a note…', 'file-output', () => {
			if (shown.length === 0) new Notice('Nothing to export.');
			else this.host.exportNote(shown);
		});
		const at = this.host.citingListedAt();
		item(at ? `List citing works again (listed on ${new Date(at).toLocaleDateString()})` : 'List the citing works', 'refresh-cw', () => this.host.listCiting(at !== null));
		item('Find missing DOIs on Crossref (the works shown)', 'search', () => this.host.searchCrossref(shown.slice(0, this.count).map((r) => r.node.id)));
		item('Restore removed works…', 'undo-2', () => this.host.restore(() => void this.refresh()));
		menu.showAtMouseEvent(event);
	}

	private renderRow(parent: HTMLElement, row: ReadingRow, rank: number): void {
		const { id, label, title } = row.node;
		const el = parent.createDiv({ cls: 'sci-graph-reading-row', attr: { tabindex: '0', 'data-id': id } });
		el.createSpan({ text: String(rank), cls: 'sci-graph-reading-rank' });
		const text = el.createDiv({ cls: 'sci-graph-reading-text' });
		text.createDiv({ text: label, cls: 'sci-graph-reading-label' });
		if (title) text.createDiv({ text: title, cls: 'sci-graph-reading-work' });
		const counts = [row.citedBy.length ? `Cited by ${row.citedBy.length} of your notes` : '', row.cites.length ? `${row.citedBy.length ? 'cites' : 'Cites'} ${row.citedBy.length ? row.cites.length : `${row.cites.length} of your notes`}` : ''];
		const foot = text.createDiv({ cls: 'sci-graph-reading-foot' });
		foot.createSpan({ text: counts.filter(Boolean).join(' · ') });
		this.renderActions(foot.createSpan({ cls: 'sci-graph-reading-actions' }), id);

		// Set now for the first hover (Obsidian reads it before our listener runs), and again on the way
		// in: whether the work is on the graph changes with its filters.
		const tooltip = (): void => setTooltip(el, this.tip(row), { placement: 'right' });
		tooltip();
		const hover = (): void => {
			this.view.preview(id);
			tooltip();
		};
		el.addEventListener('mouseenter', hover);
		el.addEventListener('focus', hover);
		el.addEventListener('click', (event) => this.host.open(id, event));
		el.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && event.target === el) this.host.open(id, event);
		});
	}

	private tip(row: ReadingRow): string {
		const names = (heading: string, nodes: ReadingRow['citedBy']): string[] => {
			if (nodes.length === 0) return [];
			const more = nodes.length > NAMES ? [`… and ${counted(nodes.length - NAMES, 'other')}`] : [];
			return [heading, ...nodes.slice(0, NAMES).map((n) => n.label), ...more];
		};
		return [...(this.view.onGraph(row.node.id) ? [] : ['Not on the graph (filtered out)']), ...names('Cited by:', row.citedBy), ...names('Cites:', row.cites)].join('\n');
	}

	private renderActions(parent: HTMLElement, id: string): void {
		const action = (icon: string, label: string, run: () => void) => {
			const button = parent.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
			setIcon(button, icon);
			button.addEventListener('click', (event) => {
				event.stopPropagation();
				run();
			});
		};
		const link = this.host.link(id);
		if (link) action('external-link', link.label, () => window.open(link.url));
		action('copy', 'Copy the reference', () => this.host.copyReference(id));
		action('trash-2', 'Remove from list', () =>
			this.host.remove(id, () => {
				this.rows = (this.rows ?? []).filter((r) => r.node.id !== id);
				this.view.preview(null);
				this.show();
			}));
	}
}
