import { TFile } from 'obsidian';
import { EMBED_MODEL, EmbedModel } from '../analysis/embedModel';
import { buildCorpusIndex, SearchBuildReport } from '../analysis/searchBuild';
import { CorpusIndex, PassageRef, searchCorpus, SearchMode, SearchResult, SearchWork } from '../analysis/searchCore';
import { terms } from '../analysis/searchText';
import { locateAnchor } from '../core/anchors';
import { breather } from '../core/cooperative';
import { displayedText } from '../core/priority';
import { workLabel } from '../format/labels';
import { passageStream } from '../ingest/passages';
import { withoutProperties } from '../ingest/noteText';
import type SciGraphPlugin from '../plugin';
import { EmbedRunner } from '../workers/embedRunner';
import { mapWorks } from './mapWorks';
import { OpenPlace, openWorkSheet } from './navigation';
import { openNoteAt } from './openAt';
import { vaultFiles } from './vaultFiles';
import { planOf } from './vectorCommand';

/** What a question gives the search view. */
export interface SearchAnswer {
	result: SearchResult;
	/** The question's terms, to highlight them. */
	terms: string[];
	model: EmbedModel;
	/** Why the meaning side was left out, or null when it was searched (or not asked for). */
	noMeaning: string | null;
	/** True when the meaning side was left out because the model is not downloaded: the view offers to download it. */
	canDownload: boolean;
	/** Milliseconds to embed the question and to search. */
	embedMs: number;
	searchMs: number;
}

export interface SearchProgress {
	done: number;
	total: number;
}

/**
 * The corpus search of the plugin: the index of the map's works, built at the first question and kept until a note
 * or the vectors change (then built again in the background, the old one answering meanwhile), and the question
 * embedded by the map's model in a worker of its own, started at the first question and stopped with the view.
 */
export class SearchController {
	private index: CorpusIndex | null = null;
	private building: Promise<CorpusIndex> | null = null;
	private stale = true;
	private runner: EmbedRunner | null = null;
	private runnerKey = '';
	private readonly listeners = new Set<() => void>();
	/** What the last build did: the view shows it, the in-Obsidian checks read it. */
	lastBuild: SearchBuildReport | null = null;

	constructor(private readonly plugin: SciGraphPlugin) {
		const invalidate = (file: unknown): void => {
			if (file instanceof TFile && file.extension === 'md') this.invalidate();
		};
		const { vault } = plugin.app;
		plugin.registerEvent(vault.on('modify', invalidate));
		plugin.registerEvent(vault.on('create', invalidate));
		plugin.registerEvent(vault.on('delete', invalidate));
		plugin.registerEvent(vault.on('rename', invalidate));
	}

	/** A note or the vectors changed: the next question builds the index again. Nothing is computed now. */
	invalidate(): void {
		this.stale = true;
	}

