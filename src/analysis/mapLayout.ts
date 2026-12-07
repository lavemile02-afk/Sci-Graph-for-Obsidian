import { UMAP } from 'umap-js';
import { makeNNDescent } from 'umap-js/dist/nn_descent';
import { makeForest, makeLeafArray } from 'umap-js/dist/tree';
import { dot, mulberry32, normalized } from './vectors';

/**
 * The global map: where each work goes in the plane, from its vector of meaning (PROTOCOL.md 4 and
 * docs/spec/format-v1.md 3.2). One UMAP (Uniform Manifold Approximation and Projection, McInnes et al.,
 * 2018) of all the works, cosine, with nothing before it but the L2 normalization of the vectors (no PCA, no
 * MDS: owner's decision). The k-nearest-neighbour graph it needs is returned too, for the regions
 * (`mapRegions.ts`) to reuse. A work arriving after the map is placed among its nearest works, without a
 * new layout (`placeNew`).
 *
 * No Obsidian or Pixi here: it all runs in a worker.
 */

/** The k nearest neighbours of each work (self excluded), most alike first: row i is `[i * k, (i + 1) * k)`. */
export interface Knn {
	k: number;
	indices: Int32Array;
	/** Cosine similarity of each neighbour. */
	similarities: Float32Array;
}

/** What `computeMap` returns: positions as x0, y0, x1, y1, ... and the graph its UMAP ran on. */
export interface MapResult {
	positions: Float32Array;
	knn: Knn;
	/** The epochs run. */
	epochs: number;
}

export interface MapOptions {
	/** UMAP's neighbours per work (default 15). */
	neighbors?: number;
	/** UMAP's minimum distance in the plane (default 0.05). */
	minDist?: number;
	/** UMAP's spread, the scale the minimum distance is read against (default 1; the lab tries others). */
	spread?: number;
	/** Seed of every random choice: the same vectors and seed give the same map (default 42). */
	seed?: number;
	/** Epochs of the layout (default 500: on 31,745 works trustworthiness@10 is 0.823 at 100, 0.835 at 200, 0.847 at 500, in 25, 35 and 60 s). */
	epochs?: number;
	/** Awaited between the epochs, so a worker can report progress and be stopped. */
	pause?: (epoch: number, epochs: number) => Promise<void>;
	/** A graph already computed for these vectors and `neighbors`, to spare its time. */
	knn?: Knn;
	/**
	 * The places of the map before, x, y per vector, NaN for a work it did not hold: the layout starts from them
	 * and is turned back onto them, so that each part of the map stays where it was. Without it, a random start.
	 */
	init?: Float32Array;
}

/**
 * From the map before, fewer epochs and a tenth of UMAP's step: at full step the works wander twice as far for no
 * gain in fidelity; smaller still (0.02, 50 epochs) many new works do not settle (bench/REPORT.md "Map: stable updates").
 */
const FROM_BEFORE = { epochs: 200, learningRate: 0.1 };

/** Each vector scaled to length 1 (the zero vector stays zero and is its own neighbour of nothing). */
export function unitVectors(vectors: Float32Array[]): Float32Array[] {
	return vectors.map((v) => normalized(v) ?? new Float32Array(v.length));
}

/**
 * The share of candidate pairs NN-descent skips in each round. umap-js skips half; measured on 31,745 works
 * of 256 dimensions, 0.5 finds 91 % of the true fifteen nearest in 11 s, 0.25 finds 93 % in 14 s, and
 * none 94 % in 17 s: 0.25 is the knee.
 */
const SKIP_RATE = 0.25;

const euclidean =(a: number[], b: number[]): number => {
	let s = 0;
	for (let i = 0; i < a.length; i++) {
		const d = (a[i] ?? 0) - (b[i] ?? 0);
		s += d * d;
	}
	return Math.sqrt(s);
};

/**
 * The `k` nearest neighbours of each vector by cosine, vectors of length 1. Comparing every pair is
 * `n²·d` operations: minutes of JavaScript for 32,000 × 256, too slow for a worker that must stay lively.
 * So this is approximate: random-projection trees seed a neighbour graph that NN-descent (Dong et al.,
 * 2011, as umap-js runs it, and as UMAP itself finds its neighbours) refines by looking at the neighbours
 * of neighbours. On unit vectors the Euclidean order is the cosine order, so the library's distance serves;
 * the similarities returned are recomputed exactly.
 */
