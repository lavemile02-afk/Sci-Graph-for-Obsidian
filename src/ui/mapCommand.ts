import { debounce, Notice, TFile } from 'obsidian';
import { MapReport, MapService, MAP_DIR, readPlacedTexts, undoMap } from '../analysis/mapService';
import { parsePositions } from '../analysis/mapFiles';
import type { LinkRows } from '../analysis/mapStrings';
import { pendingWorks } from '../analysis/mapUpdates';
import { passageListPath, readPassageIds } from '../analysis/passageList';
import type { VectorWork } from '../analysis/vectorService';
import { workText } from '../analysis/workVectors';
import { breather } from '../core/cooperative';
import { openalexIdOf } from '../core/model';
import { textKey } from '../core/sha256';
import { counted } from '../format/plural';
import { withoutProperties } from '../ingest/noteText';
import type SciGraphPlugin from '../plugin';
import { CITING_REFERENCES, citingLinks, readCitingReferences } from '../sources/citingReferences';
import { MapRunner } from '../workers/mapRunner';
import { mapFilters, mapWorksOf } from './mapWorks';
import { graphViews } from './navigation';
import { vaultFiles } from './vaultFiles';

/** The commands "Recompute the map" and "Undo the last recomputation of the map", and the update of the map work by work: the service, the notices, the view. */
export class MapController {
	private runner: MapRunner | null = null;
	private service: MapService | null = null;
	private busy = false;
	/** What the last complete recomputation did: the in-Obsidian checks read it. */
	lastReport: MapReport | null = null;
	/** How many works the map is behind on (new or changed): the graph view's button says it. */
	pending = 0;
	private counting: Promise<void> = Promise.resolve();
	/** Typing and saves come in bursts: the count is made when they have settled. */
	readonly checkPending = debounce(() => void this.count(), 1500, true);

	constructor(private readonly plugin: SciGraphPlugin) {}

	/** The graph of the Map as its views build it, built once for both: seconds on a laptop for a large corpus. */
	private works = async () => {
		const { index, settings, graphState, graphData } = this.plugin;
		return mapWorksOf(index, (await graphData.get(index, settings.labelLanguage, mapFilters(graphState.filters), breather(25))).graph);
	};

	private body = async (path: string): Promise<string | null> => {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? withoutProperties(await this.plugin.app.vault.cachedRead(file)) : null;
	};

	private citations = (): [string, string][] => [...this.plugin.index.works.keys()].flatMap((id) => this.plugin.index.citersOf(id).map((c): [string, string] => [c.from, id]));

	/** The citing works' reference lists, read once: they are large, and only a new file changes them. */
	private references: { files: string; read: Promise<Map<string, string[]>> } | null = null;

	/** The links last made from those lists, kept until the corpus or the files change: a second to make on a laptop. */
	private links: { files: string; made: Promise<[string, string][]> } | null = null;

	corpusChanged(): void {
		this.links = null;
	}

	/** The links of those lists between works of the corpus: drawn on the map, never counted (spec 10). */
	drawnLinks = async (): Promise<[string, string][]> => {
		const fs = vaultFiles(this.plugin.app);
		const files = (await fs.exists(CITING_REFERENCES)) ? (await fs.list(CITING_REFERENCES)).join('\n') : '';
		if (this.links?.files !== files) {
			const made = this.makeLinks(fs, files);
			this.links = { files, made };
			made.catch(() => (this.links = null));
		}
		return this.links.made;
	};

	private async makeLinks(fs: ReturnType<typeof vaultFiles>, files: string): Promise<[string, string][]> {
		if (this.references?.files !== files) this.references = { files, read: readCitingReferences(fs, breather(25)) };
		const refs = await this.references.read;
		if (refs.size === 0) return [];
		const byOpenalex = new Map([...this.plugin.index.works.values()].flatMap((work): [string, string][] => {
			const openalex = openalexIdOf(work);
			return openalex ? [[openalex, work.id]] : [];
		}));
		return citingLinks(refs, byOpenalex, this.citations(), breather(25));
	}

	/** A worker of its own, as a view may ask while the map is being computed; one ordering at a time. */
	private readonly orderer = new MapRunner();
	private ordering: Promise<unknown> = Promise.resolve();

	orderLinks(positions: Float32Array, links: LinkRows): Promise<Uint32Array> {
		const next = this.ordering.then(() => this.orderer.order(positions, links));
		this.ordering = next.catch(() => undefined);
		return next;
	}

	/** New reference lists were kept: read again, and the strings made again when the Map shows. */
	async referencesChanged(): Promise<void> {
		this.references = this.links = null;
		await this.services().forgetBundles();
		this.refreshViews();
	}

	private services(): MapService {
		const { app, vectors } = this.plugin;
		this.runner ??= new MapRunner();
		this.service ??= new MapService({
			fs: vaultFiles(app),
			port: this.runner,
			works: this.works,
			citations: this.citations,
			drawnLinks: this.drawnLinks,
			body: this.body,
			vectors: (model) => vectors.workVectors(model),
			textKeys: (model) => vectors.textKeys(model),
			pause: breather(25),
			now: () => new Date(),
		});
		return this.service;
	}

	/** The view reads the files again when they changed (its own check of their dates). */
	private refreshViews(): void {
		for (const view of graphViews(this.plugin.app)) view.dataChanged();
	}

