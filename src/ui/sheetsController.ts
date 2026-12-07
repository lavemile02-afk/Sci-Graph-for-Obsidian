import { TFile } from 'obsidian';
import { EMBED_MODEL } from '../analysis/embedModel';
import { breather } from '../core/cooperative';
import { locateAnchor } from '../core/anchors';
import type { PassageRef, SearchWork } from '../analysis/searchCore';
import type { WorkFile } from '../core/model';
import { sectionLine, sheetPanel, type SectionLine, type SheetPanel } from '../core/sheetViews';
import { workLabel } from '../format/labels';
import type { NoteRef, NoteSource } from '../ingest/noteCuts';
import { sectionOfPassage, sectionsOf } from '../ingest/sections';
import { withoutProperties } from '../ingest/noteText';
import type { ConceptProposal, ValueAnchor } from '../core/sheets';
import { ExtractionService } from '../sources/extractionService';
import { IndexWriter } from '../sources/indexWriter';
import type SciGraphPlugin from '../plugin';
import type { ReviewHost } from '../views/review/reviewView';
import { openNoteAt } from './openAt';
import { placeOf, type OpenPlace } from './navigation';

/**
 * The files of `index/` are for agents, not for the views, and writing them cuts every note again (several seconds of
 * processor on a laptop): once soon after the start, then only when the notes and sheets have been quiet for long.
 */
const INDEX_FIRST_DELAY = 30000;
const INDEX_DELAY = 5 * 60000;
/** Right after the setting is turned on. */
const INDEX_ASKED_DELAY = 3000;
/**
 * How often the inbox is looked at. Obsidian does not tell of what happens in `.sci-graph/`, so a listing of one
 * folder every few seconds takes the place of an event: it costs nothing while the inbox is empty or unchanged.
 */
const INBOX_POLL = 5000;

/** Sections drawn for a sample in the review: each is read whole, with its entities and citations. */
const SAMPLE_SECTIONS = 8;

/** Obsidian's side of the extraction sheets: the notes, the timers, and the lines of the review. */
export class SheetsController {
	readonly service: ExtractionService;
	private readonly writer: IndexWriter;
	private indexTimer: number | null = null;
	private pollTimer: number | null = null;
	private writing = false;
	/** The setting "Write the index folder", as last seen. */
	private indexWanted: boolean;
	private started = false;
	private destroyed = false;

	constructor(private readonly plugin: SciGraphPlugin) {
		this.indexWanted = plugin.settings.writeIndex;
		const notes: NoteSource = {
			notes: () => this.notes(),
			body: async (path) => {
				const file = plugin.app.vault.getAbstractFileByPath(path);
				return file instanceof TFile ? withoutProperties(await plugin.app.vault.cachedRead(file)) : null;
			},
		};
		const passageWords = async (): Promise<number> => ((await plugin.vectors.mapModel()) ?? EMBED_MODEL).passageWords;
		this.service = new ExtractionService(plugin.store, {
			index: plugin.index,
			notes,
			trusted: plugin.corpus.trusted,
			passageWords,
			now: () => new Date(),
			random: Math.random,
			changed: () => plugin.changed(),
		});
		this.writer = new IndexWriter(plugin.store, notes, this.service.cuts, plugin.index, () => this.service.sheets, passageWords, breather(25));
		this.service.onSheetsChanged(() => this.indexSoon());
	}

	/** The note of a work, with a version that changes when the note does; null for a work without a readable note. */
	private refOf(work: WorkFile): NoteRef | null {
		if (!work.note || work.redirect) return null;
		const file = this.plugin.app.vault.getAbstractFileByPath(work.note);
		return file instanceof TFile ? { work: work.id, path: file.path, version: `${file.stat.mtime}:${file.stat.size}` } : null;
	}

	/** The literature notes that are works. */
	private notes(): NoteRef[] {
		return [...this.plugin.index.works.values()].flatMap((work) => this.refOf(work) ?? []);
	}

	/** The sheets are read before the notes, so that a note that changed while Obsidian was closed finds its sheet. */
	async load(): Promise<void> {
		await this.service.load();
	}

	/** The corpus is read: the inbox is watched, and the files of `index/`, if wanted, are brought up to date once things settle. */
	start(): void {
		if (this.started) return;
		this.started = true;
		void this.plugin.store.ensureInbox();
		this.poll();
		this.indexSoon(INDEX_FIRST_DELAY);
	}

	private poll(): void {
		// A reading under way when the plugin unloads ends afterwards.
		if (this.destroyed) return;
		this.pollTimer = window.setTimeout(() => {
			// Not while the corpus is being read: what a file is checked against is not there yet.
			const ready = this.plugin.ready;
			void (ready ? this.service.pollInbox() : Promise.resolve(0)).catch((error: unknown) => console.error('Sci-Graph: could not read the inbox', error)).finally(() => this.poll());
		}, INBOX_POLL);
	}

	/** A literature note was read again. */
	noteRead(work: string, body: string): Promise<boolean> {
		return this.service.noteRead(work, body).catch((error: unknown) => {
			console.error('Sci-Graph: could not re-anchor a sheet', error);
			return false;
		});
	}

	/** The files of `index/` were just asked for, or no longer are. */
	settingsChanged(): void {
		const wanted = this.plugin.settings.writeIndex;
		if (wanted === this.indexWanted) return;
		this.indexWanted = wanted;
		if (wanted) this.indexSoon(INDEX_ASKED_DELAY);
		else if (this.indexTimer !== null) window.clearTimeout(this.indexTimer);
	}

