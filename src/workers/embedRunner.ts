import type { EmbedPort } from '../analysis/vectorService';
import { pause } from '../core/cooperative';
import { EmbedCore } from './embedCore';
import type { EmbedRequest, EmbedResponse, ModelBytes } from './embedProtocol';

/** How the texts of a model are embedded: the worker's code, how many workers share the batches, and the in-window fallback. */
export interface RunnerPlan {
	code: string;
	workers: number;
	/** Runs the model in Obsidian itself when no worker can be started; null for a model that runs only in a worker. */
	inWindow: (() => EmbedCore) | null;
}

interface Pooled {
	worker: Worker;
	waiting: Map<number, { resolve: (r: EmbedResponse) => void; reject: (e: Error) => void }>;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Request = DistributiveOmit<EmbedRequest, 'id'>;

/**
 * Runs the embedding in web workers, so that the window stays free: each batch is dealt to the workers, one share
 * each, and put back together in order. When no worker can be started, the default model runs in Obsidian itself, a
 * batch at a time with the hand given back between them.
 */
export class EmbedRunner implements EmbedPort {
	private pool: Pooled[] = [];
	private url: string | null = null;
	private core: EmbedCore | null = null;
	private loaded = false;
	private next = 0;

	constructor(private readonly modelKey: string, private readonly readModel: () => Promise<ModelBytes>, private readonly plan: RunnerPlan) {
		try {
			this.url = URL.createObjectURL(new Blob([plan.code], { type: 'text/javascript' }));
			for (let i = 0; i < plan.workers; i++) this.pool.push(this.start(this.url));
		} catch (error) {
			this.dropWorkers(error instanceof Error ? error : new Error(String(error)));
		}
	}

	private start(url: string): Pooled {
		const pooled: Pooled = { worker: new Worker(url), waiting: new Map() };
		pooled.worker.onmessage = (event: MessageEvent<EmbedResponse>) => {
			const w = pooled.waiting.get(event.data.id);
			pooled.waiting.delete(event.data.id);
			w?.resolve(event.data);
		};
		pooled.worker.onerror = (event) => {
			// A worker failed (it could not load, for example): what was asked fails, and what comes next runs here if it can.
			event.preventDefault();
			console.warn('Sci-Graph: an embedding worker failed.', event.message);
			this.dropWorkers(new Error(event.message || 'The embedding worker failed.'));
		};
		return pooled;
	}

	/** How many workers embed the texts; 0 when they run in Obsidian (for tests and diagnostics). */
	get workers(): number {
		return this.pool.length;
	}

	private dropWorkers(error: Error): void {
		for (const p of this.pool) {
			p.worker.terminate();
			for (const w of p.waiting.values()) w.reject(error);
		}
		this.pool = [];
		if (this.url) URL.revokeObjectURL(this.url);
		this.url = null;
		this.core = this.plan.inWindow?.() ?? null;
		this.loaded = false;
	}

	private async call(request: Request, at = 0, transfer: Transferable[] = []): Promise<EmbedResponse & { ok: true }> {
		const full: EmbedRequest = { ...request, id: this.next++ };
		let response: EmbedResponse;
		const pooled = this.pool[at];
		if (pooled) {
			response = await new Promise<EmbedResponse>((resolve, reject) => {
				pooled.waiting.set(full.id, { resolve, reject });
				pooled.worker.postMessage(full, transfer);
			});
		} else if (this.core) {
			await pause();
			response = this.core.handle(full);
		} else throw new Error('The embedding worker could not be started, and this model runs only in a worker.');
		if (!response.ok) throw new Error(response.error);
		return response;
	}

	private async ensureLoaded(): Promise<void> {
		if (this.loaded) return;
		const files = await this.readModel();
		// Each worker gets its own copy of the files; the last one takes them over, with no copy.
		const n = Math.max(1, this.pool.length);
		await Promise.all(Array.from({ length: n }, (_, i) => this.call({ type: 'load', files }, i, i === n - 1 && this.pool.length > 0 ? Object.values(files) : [])));
		this.loaded = true;
	}

	async keys(texts: string[]): Promise<string[]> {
		return (await this.call({ type: 'keys', modelKey: this.modelKey, texts })).keys ?? [];
	}

	async embed(texts: string[]): Promise<{ keys: string[]; vectors: Float32Array; dims: number }> {
		await this.ensureLoaded();
		const n = Math.max(1, Math.min(this.pool.length, texts.length));
		// Dealt in turn, so that each worker gets texts from all over the batch, long and short alike.
		const shares = Array.from({ length: n }, (_, k) => texts.filter((_, i) => i % n === k));
		const answers = await Promise.all(shares.map((share, k) => this.call({ type: 'embed', modelKey: this.modelKey, texts: share }, k)));
		const dims = answers[0]?.dims ?? 0;
		const keys: string[] = [];
		const vectors = new Float32Array(texts.length * dims);
		texts.forEach((_, i) => {
			const answer = answers[i % n];
			const row = Math.floor(i / n);
			keys.push(answer?.keys?.[row] ?? '');
			vectors.set((answer?.vectors ?? new Float32Array(0)).subarray(row * dims, (row + 1) * dims), i * dims);
		});
		return { keys, vectors, dims };
	}

	destroy(): void {
		this.dropWorkers(new Error('The embedding worker was stopped.'));
		this.core = null;
	}
}
