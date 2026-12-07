import { readFile } from 'fs/promises';
import { App, FileSystemAdapter, FuzzyMatch, FuzzySuggestModal, Modal, Notice, Setting, TFile } from 'obsidian';
import type { EpisodeFile, ImportMemory } from '../core/model';
import type { SciGraphStore } from '../core/store';
import { workChoice } from '../format/labels';
import { counted } from '../format/plural';
import type { Corpus } from '../ingest/corpus';
import { applyImport, BibFormat, collectionName, collectionsOf, decideProposal, formatOf, IMPORT_KIND, IMPORT_SOURCE, ImportPlan, importSummary, newMemory, planImport, proposalsOf, readBibliography } from '../sources/bibliographyImport';
import type { ReviewHost } from '../views/review/reviewView';
import { pickPath } from './electronDialog';
import { PairRow, PairsModal } from './modals';

export interface ImportHost {
	language(): string;
	/** Something changed: shown again, and saved, with these episodes. */
	changed(episodes?: EpisodeFile[]): void;
}

const EXTENSIONS = ['ris', 'bib', 'bibtex', 'json'];
const FORMAT_NAMES: Record<BibFormat, string> = { ris: 'RIS', bibtex: 'BibTeX', 'csl-json': 'CSL-JSON' };
/** Rows of the preview: the counts say the rest. */
const SHOWN = 100;

/** A bibliography file of the vault, or the way to one outside it (null). */
class FilePicker extends FuzzySuggestModal<TFile | null> {
	constructor(app: App, private readonly chosen: (file: TFile | null) => void) {
		super(app);
		this.setPlaceholder('A bibliography file exported from Zotero, ResearchRabbit…');
	}

	getItems(): (TFile | null)[] {
		const files = this.app.vault.getFiles().filter((f) => EXTENSIONS.includes(f.extension.toLowerCase()));
		return [null, ...files.sort((a, b) => b.stat.mtime - a.stat.mtime)];
	}

	getItemText(file: TFile | null): string {
		return file ? file.path : 'A file outside the vault…';
	}

	renderSuggestion(match: FuzzyMatch<TFile | null>, el: HTMLElement): void {
		el.setText(this.getItemText(match.item));
	}

	onChooseItem(file: TFile | null): void {
		this.chosen(file);
	}
}

/** What a reading would do: nothing is laid on the corpus before "Import". */
class PreviewModal extends Modal {
	constructor(app: App, private readonly lines: string[], private readonly rows: string[], private collection: string, private readonly run: (collection: string) => void) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle('Import a bibliography file');
		for (const line of this.lines) contentEl.createEl('p', { text: line });
		new Setting(contentEl).setName('Collection').setDesc('Its works can be colored in the graph: a color group with the query collection:name.').addText((t) => t.setValue(this.collection).onChange((value) => (this.collection = value.trim() || this.collection)));
		const list = contentEl.createDiv({ cls: 'sci-graph-pairs' });
		for (const row of this.rows.slice(0, SHOWN)) list.createDiv({ text: row, cls: 'sci-graph-pair' });
		if (this.rows.length > SHOWN) list.createEl('p', { text: `And ${counted(this.rows.length - SHOWN, 'other')}.`, cls: 'sci-graph-muted' });
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Import', cls: 'mod-cta' }).addEventListener('click', () => {
			this.close();
			this.run(this.collection);
		});
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

const STATE: Record<string, string> = { certain: 'on a known work', remembered: 'on its work', none: 'new ghost note', uncertain: 'to decide' };

/** The command "Import a bibliography file…", its preview, and the proposals left for the review: Obsidian's side of `bibliographyImport`. */
export class ImportActions {
	private memories: ImportMemory[] = [];
	private undone = new Set<string>();
	private groups = new Map<string, Set<string>>();
	/** What the last import did, for the checks. */
	lastImport: { episode: string; counts: EpisodeFile['import'] } | null = null;

	constructor(private readonly app: App, private readonly corpus: Corpus, private readonly store: SciGraphStore, private readonly host: ImportHost) {}

	/** The files imported, and which of their episodes were undone: read at the start, and after an undo. */
	async refresh(): Promise<void> {
		this.memories = await this.store.loadImports();
		this.undone = new Set((await this.store.listEpisodes()).filter((e) => e.kind === IMPORT_KIND && e.review?.state === 'undone').map((e) => e.id));
		this.regroup();
	}

	private regroup(): void {
		this.groups = collectionsOf(this.memories, this.corpus.index, this.undone);
	}

	collections(): ReadonlyMap<string, ReadonlySet<string>> {
		return this.groups;
	}

	choose(): void {
		new FilePicker(this.app, (file) => void this.chosen(file)).open();
	}

