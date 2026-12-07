/**
 * The word side of the corpus search: an inverted index scored by BM25 (Robertson and Zaragoza 2009; ISKO,
 * "Information retrieval"), the usual baseline of lexical retrieval. Documents are added one by one while the
 * index is built, then packed into typed arrays: a corpus of 150,000 passages holds millions of postings, which
 * plain arrays of numbers would make several times larger. No Obsidian here.
 */

/** BM25's usual constants: term frequency saturates around k1, length normalization of weight b. */
const K1 = 1.2;
const B = 0.75;
/** Postings packed between two pauses: the writes go all over the arrays, some 10 ms of work. */
const PACK_SLICE = 1 << 18;

/** A growable Int32Array, for the postings while the index is built. */
class Growable {
	data = new Int32Array(1 << 16);
	length = 0;

	push(x: number): void {
		if (this.length === this.data.length) {
			const bigger = new Int32Array(this.data.length * 2);
			bigger.set(this.data);
			this.data = bigger;
		}
		this.data[this.length++] = x;
	}
}

export interface Scored {
	doc: number;
	score: number;
}

/** The `k` best of `n` scores (only those above zero), best first; ties by document order, so results are stable. */
export function topOf(scores: Float32Array, k: number, candidates?: Iterable<number>): Scored[] {
	const out: Scored[] = [];
	let floor = 0;
	const consider = (doc: number): void => {
		const score = scores[doc] as number;
		if (score <= 0 || (score < floor && out.length >= k)) return;
		// Insertion into a short sorted list: k is a few hundred at most, the candidates many.
		let at = out.length;
		while (at > 0 && ((out[at - 1] as Scored).score < score || ((out[at - 1] as Scored).score === score && (out[at - 1] as Scored).doc > doc))) at--;
		if (at >= k) return;
		out.splice(at, 0, { doc, score });
		if (out.length > k) out.pop();
		if (out.length >= k) floor = (out[out.length - 1] as Scored).score;
	};
	if (candidates) for (const doc of candidates) consider(doc);
	else for (let doc = 0; doc < scores.length; doc++) consider(doc);
	return out;
}

export class WordIndex {
	private readonly termIds = new Map<string, number>();
	private building: { terms: Growable; docs: Growable; counts: Growable } | null = { terms: new Growable(), docs: new Growable(), counts: new Growable() };
	private lengths = new Growable();
	/** Packed postings: those of term t are at `offsets[t]` … `offsets[t + 1]`, documents in increasing order. */
	private offsets = new Int32Array(1);
	private postDocs = new Int32Array(0);
	private postCounts = new Int32Array(0);
	private averageLength = 0;
	private scores = new Float32Array(0);

	/** Number of documents. */
	get size(): number {
		return this.lengths.length;
	}

	/** Number of distinct terms. */
	get vocabulary(): number {
		return this.termIds.size;
	}

	/** Adds a document (its terms, repeats kept) and returns its number: documents are numbered in the order added. */
	add(terms: readonly string[]): number {
		const building = this.building;
		if (!building) throw new Error('The word index is already packed.');
		const doc = this.lengths.length;
		this.lengths.push(terms.length);
		const counts = new Map<number, number>();
		for (const term of terms) {
			let id = this.termIds.get(term);
			if (id === undefined) {
				id = this.termIds.size;
				this.termIds.set(term, id);
			}
			counts.set(id, (counts.get(id) ?? 0) + 1);
		}
		for (const [term, count] of counts) {
			building.terms.push(term);
			building.docs.push(doc);
			building.counts.push(count);
		}
		return doc;
	}

	/**
	 * Packs the postings by term (a counting sort, which keeps each term's documents in order); nothing can be added after.
	 * Millions of postings: the hand is given back between slices of them.
	 */
	async pack(pause: () => Promise<void> = async () => undefined): Promise<void> {
		const building = this.building;
		if (!building) return;
		this.building = null;
		const nTerms = this.termIds.size;
		const offsets = new Int32Array(nTerms + 1);
		const n = building.terms.length;
		for (let i = 0; i < n; i++) {
			const t = (building.terms.data[i] as number) + 1;
			offsets[t] = (offsets[t] as number) + 1;
			if (i % PACK_SLICE === PACK_SLICE - 1) await pause();
		}
		for (let t = 0; t < nTerms; t++) offsets[t + 1] = (offsets[t + 1] as number) + (offsets[t] as number);
		const next = offsets.slice(0, nTerms);
		const docs = new Int32Array(n);
		const counts = new Int32Array(n);
		for (let i = 0; i < n; i++) {
			const t = building.terms.data[i] as number;
			const at = next[t] as number;
			next[t] = at + 1;
			docs[at] = building.docs.data[i] as number;
			counts[at] = building.counts.data[i] as number;
			if (i % PACK_SLICE === PACK_SLICE - 1) await pause();
		}
		this.offsets = offsets;
		this.postDocs = docs;
		this.postCounts = counts;
		this.lengths.data = this.lengths.data.slice(0, this.lengths.length);
		let total = 0;
		for (let d = 0; d < this.lengths.length; d++) total += this.lengths.data[d] as number;
		this.averageLength = this.lengths.length > 0 ? total / this.lengths.length : 0;
		this.scores = new Float32Array(this.lengths.length);
	}

	/** In how many documents a term is. */
	documentFrequency(term: string): number {
		if (this.building) throw new Error('The word index is not packed yet.');
		const t = this.termIds.get(term);
		return t === undefined ? 0 : (this.offsets[t + 1] as number) - (this.offsets[t] as number);
	}

	/**
	 * The `k` documents BM25 scores best for the query's terms (a term typed twice counts once), best first.
	 */
	search(query: readonly string[], k: number): Scored[] {
		if (this.building) throw new Error('The word index is not packed yet.');
		const scores = this.scores;
		const touched: number[] = [];
		const n = this.lengths.length;
		for (const term of new Set(query)) {
			const t = this.termIds.get(term);
			if (t === undefined) continue;
			const from = this.offsets[t] as number;
			const to = this.offsets[t + 1] as number;
			const df = to - from;
			const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
			for (let i = from; i < to; i++) {
				const doc = this.postDocs[i] as number;
				const tf = this.postCounts[i] as number;
				const norm = 1 - B + (B * (this.lengths.data[doc] as number)) / (this.averageLength || 1);
				if (scores[doc] === 0) touched.push(doc);
				scores[doc] = (scores[doc] as number) + (idf * tf * (K1 + 1)) / (tf + K1 * norm);
			}
		}
		const best = topOf(scores, k, touched);
		for (const doc of touched) scores[doc] = 0;
		return best;
	}
}
