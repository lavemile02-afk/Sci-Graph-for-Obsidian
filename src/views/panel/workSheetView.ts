import { ItemView, TFile, WorkspaceLeaf } from 'obsidian';
import { EntryLink, entryLink } from '../../core/entryState';
import type { Closeness } from '../../analysis/closeness';
import { bundledTopicTree } from '../../analysis/topicTreeData';
import { topicsOf } from '../../core/classification';
import type { GraphIndex } from '../../core/graphIndex';
import { AssertionValue, counts, ReferenceEntry, WorkFile } from '../../core/model';
import { citedByText, valueLines } from '../../core/priority';
import { KEYS, sourceLabel } from '../../core/vocabulary';
import { workLabel } from '../../format/labels';
import type { GhostCandidate } from '../../ingest/integration';
import type { Rendered } from '../../format/references';
import { citedInText, type SheetPanel } from '../../core/sheetViews';
import type { ValueAnchor } from '../../core/sheets';
import { renderMarkup } from '../markup';
import { renderRelated } from './relatedWorks';
import { renderSheetPanel } from './sheetPanel';

export const WORK_SHEET_VIEW = 'sci-graph-work-sheet';

/** What the sheet asks of the plugin. */
export interface WorkSheetHost {
	index: GraphIndex;
	language(): string;
	/** The note last active, in any window. */
	activeNote(): TFile | null;
	isLiterature(file: TFile): boolean;
	openSettings(): void;
	moveProposalsOf(path: string): { work: string }[];
	acceptMove(path: string, work: string): void;
	refuseMove(path: string, work: string): void;
	openWork(work: WorkFile, event: MouseEvent): void;
	openEntryMenu(work: WorkFile, reference: ReferenceEntry, event: MouseEvent): void;
	/** The in-text label and full reference, in the chosen style; null if they cannot be made. */
	renderReference(work: WorkFile): Promise<Rendered | null>;
	ghostCandidates(note: WorkFile): GhostCandidate[];
	attachGhost(note: WorkFile, ghost: WorkFile): void;
	refuseGhost(note: WorkFile, ghost: WorkFile): void;
	pickGhost(note: WorkFile): void;
	pickMerge(work: WorkFile): void;
	hasTransfer(path: string): boolean;
	openTransfer(path: string): void;
	/** Asks the catalogues for what they know of this work. */
	completeWork(work: WorkFile): void;
	/** How close works are in meaning (the map's vectors, else its places); null without either. */
	closeness(): Promise<Closeness | null>;
	/** What the accepted and suggested extractions said of this work's note; null for a work without a sheet. */
	sheetPanel(work: WorkFile): Promise<SheetPanel | null>;
	/** Opens the work's note at the quote of a value. */
	openQuote(work: WorkFile, anchor: ValueAnchor, event: MouseEvent): void;
}

const STATE_TEXT: Record<EntryLink['state'], string> = { linked: 'Linked', ghost: 'Ghost', proposed: 'Proposed', unlinked: 'Not linked' };

const asText = (value: AssertionValue | undefined): string => (Array.isArray(value) ? value.join('; ') : String(value ?? ''));

/** The sheet of a work, in the right sidebar: what is known of it, and where each value comes from. */
export class WorkSheetView extends ItemView {
	/** A work chosen by hand (a ghost, which has no note to follow). */
	private shownId: string | null = null;
	private referenceToken = 0;
	private relatedToken = 0;
	private extractionToken = 0;
	private classificationToken = 0;

	constructor(leaf: WorkspaceLeaf, private readonly host: WorkSheetHost) {
		super(leaf);
	}

	getViewType(): string {
		return WORK_SHEET_VIEW;
	}

	getDisplayText(): string {
		return 'Work sheet';
	}

	getIcon(): string {
		return 'library';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('sci-graph-work-sheet');
		this.render();
	}

	/** Shows a work whatever the active note; a note opened later takes over. */
	showWork(id: string | null): void {
		this.shownId = id;
		this.render();
	}

	render(): void {
		const el = this.contentEl;
		el.empty();
		const file = this.host.activeNote();
		const work = (this.shownId ? this.host.index.resolve(this.shownId) : null) ?? (file ? this.host.index.workOfNote(file.path) : null);
		if (!work) {
			const line = el.createEl('p', { cls: 'sci-graph-empty' });
			if (file?.extension === 'md' && !this.host.isLiterature(file)) {
				line.createEl('a', { text: 'Not in the literature folder — change the setting', attr: { href: '#' } }).addEventListener('click', (event) => {
					event.preventDefault();
					this.host.openSettings();
				});
			} else line.setText('No work to show yet.');
			return;
		}
		const language = this.host.language();
		el.createEl('h4', { text: workLabel(work, language), cls: 'sci-graph-title' });
		if (!work.note) el.createEl('p', { text: 'Ghost note: this work has no note in the vault.', cls: 'sci-graph-muted' });
		if (work.note) {
			this.renderMoves(el, work.note);
			this.renderGhostOffers(el, work, work.note, language);
		}
		this.renderMetadata(el, work, language);
		this.renderClassification(el, work, language);
		this.renderOwnReference(el, work);
		if (work.user_text) {
			el.createEl('h5', { text: 'Your text' });
			el.createEl('p', { text: work.user_text, cls: 'sci-graph-user-text' });
		}
		const catalogue = el.createDiv({ cls: 'sci-graph-buttons' });
		catalogue.createEl('button', { text: 'Complete from catalogues' }).addEventListener('click', () => this.host.completeWork(work));
		const cited = this.renderReferences(el, work, language);
		this.renderExtraction(el, work, cited);
		this.renderMentions(el, work, language);
		this.renderCiters(el, work, language);
		const token = ++this.relatedToken;
		void renderRelated(el.createDiv({ cls: 'sci-graph-related' }), this.host, work, () => token === this.relatedToken);
	}

