// Bundled citation edges by kernel density estimation (Hurter, Ersoy & Telea 2012, "Graph bundling by kernel
// density estimation"; datashader's hammer_bundle follows the same idea). Every edge is a polyline; each cycle
// splats all the points into a density grid, blurs it with a kernel that shrinks from cycle to cycle, moves each
// inner point up the density (a mean-shift step), smooths along the edge and resamples it to a fixed spacing. The
// endpoints never move. Pure: no obsidian, no pixi.js, so it runs in a worker.
import { sha256Bytes } from '../core/sha256';
import { STRINGS } from './mapStrings';

/** The square of the map that the grid covers: lower-left corner and side, in map units. */
export interface BundleBox {
	x: number;
	y: number;
	size: number;
}

/** The polylines: line k is points[2 * offsets[k]! .. 2 * offsets[k + 1]!) as x, y pairs in map units. */
export interface Bundles {
	box: BundleBox;
	offsets: Uint32Array;
	points: Float32Array;
}

export interface BundleOptions {
	/** Most edges bundled (default: the map's pool of strings). */
	cap?: number;
	/** Side of the density grid in cells (default 256). */
	grid?: number;
	/** First kernel bandwidth as a fraction of the box (hammer_bundle: 0.05). */
	bandwidth?: number;
	/** Bandwidth factor from one cycle to the next (hammer_bundle: 0.7). */
	decay?: number;
	/** Cycles of shrinking bandwidth (hammer_bundle: 4). */
	cycles?: number;
	/** Density-and-move steps per cycle, the grid being rebuilt each time. */
	advect?: number;
	/** Share of the distance to the neighbours' midpoint that smoothing moves a point by, 0 to 1. */
	smoothing?: number;
	/** Point spacing as a fraction of the box. */
	spacing?: number;
	/** Awaited every few milliseconds of work so that a worker can report progress or a page can breathe. */
	pause?: () => Promise<void> | void;
	/** Called with the share of work done, 0 to 1. */
	progress?: (share: number) => void;
}

const SLICE_MS = 20;
/** Edges shorter than this share of the box join two works of the same place: bundling them gains nothing. */
const SAME_PLACE = 0.02;
/** The box is a little larger than the points so that bent lines do not meet its border. */
const MARGIN = 1.04;

/** The box of the finite positions, made square and slightly enlarged. */
export function boxOf(positions: Float32Array): BundleBox {
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (let i = 0; i + 1 < positions.length; i += 2) {
		const x = positions[i]!;
		const y = positions[i + 1]!;
		if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
		if (x < x0) x0 = x;
		if (x > x1) x1 = x;
		if (y < y0) y0 = y;
		if (y > y1) y1 = y;
	}
	if (x0 > x1) return { x: 0, y: 0, size: 1 };
	const size = Math.max(x1 - x0, y1 - y0, 1e-9) * MARGIN;
	return { x: (x0 + x1) / 2 - size / 2, y: (y0 + y1) / 2 - size / 2, size };
}

/**
 * The edges to bundle, as pairs of distinct valid indices, each once whatever its direction. `edges` comes with the
 * most important first (`stringOrder`) and that order is kept, except that edges between distinct places (longer than
 * 2 % of the box) come before the others, which cannot be told apart from far; the cap cuts the end.
 */
export function selectEdges(positions: Float32Array, edges: Uint32Array, cap: number, box: BundleBox): Uint32Array {
	const n = Math.floor(positions.length / 2);
	const seen = new Set<number>();
	const long: number[] = [];
	const short: number[] = [];
	for (let i = 0; i + 1 < edges.length; i += 2) {
		const a = Math.min(edges[i]!, edges[i + 1]!);
		const b = Math.max(edges[i]!, edges[i + 1]!);
		if (a === b || b >= n) continue;
		const key = a * n + b;
		if (seen.has(key)) continue;
		const dx = positions[2 * a]! - positions[2 * b]!;
		const dy = positions[2 * a + 1]! - positions[2 * b + 1]!;
		const length = Math.hypot(dx, dy);
		if (!(length > 0)) continue;
		seen.add(key);
		(length < SAME_PLACE * box.size ? short : long).push(a, b);
	}
	const all = long.concat(short);
	return Uint32Array.from(all.length > 2 * cap ? all.slice(0, 2 * cap) : all);
}

