/**
 * Building the corpus search's index from what the map already has: the works of the map, the passages of their
 * notes cut as the map's model cuts them, the texts' vectors in that model's shards (format spec 2). Nothing is
 * embedded here: a passage whose vector is not computed yet is found by its words only. The files go through the
 * store's `FileSystem`: no Obsidian here.
 */
import { textKey } from '../core/sha256';
import { FileSystem, ROOT } from '../core/store';
import { passageStream } from '../ingest/passages';
import type { EmbedModel } from './embedModel';
import { CorpusIndex, SearchDoc, SearchWork, VectorRows } from './searchCore';
import { terms } from './searchText';
import type { VectorWork } from './vectorService';
import { decodeShard, parseModelInfo, shardOf } from './vectorStore';
import { WordIndex } from './wordIndex';
import { passageText, workText } from './workVectors';

export interface SearchHost {
	fs: FileSystem;
	works(): Promise<VectorWork[]>;
	/** The body of a note without its properties; null when it cannot be read. */
	body(note: string): Promise<string | null>;
	pause(): Promise<void>;
	now(): number;
	log(message: string, error?: unknown): void;
}

export interface SearchBuildReport {
	works: number;
	passages: number;
	/** Works without passages, searched by their title and abstract. */
	workDocs: number;
	terms: number;
	/** Documents with a vector of the model; the others are searched by their words only. */
	withVectors: number;
	seconds: number;
}

export type SearchModel = Pick<EmbedModel, 'key' | 'passageWords' | 'titled'>;

/** The index of the works given, with their passages cut for `model` and its vectors (none when the folder is missing). */
export async function buildCorpusIndex(host: SearchHost, model: SearchModel, onProgress: (done: number, total: number) => void = () => undefined): Promise<{ index: CorpusIndex; report: SearchBuildReport }> {
	const started = host.now();
	const list = await host.works();
	const works: SearchWork[] = [];
	const docs: SearchDoc[] = [];
	const keys: string[] = [];
	const words = new WordIndex();
	let passages = 0;
	for (const [n, work] of list.entries()) {
		const at = works.length;
		works.push({ id: work.id, title: work.title, note: work.note });
		const body = work.note ? await host.body(work.note) : null;
		let cut = 0;
		// One passage at a time: a textbook of 6 MB takes a few hundred milliseconds to cut whole.
		for (const p of body ? passageStream(body, model.passageWords) : []) {
			words.add(terms(`${p.section} ${p.text}`));
			docs.push({ work: at, passage: { id: p.id, section: p.section, kind: p.kind, exact: p.exact, prefix: p.prefix } });
			// The key of the text the vectors were computed from (spec 2.4): the same text, the same vector.
			keys.push(textKey(model.key, passageText(work.title, p.section, p.text, model.titled)));
			cut++;
			await host.pause();
		}
		passages += cut;
		if (cut === 0 && (work.title || work.abstract)) {
			words.add(terms(`${work.title} ${work.abstract}`));
			docs.push({ work: at, passage: null });
			keys.push(textKey(model.key, workText(work.title, work.abstract)));
		}
		onProgress(n + 1, list.length);
		await host.pause();
	}
	await words.pack(() => host.pause());
	const vectors = await readVectors(host, model.key, keys);
	const index: CorpusIndex = { model: model.key, works, docs, words, vectors };
	return {
		index,
		report: { works: works.length, passages, workDocs: docs.length - passages, terms: words.vocabulary, withVectors: vectors?.filled ?? 0, seconds: (host.now() - started) / 1000 },
	};
}

/** The vector of each key from the model's shards, in the order of the keys; null without a usable folder. */
export async function readVectors(host: Pick<SearchHost, 'fs' | 'pause' | 'log'>, modelKey: string, keys: readonly string[]): Promise<VectorRows | null> {
	const folder = `${ROOT}/vectors/${modelKey}`;
	const infoPath = `${folder}/model.json`;
	const info = (await host.fs.exists(infoPath)) ? parseModelInfo(await host.fs.read(infoPath)) : null;
	if (!info) return null;
	const rows = new VectorRows(info.dims, keys.length);
	const byShard = new Map<string, number[]>();
	keys.forEach((key, row) => {
		const shard = shardOf(key);
		const list = byShard.get(shard);
		if (list) list.push(row);
		else byShard.set(shard, [row]);
	});
	for (const [shard, wanted] of byShard) {
		const path = `${folder}/${shard}.bin`;
		try {
			if (!(await host.fs.exists(path))) continue;
			const decoded = decodeShard(new Uint8Array(await host.fs.readBinary(path)));
			if (!decoded || decoded.dims !== info.dims) {
				host.log(`${path} is damaged or of other dimensions: its texts are searched by their words only`);
				continue;
			}
			const found = new Map(decoded.records.map((r) => [r.key, r.q]));
			for (const row of wanted) {
				const q = found.get(keys[row] as string);
				if (q) rows.set(row, q);
			}
		} catch (error) {
			host.log(`could not read ${path}`, error);
		}
		await host.pause();
	}
	return rows;
}
