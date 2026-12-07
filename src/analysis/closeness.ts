/**
 * How close two works are in meaning, for the work sheet's Similar / Earlier / Later lists. The measure is the cosine of
 * the work vectors of the map's model (a packed matrix, one scan per question); without them, the distance on the map
 * is the fallback. Nothing is stored. No Obsidian here.
 */

export interface Ranked {
	id: string;
	/** Higher is closer: a cosine, or the opposite of a distance on the map. */
	score: number;
}

/** Where the closeness comes from: the vectors themselves, or the places of the works on the map. */
export type ClosenessSource = 'vectors' | 'map';

export interface Closeness {
	source: ClosenessSource;
	/** The `k` works closest to `id`, closest first, never `id` itself; empty for a work this measure does not know. */
	nearest(id: string, k: number): Ranked[];
	/** How close two works are; null when either is unknown to the measure. */
	score(a: string, b: string): number | null;
}

/** Keeps the `k` best of what is offered to it, without sorting the rest: the scan costs one comparison per work. */
class Best {
	private readonly items: Ranked[] = [];
	constructor(private readonly k: number) {}

	offer(id: string, score: number): void {
		const { items, k } = this;
		if (items.length === k && score <= (items[k - 1] as Ranked).score) return;
		let at = items.length < k ? items.length : k - 1;
		while (at > 0 && (items[at - 1] as Ranked).score < score) {
			items[at] = items[at - 1] as Ranked;
			at--;
		}
		items[at] = { id, score };
	}

	result(): Ranked[] {
		return this.items;
	}
}

/** The work vectors (length 1) as one flat matrix, and the row of each work. */
function packed(vectors: ReadonlyMap<string, Float32Array>): { ids: string[]; dims: number; data: Float32Array } | null {
	const first = vectors.values().next().value;
	if (!first) return null;
	const dims = first.length;
	const ids: string[] = [];
	const data = new Float32Array(vectors.size * dims);
	for (const [id, v] of vectors) {
		if (v.length !== dims) continue;
		data.set(v, ids.length * dims);
		ids.push(id);
	}
	return { ids, dims, data: ids.length === vectors.size ? data : data.subarray(0, ids.length * dims) };
}

/** Closeness by the cosine of the work vectors; null without any vector. */
export function vectorCloseness(vectors: ReadonlyMap<string, Float32Array>): Closeness | null {
	const matrix = packed(vectors);
	if (!matrix) return null;
	const { ids, dims, data } = matrix;
	const row = new Map(ids.map((id, i) => [id, i]));
	const cosine = (a: number, b: number): number => {
		let s = 0;
		const x = a * dims;
		const y = b * dims;
		for (let i = 0; i < dims; i++) s += (data[x + i] as number) * (data[y + i] as number);
		return s;
	};
	return {
		source: 'vectors',
		nearest(id, k) {
			const at = row.get(id);
			if (at === undefined || k <= 0) return [];
			const best = new Best(k);
			// The scan is inlined from `cosine`: it runs once per work, on every question.
			const query = at * dims;
			for (let r = 0; r < ids.length; r++) {
				if (r === at) continue;
				let s = 0;
				const base = r * dims;
				for (let i = 0; i < dims; i++) s += (data[query + i] as number) * (data[base + i] as number);
				best.offer(ids[r] as string, s);
			}
			return best.result();
		},
		score(a, b) {
			const x = row.get(a);
			const y = row.get(b);
			return x === undefined || y === undefined ? null : cosine(x, y);
		},
	};
}

/** Closeness by place on the map (the opposite of the distance), for when the vectors are not in memory; null without positions. */
export function mapCloseness(positions: { ids: readonly string[]; xy: Float32Array }): Closeness | null {
	const { ids, xy } = positions;
	if (ids.length === 0) return null;
	const row = new Map(ids.map((id, i) => [id, i]));
	const distance = (a: number, b: number): number => Math.hypot((xy[2 * a] as number) - (xy[2 * b] as number), (xy[2 * a + 1] as number) - (xy[2 * b + 1] as number));
	return {
		source: 'map',
		nearest(id, k) {
			const at = row.get(id);
			if (at === undefined || k <= 0) return [];
			const best = new Best(k);
			for (let r = 0; r < ids.length; r++) if (r !== at) best.offer(ids[r] as string, -distance(at, r));
			return best.result();
		},
		score(a, b) {
			const x = row.get(a);
			const y = row.get(b);
			return x === undefined || y === undefined ? null : -distance(x, y);
		},
	};
}

/** The vectors when there are any, else the map's places, else nothing. */
export function closenessOf(vectors: ReadonlyMap<string, Float32Array>, positions: { ids: readonly string[]; xy: Float32Array } | null): Closeness | null {
	return vectorCloseness(vectors) ?? (positions ? mapCloseness(positions) : null);
}

/**
 * The works ordered by closeness to `id`, closest first. Those the measure cannot place come last, the most recent
 * first (a work without a year after the others), so that the list is the same each time.
 */
export function orderByCloseness<T extends { id: string; year: number | null }>(id: string, works: readonly T[], closeness: Closeness | null): T[] {
	const scored = works.map((work) => ({ work, score: closeness?.score(id, work.id) ?? null }));
	const byYear = (a: T, b: T): number => (b.year ?? -Infinity) - (a.year ?? -Infinity) || a.id.localeCompare(b.id);
	const placed = scored.filter((s) => s.score !== null).sort((a, b) => (b.score as number) - (a.score as number) || a.work.id.localeCompare(b.work.id));
	const unplaced = scored.filter((s) => s.score === null).map((s) => s.work).sort(byYear);
	return [...placed.map((s) => s.work), ...unplaced];
}