export function nearestNeighbours(vectors: Float32Array[], k: number, seed = 42): Knn {
	const n = vectors.length;
	const kk = Math.min(k, n - 1);
	if (kk < 1) return { k: 0, indices: new Int32Array(0), similarities: new Float32Array(0) };
	const data = vectors.map((v) => Array.from(v));
	const random = mulberry32(seed);
	// The values umap-js itself takes for its own neighbour search, scaled by the number of works.
	const nTrees = 5 + Math.floor(Math.round(Math.sqrt(n) / 20));
	const nIters = Math.max(5, Math.round(Math.log2(n)));
	const leaves = makeLeafArray(makeForest(data, kk, nTrees, random));
	const found = makeNNDescent(euclidean, random)(data, leaves, kk, nIters, 50, 0.0005, SKIP_RATE).indices;
	const indices = new Int32Array(n * kk);
	const similarities = new Float32Array(n * kk);
	for (let i = 0; i < n; i++) {
		const a = vectors[i];
		const row = (found[i] ?? []).filter((j) => j >= 0 && j !== i && vectors[j]);
		const scored = row.map((j): [number, number] => [j, a ? dot(a, vectors[j] as Float32Array) : 0]);
		scored.sort((x, y) => y[1] - x[1] || x[0] - y[0]);
		for (let r = 0; r < kk; r++) {
			// A row short of neighbours (a degenerate search) repeats its last one rather than leave a hole.
			const entry = scored[Math.min(r, scored.length - 1)];
			indices[i * kk + r] = entry ? entry[0] : i === 0 ? 1 : 0;
			similarities[i * kk + r] = entry ? entry[1] : 0;
		}
	}
	return { k: kk, indices, similarities };
}

/** The same neighbours by comparing every pair: slow, for measuring the approximation on a sample of rows. */
export function exactNeighbours(vectors: Float32Array[], k: number, rows: number[]): Int32Array[] {
	return rows.map((i) => {
		const a = vectors[i];
		const scored: [number, number][] = [];
		vectors.forEach((b, j) => {
			if (j !== i && a) scored.push([j, dot(a, b)]);
		});
		scored.sort((x, y) => y[1] - x[1] || x[0] - y[0]);
		return Int32Array.from(scored.slice(0, k).map(([j]) => j));
	});
}

/**
 * The UMAP of the vectors, cosine, deterministic for a seed. The layout is stepped epoch by epoch with
 * `pause` awaited in between. Positions are as UMAP leaves them (not rescaled), so a later `placeNew` stays
 * in the same coordinates.
 */
export async function computeMap(vectors: Float32Array[], options: MapOptions = {}): Promise<MapResult> {
	const n = vectors.length;
	const neighbors = options.neighbors ?? 15;
	const seed = options.seed ?? 42;
	const unit = unitVectors(vectors);
	if (n <= neighbors + 1) return { positions: smallMap(n), knn: nearestNeighbours(unit, neighbors, seed), epochs: 0 };
	const knn = options.knn ?? nearestNeighbours(unit, neighbors, seed);
	// A map mostly of new works starts at random (it is still turned onto the old one).
	let known = 0;
	for (let i = 0; i < n; i++) if (!Number.isNaN(options.init?.[2 * i] ?? NaN)) known++;
	const from = 2 * known >= n ? options.init : undefined;
	const umap = new UMAP({
		nComponents: 2,
		nNeighbors: knn.k,
		minDist: options.minDist ?? 0.05,
		spread: options.spread ?? 1,
		random: mulberry32(seed),
		nEpochs: options.epochs ?? (from ? FROM_BEFORE.epochs : 500),
		learningRate: from ? FROM_BEFORE.learningRate : 1,
	});
	// UMAP counts each point among its own neighbours, at distance 0; the metric is the cosine distance.
	const rows: number[][] = [];
	const dists: number[][] = [];
	for (let i = 0; i < n; i++) {
		const idx = [i];
		const dst = [0];
		for (let r = 0; r < knn.k; r++) {
			idx.push(knn.indices[i * knn.k + r] ?? 0);
			dst.push(Math.max(0, 1 - (knn.similarities[i * knn.k + r] ?? 0)));
		}
		rows.push(idx);
		dists.push(dst);
	}
	umap.setPrecomputedKNN(rows, dists);
	// With the neighbours given, UMAP reads the data only for its count: no copy of the vectors is needed.
	const epochs = umap.initializeFit(Array.from({ length: n }, (): number[] => []));
	if (from) startFrom(umap.getEmbedding(), from, knn);
	for (let e = 0; e < epochs; e++) {
		umap.step();
		if (options.pause) await options.pause(e + 1, epochs);
	}
	const positions = new Float32Array(2 * n);
	umap.getEmbedding().forEach((p, i) => {
		positions[2 * i] = p[0] ?? 0;
		positions[2 * i + 1] = p[1] ?? 0;
	});
	return { positions: options.init ? alignTo(positions, options.init) : positions, knn, epochs };
}

/**
 * Writes the places of the map before into umap-js's starting layout, in place of its random box. The rows are
 * changed in place: the optimizer moves these very arrays. A new work starts among its neighbours that have a place
 * (a few passes, as its neighbours may be new too), else where umap-js put it at random.
 */
