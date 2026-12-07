/**
 * The vectors of the works, end to end (format spec 2, 2.4 and 5): the texts of every work (its passages, or its
 * title and abstract), their keys, the vectors already in `vectors/`, only the missing ones embedded (in a worker, by
 * batches), the shards written back, and the vector of each work kept in memory. The passage list is written by
 * `writePassages`, once the caller has placed the works on the map: a note is up to date only then.
 * The files go through the store's `FileSystem` and the embedding through a port: no Obsidian here.
 */
import { writeFileAtomic } from '../core/atomicFile';
import { SCHEMA_VERSION } from '../core/model';
import { FileSystem, ROOT, serialize } from '../core/store';
import { Passage, passagesOf } from '../ingest/passages';
import type { EmbedModel } from './embedModel';
import { changedWorks, PassageIds, readPassageIds, writePassageList } from './passageList';
import { ModelInfo, modelMatches, parseModelInfo, shardOf, VectorShards } from './vectorStore';
import { passageText, workText, workVector } from './workVectors';

/** What the service asks of the embedding (a worker, in the plugin). The keys are `textKey(modelKey, text)`. */
export interface EmbedPort {
	keys(texts: string[]): Promise<string[]>;
	/** A row of `dims` numbers per text, all zero for a text without a known token. */
	embed(texts: string[]): Promise<{ keys: string[]; vectors: Float32Array; dims: number }>;
}

/** What a work gives the service: its displayed title and abstract, and the note it is read from (if any). */
export interface VectorWork {
	id: string;
	title: string;
	abstract: string;
	note: string | null;
}

export interface VectorHost {
	fs: FileSystem;
	port: EmbedPort;
	works(): Promise<VectorWork[]>;
	/** The body of a note without its properties; null when it cannot be read. */
	body(note: string): Promise<string | null>;
	/** Gives the hand back to the window. */
	pause(): Promise<void>;
	now(): number;
	log(message: string, error?: unknown): void;
}

export interface VectorProgress {
	phase: 'reading' | 'embedding';
	done: number;
	total: number;
}

export interface VectorReport {
	works: number;
	/** Works read from their passages; the others from their title and abstract. */
	withPassages: number;
	passages: number;
	/** Distinct texts asked for. */
	texts: number;
	embedded: number;
	reused: number;
	shardsWritten: number;
	/** Works whose passages are not those the previous passage list held (none without a previous list): the map places them again. */
	changed: string[];
	/** False when the run was cancelled: nothing was pruned. */
	complete: boolean;
	seconds: number;
	/** Seconds spent in each step, to see where a run goes. */
	phases: Record<string, number>;
}

export const EMBED_BATCH = 256;
const KEY_BATCH = 512;
/** Shards are written back after this many batches, so that a closed window does not lose an hour of work. */
const CHECKPOINT_BATCHES = 80;

interface Item {
	kind: Passage['kind'];
	text: string;
	key: string;
}

interface Planned {
	id: string;
	items: Item[];
	withPassages: boolean;
}

interface Plan {
	planned: Planned[];
	texts: Map<string, string>;
	/** The passage ids of each work, as the new passage list will hold them. */
	passageIds: PassageIds;
}

const isZero = (v: Float32Array): boolean => v.every((x) => x === 0);

export class VectorService {
	private vectors = new Map<string, Float32Array>();
	private keys = new Map<string, string>();
	private running = false;
	/** The lines of the passage list of the last complete run, until `writePassages` writes them. */
	private unlisted: string[] | null = null;

	constructor(private readonly host: VectorHost, readonly model: Pick<EmbedModel, 'name' | 'revision' | 'key' | 'passageWords' | 'titled'>) {}

	/** The vector of each work (length 1), as of the last complete or partial run. */
	workVectors(): Map<string, Float32Array> {
		return this.vectors;
	}

	/** For each work of those vectors that has no passage, the key of its "title. abstract" (spec 3.7). */
	textKeys(): Map<string, string> {
		return this.keys;
	}

	private folder = (): string => `${ROOT}/vectors/${this.model.key}`;

	async run(onProgress: (p: VectorProgress) => void = () => undefined, signal: { cancelled: boolean } = { cancelled: false }): Promise<VectorReport> {
		if (this.running) throw new Error('The vectors are already being computed.');
		this.running = true;
		try {
			return await this.compute(onProgress, signal);
		} finally {
			this.running = false;
		}
	}

