import { ItemView, setIcon, WorkspaceLeaf } from 'obsidian';
import type { DocHit, PassageRef, SearchMode, SearchWork, WorkHit } from '../../analysis/searchCore';
import { excerpt, highlight } from '../../analysis/searchText';
import type { SectionLine } from '../../core/sheetViews';
import type { SearchAnswer, SearchProgress } from '../../ui/searchCommand';
import type { OpenPlace } from '../../ui/navigation';
import { renderMarkup } from '../markup';

export const SEARCH_VIEW = 'sci-graph-search';

/** What the search view asks of the plugin. */
export interface SearchViewHost {
	search(text: string, mode: SearchMode, onProgress: (p: SearchProgress) => void): Promise<SearchAnswer>;
	/** The status of the index once built ("51,274 works, … built in 6.1 s"). */
	indexSummary(): string;
	/** The text of the passages given by their ids ('' for a work without a note: its abstract). */
	texts(work: SearchWork, ids: readonly string[]): Promise<Map<string, string>>;
	label(work: SearchWork): string;
	/** The role and summary of the sections of the passages, by passage id, for those that have a sheet. */
	sectionLines(work: SearchWork, passages: readonly PassageRef[]): Promise<Map<string, SectionLine>>;
	/** Opens the note at the start of the section of a passage. */
	openSection(work: SearchWork, passage: PassageRef, place: OpenPlace): void;
	open(work: SearchWork, passage: PassageRef | null, place: OpenPlace): void;
	downloadModel(): Promise<boolean>;
	/** The mode the view starts on: the map's model's (`EmbedModel.searchMode`). */
	defaultMode(): Promise<SearchMode>;
	onIndexChanged(listener: () => void): () => void;
	/** The view is closed: the question's worker can go. */
	closed(): void;
}

const MODES: { value: SearchMode; label: string }[] = [
	{ value: 'both', label: 'Words and meaning' },
	{ value: 'words', label: 'Words' },
	{ value: 'meaning', label: 'Meaning' },
];

/** Typing waits this long before a question is asked: each one embeds the question. */
const TYPING_DELAY = 350;

/**
 * The corpus search (`PROTOCOL.md` 6): a question, a mode, and the works whose passages answer it best, each with
 * its best passages (section path, an excerpt with the words searched for marked). A passage opens its note there;
 * a work without a note opens in the work sheet.
 */
export class SearchView extends ItemView {
	private input!: HTMLInputElement;
	private modeSelect!: HTMLSelectElement;
	private statusEl!: HTMLElement;
	private resultsEl!: HTMLElement;
	private timer: number | null = null;
	/** Only the answer to the last question is shown: an earlier, slower one is dropped. */
	private asked = 0;
	private unsubscribe: (() => void) | null = null;

	constructor(leaf: WorkspaceLeaf, private readonly host: SearchViewHost) {
		super(leaf);
	}

	getViewType(): string {
		return SEARCH_VIEW;
	}

	getDisplayText(): string {
		return 'Search the corpus';
	}

	getIcon(): string {
		return 'text-search';
	}

	async onOpen(): Promise<void> {
		const el = this.contentEl;
		el.empty();
		el.addClass('sci-graph-search');
		const bar = el.createDiv({ cls: 'sci-graph-search-bar' });
		this.input = bar.createEl('input', { type: 'search', placeholder: 'Search the passages of the corpus…', cls: 'sci-graph-search-input' });
		this.modeSelect = bar.createEl('select', { cls: 'dropdown sci-graph-search-mode' });
		for (const mode of MODES) this.modeSelect.createEl('option', { value: mode.value, text: mode.label });
		this.modeSelect.value = await this.host.defaultMode();
		this.statusEl = el.createDiv({ cls: 'sci-graph-search-status' });
		this.resultsEl = el.createDiv({ cls: 'sci-graph-search-results' });
		this.registerDomEvent(this.input, 'input', () => this.askSoon());
		this.registerDomEvent(this.input, 'keydown', (event) => {
			if (event.key === 'Enter') this.askNow();
		});
		this.registerDomEvent(this.modeSelect, 'change', () => this.askNow());
		// A new index (a note changed, new vectors) may answer differently: the question is asked again.
		this.unsubscribe = this.host.onIndexChanged(() => {
			if (this.input.value.trim()) this.askNow();
		});
		this.statusEl.setText('Type a question or words: passages are found by their words and their meaning.');
		this.input.focus();
	}

	async onClose(): Promise<void> {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.unsubscribe?.();
		this.host.closed();
	}

	/** Asks a question as if typed (for the in-Obsidian checks and the captures). */
	ask(text: string, mode: SearchMode = 'both'): Promise<void> {
		this.input.value = text;
		this.modeSelect.value = mode;
		return this.run();
	}