function startFrom(embedding: number[][], init: Float32Array, knn: Knn): void {
	let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
	for (let i = 0; i < embedding.length; i++) {
		const x = init[2 * i] ?? NaN;
		const y = init[2 * i + 1] ?? NaN;
		if (Number.isNaN(x)) continue;
		[x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
	}
	if (x0 > x1) return;
	// Centred only: the places on file are already at the scale UMAP lays works out at.
	const start = new Float32Array(2 * embedding.length).fill(NaN);
	for (let i = 0; i < embedding.length; i++) {
		start[2 * i] = (init[2 * i] ?? NaN) - (x0 + x1) / 2;
		start[2 * i + 1] = (init[2 * i + 1] ?? NaN) - (y0 + y1) / 2;
	}
	for (let pass = 0; pass < 3; pass++) {
		for (let i = 0; i < embedding.length; i++) {
			if (!Number.isNaN(start[2 * i])) continue;
			const near: [number, number][] = [];
			for (let r = i * knn.k; r < (i + 1) * knn.k; r++) {
				const j = knn.indices[r] ?? 0;
				if (!Number.isNaN(start[2 * j])) near.push([j, knn.similarities[r] ?? 0]);
			}
			const at = meanPlace(near, start);
			if (at) start.set(at, 2 * i);
		}
	}
	embedding.forEach((p, i) => {
		if (Number.isNaN(start[2 * i])) return;
		p[0] = start[2 * i] as number;
		p[1] = start[2 * i + 1] as number;
	});
}

/**
 * `positions` turned, scaled and moved (no reflection: a layout started from the map before does not flip) to lie as
 * near as it can, in least squares, to `target` over the rows where `target` has a place (not NaN).
 */
export function alignTo(positions: Float32Array, target: Float32Array): Float32Array {
	const rows: number[] = [];
	for (let i = 0; 2 * i < positions.length; i++) if (!Number.isNaN(target[2 * i] ?? NaN)) rows.push(i);
	if (rows.length < 2) return positions;
	const mean = (xy: Float32Array, axis: number): number => rows.reduce((s, i) => s + (xy[2 * i + axis] ?? 0), 0) / rows.length;
	const [tx, ty, px, py] = [mean(target, 0), mean(target, 1), mean(positions, 0), mean(positions, 1)];
	let cos = 0;
	let sin = 0;
	let size = 0;
	for (const i of rows) {
		const u = (positions[2 * i] ?? 0) - px;
		const v = (positions[2 * i + 1] ?? 0) - py;
		const x = (target[2 * i] ?? 0) - tx;
		const y = (target[2 * i + 1] ?? 0) - ty;
		cos += u * x + v * y;
		sin += u * y - v * x;
		size += u * u + v * v;
	}
	cos /= size || 1;
	sin /= size || 1;
	const out = new Float32Array(positions.length);
	for (let i = 0; 2 * i < positions.length; i++) {
		const u = (positions[2 * i] ?? 0) - px;
		const v = (positions[2 * i + 1] ?? 0) - py;
		out[2 * i] = cos * u - sin * v + tx;
		out[2 * i + 1] = sin * u + cos * v + ty;
	}
	return out;
}

/** Too few works for UMAP's neighbours: on a short line, in order. */
function smallMap(n: number): Float32Array {
	const out = new Float32Array(2 * n);
	for (let i = 0; i < n; i++) out[2 * i] = i - (n - 1) / 2;
	return out;
}

/**
 * The place of a work that arrived after the map (spec 3.2): the mean of the places of its `k` nearest
 * works, weighted by similarity. The weights fall fast with the gap to the nearest one (exp(20 · gap)), so a
 * work between two islands lands by the nearer one and not in the empty sea between them; with a plain
 * similarity weight, eight neighbours of similar rank would pull it to their centre. Null when there is
 * nothing to be placed among. The vectors are of length 1.
 */
export function placeNew(vector: Float32Array, corpusVectors: Float32Array[], positions: Float32Array, k = 8): [number, number] | null {
	const best: [number, number][] = [];
	for (let j = 0; j < corpusVectors.length; j++) {
		const b = corpusVectors[j];
		if (!b) continue;
		const s = dot(vector, b);
		if (best.length < k) {
			best.push([j, s]);
			best.sort((x, y) => y[1] - x[1]);
		} else if (s > (best[k - 1]?.[1] ?? Infinity)) {
			best[k - 1] = [j, s];
			best.sort((x, y) => y[1] - x[1]);
		}
	}
	return meanPlace(best, positions);
}

/** The mean of the places of `[row, similarity]` neighbours, the nearest weighing most; null without neighbours. */
function meanPlace(near: readonly [number, number][], positions: Float32Array): [number, number] | null {
	if (near.length === 0) return null;
	const top = near.reduce((a, [, s]) => Math.max(a, s), -Infinity);
	let x = 0;
	let y = 0;
	let total = 0;
	for (const [j, s] of near) {
		const w = Math.exp(20 * (s - top));
		x += w * (positions[2 * j] ?? 0);
		y += w * (positions[2 * j + 1] ?? 0);
		total += w;
	}
	return [x / total, y / total];
}