	private async compute(onProgress: (p: VectorProgress) => void, signal: { cancelled: boolean }): Promise<VectorReport> {
		const { host } = this;
		const started = host.now();
		const rows: string[] = [];
		const phases: Record<string, number> = {};
		let lap = started;
		const mark = (name: string): void => {
			const t = host.now();
			phases[name] = (t - lap) / 1000;
			lap = t;
		};
		const { planned, texts, passageIds } = await this.plan(onProgress, rows);
		const before = await readPassageIds(host.fs, this.model.key);
		const changed = before ? changedWorks(before, passageIds) : [];
		mark('reading');

		// Shards: the model.json tells the dimensions; only the files the keys fall in are read.
		const folder = this.folder();
		const infoPath = `${folder}/model.json`;
		let info = (await host.fs.exists(infoPath)) ? parseModelInfo(await host.fs.read(infoPath)) : null;
		let shards = info ? new VectorShards(info.dims) : null;
		const wanted = new Set<string>();
		for (const p of planned) for (const item of p.items) wanted.add(item.key);
		if (shards) await this.loadShards(shards, [...new Set([...wanted].map(shardOf))]);

		const missing = [...wanted].filter((key) => !shards?.has(key));
		mark('shards');
		let embedded = 0;
		let sinceCheckpoint = 0;
		let written = 0;
		for (let at = 0; at < missing.length && !signal.cancelled; at += EMBED_BATCH) {
			const keys = missing.slice(at, at + EMBED_BATCH);
			const out = await host.port.embed(keys.map((k) => texts.get(k) ?? ''));
			if (!shards) {
				// Without a model.json, the first vectors tell the dimensions.
				shards = new VectorShards(out.dims);
				info = { schema_version: SCHEMA_VERSION, model: this.model.name, revision: this.model.revision, dims: out.dims, storage: 'int8', key: 'sha256-64' };
			}
			if (!modelMatches(info as ModelInfo, out.dims)) throw new Error(`${folder} holds vectors of ${(info as ModelInfo).dims} dimensions, the model gives ${out.dims}: it is left as it is.`);
			keys.forEach((key, i) => {
				if (out.keys[i] !== key) throw new Error('The embedding worker answered for other texts than the ones asked.');
				shards?.put(key, out.vectors.subarray(i * out.dims, (i + 1) * out.dims));
				texts.delete(key);
			});
			embedded += keys.length;
			onProgress({ phase: 'embedding', done: embedded, total: missing.length });
			if (++sinceCheckpoint >= CHECKPOINT_BATCHES) {
				sinceCheckpoint = 0;
				written += await this.writeShards(shards, info as ModelInfo);
			}
			await host.pause();
		}

		mark('embedding');
		const complete = !signal.cancelled;
		if (shards && complete) await this.prune(shards, wanted);
		if (shards && info) written += await this.writeShards(shards, info);
		mark('writing');
		await this.vectorsOfWorks(planned, shards);
		mark('work vectors');
		this.unlisted = complete ? rows : null;

		const withPassages = planned.filter((p) => p.withPassages).length;
		return {
			works: planned.length,
			withPassages,
			passages: planned.reduce((n, p) => n + (p.withPassages ? p.items.length : 0), 0),
			texts: wanted.size,
			embedded,
			reused: wanted.size - missing.length,
			shardsWritten: written,
			changed,
			complete,
			seconds: (host.now() - started) / 1000,
			phases,
		};
	}

