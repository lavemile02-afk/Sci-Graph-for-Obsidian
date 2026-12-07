/** Where a work starts: from the places kept, or near a work it is linked to. No Obsidian and no Pixi here. */

export interface Placeable {
	data: { id: string };
	x?: number;
	y?: number;
	radius: number;
	wanted: boolean;
	neighbors: Set<Placeable>;
}

const GOLDEN_ANGLE = 2.399963;
/** The opening from saved positions: a little closer to the middle and shaken, then the layout brings them back. */
const OPENING_SHRINK = 0.9;
const OPENING_SHAKE = 40;

/**
 * The layout's start back in a style whose every place was kept at rest: none. A layout rests once nothing moves
 * visibly, not at a balance of its forces, so even a nudge of 0.02 sent the loosely held works (the edge, the works of
 * one link, held back by the weak pull to the middle) drifting on: up to 3.1 % of the graph's size (2026-11-13).
 */
export const RETURN_ALPHA = 0;

/** The return to the chronological style when places kept do not fit its columns: about 45 steps, three times the steps the misplaced works take to enter theirs. */
export const SETTLE_ALPHA = 0.01;

/**
 * A change of style: every work leaves the places of the former style (a style never starts from another's shapes),
 * and takes, exactly, those this style kept at rest; the others start afresh, as at a first opening. Returns how many
 * had a place.
 */
export function placeForStyle(nodes: readonly Placeable[], saved: Record<string, [number, number]>): number {
	for (const node of nodes) {
		node.x = undefined;
		node.y = undefined;
	}
	return placeNewWorks(nodes, saved, true);
}

/** Puts works at their saved places, and a new one next to one it is linked to. Returns how many had a place. */
export function placeNewWorks(nodes: readonly Placeable[], saved: Record<string, [number, number]>, still: boolean): number {
	const shrink = still ? 1 : OPENING_SHRINK;
	const shake = still ? 0 : OPENING_SHAKE;
	let fromSaved = 0;
	for (const node of nodes) {
		const at = node.x === undefined ? saved[node.data.id] : undefined;
		if (!at) continue;
		node.x = at[0] * shrink + (Math.random() - 0.5) * shake;
		node.y = at[1] * shrink + (Math.random() - 0.5) * shake;
		fromSaved++;
	}
	for (const node of nodes) {
		if (node.x !== undefined) continue;
		const anchor = [...node.neighbors].find((n) => n.x !== undefined);
		if (!anchor) continue;
		node.x = (anchor.x ?? 0) + (Math.random() - 0.5) * 60;
		node.y = (anchor.y ?? 0) + (Math.random() - 0.5) * 60;
	}
	return fromSaved;
}

/** Near a linked work on screen; failing that, on the edge of the graph. `edge` is asked only if it is needed. */
export function placeNear(node: Placeable, turn: number, edge: () => number): void {
	const angle = turn * GOLDEN_ANGLE;
	const near = [...node.neighbors].find((n) => n.wanted && n !== node && n.x !== undefined);
	if (near) {
		const distance = near.radius + node.radius + 20;
		node.x = (near.x ?? 0) + Math.cos(angle) * distance;
		node.y = (near.y ?? 0) + Math.sin(angle) * distance;
		return;
	}
	const reach = edge() + 60;
	node.x = Math.cos(angle) * reach;
	node.y = Math.sin(angle) * reach;
}
