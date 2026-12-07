/**
 * The strings of the map (PROTOCOL 4): which links come first, and how many are drawn at each zoom. Links are pairs of
 * work rows, the citing work first. Pure.
 */

export const STRINGS = {
	/** Links bundled and kept in `cache/bundles.bin`, in their order of priority. */
	pool: 56000,
	/** Zoom over the fitted view → strings of the pool drawn; the next ones fade in from the zoom before. */
	shown: [[1, 15000], [4, 20000], [8, 56000]] as [number, number][],
	/** From this zoom (fading in from half of it), the links of the works on screen that the pool lacks are drawn too, at most `near`. */
	nearFrom: 8,
	near: 4000,
};

/** Links between works of a map, as pairs of rows; a link to a work without one, or to itself, is left out. */
export function linkRows(row: ReadonlyMap<string, number>, links: readonly (readonly [string, string])[]): Uint32Array {
	const out: number[] = [];
	for (const [from, to] of links) {
		const a = row.get(from);
		const b = row.get(to);
		if (a !== undefined && b !== undefined && a !== b) out.push(a, b);
	}
	return Uint32Array.from(out);
}

/** The links of a map as the worker takes them: pairs of rows, and which rows are notes. */
export interface LinkRows {
	notes: Uint8Array;
	counted: Uint32Array;
	drawn: Uint32Array;
}

export const orderedLinks = ({ notes, counted, drawn }: LinkRows): Uint32Array => stringOrder(notes.length, (row) => notes[row] === 1, counted, drawn);

/** An order among equals that does not follow the ids, so that no part of the map comes first. */
const scatter = (a: number, b: number): number => (Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca6b)) >>> 0;

/**
 * Every link, the most important first. `graph`: the links that count; `extra`: those drawn but never counted (spec 10).
 * First the graph's links with a note at an end, taken in turns: the best link of every note, then the second of every
 * note, and so on, so that no note is left without a string. A note's best: another note, then the works it cites that
 * most notes cite, then the works citing it that cite most notes. Then the other links, to the works most notes cite
 * first.
 */
export function stringOrder(count: number, note: (row: number) => boolean, graph: Uint32Array, extra: Uint32Array = new Uint32Array(0)): Uint32Array {
	/** Notes citing each work, and notes each work cites. */
	const citedBy = new Uint32Array(count);
	const cites = new Uint32Array(count);
	const own = new Map<number, { kind: number; score: number; tie: number; a: number; b: number }[]>();
	const rest: { score: number; tie: number; a: number; b: number }[] = [];
	for (let i = 0; i + 1 < graph.length; i += 2) {
		const a = graph[i] as number;
		const b = graph[i + 1] as number;
		if (note(a)) citedBy[b] = (citedBy[b] as number) + 1;
		if (note(b)) cites[a] = (cites[a] as number) + 1;
	}
	const give = (to: number, kind: number, score: number, a: number, b: number): void => {
		let list = own.get(to);
		if (!list) own.set(to, (list = []));
		list.push({ kind, score, tie: scatter(a, b), a, b });
	};
	const other = (a: number, b: number): void => void rest.push({ score: citedBy[b] as number, tie: scatter(a, b), a, b });
	for (let i = 0; i + 1 < graph.length; i += 2) {
		const a = graph[i] as number;
		const b = graph[i + 1] as number;
		if (note(a)) give(a, note(b) ? 0 : 1, note(b) ? 0 : (citedBy[b] as number), a, b);
		if (note(b)) give(b, note(a) ? 0 : 2, note(a) ? 0 : (cites[a] as number), a, b);
		if (!note(a) && !note(b)) other(a, b);
	}
	for (let i = 0; i + 1 < extra.length; i += 2) other(extra[i] as number, extra[i + 1] as number);

	const turns: { turn: number; kind: number; score: number; tie: number; a: number; b: number }[] = [];
	for (const list of own.values()) {
		list.sort((p, q) => p.kind - q.kind || q.score - p.score || p.tie - q.tie);
		list.forEach((link, turn) => turns.push({ turn, ...link }));
	}
	turns.sort((p, q) => p.turn - q.turn || p.kind - q.kind || q.score - p.score || p.tie - q.tie);
	rest.sort((p, q) => q.score - p.score || p.tie - q.tie);

	// A link between two notes is in both their lists: kept where it comes first.
	const seen = new Set<number>();
	const out: number[] = [];
	for (const { a, b } of [...turns, ...rest]) {
		const key = a * count + b;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(a, b);
	}
	return Uint32Array.from(out);
}

/** How strong the strings of a step are at a zoom: nothing at the step before's zoom, all from its own. */
export function stepAlpha(zoom: number, from: number, to: number): number {
	return from >= to ? 1 : Math.min(1, Math.max(0, Math.log(zoom / from) / Math.log(to / from)));
}