	/**
	 * Never runs on its own: only the user's command. With the model of the setting "Model for the map", whatever the map
	 * before was made with; the vectors are brought up to date first, which is quick when they are.
	 */
	async recompute(): Promise<MapReport | null> {
		const { plugin } = this;
		if (this.busy) {
			new Notice('The map is already being computed.');
			return null;
		}
		if (!plugin.ready) {
			new Notice('The notes are still being read: try again in a moment.');
			return null;
		}
		this.busy = true;
		plugin.activity.set('map', { text: 'Preparing…', share: null });
		let notice: Notice | null = null;
		try {
			const model = plugin.vectors.chosenModel();
			// The map is about to be made again: no need to place anything on the old one.
			if (!(await plugin.vectors.compute(false, model))) return null;
			const shown = new Notice('Computing the map…', 0);
			notice = shown;
			let last = 0;
			const report = await this.services().recompute(model.key, (stage, share) => {
				if (performance.now() - last < 250) return;
				last = performance.now();
				const text = `Computing the map: ${stage.toLowerCase()}${share > 0 ? ` (${Math.round(share * 100)} %)` : ''}`;
				shown.setMessage(text);
				plugin.activity.set('map', { text, share: share > 0 ? share : null });
			});
			notice.hide();
			if (!report) return null;
			await plugin.vectors.writePassages(model);
			this.lastReport = report;
			this.refreshViews();
			this.offerUndo(`Map of ${report.works} works: ${report.levels.join(' / ')} regions, ${report.seconds.toFixed(0)} s.`);
			return report;
		} catch (error) {
			notice?.hide();
			console.error('Sci-Graph: could not compute the map', error);
			new Notice(`Could not compute the map: ${error instanceof Error ? error.message : String(error)}`, 10000);
			return null;
		} finally {
			this.busy = false;
			plugin.activity.set('map', null);
		}
	}

	/** The graph view found a map without its citation strings. */
	async rebuildBundles(): Promise<void> {
		let notice: Notice | null = null;
		try {
			const written = await this.services().rebuildBundles((stage, share) => {
				notice ??= new Notice('', 0);
				notice.setMessage(`Drawing the map: ${stage.toLowerCase()} (${Math.round(share * 100)} %)`);
			});
			if (written) this.refreshViews();
		} catch (error) {
			console.warn('Sci-Graph: could not bundle the citations of the map', error);
		} finally {
			(notice as Notice | null)?.hide();
		}
	}

	private offerUndo(message: string): void {
		const notice = new Notice(message, 15000);
		notice.messageEl.createEl('button', { text: 'Undo', cls: 'mod-cta' }).addEventListener('click', () => {
			notice.hide();
			void this.undo();
		});
	}

	async undo(): Promise<boolean> {
		const restored = await undoMap(vaultFiles(this.plugin.app));
		new Notice(restored ? 'The map before the last recomputation is back.' : 'There is no earlier map to go back to.');
		if (restored) this.refreshViews();
		return restored;
	}

	/** Stops a computation under way (the notice has no button for it: the command palette does). */
	cancel(): void {
		this.service?.cancel();
	}

	/**
	 * After the vectors of the map's model: the works that arrived since the map, and those whose passages changed, get
	 * their place among their neighbours. False when the map is left behind (an error, or too many works).
	 */
	async placeNew(model: string, changed: readonly string[] = []): Promise<boolean> {
		try {
			const placed = await this.services().placeNew(model, changed);
			if (placed) {
				new Notice(`${counted(placed, 'work is', 'works are')} placed on the map.`);
				this.refreshViews();
			}
			return placed !== null;
		} catch (error) {
			console.warn('Sci-Graph: could not place the new works on the map', error);
			return false;
		}
	}

	/** The button of the graph view: the vectors of the new and changed works, then their places. */
	async update(): Promise<void> {
		await this.plugin.vectors.compute();
		await this.count();
	}

	/** Counts, one count at a time, the works the map is behind on, and tells the graph views. */
	private count(): Promise<void> {
		this.counting = this.counting.then(() => this.countPending()).catch((error) => console.warn('Sci-Graph: could not look for works to add to the map', error));
		return this.counting;
	}

	private async countPending(): Promise<void> {
		const { plugin } = this;
		const views = graphViews(plugin.app).filter((view) => view.isMap());
		// The count reads the whole corpus: nothing is counted when no Map shows its button.
		if (!plugin.ready || views.length === 0) return;
		const fs = vaultFiles(plugin.app);
		const positions = parsePositions((await fs.exists(`${MAP_DIR}/positions.tsv`)) ? await fs.read(`${MAP_DIR}/positions.tsv`) : '');
		const model = await plugin.vectors.mapModel();
		const list = model ? await plugin.app.vault.adapter.stat(passageListPath(model.key)) : null;
		this.pending = positions && positions.ids.length > 0 && model
			? (await pendingWorks({
				works: await this.works(),
				placed: new Set(positions.ids),
				placedTexts: await readPlacedTexts(fs),
				textKey: (w) => this.keyOf(model.key, w),
				passageWords: model.passageWords,
				listedAt: list?.mtime ?? null,
				listed: () => readPassageIds(fs, model.key),
				modified: (note) => {
					const file = plugin.app.vault.getAbstractFileByPath(note);
					return file instanceof TFile ? file.stat.mtime : null;
				},
				body: this.body,
				pause: breather(25),
			})).length
			: 0;
		for (const view of views) view.showMapUpdate();
	}

	/** The keys already hashed, by work: hashing 50,000 texts takes about a second of processor at each count. */
	private readonly keys = new Map<string, { model: string; title: string; abstract: VectorWork['abstract']; key: string }>();

	private keyOf(model: string, { id, title, abstract }: VectorWork): string {
		const known = this.keys.get(id);
		if (known && known.model === model && known.title === title && known.abstract === abstract) return known.key;
		const key = textKey(model, workText(title, abstract));
		this.keys.set(id, { model, title, abstract, key });
		return key;
	}

	destroy(): void {
		this.orderer.cancel();
		this.runner?.cancel();
		this.runner = null;
		this.service = null;
	}
}
