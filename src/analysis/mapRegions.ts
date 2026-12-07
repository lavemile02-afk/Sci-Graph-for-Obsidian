import { mulberry32 } from './vectors';
import type { Knn } from './mapLayout';

/**
 * Regions of the map (PROTOCOL.md 4, docs/spec/format-v1.md 3.3): communities of the symmetrized,
 * similarity-weighted k-nearest-neighbour graph, found by Louvain (Blondel et al., 2008: modularity, local
 * moves then aggregation of the communities into nodes, repeated). Three levels, coarse to fine, **nested**:
 * the fine level is cut on the graph of the works, and each coarser level is cut on the graph whose nodes
 * are the regions of the level below, so a fine region cannot straddle two coarse ones. Each level's
 * resolution is searched to land among the counts the phase-0 prototype aimed at (`REGION_TARGETS`).
 *
 * No Obsidian or Pixi here. Deterministic: the node order of the local moves is seeded.
 */

/** Regions wanted per level, coarse to fine, as [fewest, most]: the counts of the prototype (`maps.py` TARGETS). */
export const REGION_TARGETS: [number, number][] = [[6, 12], [20, 40], [60, 120]];

/** A community under this many works is no region: its works stay unassigned (-1), as in the prototype. */
export const MIN_REGION = 5;

export interface Region {
	/** The label of its works in `labels`; regions are numbered from the biggest. */
	n: number;
	works: number;
	/** Centre on the map: the mean place of its works. */
	x: number;
	y: number;
	/** The region of the level above that contains it (-1 at the top level). */
	parent: number;
}

export interface RegionLevel {
	/** Region of each work, or -1 (in a community too small to be a region). */
	labels: Int32Array;
	regions: Region[];
}

export interface RegionOptions {
	seed?: number;
	targets?: [number, number][];
	minRegion?: number;
}

/** A weighted undirected graph in compressed rows, where a node may stand for several works. */
export interface Graph {
	n: number;
	offsets: Int32Array;
	targets: Int32Array;
	weights: Float64Array;
	/** Weight inside each node (once per link): what the aggregation of a community keeps of its inner links. */
	loops: Float64Array;
	/** Works the node stands for. */
	size: Float64Array;
}

/** The neighbour graph: a link i-j weighs the larger of the two similarities, as in the prototype (`w.maximum(w.T)`). */
function graphOf(knn: Knn, n: number): Graph {
	const weight = new Map<number, number>();
	for (let i = 0; i < n; i++) {
		for (let r = 0; r < knn.k; r++) {
			const j = knn.indices[i * knn.k + r] ?? i;
			if (j === i) continue;
			// A floor of 0.001, as in the prototype: a link of a dissimilar neighbour still links.
			const w = Math.max(knn.similarities[i * knn.k + r] ?? 0, 1e-3);
			const key = Math.min(i, j) * n + Math.max(i, j);
			weight.set(key, Math.max(weight.get(key) ?? 0, w));
		}
	}
	const degree = new Int32Array(n);
	for (const key of weight.keys()) {
		degree[Math.floor(key / n)]!++;
		degree[key % n]!++;
	}
	const offsets = new Int32Array(n + 1);
	for (let i = 0; i < n; i++) offsets[i + 1] = (offsets[i] ?? 0) + (degree[i] ?? 0);
	const fill = offsets.slice(0, n);
	const targets = new Int32Array(offsets[n] ?? 0);
	const weights = new Float64Array(offsets[n] ?? 0);
	for (const [key, w] of weight) {
		const a = Math.floor(key / n);
		const b = key % n;
		targets[fill[a] ?? 0] = b;
		weights[fill[a] ?? 0] = w;
		fill[a]!++;
		targets[fill[b] ?? 0] = a;
		weights[fill[b] ?? 0] = w;
		fill[b]!++;
	}
	return { n, offsets, targets, weights, loops: new Float64Array(n), size: new Float64Array(n).fill(1) };
}

/**
 * One pass of local moves: each node, in a seeded random order, joins the neighbouring community with the
 * best modularity gain at resolution `gamma` (Reichardt and Bornholdt's generalization of the null model:
 * above 1 the communities get smaller), until no node moves. Returns each node's community (not dense).
 */