/** The polyline resampled at even steps of arc length near the spacing; the first and last points are kept. */
function resample(line: Float32Array, spacing: number): Float32Array {
	const n = line.length / 2;
	const cum = new Float64Array(n);
	for (let i = 1; i < n; i++) cum[i] = cum[i - 1]! + Math.hypot(line[2 * i]! - line[2 * i - 2]!, line[2 * i + 1]! - line[2 * i - 1]!);
	const total = cum[n - 1]!;
	const count = Math.max(2, Math.round(total / spacing) + 1);
	const out = new Float32Array(count * 2);
	out[0] = line[0]!;
	out[1] = line[1]!;
	let seg = 1;
	for (let k = 1; k < count - 1; k++) {
		const at = (total * k) / (count - 1);
		while (seg < n - 1 && cum[seg]! < at) seg++;
		const span = cum[seg]! - cum[seg - 1]!;
		const t = span > 0 ? (at - cum[seg - 1]!) / span : 0;
		out[2 * k] = line[2 * seg - 2]! + t * (line[2 * seg]! - line[2 * seg - 2]!);
		out[2 * k + 1] = line[2 * seg - 1]! + t * (line[2 * seg + 1]! - line[2 * seg - 1]!);
	}
	out[2 * count - 2] = line[2 * n - 2]!;
	out[2 * count - 1] = line[2 * n - 1]!;
	return out;
}

/** Rounds of neighbour averaging: each widens the bend a corner becomes, but from three on the lines visibly leave their trunks near the hubs. */
const SMOOTH_ROUNDS = 2;

/** Turns above this are rounded into an arc, no step of which turns more than it. */
const MAX_TURN = (20 * Math.PI) / 180;

/**
 * The acute turns left by the averaging, which show as kinks when zoomed in: each such vertex is replaced by a
 * circular arc starting and ending just short of the middle of its two segments, so that no path leaves its trunk.
 */
function roundCorners(line: Float32Array): Float32Array {
	const out = [line[0]!, line[1]!];
	for (let i = 2; i + 2 < line.length; i += 2) {
		const x = line[i]!;
		const y = line[i + 1]!;
		const ux = x - line[i - 2]!;
		const uy = y - line[i - 1]!;
		const vx = line[i + 2]! - x;
		const vy = line[i + 3]! - y;
		const turn = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
		if (Math.abs(turn) <= MAX_TURN) {
			out.push(x, y);
			continue;
		}
		const into = Math.hypot(ux, uy);
		const cut = 0.49 * Math.min(into, Math.hypot(vx, vy));
		const steps = Math.ceil(Math.abs(turn) / MAX_TURN);
		const chord = (2 * cut * Math.sin(Math.abs(turn) / (2 * steps))) / Math.tan(Math.abs(turn) / 2);
		let px = x - (ux / into) * cut;
		let py = y - (uy / into) * cut;
		out.push(px, py);
		for (let s = 0; s < steps; s++) {
			const heading = Math.atan2(uy, ux) + (turn * (s + 0.5)) / steps;
			px += chord * Math.cos(heading);
			py += chord * Math.sin(heading);
			out.push(px, py);
		}
	}
	out.push(line[line.length - 2]!, line[line.length - 1]!);
	return Float32Array.from(out);
}

