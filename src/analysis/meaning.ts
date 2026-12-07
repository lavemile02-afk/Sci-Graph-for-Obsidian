/**
 * Vectors of meaning of the works, by latent semantic analysis (LSA): each
 * work's text (the whole note for a work of the vault; title, topics,
 * keywords and abstract from OpenAlex for the others) becomes a vector of
 * weighted words (TF-IDF), and the corpus is condensed to a few dozen
 * dimensions of meaning (a truncated singular value decomposition, by
 * randomized subspace iteration). Works using the same words, or words that
 * occur together, get close vectors.
 *
 * The vocabulary, the directions and the plane can be learned from one
 * corpus (the notes of the vault) and applied to other texts, so a work's
 * meaning does not depend on which works are shown with it.
 *
 * No dependency and no model to download: plain arithmetic on sparse
 * vectors, deterministic (seeded), and cooperative (it yields between the
 * steps, so Obsidian stays responsive). No Obsidian or Pixi here.
 */

import { dot, mulberry32 } from './vectors';

/** Common words of English and French that say nothing about a subject. */
const STOP_WORDS = new Set(
	(
		'the and for are but not you all any can had her was one our out day get has him his how man new now old see two way who ' +
		'boy did its let put say she too use that with have this will your from they know want been good much some time very when ' +
		'come here just like long make many more only over such take than them well were what where which while would there their ' +
		'these those into also then than other about after again under upon each both between through during before above below ' +
		'could should might must shall being does done doing having however therefore thus within without among although because ' +
		'figure fig et al data results result study studies used using use based may however les des une est pour par dans ' +
		'sur avec qui que aux ces ses sont pas plus ete etre cette leur leurs ont ainsi entre comme mais nous vous elle ils elles ' +
		'dont tout tous toute toutes fait faire peut peuvent sans sous chez vers selon lors aussi donc alors encore tres bien'
	).split(' '),
);

/** Whether a word (lower case, without accents) is too common to mean anything. */
export const isStopWord = (word: string): boolean => STOP_WORDS.has(word);

/** Words of a text: lower case, without accents, three letters or more, without the stop words; a plural "s" dropped. */
export function tokenize(text: string): string[] {
	const plain = text
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase();
	const words = plain.match(/[a-z]{3,}/g) ?? [];
	const out: string[] = [];
	for (let word of words) {
		if (STOP_WORDS.has(word)) continue;
		if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1);
		out.push(word);
	}
	return out;
}

/** A sparse vector: term indices and their weights. */
export interface SparseVector {
	terms: Int32Array;
	weights: Float64Array;
}

/** The words kept and their weights (IDF), learned from a corpus. */
export interface Vocabulary {
	index: Map<string, number>;
	idf: Float64Array;
}

/**
 * The vocabulary of a corpus (documents given as their words): a term's
 * weight is log(documents / documents with it). Terms in fewer than
 * `minDocuments` documents or in more than `maxShare` of them are left out
 * (typos, and words everyone uses); at most `maxTerms` terms are kept, the
 * most widespread first.
 */
export function vocabularyOf(documents: string[][], options: { minDocuments?: number; maxShare?: number; maxTerms?: number } = {}): Vocabulary {
	const df = new Map<string, number>();
	for (const words of documents) for (const w of new Set(words)) df.set(w, (df.get(w) ?? 0) + 1);
	return vocabularyFromCounts(df, documents.length, options);
}

/** The vocabulary from the number of documents having each word (see `vocabularyOf`). */
export function vocabularyFromCounts(df: Map<string, number>, n: number, options: { minDocuments?: number; maxShare?: number; maxTerms?: number } = {}): Vocabulary {
	const minDocuments = options.minDocuments ?? 2;
	const maxShare = options.maxShare ?? 0.5;
	const maxTerms = options.maxTerms ?? 30000;
	const kept = [...df]
		.filter(([, d]) => d >= minDocuments && d <= Math.max(minDocuments, maxShare * n))
		.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
		.slice(0, maxTerms);
	return { index: new Map(kept.map(([w], i) => [w, i])), idf: Float64Array.from(kept, ([, d]) => Math.log(n / d)) };
}

/** The TF-IDF vector of a document: (1 + log of each kept word's count) × its IDF, of length 1. */
export function vectorize(words: string[], vocabulary: Vocabulary): SparseVector {
	const counts = new Map<number, number>();
	for (const w of words) {
		const t = vocabulary.index.get(w);
		if (t !== undefined) counts.set(t, (counts.get(t) ?? 0) + 1);
	}
	const terms = Int32Array.from([...counts.keys()].sort((a, b) => a - b));
	const weights = Float64Array.from(terms, (t) => (1 + Math.log(counts.get(t) ?? 1)) * (vocabulary.idf[t] ?? 0));
	const length = Math.sqrt(weights.reduce((s, x) => s + x * x, 0)) || 1;
	for (let i = 0; i < weights.length; i++) weights[i] = (weights[i] ?? 0) / length;
	return { terms, weights };
}

/**
 * Orthonormalizes the k columns of a matrix stored by rows (rows × k), in
 * place: Gram-Schmidt column by column, each projection done twice for
 * stability, reading the matrix row by row (faster than column by column).
 */
