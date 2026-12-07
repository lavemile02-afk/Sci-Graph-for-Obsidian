/**
 * The geometry and timing of the idle pulses: short flashes of colour running along strings, as action potentials do
 * along axons. Lines are flat lists x, y. No Obsidian or Pixi here.
 */

export interface Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** A pulse's tail, in pixels on screen at most, and as a share of its way at most. */
const TAIL_PX = 90;
const TAIL_SHARE = 0.4;
/** Pixels on screen a pulse runs in a millisecond, and the shortest and longest time it takes. */
const SPEED = 0.7;
const SHORTEST_MS = 350;
const LONGEST_MS = 1100;

/**
 * The longest stretch of a line inside a rectangle. Its segments are first cut into steps of `step` at most, so that a
 * straight link crossing the view has points in it.
 */
export function visibleRun(line: readonly number[], rect: Rect, step: number): number[] {
	let best: number[] = [];
	let run: number[] = [];
	const add = (x: number, y: number): void => {
		if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
			run.push(x, y);
			if (run.length > best.length) best = run;
		} else run = [];
	};
	for (let i = 0; i + 1 < line.length; i += 2) {
		const x = line[i] as number;
		const y = line[i + 1] as number;
		if (i > 0) {
			const px = line[i - 2] as number;
			const py = line[i - 1] as number;
			const parts = Math.ceil(Math.hypot(x - px, y - py) / step);
			for (let k = 1; k < parts; k++) add(px + ((x - px) * k) / parts, py + ((y - py) * k) / parts);
		}
		add(x, y);
	}
	return best;
}

export function lineLength(line: readonly number[]): number {
	let total = 0;
	for (let i = 2; i + 1 < line.length; i += 2) total += Math.hypot((line[i] as number) - (line[i - 2] as number), (line[i + 1] as number) - (line[i - 1] as number));
	return total;
}

/** The part of a line between two distances along it; empty when they hold nothing of it. */
export function slice(line: readonly number[], from: number, to: number): number[] {
	const part: number[] = [];
	let start = 0;
	for (let i = 2; i + 1 < line.length && start < to; i += 2) {
		const [ax, ay, bx, by] = [line[i - 2] as number, line[i - 1] as number, line[i] as number, line[i + 1] as number];
		const length = Math.hypot(bx - ax, by - ay);
		const end = start + length;
		if (length > 0 && end > from) {
			const a = Math.max(0, (from - start) / length);
			const b = Math.min(1, (to - start) / length);
			if (part.length === 0) part.push(ax + (bx - ax) * a, ay + (by - ay) * a);
			part.push(ax + (bx - ax) * b, ay + (by - ay) * b);
		}
		start = end;
	}
	return part;
}

export interface Pulse {
	line: number[];
	length: number;
	/** In the line's units. */
	tail: number;
	color: number;
	startsAt: number;
	duration: number;
}

/** A pulse along a line, at a zoom of `scale` pixels a unit. */
export function pulseAlong(line: number[], scale: number, color: number, startsAt: number): Pulse {
	const length = lineLength(line);
	const duration = Math.min(LONGEST_MS, Math.max(SHORTEST_MS, (length * scale) / SPEED));
	return { line, length, tail: Math.min(length * TAIL_SHARE, TAIL_PX / scale), color, startsAt, duration };
}

/** Where a pulse's tail and head are now, along its line; null before it starts and once its tail has left. */
export function reach(pulse: Pulse, now: number): { from: number; to: number } | null {
	const t = (now - pulse.startsAt) / pulse.duration;
	if (t < 0 || t >= 1) return null;
	const head = t * (pulse.length + pulse.tail);
	return { from: Math.max(0, head - pulse.tail), to: Math.min(pulse.length, head) };
}

/** Milliseconds from one volley of pulses to the next: 1 to 4 s. */
export const nextWait = (random: number): number => 1000 + random * 3000;

/** Pulses in a volley: 1 to 3. */
export const volley = (random: number): number => 1 + Math.floor(random * 3);