/** The polyline without its corners, ends kept: neighbour averaging, one Chaikin cut, even steps twice as fine, then arcs at the acute turns. */
function smoothLine(line: Float32Array): Float32Array {
	const n = line.length / 2;
	if (n < 3) return line;
	let from = new Float32Array(line);
	let to = new Float32Array(line);
	for (let round = 0; round < SMOOTH_ROUNDS; round++) {
		for (let i = 2; i < 2 * n - 2; i++) to[i] = 0.5 * from[i]! + 0.25 * (from[i - 2]! + from[i + 2]!);
		[from, to] = [to, from];
	}
	// Chaikin: two points on each segment, at a quarter and three quarters, between the two ends.
	const cut = new Float32Array(4 * n);
	cut.set(from.subarray(0, 2), 0);
	cut.set(from.subarray(2 * n - 2), 4 * n - 2);
	for (let i = 0; i < 2 * (n - 1); i++) {
		const a = from[i]!;
		const b = from[i + 2]!;
		const k = i >> 1;
		cut[4 * k + 2 + (i & 1)] = 0.75 * a + 0.25 * b;
		cut[4 * k + 4 + (i & 1)] = 0.25 * a + 0.75 * b;
	}
	let total = 0;
	for (let i = 2; i < cut.length; i += 2) total += Math.hypot(cut[i]! - cut[i - 2]!, cut[i + 1]! - cut[i - 1]!);
	return roundCorners(resample(cut, total / (2 * (n - 1)) || 1));
}

/**
 * The same paths as curves. Applied to what is drawn, not to what `cache/bundles.bin` holds: the strings of a map
 * computed before are smoothed too, without a new key (nothing but a recomputation would bring them back).
 */
export function smoothBundles(bundles: Bundles): Bundles {
	const steps = smoothing(bundles);
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
	}
}

/** The same, giving the hand back: a map's strings take more than a second on a laptop. */
export async function smoothBundlesSoftly(bundles: Bundles, pause: () => Promise<void>): Promise<Bundles> {
	const steps = smoothing(bundles);
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
		await pause();
	}
}

function* smoothing({ box, offsets, points }: Bundles): Generator<void, Bundles> {
	const lines: Float32Array[] = [];
	const ends = new Uint32Array(offsets.length);
	for (let k = 0; k + 1 < offsets.length; k++) {
		lines.push(smoothLine(points.subarray(2 * offsets[k]!, 2 * offsets[k + 1]!)));
		ends[k + 1] = ends[k]! + lines[k]!.length / 2;
		if (k % 128 === 127) yield;
	}
	const out = new Float32Array(2 * ends[lines.length]!);
	lines.forEach((l, k) => out.set(l, 2 * ends[k]!));
	return { box, offsets: ends, points: out };
}

/** The density grid: bilinear splat of every point, then a separable Gaussian blur of the given sigma in cells. */
class Density {
	readonly cells: Float32Array;
	private readonly scratch: Float32Array;
	constructor(readonly side: number) {
		this.cells = new Float32Array(side * side);
		this.scratch = new Float32Array(side * side);
	}

	clear(): void {
		this.cells.fill(0);
	}

	splat(x: number, y: number): void {
		const g = this.side;
		const ix = Math.min(g - 2, Math.max(0, Math.floor(x)));
		const iy = Math.min(g - 2, Math.max(0, Math.floor(y)));
		const fx = Math.min(1, Math.max(0, x - ix));
		const fy = Math.min(1, Math.max(0, y - iy));
		const o = iy * g + ix;
		this.cells[o] = this.cells[o]! + (1 - fx) * (1 - fy);
		this.cells[o + 1] = this.cells[o + 1]! + fx * (1 - fy);
		this.cells[o + g] = this.cells[o + g]! + (1 - fx) * fy;
		this.cells[o + g + 1] = this.cells[o + g + 1]! + fx * fy;
	}

	/** One blur pass along rows or columns, edge cells repeated. */
	private pass(from: Float32Array, to: Float32Array, kernel: Float32Array, along: 'row' | 'column'): void {
		const g = this.side;
		const r = (kernel.length - 1) / 2;
		const stride = along === 'row' ? 1 : g;
		const lineStride = along === 'row' ? g : 1;
		for (let line = 0; line < g; line++) {
			const base = line * lineStride;
			for (let i = 0; i < g; i++) {
				let sum = 0;
				for (let k = -r; k <= r; k++) sum += kernel[k + r]! * from[base + Math.min(g - 1, Math.max(0, i + k)) * stride]!;
				to[base + i * stride] = sum;
			}
		}
	}