	/** The works this note's citation links lead to. */
	private renderMentions(el: HTMLElement, work: WorkFile, language: string): void {
		const mentioned = new Map<string, WorkFile>();
		for (const a of work.assertions) {
			if (a.predicate !== 'mentions' || !counts(a) || !a.object?.startsWith('work:')) continue;
			const target = this.host.index.resolve(a.object.slice('work:'.length));
			if (target) mentioned.set(target.id, target);
		}
		if (mentioned.size === 0) return;
		el.createEl('h5', { text: `Mentions (${mentioned.size})` });
		const list = el.createEl('ul', { cls: 'sci-graph-list' });
		for (const target of mentioned.values()) {
			list.createEl('li').createEl('a', { text: workLabel(target, language), cls: 'sci-graph-link', attr: { href: '#' } }).addEventListener('click', (event) => {
				event.preventDefault();
				this.host.openWork(target, event);
			});
		}
	}

	private renderMoves(el: HTMLElement, path: string): void {
		for (const { work: id } of this.host.moveProposalsOf(path)) {
			const lost = this.host.index.works.get(id);
			if (!lost) continue;
			const box = el.createDiv({ cls: 'sci-graph-proposal' });
			box.createEl('p', { text: `This note may be the renamed note of ${workLabel(lost, this.host.language())}.` });
			box.createEl('button', { text: 'Same work' }).addEventListener('click', () => this.host.acceptMove(path, id));
			box.createEl('button', { text: 'Not the same work' }).addEventListener('click', () => this.host.refuseMove(path, id));
		}
	}

	private renderMetadata(el: HTMLElement, work: WorkFile, language: string): void {
		const table = el.createEl('table', { cls: 'sci-graph-metadata' });
		for (const key of KEYS) {
			// Not a property of the work: a count, with its source and its date, below.
			if (key === 'cited-by-count') continue;
			valueLines(work.assertions, key).forEach(({ value, statements }, i) => {
				const row = table.createEl('tr', { cls: i === 0 ? 'sci-graph-shown' : 'sci-graph-other' });
				row.createEl('th', { text: i === 0 ? key : '' });
				row.createEl('td', { text: asText(value) });
				const status = statements[0]?.status ?? 'suggested';
				row.createEl('td', { text: statements.map((a) => sourceLabel(a.source, language)).join(', '), cls: `sci-graph-source sci-graph-${status}`, attr: { title: status } });
			});
		}
		if (table.childElementCount === 0) table.remove();
		const citedBy = citedByText(work.assertions, (source) => sourceLabel(source, language));
		if (citedBy) el.createEl('p', { text: citedBy, cls: 'sci-graph-muted sci-graph-cited-by' });
	}

	/** The work's OpenAlex topics with the levels above them. The tree loads on first need, so the block comes later; nothing without a topic. */
	private renderClassification(el: HTMLElement, work: WorkFile, language: string): void {
		const topics = topicsOf(work.assertions);
		if (topics.length === 0) return;
		const box = el.createDiv();
		const token = ++this.classificationToken;
		void bundledTopicTree().then((tree) => {
			if (token !== this.classificationToken) return;
			const rows = topics.flatMap((t) => { const path = tree.lookup(t.id); return path ? [{ t, path }] : []; });
			if (rows.length === 0) return;
			box.createEl('h5', { text: 'Classification' });
			const list = box.createEl('ul', { cls: 'sci-graph-list' });
			for (const { t, path } of rows) {
				const score = t.score === null ? '' : `${t.score > 0 && t.score < 0.005 ? '< 1' : Math.round(t.score * 100)} %, `;
				list.createEl('li', { text: [path.domain, path.field, path.subfield, path.topic].map((n) => n.name).join(' › ') }).createSpan({ text: ` (${score}${sourceLabel(t.source, language)})`, cls: 'sci-graph-muted' });
			}
		});
	}