	/** Called when a new index replaces the one a result came from. */
	onIndexChanged(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** The model of the map (its passages and vectors are searched); potion when there is no map or its model is unknown. */
	private async model(): Promise<EmbedModel> {
		return (await this.plugin.vectors.mapModel()) ?? EMBED_MODEL;
	}

	/**
	 * The index to answer with: the current one if it is up to date, else a new one (the old one answers while it is
	 * built, if there is one). `onProgress` follows a build the caller waits for.
	 */
	async currentIndex(onProgress: (p: SearchProgress) => void = () => undefined): Promise<CorpusIndex> {
		const model = await this.model();
		if (this.index && this.index.model !== model.key) this.stale = true;
		if (this.index && !this.stale) return this.index;
		this.building ??= this.build(model, onProgress);
		if (this.index && this.index.model === model.key) return this.index;
		return this.building;
	}

	private async build(model: EmbedModel, onProgress: (p: SearchProgress) => void): Promise<CorpusIndex> {
		const { app, index } = this.plugin;
		this.stale = false;
		try {
			const pause = breather(25);
			const built = await buildCorpusIndex(
				{
					fs: vaultFiles(app),
					works: () => mapWorks(index, this.plugin.settings.labelLanguage, this.plugin.graphState.filters, pause),
					body: (path) => this.body(path),
					pause,
					now: () => performance.now(),
					log: (message, error) => console.warn(`Sci-Graph: ${message}`, error),
				},
				model,
				(done, total) => onProgress({ done, total }),
			);
			const replaced = this.index !== null;
			this.index = built.index;
			this.lastBuild = built.report;
			if (replaced) for (const listener of this.listeners) listener();
			return built.index;
		} catch (error) {
			this.stale = true;
			throw error;
		} finally {
			this.building = null;
		}
	}

	private async body(path: string): Promise<string | null> {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? withoutProperties(await this.plugin.app.vault.cachedRead(file)) : null;
	}

	/** The worker that embeds questions, for the index's model: one copy of it, whatever the machine. */
	private queryRunner(model: EmbedModel): EmbedRunner {
		if (this.runner && this.runnerKey === model.key) return this.runner;
		this.release();
		const files = this.plugin.vectors.files(model);
		this.runner = new EmbedRunner(model.key, () => files.read(), planOf(model, 1));
		this.runnerKey = model.key;
		return this.runner;
	}

	async search(text: string, mode: SearchMode, onProgress?: (p: SearchProgress) => void): Promise<SearchAnswer> {
		const index = await this.currentIndex(onProgress);
		const model = await this.model();
		const wanted = terms(text);
		let vector: Float32Array | null = null;
		let noMeaning: string | null = null;
		let canDownload = false;
		const started = performance.now();
		if (mode !== 'words') {
			if (!index.vectors || index.vectors.filled === 0) noMeaning = `No vectors of ${model.name} yet: run "Compute the vectors of the works".`;
			else if (!(await this.plugin.vectors.files(model).present())) {
				noMeaning = `The model ${model.name} is not downloaded: the meaning of the question cannot be read.`;
				canDownload = true;
			} else {
				const out = await this.queryRunner(model).embed([text]);
				const v = out.vectors.subarray(0, out.dims);
				vector = v.some((x) => x !== 0) ? v : null;
				if (!vector) noMeaning = 'The model knows none of the words of the question.';
			}
		}
		const embedMs = performance.now() - started;
		const result = await searchCorpus(index, { terms: wanted, vector }, mode, breather(25));
		return { result, terms: wanted, model, noMeaning, canDownload, embedMs, searchMs: performance.now() - started - embedMs };
	}

	/** The mode the search view starts on, the map's model's. */
	async defaultMode(): Promise<SearchMode> {
		return (await this.model()).searchMode;
	}

	/** Asks for the map's model and downloads it (the consent window first); false when it was not. */
	async downloadModel(): Promise<boolean> {
		return this.plugin.vectors.downloadModel(await this.model());
	}

	/** The text of the passages of a work's note by their ids ('' for a work without a note: its abstract), to show them. */
	async texts(work: SearchWork, ids: readonly string[]): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		if (!work.note) {
			const found = this.plugin.index.resolve(work.id);
			out.set('', found ? displayedText(found.assertions, 'abstract') : '');
			return out;
		}
		const body = await this.body(work.note);
		const model = await this.model();
		const wanted = new Set(ids);
		const pause = breather(25);
		// Cut until the passages shown are found: a long note is not cut whole for three passages near its start.
		for (const p of body ? passageStream(body, model.passageWords) : []) {
			if (wanted.has(p.id)) out.set(p.id, p.text);
			if (out.size === wanted.size) break;
			await pause();
		}
		return out;
	}

	/** The label of a work, as the graph names it ("Ahmad et al., 2020"). */
	label(work: SearchWork): string {
		const found = this.plugin.index.resolve(work.id);
		return found ? workLabel(found, this.plugin.settings.labelLanguage) : work.title;
	}

	/** Opens a work's note at a passage (its anchor found again, the passage's first line selected); a work without a note in the work sheet. */
	async open(work: SearchWork, passage: PassageRef | null, place: OpenPlace): Promise<void> {
		const { app } = this.plugin;
		const file = work.note ? app.vault.getAbstractFileByPath(work.note) : null;
		if (!(file instanceof TFile)) {
			const sheet = await openWorkSheet(app);
			sheet?.showWork(work.id);
			return;
		}
		await openNoteAt(app, file, place, (body) => (passage ? locateAnchor(body, { type: 'TextQuoteSelector', exact: passage.exact, prefix: passage.prefix, suffix: '' }) : null), true);
	}

	/** The question's worker holds a copy of the model (the multilingual one: ~750 MB): stopped when the view closes. */
	release(): void {
		this.runner?.destroy();
		this.runner = null;
		this.runnerKey = '';
	}

	destroy(): void {
		this.release();
		this.index = null;
		this.listeners.clear();
	}
}

/** Number of works, passages and documents of the last build, for the view's status line. */
export function buildSummary(report: SearchBuildReport | null): string {
	if (!report) return '';
	return `${report.works.toLocaleString('en-US')} works, ${report.passages.toLocaleString('en-US')} passages, index built in ${report.seconds.toFixed(1)} s`;
}