	private async chosen(file: TFile | null): Promise<void> {
		try {
			if (file) return this.preview(file.path, file.name, await this.app.vault.read(file));
			const picked = await pickPath(['openFile'], [{ name: 'Bibliography', extensions: EXTENSIONS }]);
			if (!picked) {
				new Notice('The file picker is not available here, or was cancelled.');
				return;
			}
			await this.preview(this.vaultPathOf(picked), picked, await readFile(picked, 'utf8'));
		} catch (error) {
			new Notice(`The file could not be read: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** A file of the vault picked through the system's window is remembered by its path in the vault, like one picked in the list. */
	private vaultPathOf(full: string): string {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return full;
		const root = adapter.getBasePath().replace(/\\/g, '/').replace(/\/$/, '');
		const path = full.replace(/\\/g, '/');
		return path.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? path.slice(root.length + 1) : full;
	}

	/** Opens the preview of a reading; also what the in-Obsidian checks call. */
	async preview(path: string, name: string, text: string): Promise<void> {
		const format = formatOf(name, text);
		const records = format ? readBibliography(format, text) : [];
		if (!format || records.length === 0) {
			new Notice(`No entry was found in this file: is it ${Object.values(FORMAT_NAMES).join(', ')}?`);
			return;
		}
		await this.refresh();
		const memory = this.memories.find((m) => m.file === path) ?? null;
		const plan = planImport(records, memory, this.corpus.index, this.undone);
		const { counts: c } = plan;
		if (c.new + c.changed + c.removed === 0) {
			new Notice(`Nothing new in this file: its ${counted(c.unchanged, 'entry', 'entries')} were all imported before, unchanged.`);
			return;
		}
		const trusted = this.corpus.trusted(IMPORT_SOURCE);
		const lines = [
			`${path} (${FORMAT_NAMES[format]}): ${counted(records.length, 'entry', 'entries')}.`,
			...(memory ? [`Read before, on ${new Date(memory.read).toLocaleDateString()}: ${c.new} new, ${c.changed} changed, ${c.unchanged} unchanged (left as they are), ${c.removed} no longer in the file (reported, nothing is deleted).`] : []),
			`${counted(c.matched, 'entry', 'entries')} on works already known, ${counted(c.created, 'new ghost note')}, ${c.proposed} to decide in the review (several works fit, or a title alone).`,
			trusted ? 'Trust is on for bibliography files: what is added counts as established at once. It is one session, which can be undone in the review.' : 'Everything arrives as suggested, in one session to accept or reject in "Review what sources added".',
			'Nothing is written in your notes or their properties.',
		];
		const rows = plan.entries.filter((e) => e.change !== 'unchanged').map((e) => `${e.record.title ?? e.record.doi ?? e.key} — ${e.change}, ${STATE[e.match.kind] ?? e.match.kind}`);
		new PreviewModal(this.app, lines, rows, memory?.collection ?? collectionName(path), (collection) => void this.run(path, format, plan, memory, collection)).open();
	}

	private async run(path: string, format: BibFormat, plan: ImportPlan, before: ImportMemory | null, collection: string): Promise<void> {
		const memory = before ?? newMemory(path, format, new Date());
		memory.collection = collection;
		memory.format = format;
		const episode = this.corpus.newEpisode(IMPORT_KIND, IMPORT_SOURCE);
		const told = applyImport(this.corpus, plan, memory, episode);
		try {
			await this.store.saveImport(memory);
		} catch (error) {
			console.error('Sci-Graph: the memory of the import could not be written', error);
			new Notice('The import is done, but what it remembers of the file could not be written: reading it again will treat every entry anew.');
		}
		if (!this.memories.includes(memory)) this.memories.push(memory);
		this.regroup();
		this.host.changed([episode]);
		this.lastImport = { episode: episode.id, counts: told };
		new Notice(importSummary(told), 10000);
	}

	// ----- The review -----

	/** The review of sources, with what an import says of itself and its proposals; an undo changes the collections. */
	reviewHost(base: ReviewHost): ReviewHost {
		const again = async () => {
			await this.refresh();
			this.host.changed();
		};
		return {
			...base,
			extra: (episode) => {
				if (episode.kind !== IMPORT_KIND || !episode.import) return null;
				const waiting = this.waitingOf(episode);
				return { lines: [importSummary(episode.import)], actions: waiting.length > 0 && episode.review?.state !== 'undone' ? [{ label: `Decide ${counted(waiting.length, 'proposal')}`, run: () => this.openProposals(episode) }] : [] };
			},
			undo: async (episode) => {
				await base.undo(episode);
				await again();
			},
			restore: async (episode) => {
				await base.restore(episode);
				await again();
			},
		};
	}

	private waitingOf(episode: EpisodeFile): { memory: ImportMemory; key: string }[] {
		return this.memories.flatMap((memory) => proposalsOf(memory, this.undone).filter(([, e]) => e.episode === episode.id).map(([key]) => ({ memory, key })));
	}

	/** One row per entry that waits: the works it may be, or a new ghost note. */
	openProposals(episode: EpisodeFile): void {
		const language = this.host.language();
		const decide = (memory: ImportMemory, key: string, choice: Parameters<typeof decideProposal>[3]) => {
			decideProposal(this.corpus, memory, key, choice, episode);
			void this.store.saveImport(memory).catch((error: unknown) => console.error('Sci-Graph: the memory of the import could not be written', error));
			this.regroup();
			this.host.changed([episode]);
		};
		const rows: PairRow[] = this.waitingOf(episode).map(({ memory, key }) => {
			const entry = memory.entries[key];
			const record = entry?.record;
			const candidates = (entry?.candidates ?? []).flatMap((id) => this.corpus.index.resolve(id) ?? []);
			return {
				title: `${record?.authors[0]?.split(',')[0] ?? 'No author'}, ${record?.year ?? 'no year'}: ${entry?.title ?? key}`,
				detail: candidates.length > 0 ? `May be: ${candidates.map((w) => workChoice(w, language)).join('; ')}` : 'The works it may be are gone.',
				actions: [...candidates.map((w) => ({ label: `Same as ${workChoice(w, language)}`.slice(0, 80), run: () => decide(memory, key, w) })), { label: 'A new ghost note', run: () => decide(memory, key, 'new') }],
			};
		});
		new PairsModal(this.app, 'Entries of a bibliography file to decide', rows, 'Nothing was linked for these entries: several works fit, or only the title agrees. Choose the work each one is, or make it a new ghost note.').open();
	}
}