	private renderGhostOffers(el: HTMLElement, work: WorkFile, path: string, language: string): void {
		if (this.host.hasTransfer(path)) {
			const box = el.createDiv({ cls: 'sci-graph-proposal' });
			box.createEl('p', { text: 'This note was attached to its ghost note. Its metadata can go to the properties of the note.' });
			box.createEl('button', { text: 'Review the metadata' }).addEventListener('click', () => this.host.openTransfer(path));
		}
		for (const { ghost, reasons } of this.host.ghostCandidates(work)) {
			const box = el.createDiv({ cls: 'sci-graph-proposal' });
			box.createEl('p', { text: `This note looks like the ghost note of ${workLabel(ghost, language)} (${reasons.join(', ')}).` });
			box.createEl('button', { text: 'Attach' }).addEventListener('click', () => this.host.attachGhost(work, ghost));
			box.createEl('button', { text: 'Not the same work' }).addEventListener('click', () => this.host.refuseGhost(work, ghost));
		}
		const buttons = el.createDiv({ cls: 'sci-graph-buttons' });
		buttons.createEl('button', { text: 'Attach a ghost note' }).addEventListener('click', () => this.host.pickGhost(work));
		buttons.createEl('button', { text: 'Merge with another work' }).addEventListener('click', () => this.host.pickMerge(work));
	}

	/** Derived on demand, never stored (decision 9). The engine answers later: a newer rendering wins. */
	private renderOwnReference(el: HTMLElement, work: WorkFile): void {
		const box = el.createDiv({ cls: 'sci-graph-reference' });
		const token = ++this.referenceToken;
		void this.host.renderReference(work).then((rendered) => {
			if (!rendered || token !== this.referenceToken) return;
			renderMarkup(box.createEl('p'), rendered.reference);
			const buttons = box.createDiv({ cls: 'sci-graph-buttons' });
			const copy = (label: string, text: string) => buttons.createEl('button', { text: label }).addEventListener('click', () => void navigator.clipboard.writeText(text));
			copy('Copy reference', rendered.reference);
			copy('Copy in-text citation', rendered.citation);
		});
	}

	/** The sheet of the extractions of this note, and where its references are cited. It arrives later: it reads the note's sections. */
	private renderExtraction(el: HTMLElement, work: WorkFile, cited: Map<string, HTMLElement>): void {
		const box = el.createDiv();
		const token = ++this.extractionToken;
		void this.host.sheetPanel(work).then((panel: SheetPanel | null) => {
			if (!panel || token !== this.extractionToken) return;
			renderSheetPanel(box, panel, (anchor, event) => this.host.openQuote(work, anchor, event));
			// Citations that suggested values count too: the line says where the text cites the entry, and writes nothing.
			for (const [reference, places] of panel.citedIn) {
				const line = cited.get(reference)?.createDiv({ cls: 'sci-graph-muted sci-graph-cited-in' });
				// The places are section names, which may carry markup (CO<sub>2</sub>).
				if (line) renderMarkup(line, citedInText(places));
			}
		});
	}

	/** Returns the place of each reference's line (by id), where the citations in the text are told. */
	private renderReferences(el: HTMLElement, work: WorkFile, language: string): Map<string, HTMLElement> {
		const places = new Map<string, HTMLElement>();
		const references = work.references.filter((r) => !r.orphaned);
		if (references.length === 0) return places;
		el.createEl('h5', { text: `References (${references.length})` });
		const list = el.createEl('ul', { cls: 'sci-graph-list' });
		for (const reference of references) {
			const link = entryLink(work, reference, this.host.index);
			const item = list.createEl('li', { cls: `sci-graph-entry sci-graph-state-${link.state}` });
			item.createSpan({ text: STATE_TEXT[link.state], cls: 'sci-graph-state' });
			const target = link.target;
			if (target) {
				const name = item.createEl('a', { text: workLabel(target, language), cls: 'sci-graph-link', attr: { href: '#' } });
				name.addEventListener('click', (event) => {
					event.preventDefault();
					this.host.openWork(target, event);
				});
			} else renderMarkup(item.createSpan(), reference.anchor.exact.slice(0, 120));
			item.addEventListener('contextmenu', (event) => {
				event.preventDefault();
				this.host.openEntryMenu(work, reference, event);
			});
			places.set(reference.id, item);
		}
		return places;
	}

	private renderCiters(el: HTMLElement, work: WorkFile, language: string): void {
		const citers = new Map<string, WorkFile>();
		for (const { from } of this.host.index.citersOf(work.id)) {
			const citer = this.host.index.works.get(from);
			if (citer?.note && citer.assertions.some((a) => a.predicate === 'cites' && counts(a))) citers.set(citer.id, citer);
		}
		if (citers.size === 0) return;
		el.createEl('h5', { text: `Cited in the vault by (${citers.size})` });
		const list = el.createEl('ul', { cls: 'sci-graph-list' });
		for (const citer of citers.values()) {
			const name = list.createEl('li').createEl('a', { text: workLabel(citer, language), cls: 'sci-graph-link', attr: { href: '#' } });
			name.addEventListener('click', (event) => {
				event.preventDefault();
				this.host.openWork(citer, event);
			});
		}
	}
}