function localMoves(g: Graph, gamma: number, random: () => number): { comm: Int32Array; moved: boolean } {
	const { n, offsets, targets, weights, loops } = g;
	const degree = new Float64Array(n);
	let total = 0;
	for (let i = 0; i < n; i++) {
		let k = 2 * (loops[i] ?? 0);
		for (let e = offsets[i] ?? 0; e < (offsets[i + 1] ?? 0); e++) k += weights[e] ?? 0;
		degree[i] = k;
		total += k;
	}
	const comm = Int32Array.from({ length: n }, (_, i) => i);
	const sum = Float64Array.from(degree);
	const order = Array.from({ length: n }, (_, i) => i);
	for (let i = n - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[order[i], order[j]] = [order[j] as number, order[i] as number];
	}
	const toward = new Float64Array(n);
	const touched: number[] = [];
	let moved = false;
	for (let pass = 0; pass < 50; pass++) {
		let changed = false;
		for (const i of order) {
			const own = comm[i] ?? 0;
			touched.length = 0;
			for (let e = offsets[i] ?? 0; e < (offsets[i + 1] ?? 0); e++) {
				const c = comm[targets[e] ?? 0] ?? 0;
				if (toward[c] === 0) touched.push(c);
				toward[c] = (toward[c] ?? 0) + (weights[e] ?? 0);
			}
			const k = degree[i] ?? 0;
			sum[own] = (sum[own] ?? 0) - k;
			let best = own;
			let bestGain = (toward[own] ?? 0) - (gamma * (sum[own] ?? 0) * k) / total;
			for (const c of touched) {
				const gain = (toward[c] ?? 0) - (gamma * (sum[c] ?? 0) * k) / total;
				if (gain > bestGain + 1e-12) {
					best = c;
					bestGain = gain;
				}
			}
			sum[best] = (sum[best] ?? 0) + k;
			comm[i] = best;
			if (best !== own) changed = true;
			for (const c of touched) toward[c] = 0;
			toward[own] = 0;
		}
		if (!changed) break;
		moved = true;
	}
	return { comm, moved };
}

/** Community numbers made dense, 0..c-1, in order of first appearance; returns the count. */
function densify(comm: Int32Array): number {
	const seen = new Map<number, number>();
	for (let i = 0; i < comm.length; i++) {
		const c = comm[i] ?? 0;
		let id = seen.get(c);
		if (id === undefined) {
			id = seen.size;
			seen.set(c, id);
		}
		comm[i] = id;
	}
	return seen.size;
}

/** The graph whose nodes are the communities of `part` (dense), links between them summing the links of their members. */
function aggregate(g: Graph, part: Int32Array, count: number): Graph {
	const rows: Map<number, number>[] = Array.from({ length: count }, () => new Map<number, number>());
	const loops = new Float64Array(count);
	const size = new Float64Array(count);
	for (let i = 0; i < g.n; i++) {
		const a = part[i] ?? 0;
		loops[a] = (loops[a] ?? 0) + (g.loops[i] ?? 0);
		size[a] = (size[a] ?? 0) + (g.size[i] ?? 0);
		for (let e = g.offsets[i] ?? 0; e < (g.offsets[i + 1] ?? 0); e++) {
			const b = part[g.targets[e] ?? 0] ?? 0;
			const w = g.weights[e] ?? 0;
			// Each inner link is met from both ends: half each.
			if (a === b) loops[a] = (loops[a] ?? 0) + w / 2;
			else rows[a]?.set(b, (rows[a]?.get(b) ?? 0) + w);
		}
	}
	const offsets = new Int32Array(count + 1);
	rows.forEach((row, a) => (offsets[a + 1] = (offsets[a] ?? 0) + row.size));
	const targets = new Int32Array(offsets[count] ?? 0);
	const weights = new Float64Array(offsets[count] ?? 0);
	rows.forEach((row, a) => {
		let e = offsets[a] ?? 0;
		for (const [b, w] of row) {
			targets[e] = b;
			weights[e] = w;
			e++;
		}
	});
	return { n: count, offsets, targets, weights, loops, size };
}

/** Louvain at one resolution: the community of each node of `g`, numbered 0..c-1 (Blondel et al., 2008). */
export function louvain(g: Graph, gamma: number, seed: number): { part: Int32Array; count: number } {
	const random = mulberry32(seed);
	let current = g;
	let part = Int32Array.from({ length: g.n }, (_, i) => i);
	let count = g.n;
	for (let level = 0; level < 20; level++) {
		const { comm, moved } = localMoves(current, gamma, random);
		if (!moved) break;
		count = densify(comm);
		part = part.map((p) => comm[p] ?? 0);
		if (count === current.n) break;
		current = aggregate(current, comm, count);
	}
	return { part, count };
}

/** Regions of at least `min` works in a partition. */
function bigCommunities(part: Int32Array, count: number, size: Float64Array, min: number): number {
	const works = new Float64Array(count);
	part.forEach((c, i) => (works[c] = (works[c] ?? 0) + (size[i] ?? 0)));
	let big = 0;
	for (const w of works) if (w >= min) big++;
	return big;
}

