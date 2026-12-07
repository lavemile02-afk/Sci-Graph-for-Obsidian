import { FuzzySuggestModal, Modal, Notice, Setting, TFile } from 'obsidian';
import { putBack, rankReadingList, ReadingRow, removedIds, withRemoval } from '../analysis/readingList';
import { counts, timestamp, WorkFile } from '../core/model';
import { displayedList, displayedText } from '../core/priority';
import { workLabel } from '../format/labels';
import { counted } from '../format/plural';
import { ExportRow, readingNote, readingNotePath } from '../format/readingNote';
import type SciGraphPlugin from '../plugin';
import { referenceText } from '../sources/catalogueSearch';
import { buildWorkGraph, defaultFilters } from '../views/graph/graphModel';
import type { ReadingHost } from '../views/graph/readingPanel';
import { isPublication } from './mapWorks';
import { ConfirmModal } from './modals';
import { openWork } from './navigation';

/** Obsidian's side of the reading list: its works, their actions, the removals and the exported note. */

const EXPORT_DEFAULT = 100;
const EXPORT_MAX = 1000;

const resolverOf = (plugin: SciGraphPlugin) => (id: string): string | null => plugin.index.resolve(id)?.id ?? null;

/** The identifier the reference shows (by the sources' priority), else one the work has: a reference list may have given a cut DOI. */
const identifier = (work: WorkFile, key: 'DOI' | 'ISBN'): string => displayedText(work.assertions, key) || (work.external_ids.find((e) => e.scheme === key.toLowerCase() && counts(e))?.value ?? '');

const titleOf = (plugin: SciGraphPlugin, id: string): string => {
	const work = plugin.index.resolve(id);
	return work ? [workLabel(work, plugin.settings.labelLanguage), displayedText(work.assertions, 'title')].filter(Boolean).join(': ') : id;
};

async function rows(plugin: SciGraphPlugin, pause: () => Promise<void>): Promise<ReadingRow[]> {
	// The whole corpus, whatever the graph's filters say.
	const graph = await buildWorkGraph(plugin.index, plugin.settings.labelLanguage, { ...defaultFilters(), minCitations: 0, citingWorks: true }, pause);
	const removed = removedIds((await plugin.store.loadReadingList()).removed, resolverOf(plugin));
	return rankReadingList(graph, (id) => {
		const work = plugin.index.works.get(id);
		return work !== undefined && !removed.has(id) && isPublication(work);
	}, pause);
}

/** The engine's reference when the work is known well enough, else as a note wrote it. */
async function references(plugin: SciGraphPlugin, works: WorkFile[]): Promise<string[]> {
	const known = works.filter((w) => displayedText(w.assertions, 'title') && displayedList(w.assertions, 'author').length > 0);
	const rendered = new Map((await plugin.renderReferences(known)).map((r) => [r.id, r.reference]));
	return works.map((w) => rendered.get(w.id) ?? referenceText(plugin.corpus, w));
}

async function copyReference(plugin: SciGraphPlugin, id: string): Promise<void> {
	const work = plugin.index.resolve(id);
	if (!work) return;
	const [reference = ''] = await references(plugin, [work]);
	await navigator.clipboard.writeText(reference.replace(/\*+/g, ''));
	new Notice('Reference copied.');
}

function link(plugin: SciGraphPlugin, id: string): { url: string; label: string } | null {
	const work = plugin.index.resolve(id);
	if (!work) return null;
	const pdf = plugin.actions.freeLinks(work)?.pdf;
	if (pdf) return { url: pdf, label: 'Open the free PDF' };
	const doi = identifier(work, 'DOI');
	if (doi) return { url: `https://doi.org/${encodeURI(doi)}`, label: 'Open the DOI' };
	const url = displayedText(work.assertions, 'URL');
	return /^https?:\/\//i.test(url) ? { url, label: 'Open the web page' } : null;
}

async function save(plugin: SciGraphPlugin, change: (list: Awaited<ReturnType<SciGraphPlugin['store']['loadReadingList']>>) => void): Promise<boolean> {
	const list = await plugin.store.loadReadingList();
	change(list);
	const written = await plugin.store.saveReadingList(list);
	if (!written) new Notice('The reading list file could not be written.');
	return written;
}

function remove(plugin: SciGraphPlugin, id: string, done: () => void): void {
	const run = async () => {
		const resolve = resolverOf(plugin);
		if (!(await save(plugin, (list) => (list.removed = withRemoval(list.removed, id, resolve, timestamp(new Date())))))) return;
		// A ghost with no decision may get another id at the next reading: kept under this one (spec 11).
		const work = plugin.index.resolve(id);
		if (work && !work.note && !work.pinned) {
			work.pinned = true;
			plugin.corpus.touch(work);
			plugin.changed();
		}
		done();
	};
	new ConfirmModal(plugin.app, 'Remove from the reading list', [titleOf(plugin, id), 'It stays on the graph, on the Map and in the search. "Restore removed works" brings it back.'], 'Remove', () => void run()).open();
}

class RestoreModal extends Modal {
	constructor(private readonly plugin: SciGraphPlugin, private readonly done: () => void) {
		super(plugin.app);
	}

	onOpen(): void {
		void this.render();
	}

