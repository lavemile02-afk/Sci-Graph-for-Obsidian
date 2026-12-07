/**
 * The corpus search (`PROTOCOL.md` 6, "Search: hybrid (words + vectors) over passages and works"): every passage of
 * a note and every work without passages (its title and abstract, a ghost mostly) is a document; the words side
 * ranks them by BM25 (`wordIndex.ts`), the meaning side by the cosine of their vector (the map's model) with the
 * question's, and both rankings are fused by reciprocal rank fusion (Cormack, Clarke and Büttcher 2009), which needs
 * no calibration of two scores that do not compare. The results are grouped by work. No Obsidian here.
 */
import { Scored, topOf, WordIndex } from './wordIndex';

/** RRF's constant: Cormack et al.'s value, which `scripts/bench-search.mjs` measures against others. */
export const RRF_K = 60;
/** How deep each ranking goes into the fusion: below it, a document adds less than 1/(60 + 200) to its score. */
export const FUSION_DEPTH = 200;
/** Rows of vectors scored between two pauses: about 10 ms of work. */
const ROWS_PER_SLICE = 20000;

/** The vectors of the documents, as the shards keep them (Int8 and a scale, format spec 2.3): a quarter of Float32's memory. */
export class VectorRows {
	private readonly data: Int8Array;
	/** 1 / length of each row's Int8 components; 0 for a document without a vector. */
	private readonly inverse: Float32Array;

	constructor(readonly dims: number, readonly size: number) {
		this.data = new Int8Array(dims * size);
		this.inverse = new Float32Array(size);
	}

	/** Sets a document's vector from its Int8 components (the scale does not change the direction). */
	set(row: number, q: Int8Array): void {
		if (q.length !== this.dims) throw new Error(`A vector of ${q.length} dimensions, ${this.dims} expected.`);
		let norm = 0;
		for (let d = 0; d < this.dims; d++) norm += (q[d] as number) ** 2;
		this.data.set(q, row * this.dims);
		this.inverse[row] = norm > 0 ? 1 / Math.sqrt(norm) : 0;
	}

	has(row: number): boolean {
		return (this.inverse[row] as number) > 0;
	}

	/** Number of documents with a vector. */
	get filled(): number {
		let n = 0;
		for (let r = 0; r < this.size; r++) if ((this.inverse[r] as number) > 0) n++;
		return n;
	}

	/** The `k` documents closest to a query vector by cosine (the query need not be of length 1), best first. */
	async search(query: Float32Array, k: number, pause: () => Promise<void>): Promise<Scored[]> {
		const { dims, data, inverse } = this;
		let norm = 0;
		for (let d = 0; d < dims; d++) norm += (query[d] as number) ** 2;
		const scale = norm > 0 ? 1 / Math.sqrt(norm) : 0;
		// Shifted by 1 so that every document with a vector scores above zero, which `topOf` keeps.
		const scores = new Float32Array(this.size);
		for (let from = 0; from < this.size; from += ROWS_PER_SLICE) {
			const to = Math.min(this.size, from + ROWS_PER_SLICE);
			for (let r = from; r < to; r++) {
				const inv = inverse[r] as number;
				if (inv === 0) continue;
				let dot = 0;
				const at = r * dims;
				for (let d = 0; d < dims; d++) dot += (data[at + d] as number) * (query[d] as number);
				scores[r] = 1 + dot * inv * scale;
			}
			await pause();
		}
		return topOf(scores, k).map((s) => ({ doc: s.doc, score: s.score - 1 }));
	}
}

/** Fusion of rankings: each document scores the sum of 1 / (k + its rank) over the rankings it is in (ranks from 1). */
export function fuse(rankings: readonly Scored[][], k = RRF_K): Scored[] {
	const scores = new Map<number, number>();
	for (const ranking of rankings) ranking.forEach((s, i) => scores.set(s.doc, (scores.get(s.doc) ?? 0) + 1 / (k + i + 1)));
	return [...scores].map(([doc, score]) => ({ doc, score })).sort((a, b) => b.score - a.score || a.doc - b.doc);
}

/** The first results the fusion's guard looks at: what a reader sees without scrolling. */
export const GUARDED_TOP = 10;

/**
 * The fusion, with the first `keep` documents of each ranking held in the first `GUARDED_TOP`: plain RRF gives a
 * document found by one side only at most 1/(k + 1), less than a document ranked about k-th by both, so a side's
 * very best answer can fall to the twentieth place (bench/REPORT.md, "Measured again"). The guarded documents
 * and the best of the others share the first places in RRF order; the rest follows unchanged.
 */