	private askSoon(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.run();
		}, TYPING_DELAY);
	}

	private askNow(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		void this.run();
	}

	private async run(): Promise<void> {
		const text = this.input.value.trim();
		const token = ++this.asked;
		if (!text) {
			this.resultsEl.empty();
			this.statusEl.setText('');
			return;
		}
		const mode = this.modeSelect.value as SearchMode;
		this.statusEl.setText('Searching…');
		let answer: SearchAnswer;
		try {
			answer = await this.host.search(text, mode, (p) => {
				if (token === this.asked) this.statusEl.setText(`Building the search index: ${p.done} of ${p.total} works`);
			});
		} catch (error) {
			if (token !== this.asked) return;
			console.error('Sci-Graph: the search failed', error);
			this.statusEl.setText(`The search failed: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		if (token !== this.asked) return;
		await this.render(answer, token);
	}

	private async render(answer: SearchAnswer, token: number): Promise<void> {
		const { works } = answer.result;
		const status = this.statusEl;
		status.empty();
		const timing = answer.embedMs > 1 ? `${Math.round(answer.embedMs)} ms to read the question, ${Math.round(answer.searchMs)} ms to search` : `${Math.round(answer.searchMs)} ms`;
		status.createDiv({ text: `${works.length === 0 ? 'Nothing found' : `${works.length} works`} · ${timing} · ${answer.model.name}` });
		const summary = this.host.indexSummary();
		if (summary) status.createDiv({ text: summary, cls: 'sci-graph-search-muted' });
		if (answer.noMeaning) {
			const line = status.createDiv({ text: `Words only. ${answer.noMeaning}`, cls: 'sci-graph-search-warning' });
			if (answer.canDownload) {
				const button = line.createEl('button', { text: 'Download the model' });
				button.addEventListener('click', () => void this.host.downloadModel().then((done) => done && this.askNow()));
			}
		}
		const wanted = new Set(answer.terms);
		const list = createDiv();
		for (const hit of works) {
			const texts = await this.host.texts(hit.work, hit.docs.flatMap((d) => (d.passage ? [d.passage.id] : [])));
			const lines = await this.host.sectionLines(hit.work, hit.docs.flatMap((d) => (d.passage ? [d.passage] : [])));
			if (token !== this.asked) return;
			this.renderWork(list, hit, texts, lines, wanted);
		}
		this.resultsEl.empty();
		this.resultsEl.appendChild(list);
	}

	private renderWork(list: HTMLElement, hit: WorkHit, texts: Map<string, string>, lines: Map<string, SectionLine>, wanted: Set<string>): void {
		const card = list.createDiv({ cls: 'sci-graph-search-work' });
		const head = card.createDiv({ cls: 'sci-graph-search-work-head' });
		setIcon(head.createSpan({ cls: 'sci-graph-search-icon' }), hit.work.note ? 'file-text' : 'ghost');
		const name = head.createEl('a', { text: this.host.label(hit.work), cls: 'sci-graph-search-label', attr: { href: '#' } });
		head.createSpan({ text: hit.work.title, cls: 'sci-graph-search-title' });
		name.addEventListener('click', (event) => {
			event.preventDefault();
			this.host.open(hit.work, null, event.ctrlKey || event.metaKey);
		});
		for (const doc of hit.docs) this.renderPassage(card, hit.work, doc, texts, lines, wanted);
	}

	private renderPassage(card: HTMLElement, work: SearchWork, hit: DocHit, texts: Map<string, string>, lines: Map<string, SectionLine>, wanted: Set<string>): void {
		const doc = hit.passage;
		const row = card.createDiv({ cls: 'sci-graph-search-passage' });
		if (doc?.section) renderMarkup(row.createDiv({ cls: 'sci-graph-search-section' }), doc.section);
		const text = texts.get(doc?.id ?? '') ?? '';
		const snippet = row.createDiv({ cls: 'sci-graph-search-snippet' });
		if (!text) snippet.setText(doc ? 'The note changed since the index was built.' : 'Known by its title only.');
		for (const piece of highlight(excerpt(text, wanted), wanted)) {
			if (piece.hit) snippet.createEl('mark', { text: piece.text });
			else snippet.appendText(piece.text);
		}
		const line = doc ? lines.get(doc.id) : undefined;
		if (line) {
				const sheet = row.createDiv({ cls: 'sci-graph-search-sheet', text: `${line.role}: ` });
				renderMarkup(sheet, line.summary);
			}
		const foot = row.createDiv({ cls: 'sci-graph-search-foot' });
		foot.createSpan({ cls: 'sci-graph-search-why', text: why(hit) });
		if (doc && work.note) {
			const open = foot.createEl('button', { text: 'Section', cls: 'sci-graph-search-section-button', attr: { title: 'Open the note at the start of this section' } });
			open.addEventListener('click', (event) => {
				// The row opens the passage: this button opens its section.
				event.stopPropagation();
				this.host.openSection(work, doc, event.ctrlKey || event.metaKey);
			});
		}
		row.addEventListener('click', (event) => this.host.open(work, doc, event.ctrlKey || event.metaKey));
	}
}

/** Why a passage came up: its rank by words and by meaning. */
function why(hit: DocHit): string {
	const parts: string[] = [];
	if (hit.wordRank !== null) parts.push(`words #${hit.wordRank}`);
	if (hit.meaningRank !== null) parts.push(`meaning #${hit.meaningRank}`);
	return parts.join(' · ');
}
