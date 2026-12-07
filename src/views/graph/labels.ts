/**
 * Which labels of the graph to show. A label appears when its point is big enough on screen,
 * so big points are named from far and small ones up close; when labels would cover one
 * another, the one of the biggest point stays, up to a number of labels at once.
 */

/** A label's box on screen, in pixels, and how much it matters (higher first). */
export interface LabelBox {
	x: number;
	y: number;
	width: number;
	height: number;
	priority: number;
}

/** Size of the grid cells used to find neighboring labels, in pixels. */
const CELL = 64;
/** Labels may touch by this much (pixels) before one is hidden. */
const TOLERANCE = 2;

/** The most labels shown at once: more could not be read, and each one costs a texture. */
export const MAX_SHOWN_LABELS = 200;

/** The radius on screen, in pixels, from which a label appears: the "Labels" slider, from 0 (only the largest) to 100 (every work). */
const LARGEST_THRESHOLD = 40;
export function labelThreshold(slider: number): number {
	return LARGEST_THRESHOLD ** ((100 - Math.min(100, Math.max(0, slider))) / 100);
}

/** The default position of the slider: a point of about 6 pixels of radius has its name. */
export const DEFAULT_LABEL_SLIDER = 50;

/** A label comes in over this ratio of the threshold, rather than at once. */
const FADE_WIDTH = 1.4;

/** How visible a label is, from 0 to 1, from the radius of its point on screen. */
export function labelOpacity(screenRadius: number, threshold: number): number {
	if (screenRadius < threshold) return 0;
	return Math.min(1, (screenRadius - threshold) / (threshold * (FADE_WIDTH - 1)));
}

/**
 * Places the labels from the most to the least important, skipping each one
 * that would cover a label already placed, until `max` are placed. Returns,
 * for each label (in the given order), whether it is shown.
 */
export function placeLabels(boxes: readonly LabelBox[], max = Infinity): boolean[] {
	const shown = boxes.map(() => false);
	const order = boxes.map((_, i) => i).sort((a, b) => (boxes[b]?.priority ?? 0) - (boxes[a]?.priority ?? 0));
	const grid = new Map<string, LabelBox[]>();
	const cells = (b: LabelBox, visit: (key: string) => boolean | void): boolean => {
		const x0 = Math.floor(b.x / CELL);
		const x1 = Math.floor((b.x + b.width) / CELL);
		const y0 = Math.floor(b.y / CELL);
		const y1 = Math.floor((b.y + b.height) / CELL);
		for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) if (visit(`${cx},${cy}`)) return true;
		return false;
	};
	const overlaps = (a: LabelBox, b: LabelBox) =>
		a.x + TOLERANCE < b.x + b.width &&
		b.x + TOLERANCE < a.x + a.width &&
		a.y + TOLERANCE < b.y + b.height &&
		b.y + TOLERANCE < a.y + a.height;
	let placed = 0;
	for (const i of order) {
		if (placed >= max) break;
		const box = boxes[i];
		if (!box) continue;
		const blocked = cells(box, (key) => (grid.get(key) ?? []).some((other) => overlaps(box, other)));
		if (blocked) continue;
		shown[i] = true;
		placed++;
		cells(box, (key) => {
			const list = grid.get(key);
			if (list) list.push(box);
			else grid.set(key, [box]);
		});
	}
	return shown;
}