	/** Notes or sheets changed: the files for agents, if wanted, are written when things have been quiet for a while. */
	indexSoon(delay = INDEX_DELAY): void {
		if (this.destroyed || !this.plugin.settings.writeIndex) return;
		if (this.indexTimer !== null) window.clearTimeout(this.indexTimer);
		this.indexTimer = window.setTimeout(() => {
			this.indexTimer = null;
			void this.writeIndex();
		}, delay);
	}

	private async writeIndex(): Promise<void> {
		if (!this.plugin.settings.writeIndex) return;
		if (this.writing || !this.plugin.ready) {
			this.indexSoon();
			return;
		}
		this.writing = true;
		try {
			await this.writer.write();
			this.service.proposals();
		} catch (error) {
			console.error('Sci-Graph: could not write the files of index/', error);
		} finally {
			this.writing = false;
		}
	}

	/** Concepts proposed by the free labels of the sheets. */
	proposals(): ConceptProposal[] {
		return this.service.proposals();
	}

	// ----- What the views show -----

	/** The derived sheet of a work, its sections read in the order of the note; null for a work without a sheet. */
	async panel(work: WorkFile): Promise<SheetPanel | null> {
		const sheet = this.service.sheets.get(work.id);
		if (!sheet) return null;
		const note = this.refOf(work);
		const order = note ? (await this.service.cuts.sections(note)).map((s) => s.id) : [];
		return sheetPanel(sheet, order);
	}

	/** The role and summary of the sections that the passages of a search result belong to, by passage id. */
	async sectionLines(work: SearchWork, passages: readonly PassageRef[]): Promise<Map<string, SectionLine>> {
		const out = new Map<string, SectionLine>();
		const sheet = this.service.sheets.get(work.id);
		const found = this.plugin.index.works.get(work.id);
		const note = sheet && found ? this.refOf(found) : null;
		if (!sheet || !note) return out;
		const sections = await this.service.cuts.sections(note);
		for (const passage of passages) {
			const section = sectionOfPassage(sections, passage);
			const line = section ? sectionLine(sheet, section.id) : null;
			if (line) out.set(passage.id, line);
		}
		return out;
	}

	/** Opens the note at the start of the section that holds a passage (nothing goes to a model). */
	async openSection(work: SearchWork, passage: PassageRef, place: OpenPlace): Promise<void> {
		const file = work.note ? this.plugin.app.vault.getAbstractFileByPath(work.note) : null;
		if (!(file instanceof TFile)) return;
		await openNoteAt(
			this.plugin.app,
			file,
			place,
			(body) => {
				const section = sectionOfPassage(sectionsOf(body), passage);
				return section ? { start: section.start, end: section.start } : null;
			},
			false,
		);
	}

	/** Opens a work's note at the quote of a value. */
	async openQuote(work: string, anchor: ValueAnchor, place: OpenPlace): Promise<void> {
		const note = this.plugin.index.works.get(work)?.note;
		const file = note ? this.plugin.app.vault.getAbstractFileByPath(note) : null;
		if (!(file instanceof TFile)) return;
		await openNoteAt(this.plugin.app, file, place, (body) => locateAnchor(body, { type: 'TextQuoteSelector', exact: anchor.exact, prefix: anchor.prefix, suffix: '' }), true);
	}
	destroy(): void {
		this.destroyed = true;
		if (this.indexTimer !== null) window.clearTimeout(this.indexTimer);
		if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
	}

	// ----- The review -----

	/** Extractions are reviewed by episode like the rest; the values come with their quotes in the work sheet. */
	reviewHost(base: ReviewHost): ReviewHost {
		const mine = this.service.isExtraction;
		return {
			...base,
			tallies: async (pause) => this.service.tallies(await base.tallies(pause)),
			review: (episode, verdict) => (mine(episode) ? this.service.review(episode, verdict) : base.review(episode, verdict)),
			// The values of an extraction are read in the view itself, next to their quotes.
			sample: (episode) => {
				if (!mine(episode)) base.sample(episode);
			},
			undo: (episode) => (mine(episode) ? this.service.undo(episode) : base.undo(episode)),
			restore: (episode) => (mine(episode) ? this.service.restore(episode) : base.restore(episode)),
			extra: (episode) => (mine(episode) ? { lines: [this.service.summary(episode)], actions: [] } : (base.extra?.(episode) ?? null)),
			values: (episode, sample) => this.service.rows(episode, sample ? { count: SAMPLE_SECTIONS, random: Math.random } : null, (work) => this.labelOf(work)),
			decideValue: (row, status) => this.service.decide(row.id, status),
			openQuote: (row, event) => {
				if (row.anchor) void this.openQuote(row.work, row.anchor, placeOf(event));
			},
			proposals: () => this.service.proposals().map((p) => ({ key: p.key, label: p.label, works: p.works.map((w) => this.labelOf(w)) })),
			decideProposal: (key, verdict) => (verdict === 'accepted' ? this.service.acceptProposal(key) : this.service.refuseProposal(key)),
		};
	}

	private labelOf(work: string): string {
		const found = this.plugin.index.works.get(work);
		return found ? workLabel(found, this.plugin.settings.labelLanguage) : work;
	}
}
