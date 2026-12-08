import { Notice, ProgressBarComponent, TFile } from 'obsidian';
import embedWorkerCode from 'embed-worker:code';
import minilmWorkerCode from 'minilm-worker:code';
import { EMBED_MODEL, EmbedModel, MODELS, modelOfId, modelOfKey, onnxWorkerCount } from '../analysis/embedModel';
import { mapModelKey } from '../analysis/mapService';
import { VectorProgress, VectorReport, VectorService } from '../analysis/vectorService';
import { breather } from '../core/cooperative';
import { withoutProperties } from '../ingest/noteText';
import type SciGraphPlugin from '../plugin';
import { EmbedCore } from '../workers/embedCore';
import { EmbedRunner, RunnerPlan } from '../workers/embedRunner';
import { mapWorks } from './mapWorks';
import { askToDownload, ModelFiles } from './modelDownload';
import { vaultFiles } from './vaultFiles';

/** The machine's memory in GB from Electron (in KB there); 8 when it cannot be read (mobile, or another host). */
function memoryGB(): number {
	const info = (window as unknown as { process?: { getSystemMemoryInfo?: () => { total: number } } }).process?.getSystemMemoryInfo?.();
	return info ? info.total / 1024 ** 2 : 8;
}

const onnxWorkers = (): number => onnxWorkerCount(navigator.hardwareConcurrency || 4, memoryGB());

/** How a model's texts are embedded; `onnxWorkers` copies of the multilingual model (each holds it all in memory). */
export const planOf = (model: EmbedModel, workers = onnxWorkers()): RunnerPlan =>
	model.kind === 'onnx' ? { code: minilmWorkerCode, workers, inWindow: null } : { code: embedWorkerCode, workers: 1, inWindow: () => new EmbedCore() };

interface Slot {
	files: ModelFiles;
	runner: EmbedRunner | null;
	service: VectorService | null;
	download: Promise<boolean> | null;
}

/** The command "Compute the vectors of the works": the model (asked for, if absent), the service, the notices. */
export class VectorController {
	private readonly slots = new Map<string, Slot>();
	private busy = false;
	/** What the last complete run did: the in-Obsidian checks read it. */
	lastReport: VectorReport | null = null;