	blur(sigma: number): void {
		const r = Math.max(1, Math.ceil(3 * sigma));
		const kernel = new Float32Array(2 * r + 1);
		let total = 0;
		for (let k = -r; k <= r; k++) {
			kernel[k + r] = Math.exp(-(k * k) / (2 * sigma * sigma));
			total += kernel[k + r]!;
		}
		for (let k = 0; k < kernel.length; k++) kernel[k] = kernel[k]! / total;
		this.pass(this.cells, this.scratch, kernel, 'row');
		this.pass(this.scratch, this.cells, kernel, 'column');
	}

	at(x: number, y: number): number {
		const g = this.side;
		const ix = Math.min(g - 2, Math.max(0, Math.floor(x)));
		const iy = Math.min(g - 2, Math.max(0, Math.floor(y)));
		const fx = Math.min(1, Math.max(0, x - ix));
		const fy = Math.min(1, Math.max(0, y - iy));
		const o = iy * g + ix;
		const c = this.cells;
		return (c[o]! * (1 - fx) + c[o + 1]! * fx) * (1 - fy) + (c[o + g]! * (1 - fx) + c[o + g + 1]! * fx) * fy;
	}
}

/**
 * Bundles the edges. `positions` is x, y pairs per work and `edges` pairs of work indices. Resolves to the
 * polylines in map units, one per kept edge, in the order of `selectEdges`.
 */
export async function bundleEdges(positions: Float32Array, edges: Uint32Array, options: BundleOptions = {}): Promise<Bundles> {
	const p = paramsOf(options);
	const { g, cycles, advect, tension, spacing } = p;
	const box = boxOf(positions);
	const chosen = selectEdges(positions, edges, options.cap ?? STRINGS.pool, box);
	const scale = (g - 1) / box.size;
	let lines: Float32Array[] = [];
	for (let e = 0; e < chosen.length; e += 2) {
		const a = chosen[e]!;
		const b = chosen[e + 1]!;
		lines.push(straight(box, scale, spacing, positions[2 * a]!, positions[2 * a + 1]!, positions[2 * b]!, positions[2 * b + 1]!));
	}

	let last = performance.now();
	const breathe = async (): Promise<void> => {
		if (!options.pause || performance.now() - last < SLICE_MS) return;
		await options.pause();
		last = performance.now();
	};
	const density = new Density(g);
	const steps = cycles * advect;
	for (let step = 0; step < steps; step++) {
		const sigma = sigmaOf(p, step);
		density.clear();
		for (let k = 0; k < lines.length; k++) {
			const l = lines[k]!;
			for (let i = 0; i < l.length; i += 2) density.splat(l[i]!, l[i + 1]!);
			if (k % 512 === 0) await breathe();
		}
		density.blur(sigma);
		await breathe();
		const reach = 0.6 * sigma;
		const next: Float32Array[] = [];
		for (let k = 0; k < lines.length; k++) {
			next.push(resample(advance(lines[k]!, density, sigma, reach, tension), spacing));
			if (k % 512 === 0) await breathe();
		}
		lines = next;
		options.progress?.((step + 1) / steps);
	}

	return pack(lines, box, scale);
}

/** The options with their defaults. */
function paramsOf(options: BundleOptions) {
	const g = options.grid ?? 256;
	return { g, bandwidth: options.bandwidth ?? 0.05, decay: options.decay ?? 0.7, cycles: options.cycles ?? 4, advect: options.advect ?? 3, tension: options.smoothing ?? 0.3, spacing: (options.spacing ?? 0.01) * (g - 1) };
}

/** The kernel's width in cells at a step: it shrinks from one cycle to the next. */
function sigmaOf(p: ReturnType<typeof paramsOf>, step: number): number {
	return Math.max(0.8, p.bandwidth * p.g * 0.5 * p.decay ** Math.floor(step / p.advect));
}