export function fuseKeeping(rankings: readonly Scored[][], keep: number, k = RRF_K): Scored[] {
	const fused = fuse(rankings, k);
	if (keep <= 0) return fused;
	const guarded = new Set(rankings.flatMap((r) => r.slice(0, keep).map((s) => s.doc)));
	const room = Math.max(0, GUARDED_TOP - guarded.size);
	const top: Scored[] = [];
	const rest: Scored[] = [];
	let others = 0;
	for (const s of fused) {
		if (guarded.has(s.doc)) top.push(s);
		else if (others < room) {
			top.push(s);
			others++;
		} else rest.push(s);
	}
	return [...top, ...rest];
}

export interface SearchWork {
	id: string;
	title: string;
	note: string | null;
}

/** Where a passage is in its note: what a result shows and how it is opened (format spec 5). */
export interface PassageRef {
	id: string;
	section: string;
	kind: 'text' | 'table' | 'caption';
	/** The passage's first raw line and the text before it (a TextQuoteSelector): the note is opened there. */
	exact: string;
	prefix: string;
}

/** A document: a passage of a work's note, or a work without passages (`passage` null). */
export interface SearchDoc {
	work: number;
	passage: PassageRef | null;
}

/** What the search runs on: the works, their documents, the word index and the vectors (null without a model's vectors). */
export interface CorpusIndex {
	model: string;
	works: SearchWork[];
	docs: SearchDoc[];
	words: WordIndex;
	vectors: VectorRows | null;
}

export type SearchMode = 'words' | 'meaning' | 'both';

export interface DocHit {
	doc: number;
	/** The passage the document is, null for a work without passages. */
	passage: PassageRef | null;
	score: number;
	/** Ranks in each side's list (from 1), null when it is not in it: why a document came up. */
	wordRank: number | null;
	meaningRank: number | null;
}

export interface WorkHit {
	work: SearchWork;
	score: number;
	/** Its best documents, best first: passages of its note, or the work itself. */
	docs: DocHit[];
}

export interface SearchOptions {
	/** Works returned at most. */
	works?: number;
	/** Documents kept per work. */
	perWork?: number;
	depth?: number;
	rrfK?: number;
	/**
	 * In "both", the first documents of each side kept in the first `GUARDED_TOP` (0: plain fusion). Measured by the
	 * bench only: with the multilingual model's 60-word passages it did not help (bench/REPORT.md), so the plugin
	 * keeps the plain fusion.
	 */
	keepTop?: number;
}

export interface SearchResult {
	/** Every document of the fused ranking, best first (the measures read it). */
	ranked: DocHit[];
	works: WorkHit[];
}

/**
 * Searches the corpus: `terms` for the words side (from `searchText.terms`), `vector` (the question embedded by the
 * index's model) for the meaning side; a side without input (no vector, no term) is left out of "both".
 */
export async function searchCorpus(
	index: CorpusIndex,
	query: { terms: readonly string[]; vector: Float32Array | null },
	mode: SearchMode,
	pause: () => Promise<void>,
	options: SearchOptions = {},
): Promise<SearchResult> {
	const depth = options.depth ?? FUSION_DEPTH;
	const words = mode !== 'meaning' && query.terms.length > 0 ? index.words.search(query.terms, depth) : null;
	const meaning = mode !== 'words' && query.vector && index.vectors ? await index.vectors.search(query.vector, depth, pause) : null;
	const wordRank = new Map((words ?? []).map((s, i) => [s.doc, i + 1]));
	const meaningRank = new Map((meaning ?? []).map((s, i) => [s.doc, i + 1]));
	const fused = fuseKeeping([words, meaning].filter((r): r is Scored[] => r !== null), options.keepTop ?? 0, options.rrfK ?? RRF_K);
	const ranked = fused.map((s) => ({ ...s, passage: (index.docs[s.doc] as SearchDoc).passage, wordRank: wordRank.get(s.doc) ?? null, meaningRank: meaningRank.get(s.doc) ?? null }));

	const perWork = options.perWork ?? 3;
	const groups = new Map<number, WorkHit>();
	for (const hit of ranked) {
		const work = (index.docs[hit.doc] as SearchDoc).work;
		let group = groups.get(work);
		if (!group) {
			// The fused list is best first: a work's first document is its best, and it ranks the work.
			if (groups.size >= (options.works ?? 30)) continue;
			group = { work: index.works[work] as SearchWork, score: hit.score, docs: [] };
			groups.set(work, group);
		}
		if (group.docs.length < perWork) group.docs.push(hit);
	}
	return { ranked, works: [...groups.values()] };
}