	constructor(private readonly plugin: SciGraphPlugin) {
		const { manifest, app } = plugin;
		const dir = manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`;
		for (const model of MODELS) this.slots.set(model.key, { files: new ModelFiles(app, model, `${dir}/models/${model.name}`), runner: null, service: null, download: null });
	}

	private slot(model: EmbedModel): Slot {
		return this.slots.get(model.key) as Slot;
	}

	/** A model's files in the plugin's folder. */
	files(model: EmbedModel = EMBED_MODEL): ModelFiles {
		return this.slot(model).files;
	}

	/** How many workers embed a model's texts (0: in Obsidian, or not started yet), for the checks. */
	workers(model: EmbedModel = EMBED_MODEL): number {
		return this.slot(model).runner?.workers ?? 0;
	}

	/** The vector of each work by a model (its key), once they are computed in this session (for the map). */
	workVectors(key: string): Map<string, Float32Array> {
		return this.slots.get(key)?.service?.workVectors() ?? new Map<string, Float32Array>();
	}

	/** Of the same run, the keys of the works read from their title and abstract. */
	textKeys(key: string): Map<string, string> {
		return this.slots.get(key)?.service?.textKeys() ?? new Map<string, string>();
	}

	/** The model "Recompute the map" uses: the setting's. */
	chosenModel(): EmbedModel {
		return modelOfId(this.plugin.settings.mapModel);
	}

	/** The model updates of the map use: the map's own (its `map.json`), the setting's without a map; null for a model this version does not know. */
	async mapModel(): Promise<EmbedModel | null> {
		const key = await mapModelKey(vaultFiles(this.plugin.app));
		return key ? modelOfKey(key) : this.chosenModel();
	}

	/** Asks, then downloads; false when the user said no or the download failed. A second call during one joins it. */
	downloadModel(model: EmbedModel = EMBED_MODEL): Promise<boolean> {
		const slot = this.slot(model);
		slot.download ??= this.askAndDownload(model).finally(() => (slot.download = null));
		return slot.download;
	}

	private async askAndDownload(model: EmbedModel): Promise<boolean> {
		const files = this.files(model);
		const { activity } = this.plugin;
		const task = `model:${model.id}`;
		if (!(await askToDownload(this.plugin.app, files))) return false;
		const notice = new Notice('', 0);
		const text = notice.messageEl.createDiv({ text: 'Downloading the model…' });
		const bar = new ProgressBarComponent(notice.messageEl);
		try {
			await files.download((progress) => {
				text.setText(progress.text);
				bar.setValue(100 * (progress.share ?? 0));
				activity.set(task, progress);
			});
			notice.hide();
			// Before "downloaded" is said: those listening look for the files again.
			activity.set(task, null);
			new Notice(`The model ${model.name} is downloaded.`);
			return true;
		} catch (error) {
			notice.hide();
			activity.set(task, null);
			console.error('Sci-Graph: could not download the model', error);
			new Notice(`Could not download the model: ${error instanceof Error ? error.message : String(error)}`, 10000);
			return false;
		}
	}

	private runner(model: EmbedModel): EmbedRunner {
		const slot = this.slot(model);
		slot.runner ??= new EmbedRunner(model.key, () => slot.files.read(), planOf(model));
		return slot.runner;
	}

	private service(model: EmbedModel): VectorService {
		const { app, index } = this.plugin;
		const slot = this.slot(model);
		slot.service ??= new VectorService(
			{
				fs: vaultFiles(app),
				// Through the slot: a model's workers are stopped between runs (see `compute`) and started again on demand.
				port: { keys: (texts) => this.runner(model).keys(texts), embed: (texts) => this.runner(model).embed(texts) },
				works: () => mapWorks(index, this.plugin.settings.labelLanguage, this.plugin.graphState.filters, breather(25)),
				body: async (path) => {
					const file = app.vault.getAbstractFileByPath(path);
					return file instanceof TFile ? withoutProperties(await app.vault.cachedRead(file)) : null;
				},
				pause: breather(25),
				now: () => performance.now(),
				log: (message, error) => console.warn(`Sci-Graph: ${message}`, error),
			},
			model,
		);
		return slot.service;
	}

	/**
	 * The vectors of the graph's works by `model` (the map's, by default: see `mapModel`); then, unless `place` is false,
	 * the works new or changed since the map get their place on it, and only then is the passage list written.
	 */
	async compute(place = true, model?: EmbedModel): Promise<VectorReport | null> {
		if (this.busy) {
			new Notice('The vectors are already being computed.');
			return null;
		}
		if (!this.plugin.ready) {
			new Notice('The notes are still being read: try again in a moment.');
			return null;
		}
		this.busy = true;
		let notice: Notice | null = null;
		let used: EmbedModel | null = null;
		try {
			used = model ?? (await this.mapModel());
			if (!used) throw new Error('the map was made with a model this version of Sci-Graph does not know: recompute the map.');
			if (!(await this.files(used).present()) && !(await this.downloadModel(used))) return null;
			const shown = new Notice('Computing the vectors…', 0);
			notice = shown;
			let last = 0;
			const show = (p: VectorProgress): void => {
				// A notice redrawn for every batch would cost more than the batch.
				if (performance.now() - last < 250 && p.done < p.total) return;
				last = performance.now();
				const text = p.phase === 'reading' ? `Reading the notes: ${p.done} of ${p.total}` : `Computing the vectors: ${p.done} of ${p.total} texts`;
				shown.setMessage(text);
				this.plugin.activity.set('vectors', { text, share: p.total > 0 ? p.done / p.total : null });
			};
			const service = this.service(used);
			const report = await service.run(show);
			notice.hide();
			this.lastReport = report;
			// A note counts as up to date once its work is placed; a map left behind keeps the list before, so the changes are found again.
			if (place && report.complete && (await this.plugin.map.placeNew(used.key, report.changed))) await service.writePassages();
			// New vectors: the corpus search reads them at its next question.
			this.plugin.search.invalidate();
			new Notice(
				`Vectors of ${report.works} works (${report.withPassages} from their passages, ${used.name}): ${report.embedded} texts computed, ${report.reused} already known, ${report.seconds.toFixed(1)} s.`,
				10000,
			);
			return report;
		} catch (error) {
			notice?.hide();
			console.error('Sci-Graph: could not compute the vectors', error);
			new Notice(`Could not compute the vectors: ${error instanceof Error ? error.message : String(error)}`, 10000);
			return null;
		} finally {
			this.busy = false;
			this.plugin.activity.set('vectors', null);
			// The multilingual model's workers hold a copy of it each: their memory goes back as soon as the run is over.
			if (used?.kind === 'onnx') this.stop(this.slot(used));
		}
	}

	private stop(slot: Slot): void {
		slot.runner?.destroy();
		slot.runner = null;
	}

	/** Once the map of a model is written: its works are placed, so the passage list of the last run is written. */
	async writePassages(model: EmbedModel): Promise<void> {
		await this.slot(model).service?.writePassages();
	}

	destroy(): void {
		for (const slot of this.slots.values()) {
			this.stop(slot);
			slot.service = null;
		}
	}
}
