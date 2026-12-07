import { dot, mulberry32 } from '../src/analysis/vectors';

/**
 * Quality measures of a map, the ones of the phase-0 prototype (`bench/prototype/maps.py`): how many of
 * a work's nearest neighbours in vector space stay near it on the map (trustworthiness), and how many
 * citation links join works that are neighbours on the map. No Obsidian here.
 */

/** The `k` nearest places of each of `rows` by Euclidean distance on the map (positions x0, y0, x1, y1...), nearest first. */
export function mapNeighbours(positions: Float32Array, k: number, rows: number[], among?: number[]): Int32Array[] {
	const pool = among ?? Array.from({ length: positions.length / 2 }, (_, i) => i);
	return rows.map((i) => {
		const x = positions[2 * i] ?? 0;
		const y = positions[2 * i + 1] ?? 0;
		const ids = new Int32Array(k).fill(-1);
		const ds = new Float64Array(k).fill(Infinity);
		for (const j of pool) {
			if (j === i) continue;
			const dx = (positions[2 * j] ?? 0) - x;
			const dy = (positions[2 * j + 1] ?? 0) - y;
			const d = dx * dx + dy * dy;
			if (d >= (ds[k - 1] ?? Infinity)) continue;
			let p = k - 1;
			while (p > 0 && (ds[p - 1] ?? 0) > d) {
				ds[p] = ds[p - 1] ?? 0;
				ids[p] = ids[p - 1] ?? 0;
				p--;
			}
			ds[p] = d;
			ids[p] = j;
		}
		return ids;
	});
}

/** A seeded sample of `size` distinct indices below `n`. */
export function sampleOf(n: number, size: number, seed: number): number[] {
	const random = mulberry32(seed);
	const all = Array.from({ length: n }, (_, i) => i);
	for (let i = n - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[all[i], all[j]] = [all[j] as number, all[i] as number];
	}
	return all.slice(0, Math.min(size, n));
}

/**
 * Trustworthiness at `k` (Venna and Kaski 2001, as scikit-learn computes it) of the map of a sample:
 * 1 means no neighbour on the map is a stranger in the vectors; each stranger costs its rank in the vectors
 * beyond `k`. Distances are the cosine in the vectors (of length 1) and Euclidean on the map, both among
 * the sample only, as in the prototype.
 */
export function trustworthiness(vectors: Float32Array[], positions: Float32Array, sample: number[], k: number): number {
	const m = sample.length;
	const near = mapNeighbours(positions, k, sample, sample);
	const place = new Map(sample.map((j, r) => [j, r]));
	let penalty = 0;
	sample.forEach((i, r) => {
		const a = vectors[i];
		if (!a) return;
		const sims = sample.map((j) => (j === i ? -Infinity : dot(a, vectors[j] as Float32Array)));
		for (const j of near[r] ?? []) {
			const sj = sims[place.get(j) ?? 0] ?? 0;
			let rank = 1;
			for (const s of sims) if (s > sj) rank++;
			if (rank > k) penalty += rank - k;
		}
	});
	return 1 - (2 / (m * k * (2 * m - 3 * k - 1))) * penalty;
}

/** Share of edges (a, b) where b is among the neighbours of a or a among those of b (the prototype's `hit_rate`). */
export function hitRate(neighbours: Int32Array[], edges: [number, number][]): number {
	let hits = 0;
	for (const [a, b] of edges) {
		if (neighbours[a]?.includes(b) || neighbours[b]?.includes(a)) hits++;
	}
	return edges.length ? hits / edges.length : 0;
}
