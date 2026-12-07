/**
 * The works gliding from their places on one map to their places on the next (a recomputation, an update, an undo),
 * so that the eye follows them: new works fade in where they are, works gone from the map fade out where they were,
 * and what is drawn from the places (strings, names, clouds, rings) comes back once all have arrived. Map to Atlas
 * will be the same move. No Pixi: the scene calls it at each frame.
 */
import { MapFrame, worldX, worldY } from './mapPlace';
import type { SceneNode } from './sceneNode';

export const MOVE_MS = 800;
const SETTLE_MS = 300;
/** In map units: places are written with four decimals. */
const SAME = 1e-3;

type Point = [number, number];

/** Where the works were, in map units, which two maps share (the new one is turned onto the old), and the old frame. */
export interface Places {
	frame: MapFrame;
	at: Map<string, Point>;
}

const mapX = (f: MapFrame, x: number): number => x / f.unit + f.cx;
const mapY = (f: MapFrame, y: number): number => -y / f.unit + f.cy;

export function placesOf(frame: MapFrame, nodes: readonly SceneNode[]): Places {
	const at = new Map<string, Point>();
	for (const n of nodes) if (n.x !== undefined && n.y !== undefined) at.set(n.data.id, [mapX(frame, n.x), mapY(frame, n.y)]);
	return { frame, at };
}

/** A view of the old frame, moved so that it shows the same part of the map in the new one. */
export function reframe(camera: { x: number; y: number; scale: number }, from: MapFrame, to: MapFrame): { x: number; y: number; scale: number } {
	return { x: worldX(to, mapX(from, camera.x)), y: worldY(to, mapY(from, camera.y)), scale: (camera.scale * from.unit) / to.unit };
}

const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

interface Move {
	node: SceneNode;
	from: Point;
	to: Point;
	/** No longer on the map: it keeps its old place while it fades, then has none. */
	gone: boolean;
}

export class MapTween {
	private moves: Move[] = [];
	/** The time of the first frame: a view not shown yet plays the move when it is. */
	private start: number | null = null;
	running = false;
	private held: Places | null = null;

	/** Another map is about to be laid: keeps where the works are now, in `frame`. */
	hold(frame: MapFrame, nodes: readonly SceneNode[]): void {
		this.held = placesOf(frame, nodes);
	}

	/** The places held, once. */
	take(): Places | null {
		const { held } = this;
		this.held = null;
		return held;
	}

	/** The works are at their places on the new map (`frame`): sends them back to where they were. False if none moved. */
	begin(before: Places, frame: MapFrame, nodes: readonly SceneNode[]): boolean {
		this.cancel();
		let changed = false;
		for (const node of nodes) {
			const was = before.at.get(node.data.id);
			const is: Point | null = node.x === undefined || node.y === undefined ? null : [node.x, node.y];
			if (!was) {
				if (!is) continue;
				node.level = 0;
				changed = true;
				continue;
			}
			const from: Point = [worldX(frame, was[0]), worldY(frame, was[1])];
			if (!is || Math.abs(is[0] - from[0]) > SAME * frame.unit || Math.abs(is[1] - from[1]) > SAME * frame.unit) changed = true;
			this.moves.push({ node, from, to: is ?? from, gone: !is });
			[node.x, node.y] = from;
		}
		this.running = changed;
		// Nothing moved: every work goes back to its exact place.
		if (!changed) this.arrive();
		return changed;
	}

	/** One frame: the works on their way. Returns how far what is drawn from the places has come back, from 0 to 1. */
	step(now: number): number {
		if (!this.running) return 1;
		this.start ??= now;
		const t = (now - this.start) / MOVE_MS;
		if (t < 1) {
			const k = ease(t);
			for (const { node, from, to } of this.moves) {
				node.x = from[0] + (to[0] - from[0]) * k;
				node.y = from[1] + (to[1] - from[1]) * k;
			}
			return 0;
		}
		const settled = Math.min(1, (now - this.start - MOVE_MS) / SETTLE_MS);
		if (settled >= 1) {
			this.arrive();
			this.cancel();
		} else for (const { node, to } of this.moves) [node.x, node.y] = to;
		return settled;
	}

	private arrive(): void {
		for (const { node, to, gone } of this.moves) {
			if (gone) node.x = node.y = undefined;
			else [node.x, node.y] = to;
		}
		this.moves = [];
	}

	/** The places are no longer the Map's (another style): nothing more is moved. */
	cancel(): void {
		this.moves = [];
		this.start = null;
		this.running = false;
		this.held = null;
	}
}
