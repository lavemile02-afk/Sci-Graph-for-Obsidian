/**
 * Where the Map style draws: map coordinates (UMAP units, y up) turned into the view's units (y down), the zoom
 * the map is framed at, the size of a point and how visible each level of names is at a zoom. Measured on the
 * positions themselves, so that a map of 300 works and one of 32,000 zoom the same way. No Obsidian, no Pixi.
 */

import { smoothstep } from '../../analysis/vectors';

/** The map in the view's units: x_view = (x - cx) * unit, y_view = -(y - cy) * unit. */
export interface MapFrame {
	cx: number;
	cy: number;
	unit: number;
	/** The box framed by the fit, in the view's units: the 0.5th to 99.5th percentiles (a few strays must not shrink the map). */
	box: { x0: number; y0: number; x1: number; y1: number };
	/** Median distance from a work to its nearest neighbour, in the view's units. */
	nearest: number;
}

/** The median nearest neighbour lands at this many view units: at the camera's largest zoom (6) that is 60 pixels. */
const NEAREST_UNITS = 10;
/** The map's side stays between these, in view units (the camera zooms from 0.005 to 6). */
const MIN_SIDE = 1000;
const MAX_SIDE = 60000;
const NEAREST_SAMPLE = 2000;

function quantile(sorted: Float64Array, q: number): number {
	if (sorted.length === 0) return 0;
	return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))] ?? 0;
}

/**
 * The median distance to the nearest other work, over an even sample of works (map units). A grid of about
 * one work per cell; each sampled work looks at rings of cells until no nearer work can be found.
 */
export function medianNearest(xy: Float32Array, sample = NEAREST_SAMPLE): number {
	const n = Math.floor(xy.length / 2);
	if (n < 2) return 0;
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (let i = 0; i < n; i++) {
		const x = xy[2 * i] ?? 0;
		const y = xy[2 * i + 1] ?? 0;
		if (x < x0) x0 = x;
		if (x > x1) x1 = x;
		if (y < y0) y0 = y;
		if (y > y1) y1 = y;
	}
	const side = Math.max(1, Math.ceil(Math.sqrt(n)));
	const cell = Math.max(x1 - x0, y1 - y0, 1e-9) / side;
	const cols = side + 1;
	const start = new Uint32Array(cols * cols + 1);
	const cellOf = (i: number) => Math.min(side, Math.floor(((xy[2 * i] ?? 0) - x0) / cell)) + Math.min(side, Math.floor(((xy[2 * i + 1] ?? 0) - y0) / cell)) * cols;
	for (let i = 0; i < n; i++) start[cellOf(i) + 1]!++;
	for (let c = 0; c < cols * cols; c++) start[c + 1]! += start[c]!;
	const fill = start.slice();
	const items = new Uint32Array(n);
	for (let i = 0; i < n; i++) items[fill[cellOf(i)]!++] = i;
	const stride = Math.max(1, Math.floor(n / sample));
	const found: number[] = [];
	for (let i = 0; i < n; i += stride) {
		const px = xy[2 * i] ?? 0;
		const py = xy[2 * i + 1] ?? 0;
		const cx = Math.min(side, Math.floor((px - x0) / cell));
		const cy = Math.min(side, Math.floor((py - y0) / cell));
		let best = Infinity;
		for (let r = 0; r <= side; r++) {
			// Every work of ring r is at least (r - 1) cells away: once the best is nearer, nothing farther can win.
			if (best <= (r - 1) * cell) break;
			for (let gy = cy - r; gy <= cy + r; gy++) {
				if (gy < 0 || gy > side) continue;
				for (let gx = cx - r; gx <= cx + r; gx++) {
					if (gx < 0 || gx > side || (Math.abs(gx - cx) < r && Math.abs(gy - cy) < r)) continue;
					const c = gy * cols + gx;
					for (let k = start[c]!; k < start[c + 1]!; k++) {
						const j = items[k]!;
						if (j === i) continue;
						const d = Math.hypot((xy[2 * j] ?? 0) - px, (xy[2 * j + 1] ?? 0) - py);
						if (d > 0 && d < best) best = d;
					}
				}
			}
		}
		if (Number.isFinite(best)) found.push(best);
	}
	if (found.length === 0) return 0;
	found.sort((a, b) => a - b);
	return found[Math.floor(found.length / 2)] ?? 0;
}