	/** The texts of every work and their keys; `rows` gets the lines of the passage list. */
	private async plan(onProgress: (p: VectorProgress) => void, rows: string[]): Promise<Plan> {
		const { host } = this;
		const works = await host.works();
		const planned: Planned[] = [];
		const passageIds: PassageIds = new Map();
		const texts = new Map<string, string>();
		let unkeyed: Item[] = [];
		const key = async (): Promise<void> => {
			const keys = await host.port.keys(unkeyed.map((i) => i.text));
			unkeyed.forEach((item, i) => {
				item.key = keys[i] as string;
				texts.set(item.key, item.text);
			});
			unkeyed = [];
		};
		for (const [n, work] of works.entries()) {
			const body = work.note ? await host.body(work.note) : null;
			const passages = body ? passagesOf(body, this.model.passageWords) : [];
			const items: Item[] = passages.map((p) => ({ kind: p.kind, text: passageText(work.title, p.section, p.text, this.model.titled), key: '' }));
			if (passages.length > 0) passageIds.set(work.id, passages.map((p) => p.id));
			for (const p of passages) rows.push(`${JSON.stringify({ id: p.id, work: work.id, section: p.section, kind: p.kind, words: p.words, exact: p.exact, prefix: p.prefix })}\n`);
			// A work without passages is read from its title and abstract; one with nothing to say has no vector.
			if (items.length === 0 && (work.title || work.abstract)) items.push({ kind: 'text', text: workText(work.title, work.abstract), key: '' });
			unkeyed.push(...items);
			planned.push({ id: work.id, items, withPassages: passages.length > 0 });
			if (unkeyed.length >= KEY_BATCH) await key();
			onProgress({ phase: 'reading', done: n + 1, total: works.length });
			await host.pause();
		}
		if (unkeyed.length > 0) await key();
		return { planned, texts, passageIds };
	}

	private async loadShards(shards: VectorShards, names: string[]): Promise<void> {
		for (const name of names) {
			if (shards.isLoaded(name)) continue;
			const path = `${this.folder()}/${name}.bin`;
			try {
				if (!(await this.host.fs.exists(path))) continue;
				if (!shards.load(name, new Uint8Array(await this.host.fs.readBinary(path)))) this.host.log(`${path} is damaged or of other dimensions: it is computed again`);
			} catch (error) {
				this.host.log(`could not read ${path}`, error);
			}
			await this.host.pause();
		}
	}

	/** Spec 2.3, "Nettoyage": what no current text asks for goes, after a complete computation only. */
	private async prune(shards: VectorShards, keep: Set<string>): Promise<void> {
		const { fs } = this.host;
		const folder = this.folder();
		if (await fs.exists(folder)) {
			const others = (await fs.list(folder)).map((f) => f.slice(f.lastIndexOf('/') + 1)).filter((f) => /^[0-9a-f]{2}\.bin$/.test(f)).map((f) => f.slice(0, 2));
			await this.loadShards(shards, others);
		}
		shards.prune(keep);
	}

	/** Writes the shards that changed (an emptied one is removed) and the model.json; returns how many files were written. */
	private async writeShards(shards: VectorShards, info: ModelInfo): Promise<number> {
		const { fs } = this.host;
		let written = 0;
		for (const shard of shards.changedShards()) {
			const bytes = shards.encode(shard);
			const path = `${this.folder()}/${shard}.bin`;
			// A header only: no vector is left.
			if (bytes.length <= 12) await fs.remove(path).catch(() => undefined);
			else await writeFileAtomic(fs, path, bytes);
			written++;
			await this.host.pause();
		}
		const infoPath = `${this.folder()}/model.json`;
		const current = (await fs.exists(infoPath)) ? parseModelInfo(await fs.read(infoPath)) : null;
		if (!current || !modelMatches(current, info.dims)) {
			await writeFileAtomic(fs, infoPath, serialize(info));
			written++;
		}
		return written;
	}

	/** The vector of each work, from its passages' vectors (spec 2.4); kept in memory for the map. */
	private async vectorsOfWorks(planned: Planned[], shards: VectorShards | null): Promise<void> {
		const out = new Map<string, Float32Array>();
		for (const p of planned) {
			const vector = workVector(
				p.items.map((item) => {
					const v = shards?.get(item.key) ?? null;
					return { kind: item.kind, vector: v && !isZero(v) ? v : null };
				}),
				null,
			);
			if (vector) out.set(p.id, vector);
			await this.host.pause();
		}
		this.vectors = out;
		this.keys = new Map(planned.filter((p) => !p.withPassages && out.has(p.id)).map((p) => [p.id, p.items[0]?.key ?? '']));
	}

	/**
	 * Writes the passage list of the last complete run, once its works are placed on the map (or the map is made again):
	 * a note it lists counts as up to date. Nothing after a cancelled run, or twice: a failed update leaves the list
	 * before it, so the changed notes are found again.
	 */
	async writePassages(): Promise<void> {
		const rows = this.unlisted;
		if (!rows) return;
		this.unlisted = null;
		await writePassageList(this.host.fs, this.model.key, rows, () => this.host.pause());
	}
}