async function orthonormalize(m: Float64Array, rows: number, k: number, pause: () => Promise<void>): Promise<void> {
	const dots = new Float64Array(k);
	for (let c = 0; c < k; c++) {
		// Large bases (hundreds of dimensions, tens of thousands of terms) take seconds: the hand is given back between columns.
		await pause();
		for (let pass = 0; pass < 2 && c > 0; pass++) {
			dots.fill(0);
			for (let r = 0; r < rows; r++) {
				const row = r * k;
				const x = m[row + c] ?? 0;
				for (let p = 0; p < c; p++) dots[p] = (dots[p] ?? 0) + x * (m[row + p] ?? 0);
			}
			for (let r = 0; r < rows; r++) {
				const row = r * k;
				let x = m[row + c] ?? 0;
				for (let p = 0; p < c; p++) x -= (dots[p] ?? 0) * (m[row + p] ?? 0);
				m[row + c] = x;
			}
		}
		let norm = 0;
		for (let r = 0; r < rows; r++) norm += (m[r * k + c] ?? 0) ** 2;
		norm = Math.sqrt(norm) || 1;
		for (let r = 0; r < rows; r++) m[r * k + c] = (m[r * k + c] ?? 0) / norm;
	}
}

/** The main directions of meaning among the terms: an orthonormal basis (terms × k, by rows). */
export interface MeaningBasis {
	basis: Float64Array;
	k: number;
}

/**
 * The `dimensions` main directions of a corpus (truncated SVD by randomized
 * subspace iteration, seeded). `pause` is awaited between the heavy steps.
 */
export async function meaningBasis(vectors: SparseVector[], terms: number, dimensions = 64, pause: () => Promise<void> = () => Promise.resolve()): Promise<MeaningBasis> {
	const n = vectors.length;
	const k = Math.max(1, Math.min(dimensions, terms, n));
	const rand = mulberry32(20260930);
	// Z (terms × k): spans the main directions among the terms.
	let z: Float64Array = new Float64Array(terms * k);
	for (let i = 0; i < z.length; i++) {
		z[i] = rand() - 0.5;
		if ((i & 0x3ffff) === 0x3ffff) await pause();
	}
	// The products and orthonormalizations give the hand back after 25 ms of
	// work or so (checked every 256 × 64 / k documents, or 8 columns).
	const every = Math.max(16, Math.round((256 * 64) / k));
	let last = performance.now();
	const breathe = async () => {
		if (performance.now() - last < 25) return;
		await pause();
		last = performance.now();
	};
	const aTimes = async (basis: Float64Array): Promise<Float64Array> => {
		const y = new Float64Array(n * k);
		for (let i = 0; i < n; i++) {
			if (i % every === every - 1) await breathe();
			const v = vectors[i];
			if (!v) continue;
			for (let e = 0; e < v.terms.length; e++) {
				const t = v.terms[e] ?? 0;
				const w = v.weights[e] ?? 0;
				for (let c = 0; c < k; c++) y[i * k + c] = (y[i * k + c] ?? 0) + w * (basis[t * k + c] ?? 0);
			}
		}
		return y;
	};
	const aTransposeTimes = async (y: Float64Array): Promise<Float64Array> => {
		const out = new Float64Array(terms * k);
		for (let i = 0; i < n; i++) {
			if (i % every === every - 1) await breathe();
			const v = vectors[i];
			if (!v) continue;
			for (let e = 0; e < v.terms.length; e++) {
				const t = v.terms[e] ?? 0;
				const w = v.weights[e] ?? 0;
				for (let c = 0; c < k; c++) out[t * k + c] = (out[t * k + c] ?? 0) + w * (y[i * k + c] ?? 0);
			}
		}
		return out;
	};
	// Only the documents' side (n × k) is orthonormalized at each
	// iteration; the terms' side once, at the end.
	for (let iteration = 0; iteration < 5; iteration++) {
		const y = await aTimes(z);
		await orthonormalize(y, n, k, breathe);
		await pause();
		z = await aTransposeTimes(y);
		await pause();
	}
	await orthonormalize(z, terms, k, breathe);
	return { basis: z, k };
}

/** The vector of meaning of a document: its TF-IDF vector on the main directions, of length 1; null without any kept word. */
export function project(vector: SparseVector, { basis, k }: MeaningBasis): Float32Array | null {
	if (vector.terms.length === 0) return null;
	const out = new Float32Array(k);
	for (let e = 0; e < vector.terms.length; e++) {
		const t = vector.terms[e] ?? 0;
		const w = vector.weights[e] ?? 0;
		for (let c = 0; c < k; c++) out[c] = (out[c] ?? 0) + w * (basis[t * k + c] ?? 0);
	}
	let norm = 0;
	for (let c = 0; c < k; c++) norm += (out[c] ?? 0) ** 2;
	norm = Math.sqrt(norm);
	if (norm === 0) return null;
	for (let c = 0; c < k; c++) out[c] = (out[c] ?? 0) / norm;
	return out;
}

/** The vectors of meaning of a corpus, from its own main directions (see `meaningBasis` and `project`). */
export async function lsa(vectors: SparseVector[], terms: number, dimensions = 64, pause?: () => Promise<void>): Promise<(Float32Array | null)[]> {
	const basis = await meaningBasis(vectors, terms, dimensions, pause);
	return vectors.map((v) => project(v, basis));
}

/** Cosine similarity of two vectors of meaning (both of length 1). */
export const similarity = dot;

/** A short fingerprint of a text (FNV-1a, 32 bits, in hexadecimal), to know whether it changed. */
export function fingerprint(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(16).padStart(8, '0');
}