	private async render(): Promise<void> {
		const { removed } = await this.plugin.store.loadReadingList();
		this.setTitle('Removed from the reading list');
		this.contentEl.empty();
		if (removed.length === 0) this.contentEl.createEl('p', { text: 'No work is removed.' });
		const list = this.contentEl.createDiv({ cls: 'sci-graph-pairs' });
		for (const { id, recorded } of removed) {
			new Setting(list)
				.setName(titleOf(this.plugin, id))
				.setDesc(`Removed on ${new Date(recorded).toLocaleDateString()}${this.plugin.index.resolve(id) ? '' : ' · not in the graph now'}`)
				.addButton((button) => button.setButtonText('Put back').onClick(async () => {
					if (!(await save(this.plugin, (file) => (file.removed = putBack(file.removed, id, resolverOf(this.plugin)))))) return;
					this.done();
					await this.render();
				}));
		}
	}
}

/** How many rows to export, then the note. */
class ExportCountModal extends Modal {
	constructor(private readonly plugin: SciGraphPlugin, private readonly list: ReadingRow[]) {
		super(plugin.app);
	}

	onOpen(): void {
		const max = Math.min(EXPORT_MAX, this.list.length);
		let count = Math.min(EXPORT_DEFAULT, max);
		this.setTitle('Export the reading list');
		new Setting(this.contentEl)
			.setName('Works to export')
			.setDesc(`From the top of the list as filtered: ${counted(this.list.length, 'work')}, at most ${EXPORT_MAX.toLocaleString()}.`)
			.addText((text) => {
				text.inputEl.type = 'number';
				text.inputEl.min = '1';
				text.inputEl.max = String(max);
				text.setValue(String(count)).onChange((value) => (count = Math.min(max, Math.max(1, Math.floor(Number(value)) || 1))));
			});
		const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Export', cls: 'mod-cta' }).addEventListener('click', () => {
			this.close();
			void exportNote(this.plugin, this.list.slice(0, count));
		});
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

async function exportNote(plugin: SciGraphPlugin, list: ReadingRow[]): Promise<void> {
	const { app } = plugin;
	const found = list.flatMap((row) => {
		const work = plugin.index.resolve(row.node.id);
		return work ? [{ row, work }] : [];
	});
	const texts = await references(plugin, found.map((f) => f.work));
	const out: ExportRow[] = found.map(({ row, work }, i) => ({
		title: displayedText(work.assertions, 'title'),
		year: row.year,
		reference: texts[i] ?? '',
		doi: identifier(work, 'DOI'),
		isbn: identifier(work, 'ISBN'),
		url: displayedText(work.assertions, 'URL'),
		citedBy: row.citedBy.length,
		cites: row.cites.length,
	}));
	try {
		const folder = app.fileManager.getNewFileParent(app.workspace.getActiveFile()?.path ?? '').path;
		const path = readingNotePath(folder, new Date(), (p) => app.vault.getAbstractFileByPath(p) !== null);
		const file: TFile = await app.vault.create(path, readingNote(out));
		await app.workspace.getLeaf('tab').openFile(file);
	} catch (error) {
		console.error('Sci-Graph: could not export the reading list', error);
		new Notice(`The note could not be created: ${error instanceof Error ? error.message : String(error)}`);
	}
}

export function readingHost(plugin: SciGraphPlugin): ReadingHost {
	return {
		catalogueStatus: () => plugin.catalogues.status(),
		continueCatalogues: () => plugin.catalogues.continueWaiting(),
		rows: (pause) => rows(plugin, pause),
		open: (id, event) => {
			const work = plugin.index.resolve(id);
			if (work) void openWork(plugin.app, work, event.ctrlKey || event.metaKey);
		},
		link: (id) => link(plugin, id),
		copyReference: (id) => void copyReference(plugin, id),
		remove: (id, done) => remove(plugin, id, done),
		restore: (done) => new RestoreModal(plugin, done).open(),
		exportNote: (list) => new ExportCountModal(plugin, list).open(),
		citingListedAt: () => plugin.catalogues.service.citingListedAt(),
		listCiting: (refresh) => plugin.catalogues.askCiting(refresh),
		searchCrossref: (ids) => plugin.catalogues.searchCrossref(ids.flatMap((id) => plugin.index.resolve(id) ?? [])),
	};
}

interface Ambiguous {
	work: WorkFile;
	entry: string;
	options: number;
}

/** The reference-list entries with several possible works, across the notes: choosing one opens the note. */
class AmbiguousModal extends FuzzySuggestModal<Ambiguous> {
	constructor(private readonly plugin: SciGraphPlugin, private readonly items: Ambiguous[]) {
		super(plugin.app);
		this.setPlaceholder(`${counted(items.length, 'entry', 'entries')} with several possible works`);
	}

	getItems(): Ambiguous[] {
		return this.items;
	}

	getItemText({ work, entry, options }: Ambiguous): string {
		return `${workLabel(work, this.plugin.settings.labelLanguage)} — ${options} possible works for: ${entry.slice(0, 160)}`;
	}

	onChooseItem({ work }: Ambiguous, event: MouseEvent | KeyboardEvent): void {
		void openWork(this.app, work, event.ctrlKey || event.metaKey);
	}
}

export function reviewAmbiguous(plugin: SciGraphPlugin): void {
	const items: Ambiguous[] = [];
	for (const work of plugin.index.works.values()) {
		if (!work.note || work.redirect) continue;
		for (const r of work.references) if (r.proposals?.length && !r.orphaned) items.push({ work, entry: r.anchor.exact, options: r.proposals.length });
	}
	if (items.length === 0) new Notice('No reference waits for a choice.');
	else new AmbiguousModal(plugin, items).open();
}
