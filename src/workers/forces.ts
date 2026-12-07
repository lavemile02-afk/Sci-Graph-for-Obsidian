// The forces every style of the layout shares: repulsion and collision by a work's size.
// Apart from layout.ts and shapes.ts so that neither imports the other's values. No Obsidian or PixiJS here.
import { forceCollide } from 'd3-force';
import type { Forces, LayoutNode } from './layout';

/** Radius of a small work (outside the vault, rarely cited): the unit of the spacing. */
const REFERENCE_RADIUS = 4;

/**
 * Repulsion in proportion to a work's radius, so the space between works
 * grows with their size: doubling the points doubles the room around them
 * (a request of the user), and larger (more cited) works get more room.
 */
export const repelFor = (forces: Forces, share = 1) => (n: LayoutNode) =>
	-forces.repel * share * Math.min(12, 1.36 * (n.radius / REFERENCE_RADIUS));

/** Works never overlap: a gap in proportion to their size. */
export const collideRadius = (n: LayoutNode) => n.radius * 1.25 + 1;

/** Two numbers in [0, 1) that are always the same for the same index: a start, or a size, without randomness. */
function hashes(i: number): [number, number] {
	let h = Math.imul(i + 1, 2654435761) >>> 0;
	h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
	const g = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
	return [h / 4294967296, ((g ^ (g >>> 16)) >>> 0) / 4294967296];
}

/**
 * How much a work's collision radius differs from the next one's, about its own (half of it each way). Discs of one
 * size pressed together settle on a regular lattice that shows; discs of sizes this varied do not.
 */
const COLLIDE_VARIATION = 0.8;

/**
 * The collision of every style: each work's radius a little larger or smaller, by its index, the same at every start,
 * but never below its drawn radius (`drawn`) and a pixel: a smaller one lets two drawn points overlap.
 */
export const collide = (radius: (n: LayoutNode) => number = collideRadius, drawn: (n: LayoutNode) => number = (n) => n.radius) =>
	forceCollide<LayoutNode>((n, i) => Math.max(drawn(n) + 1, radius(n) * (1 + COLLIDE_VARIATION * (hashes(i)[0] - 0.5))));