/** The frame of a map's positions (x, y pairs in map units). */
export function mapFrameOf(xy: Float32Array): MapFrame {
	const n = Math.floor(xy.length / 2);
	const xs = new Float64Array(n);
	const ys = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		xs[i] = xy[2 * i] ?? 0;
		ys[i] = xy[2 * i + 1] ?? 0;
	}
	xs.sort();
	ys.sort();
	const [ax, bx, ay, by] = [quantile(xs, 0.005), quantile(xs, 0.995), quantile(ys, 0.005), quantile(ys, 0.995)];
	const span = Math.max(bx - ax, by - ay, 1e-9);
	const nearest = medianNearest(xy);
	const wanted = nearest > 0 ? NEAREST_UNITS / nearest : MIN_SIDE / span;
	const unit = Math.min(MAX_SIDE / span, Math.max(MIN_SIDE / span, wanted));
	const cx = (ax + bx) / 2;
	const cy = (ay + by) / 2;
	return { cx, cy, unit, box: { x0: (ax - cx) * unit, x1: (bx - cx) * unit, y0: -(by - cy) * unit, y1: -(ay - cy) * unit }, nearest: nearest * unit };
}

export const worldX = (f: MapFrame, x: number): number => (x - f.cx) * f.unit;
export const worldY = (f: MapFrame, y: number): number => -(y - f.cy) * f.unit;

/** The zoom at which the box fills the view (with the camera's margin): "zoom 1" of the names' levels. */
export function fitScaleOf(f: MapFrame, width: number, height: number): number {
	const w = Math.max(1e-9, f.box.x1 - f.box.x0);
	const h = Math.max(1e-9, f.box.y1 - f.box.y0);
	return Math.max(1e-9, Math.min((width * 0.92) / w, (height * 0.92) / h));
}

/** Radius of a point at the fitted view, in pixels: a note stands out of the ghosts, as in the prototype (14 against 2.5 in area). */
const NOTE_PIXELS = 2.4;
const GHOST_PIXELS = 1.4;
/**
 * Points grow more slowly than the zoom (its 0.35th power), up to this zoom: in the Obsidian graph they grow with
 * it, but 32,000 points that touch at the fitted view would still touch at any zoom.
 */
const GROWTH = 0.35;
const GROWTH_UNTIL = 60;

/** A point's radius in pixels at `zoom` times the fitted view. */
export function pointPixels(note: boolean, zoom: number): number {
	const z = Math.min(GROWTH_UNTIL, Math.max(1, zoom));
	return (note ? NOTE_PIXELS : GHOST_PIXELS) * z ** GROWTH;
}

/** The zoom (times the fitted view) from which each level's names appear: coarse at once, middle from 1.5, fine from 3 (as the prototype). */
export function appearZoom(level: number, levels: number): number {
	if (level <= 0 || levels <= 1) return 1;
	if (level >= levels - 1) return 3;
	return 3 ** (level / (levels - 1)) * (levels === 3 ? 1.5 / Math.sqrt(3) : 1);
}

/**
 * The finest names fade out as single points come apart (PROTOCOL 10, "Map, zoomed very close"): fully there
 * while the median gap between neighbours is under `FADE_FROM` pixels on screen, gone once it reaches `FADE_TO`.
 */
const FADE_FROM = 12;
const FADE_TO = 30;
/** Each level comes in over a quarter of its zoom, rather than at once. */
const FADE_IN = 0.25;

/** The scales (view scale, not zoom) between which the finest names fade out. */
export function fineFade(f: MapFrame, fitScale: number, levels: number): { from: number; to: number } {
	const shown = fitScale * appearZoom(levels - 1, levels) * (1 + 2 * FADE_IN);
	const from = Math.max(f.nearest > 0 ? FADE_FROM / f.nearest : 0, shown);
	return { from, to: Math.max(f.nearest > 0 ? FADE_TO / f.nearest : 0, from * 1.6) };
}

/** How visible the names of a level are at a view scale, from 0 to 1. */
export function nameAlpha(level: number, levels: number, scale: number, fitScale: number, fade: { from: number; to: number }): number {
	const zoom = scale / fitScale;
	const appear = appearZoom(level, levels);
	const fadeIn = level === 0 ? 1 : Math.min(1, Math.max(0, (zoom - appear) / (appear * FADE_IN)));
	const fadeOut = levels >= 2 && level === levels - 1 ? 1 - smoothstep((scale - fade.from) / (fade.to - fade.from)) : 1;
	return fadeIn * fadeOut;
}
