/**
 * The Map's level of detail: far out a region is a soft cloud of its colour, and its points appear as the zoom
 * grows, the most cited first. One table of constants (`LOD`) tunes it. Shared with the lab (`bench/mapRender.ts`).
 * No Obsidian, no Pixi.
 */

import { smoothstep } from '../../analysis/vectors';

/**
 * `budget`: ghosts drawn on screen, so that the share shown depends on the count and the zoom alone. `from`, `full`:
 * the whole effect comes in slowly between these counts, so that a smaller map keeps its look. `refWorks`: the count
 * under which ghosts keep their size, never below `minSize` of it. `cloud`: the clouds' strength, `cloudPixels` their
 * blur at the fitted view of `CLOUD_VIEW`.
 */
export const LOD = { budget: 12000, from: 25000, full: 50000, refWorks: 30000, minSize: 0.5, cloud: 0.6, cloudPixels: 7 };

/** The view the clouds are blurred in, whatever the window: they are part of the map's picture. */
export const CLOUD_VIEW = { width: 1600, height: 1000 };

/** The choices of "Points before zooming"; `all` draws every work at once. */
export const MAP_POINTS: Record<string, string> = { 5000: '5,000', 8000: '8,000', 12000: '12,000', 15000: '15,000', 20000: '20,000', 30000: '30,000', 50000: '50,000', all: 'All of them' };

/** The ghosts drawn at the fitted view for a saved choice. */
export const mapBudget = (choice: string): number => (choice === 'all' ? Infinity : Number(choice) || LOD.budget);

/**
 * For `n` works at `zoom` times the fitted view: the share of ghosts drawn, their size factor and the clouds'
 * strength. `budget`: the ghosts drawn at the fitted view ("Points before zooming").
 */
export function lodAt(n: number, zoom: number, budget = LOD.budget): { share: number; size: number; cloud: number } {
	const onset = smoothstep((n - LOD.from) / (LOD.full - LOD.from));
	const share = Math.min(1, (budget * zoom * zoom) / Math.max(1, n));
	const size = Math.min(1, Math.max(LOD.minSize, zoom * Math.sqrt(LOD.refWorks / Math.max(1, n))));
	// The clouds leave faster than the points arrive: divided by the zoom.
	return { share: 1 - onset * (1 - share), size: 1 - onset * (1 - size), cloud: (onset * LOD.cloud * Math.sqrt(1 - share)) / Math.max(1, zoom) };
}

/** Each work's turn to appear, from 0 to 1: the most cited first, equals by `tie` (so that no part of the map comes before another). */
export function appearOrder(citedBy: ArrayLike<number>, tie: ArrayLike<number>): Float32Array {
	const order = Array.from({ length: citedBy.length }, (_, i) => i).sort((a, b) => (citedBy[b] as number) - (citedBy[a] as number) || (tie[a] as number) - (tie[b] as number));
	const turn = new Float32Array(citedBy.length);
	order.forEach((i, k) => (turn[i] = k / citedBy.length));
	return turn;
}

/** A tie for `appearOrder` that stays with the work from one reading of the graph to the next (FNV-1a). */
export function tieOf(id: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
	return h >>> 0;
}

/** How strongly a ghost is drawn when `share` of them are: fully up to its share, then fading out. */
export const lodAlpha = (turn: number, share: number): number => Math.min(1, Math.max(0, (1.2 * share - turn) / (0.2 * share)));

export interface CloudGrid {
	width: number;
	height: number;
	/** Weight, red, green, blue per cell. */
	cells: Float32Array;
	/** The median weight of the filled cells: what a cloud of ordinary density weighs. */
	typical: number;
}

/** The works' colours spread over a grid and blurred. `xy`: places in cells; a work outside the grid is left out. */
export function cloudGrid(xy: ArrayLike<number>, colors: ArrayLike<number>, width: number, height: number): CloudGrid {
	let cells = new Float32Array(4 * width * height);
	for (let i = 0; i < colors.length; i++) {
		const x = xy[2 * i] as number;
		const y = xy[2 * i + 1] as number;
		if (!(x >= 0 && y >= 0 && x < width - 1 && y < height - 1)) continue;
		const color = colors[i] as number;
		for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
			const gx = Math.floor(x) + cx;
			const gy = Math.floor(y) + cy;
			const part = (1 - Math.abs(x - gx)) * (1 - Math.abs(y - gy));
			const o = 4 * (gy * width + gx);
			cells[o]! += part;
			for (let c = 0; c < 3; c++) cells[o + 1 + c]! += part * ((color >> (16 - 8 * c)) & 0xff);
		}
	}
	// Three [1 2 1] passes each way: a blur wide enough that a lone group is round, not square.
	for (const step of [1, width, 1, width, 1, width]) {
		const out = new Float32Array(cells.length);
		for (let i = step; i < width * height - step; i++) for (let c = 0; c < 4; c++) out[4 * i + c] = ((cells[4 * (i - step) + c] as number) + 2 * (cells[4 * i + c] as number) + (cells[4 * (i + step) + c] as number)) / 4;
		cells = out;
	}
	const filled: number[] = [];
	for (let i = 0; i < width * height; i++) if ((cells[4 * i] as number) >= 0.5) filled.push(cells[4 * i] as number);
	return { width, height, cells, typical: filled.sort((a, b) => a - b)[Math.floor(filled.length / 2)] ?? 1 };
}

/** The grid as a texture's RGBA bytes, colours premultiplied by their opacity (full strength: the layer's alpha is the clouds'). */
export function cloudTexels({ width, height, cells, typical }: CloudGrid): Uint8Array {
	const out = new Uint8Array(4 * width * height);
	for (let i = 0; i < width * height; i++) {
		const weight = cells[4 * i] as number;
		if (weight <= 0.01) continue;
		const alpha = 1 - Math.exp(-weight / typical);
		for (let c = 0; c < 3; c++) out[4 * i + c] = Math.round(((cells[4 * i + 1 + c] as number) / weight) * alpha);
		out[4 * i + 3] = Math.round(255 * alpha);
	}
	return out;
}