/** A straight edge between two works (map units), in grid cells, at the spacing. */
function straight(box: BundleBox, scale: number, spacing: number, ax: number, ay: number, bx: number, by: number): Float32Array {
	return resample(new Float32Array([(ax - box.x) * scale, (ay - box.y) * scale, (bx - box.x) * scale, (by - box.y) * scale]), spacing);
}

/** The lines (in grid cells) back to map units. */
function pack(lines: Float32Array[], box: BundleBox, scale: number): Bundles {
	let total = 0;
	const offsets = new Uint32Array(lines.length + 1);
	lines.forEach((l, k) => {
		total += l.length / 2;
		offsets[k + 1] = total;
	});
	const points = new Float32Array(total * 2);
	lines.forEach((l, k) => {
		for (let i = 0; i < l.length; i += 2) {
			points[2 * offsets[k]! + i] = box.x + l[i]! / scale;
			points[2 * offsets[k]! + i + 1] = box.y + l[i + 1]! / scale;
		}
	});
	return { box, offsets, points };
}

/**
 * The density the bundles made, once per cycle's bandwidth, kept: a few more edges are then drawn toward the
 * same trunks without bundling everything again (the strings of the work hovered on the Map). Drawn straight and
 * moved up each cycle's density, as `bundleEdges` does; the field itself does not change with them.
 */
export class BundleField {
	private readonly p: ReturnType<typeof paramsOf>;
	private readonly densities: Density[] = [];

	constructor(private readonly bundles: Bundles, options: BundleOptions = {}) {
		this.p = paramsOf(options);
		const { g, cycles, advect } = this.p;
		const scale = (g - 1) / bundles.box.size;
		const base = new Density(g);
		const { points } = bundles;
		for (let i = 0; i + 1 < points.length; i += 2) base.splat((points[i]! - bundles.box.x) * scale, (points[i + 1]! - bundles.box.y) * scale);
		for (let c = 0; c < cycles; c++) {
			const density = new Density(g);
			density.cells.set(base.cells);
			density.blur(sigmaOf(this.p, c * advect));
			this.densities.push(density);
		}
	}

	/** One string per edge, `ends` holding x1, y1, x2, y2 in map units for each. */
	route(ends: Float32Array): Bundles {
		const { box } = this.bundles;
		const { g, cycles, advect, tension, spacing } = this.p;
		const scale = (g - 1) / box.size;
		let lines: Float32Array[] = [];
		for (let e = 0; e + 3 < ends.length; e += 4) lines.push(straight(box, scale, spacing, ends[e]!, ends[e + 1]!, ends[e + 2]!, ends[e + 3]!));
		for (let step = 0; step < cycles * advect; step++) {
			const sigma = sigmaOf(this.p, step);
			const density = this.densities[Math.floor(step / advect)]!;
			lines = lines.map((l) => resample(advance(l, density, sigma, 0.6 * sigma, tension), spacing));
		}
		return smoothBundles(pack(lines, box, scale));
	}
}

/**
 * One mean-shift step of the inner points (shift = sigma squared times the gradient of the log density, which
 * is what a Gaussian kernel gives), then smoothing along the line. The ends stay where they are.
 */
function advance(line: Float32Array, density: Density, sigma: number, reach: number, tension: number): Float32Array {
	const n = line.length / 2;
	const moved = new Float32Array(line);
	if (n < 3) return moved;
	const floor = 1e-6;
	for (let i = 1; i < n - 1; i++) {
		const x = line[2 * i]!;
		const y = line[2 * i + 1]!;
		const here = density.at(x, y) + floor;
		let sx = ((density.at(x + 0.5, y) - density.at(x - 0.5, y)) * sigma * sigma) / here;
		let sy = ((density.at(x, y + 0.5) - density.at(x, y - 0.5)) * sigma * sigma) / here;
		const len = Math.hypot(sx, sy);
		if (len > reach) {
			sx *= reach / len;
			sy *= reach / len;
		}
		moved[2 * i] = x + sx;
		moved[2 * i + 1] = y + sy;
	}
	const out = new Float32Array(moved);
	for (let i = 1; i < n - 1; i++) {
		out[2 * i] = out[2 * i]! + tension * ((moved[2 * i - 2]! + moved[2 * i + 2]!) / 2 - moved[2 * i]!);
		out[2 * i + 1] = out[2 * i + 1]! + tension * ((moved[2 * i - 1]! + moved[2 * i + 3]!) / 2 - moved[2 * i + 1]!);
	}
	return out;
}

