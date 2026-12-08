/**
 * The strings of the map (PROTOCOL 4): which links come first, and how many are drawn at each zoom. Links are pairs of
 * work rows, the citing work first. Pure.
 */

import type { Bundles } from './edgeBundles';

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

/** The works each bundled line joins. The file of the lines does not say, but a line ends exactly on its works' places. */
export interface LineEnds {
	/** The place of each work, by row. */
	placeOfRow: Uint32Array;
	/** The places of each line's two ends; -1 where no work is. */
	ends: Int32Array;
	places: number;
}

/** The cells the places are compared in: those the lines are stored with (`encodeBundles`). */
const CELLS = 65535;

export function lineEnds({ box, offsets, points }: Bundles, xy: Float32Array): LineEnds {
	const cell = (v: number, origin: number): number => Math.round(((v - origin) / box.size) * CELLS);
	const key = (x: number, y: number): number => x * (CELLS + 1) + y;
	const places = new Map<number, number>();
	const placeOfRow = new Uint32Array(xy.length / 2);
	for (let row = 0; row < placeOfRow.length; row++) {
		const k = key(cell(xy[2 * row] ?? 0, box.x), cell(xy[2 * row + 1] ?? 0, box.y));
		let place = places.get(k);
		if (place === undefined) places.set(k, (place = places.size));
		placeOfRow[row] = place;
	}
	const placeAt = (point: number): number => {
		const x = cell(points[2 * point] ?? 0, box.x);
		const y = cell(points[2 * point + 1] ?? 0, box.y);
		const exact = places.get(key(x, y));
		if (exact !== undefined) return exact;
		// Rounding may have moved an end into the next cell.
		for (const dx of [-1, 0, 1]) {
			for (const dy of [-1, 0, 1]) {
				const near = places.get(key(x + dx, y + dy));
				if (near !== undefined) return near;
			}
		}
		return -1;
	};
	const ends = new Int32Array(2 * (offsets.length - 1));
	for (let line = 0; line + 1 < offsets.length; line++) {
		ends[2 * line] = placeAt(offsets[line] ?? 0);
		ends[2 * line + 1] = placeAt((offsets[line + 1] ?? 0) - 1);
	}
	return { placeOfRow, ends, places: places.size };
}

/** The lines whose two ends are shown, in their order of priority. */
export function linesShown({ placeOfRow, ends, places }: LineEnds, shown: (row: number) => boolean): Uint32Array {
	const visible = new Uint8Array(places);
	for (let row = 0; row < placeOfRow.length; row++) if (shown(row)) visible[placeOfRow[row] as number] = 1;
	const out: number[] = [];
	for (let line = 0; 2 * line < ends.length; line++) if (visible[ends[2 * line] as number] === 1 && visible[ends[2 * line + 1] as number] === 1) out.push(line);
	return Uint32Array.from(out);
}

/** How strong the strings of a step are at a zoom: nothing at the step before's zoom, all from its own. */
export function stepAlpha(zoom: number, from: number, to: number): number {
	return from >= to ? 1 : Math.min(1, Math.max(0, Math.log(zoom / from) / Math.log(to / from)));
}