/**
 * The partition of `g` whose number of regions best meets [lo, hi]: the resolution is searched in log space
 * (more resolution, more communities), widening until the target is bracketed then halving, and the run
 * closest to the geometric mean of the target is kept.
 */
function partitionFor(g: Graph, target: [number, number], min: number, seed: number): Int32Array {
	const [lo, hi] = target;
	const goal = Math.sqrt(lo * hi);
	const best: { part: Int32Array | null; gap: number } = { part: null, gap: Infinity };
	const run = (gamma: number): number => {
		const { part, count } = louvain(g, gamma, seed);
		const big = bigCommunities(part, count, g.size, min);
		// A run inside the target always beats one outside it; among either, the nearer the goal in log.
		const gap = Math.abs(Math.log(Math.max(big, 1) / goal)) + (big >= lo && big <= hi ? 0 : 1e3);
		if (gap < best.gap) {
			best.part = part;
			best.gap = gap;
		}
		return big;
	};
	let low = 0.01;
	let high = 100;
	let gamma = 1;
	for (let step = 0; step < 14; step++) {
		const big = run(gamma);
		if (big >= lo && big <= hi) break;
		if (big < lo) low = gamma;
		else high = gamma;
		gamma = Math.sqrt(low * high);
	}
	return best.part ?? new Int32Array(g.n);
}

/**
 * The levels of regions, coarse to fine, for works with the graph `knn` and places `positions` (x0, y0, ...).
 * Regions are numbered from the biggest of their level; works in a community under `minRegion` get -1.
 */
export function computeRegions(knn: Knn, positions: Float32Array, options: RegionOptions = {}): RegionLevel[] {
	const n = positions.length / 2;
	const seed = options.seed ?? 42;
	const min = options.minRegion ?? MIN_REGION;
	const targets = options.targets ?? REGION_TARGETS;
	if (n === 0 || knn.k === 0) return targets.map(() => ({ labels: new Int32Array(n).fill(-1), regions: [] }));
	// From the finest level up: each level is a partition of the nodes of the one below it.
	const partitions: Int32Array[] = [];
	let graph = graphOf(knn, n);
	let owner = Int32Array.from({ length: n }, (_, i) => i);
	for (let t = targets.length - 1; t >= 0; t--) {
		const part = partitionFor(graph, targets[t] as [number, number], min, seed);
		const count = densify(part);
		owner = owner.map((o) => part[o] ?? 0);
		partitions[t] = owner;
		// The level above is cut on the regions just found, taken as the nodes of a smaller graph.
		graph = aggregate(graph, part, count);
	}
	const levels = partitions.map((part) => labelled(part, positions, min));
	levels.forEach((level, t) => {
		const above = levels[t - 1];
		if (!above) return;
		const first = new Map<number, number>();
		level.labels.forEach((l, i) => {
			if (l >= 0 && !first.has(l)) first.set(l, above.labels[i] ?? -1);
		});
		for (const region of level.regions) region.parent = first.get(region.n) ?? -1;
	});
	return levels;
}

/** The communities of a partition of the works as regions numbered from the biggest, the small ones dropped. */
function labelled(part: Int32Array, positions: Float32Array, min: number): RegionLevel {
	const n = part.length;
	const sums = new Map<number, { count: number; x: number; y: number; first: number }>();
	for (let i = 0; i < n; i++) {
		const c = part[i] ?? 0;
		const s = sums.get(c) ?? { count: 0, x: 0, y: 0, first: i };
		s.count++;
		s.x += positions[2 * i] ?? 0;
		s.y += positions[2 * i + 1] ?? 0;
		sums.set(c, s);
	}
	const kept = [...sums.entries()].filter(([, s]) => s.count >= min).sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first);
	const number = new Map(kept.map(([c], r) => [c, r]));
	const labels = Int32Array.from(part, (c) => number.get(c) ?? -1);
	const regions = kept.map(([, s], r): Region => ({ n: r, works: s.count, x: s.x / s.count, y: s.y / s.count, parent: -1 }));
	return { labels, regions };
}

/** Whether every region of each level lies wholly in one region of the level above (works unassigned above excepted). */
export function isNested(levels: RegionLevel[]): boolean {
	for (let t = 1; t < levels.length; t++) {
		const above = levels[t - 1]?.labels;
		const labels = levels[t]?.labels;
		if (!above || !labels) return false;
		const parent = new Map<number, number>();
		for (let i = 0; i < labels.length; i++) {
			const l = labels[i] ?? -1;
			if (l < 0) continue;
			const p = above[i] ?? -1;
			if (parent.has(l) && parent.get(l) !== p) return false;
			parent.set(l, p);
		}
	}
	return true;
}