/** 16 hexadecimal digits of the SHA-256 of the positions' bytes: the key a cached file is valid for. */
export function positionsKey(positions: Float32Array): string {
	const bytes = sha256Bytes(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength));
	let hex = '';
	for (let i = 0; i < 8; i++) hex += bytes[i]!.toString(16).padStart(2, '0');
	return hex;
}

/** 2: the lines are in their order of priority; a file of the version before is made again. */
const MAGIC = 'SGB2';
const HEADER = 4 + 16 + 12 + 8;
const QUANT = 65535;

/**
 * The file of `cache/bundles.bin`: `SGB2`, the 16-digit key, the box (x, y, size as float32), the line and point
 * counts (uint32), one uint16 point count per line, then the points as uint16 pairs over the box (error under
 * size / 131,070). A line is cut to 65,535 points, which a map-sized edge never reaches.
 */
export function encodeBundles(bundles: Bundles, key: string): Uint8Array {
	const lines = bundles.offsets.length - 1;
	const total = bundles.offsets[lines]!;
	const out = new Uint8Array(HEADER + 2 * lines + 4 * total);
	const view = new DataView(out.buffer);
	for (let i = 0; i < 4; i++) out[i] = MAGIC.charCodeAt(i);
	for (let i = 0; i < 16; i++) out[4 + i] = key.charCodeAt(i) || 48;
	view.setFloat32(20, bundles.box.x, true);
	view.setFloat32(24, bundles.box.y, true);
	view.setFloat32(28, bundles.box.size, true);
	view.setUint32(32, lines, true);
	view.setUint32(36, total, true);
	let at = HEADER;
	for (let k = 0; k < lines; k++, at += 2) view.setUint16(at, Math.min(65535, bundles.offsets[k + 1]! - bundles.offsets[k]!), true);
	const q = (v: number, origin: number): number => Math.min(QUANT, Math.max(0, Math.round(((v - origin) / bundles.box.size) * QUANT)));
	for (let i = 0; i < total; i++, at += 4) {
		view.setUint16(at, q(bundles.points[2 * i]!, bundles.box.x), true);
		view.setUint16(at + 2, q(bundles.points[2 * i + 1]!, bundles.box.y), true);
	}
	return out;
}

/** The polylines of a file, or null when it is damaged (magic, sizes) or was made for other positions. */
export function decodeBundles(bytes: Uint8Array, key: string): Bundles | null {
	if (bytes.length < HEADER) return null;
	for (let i = 0; i < 4; i++) if (bytes[i]! !== MAGIC.charCodeAt(i)) return null;
	for (let i = 0; i < 16; i++) if (bytes[4 + i]! !== (key.charCodeAt(i) || 48)) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const box = { x: view.getFloat32(20, true), y: view.getFloat32(24, true), size: view.getFloat32(28, true) };
	const lines = view.getUint32(32, true);
	const total = view.getUint32(36, true);
	if (!(box.size > 0) || !Number.isFinite(box.x + box.y + box.size)) return null;
	if (lines > bytes.length || total > bytes.length || bytes.length !== HEADER + 2 * lines + 4 * total) return null;
	const offsets = new Uint32Array(lines + 1);
	let at = HEADER;
	for (let k = 0; k < lines; k++, at += 2) offsets[k + 1] = offsets[k]! + view.getUint16(at, true);
	if (offsets[lines]! !== total) return null;
	const points = new Float32Array(total * 2);
	for (let i = 0; i < total; i++, at += 4) {
		points[2 * i] = box.x + (view.getUint16(at, true) / QUANT) * box.size;
		points[2 * i + 1] = box.y + (view.getUint16(at + 2, true) / QUANT) * box.size;
	}
	return { box, offsets, points };
}
