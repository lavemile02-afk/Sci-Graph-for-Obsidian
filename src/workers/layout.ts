/**
 * The layout of the work graph: a d3-force simulation, run step by step
 * by a `LayoutLoop`. The loop runs in a web worker (see `layoutWorker.ts`), so
 * that the layout of thousands of works does not slow down Obsidian; when a
 * worker cannot be started, the same loop runs in Obsidian itself.
 *
 * Nothing here knows about Obsidian or PixiJS: the view sends messages and
 * receives the positions of the nodes, in the order it gave them.
 */
import type { Simulation, SimulationLinkDatum, SimulationNodeDatum } from 'd3-force';
import { createChronologicalSimulation } from './shapes';
import { TimelineMotion, TimelineShape } from './timeline';

export interface LayoutNode extends SimulationNodeDatum {
	depth: number;
	radius: number;
	/** Number of links of the node (set by `createChronologicalSimulation`). */
	degree?: number;
	/** Year of publication, if known (the chronological layout). */
	year?: number | null;
	/** Out of the layout for now: it keeps its place in the list and takes no part in the forces. */
	off?: boolean;
	/** Where it leans inside its column, as shares of the width and of the height (the chronological layout). */
	homeU?: number;
	homeV?: number;
	/** On its way to that place, from outside the column: the steps left to get there. */
	entering?: number;
}

export interface LayoutLink extends SimulationLinkDatum<LayoutNode> {
	/** Whether both works are notes of the vault (such links hold tighter). */
	inVault: boolean;
}

/** The forces the user can change in the view. */
export interface Forces {
	repel: number;
	linkDistance: number;
}

/**
 * Styles of layout: "map" (the works at their places on the map that "Recompute the map" wrote: no forces, and
 * this loop never runs for it, PROTOCOL 4) and the shape of `shapes.ts`: "chronological".
 */
export type LayoutStyle = 'map' | 'chronological';
/** Each style's name, in the order of the style menu: the Map first. */
export const LAYOUT_STYLES: Record<LayoutStyle, string> = {
	map: 'Map',
	chronological: 'Chronological',
};

export function isLayoutStyle(value: unknown): value is LayoutStyle {
	return typeof value === 'string' && value in LAYOUT_STYLES;
}

export type NodeMessage = { x?: number; y?: number; vx?: number; vy?: number; depth: number; radius: number; year?: number | null; off?: boolean };
export type LinkMessage = { source: number; target: number; inVault: boolean };

/** Messages from the view to the layout. */
export type LayoutMessage =
	| {
			type: 'start';
			/** Number of this graph, sent back with its positions. */
			graph: number;
			nodes: NodeMessage[];
			/** Indices into `nodes`. */
			links: LinkMessage[];
			forces: Forces;
			alpha: number;
			/** The style the works are laid out in. */
			style: LayoutStyle;
	  }
	/**
	 * Works arrive or leave while the layout goes on: everything moves on from where it is. New
	 * works take the next places of the list, so that the indices already known stay valid.
	 */
	| { type: 'patch'; add: NodeMessage[]; links: LinkMessage[]; on: { index: number; x: number; y: number }[]; off: number[]; alpha: number }
	| { type: 'forces'; forces: Forces }
	| { type: 'reheat'; alpha: number }
	| { type: 'drag'; index: number; x: number; y: number }
	| { type: 'release'; index: number }
	| { type: 'stop' };

/** Positions sent back to the view after each step. */
export interface LayoutUpdate {
	/** The `graph` of the `start` message these positions belong to. */
	graph: number;
	/** x and y of each node, in the order of the `start` message. */
	positions: Float32Array;
	/** Whether the layout keeps moving (more updates will come). */
	moving: boolean;
	/** The columns of the chronological layout, when they moved since the last update. */
	timeline?: TimelineShape;
}

/** How far a work may go in one step just after the layout starts again, in graph units: it grows, step by step. */
const FIRST_STEP_REACH = 4;
const REACH_GROWTH = 1.08;
/** After this many steps the works move freely. */
export const SPEED_CAP_STEPS = 60;
/** How a step keeps a work's speed in d3-force: its position moves by the speed times this. */
const SPEED_KEPT = 0.6;

/** The farthest a work may go in the `step`-th step of a layout started again: no jump when forces meet new works. */
export const speedCap = (step: number): number => (step >= SPEED_CAP_STEPS ? Infinity : FIRST_STEP_REACH * REACH_GROWTH ** step);

/** To be the last of the forces, or just before a force that only keeps works in place: it only slows them. */
function speedLimit(cap: () => number): { (): void; initialize(nodes: LayoutNode[]): void } {
	let nodes: LayoutNode[] = [];
	const force = () => {
		const reach = cap();
		if (!Number.isFinite(reach)) return;
		const most = reach / SPEED_KEPT;
		for (const n of nodes) {
			const speed = Math.hypot(n.vx ?? 0, n.vy ?? 0);
			if (speed <= most) continue;
			const kept = most / speed;
			n.vx = (n.vx ?? 0) * kept;
			n.vy = (n.vy ?? 0) * kept;
		}
	};
	force.initialize = (list: LayoutNode[]) => {
		nodes = list;
	};
	return force;
}

/** Steps are at least this far apart (ms), so the layout moves at the pace of the screen. */
const STEP_INTERVAL = 16;
/** Alpha kept while a node is dragged, so the others follow it. */
const DRAG_ALPHA_TARGET = 0.3;
/**
 * The layout is frozen once no work has moved more than `FREEZE_SHARE` of
 * the graph's width (and at least `FREEZE_MOVE`, in graph units; a work's
 * radius is 4 or more) for `FREEZE_STEPS` steps in a row: a tenth of a pixel
 * or less when the whole graph is in view. What is left of its cooling would
 * not show, and would only keep the processor busy (measured on 9,700 works:
 * still after 7 s, cooled after 19 s). Dragging a work or changing a force
 * starts it again.
 */
const FREEZE_MOVE = 0.05;
const FREEZE_SHARE = 1e-4;
const FREEZE_STEPS = 20;

/** Timer functions, from the worker or from Obsidian's window. */
export interface Timers {
	setTimeout(fn: () => void, ms: number): number;
	clearTimeout(id: number): void;
	now(): number;
}

/**
 * Runs the simulation: one step at most every `STEP_INTERVAL` ms while it
 * moves, sending the positions after each step, then stops until a message
 * sets it moving again.
 */
export class LayoutLoop {
	private sim: Simulation<LayoutNode, LayoutLink> | null = null;
	private style: LayoutStyle = 'chronological';
	private nodes: LayoutNode[] = [];
	/** The links of the graph, between the objects of `nodes`, to build its simulation again. */
	private links: LayoutLink[] = [];
	private forces: Forces = { repel: 0, linkDistance: 0 };
	private graph = 0;
	private timer: number | null = null;
	private readonly dragged = new Set<number>();
	/** Positions sent last, and how many steps in a row nothing moved visibly (see `FREEZE_MOVE`). */
	private last: Float32Array | null = null;
	private stillSteps = 0;
	private timeline = new TimelineMotion();
	/** Steps since the layout was last started again, for the cap on the first steps' speed. */
	private stepsSinceStart = 0;

	constructor(
		private readonly post: (update: LayoutUpdate) => void,
		private readonly timers: Timers,
	) {}

	handle(message: LayoutMessage): void {
		// Any message may set the works moving: count the still steps again.
		this.stillSteps = 0;
		switch (message.type) {
			case 'start': {
				this.graph = message.graph;
				this.nodes = message.nodes.map((n) => ({ ...n }));
				this.links = [];
				this.addLinks(message.links);
				this.dragged.clear();
				this.last = null;
				this.style = message.style;
				this.forces = message.forces;
				this.timeline = new TimelineMotion();
				this.stepsSinceStart = 0;
				this.rebuild(message.alpha);
				break;
			}
			case 'patch': {
				if (!this.sim) return;
				// Waking a graph at rest; a patch on a layout still moving goes on at its speed.
				if (!this.moving) this.stepsSinceStart = 0;
				for (const node of message.add) this.nodes.push({ ...node });
				this.addLinks(message.links);
				for (const index of message.off) {
					const node = this.nodes[index];
					if (node) node.off = true;
				}
				for (const { index, x, y } of message.on) {
					const node = this.nodes[index];
					if (node) Object.assign(node, { off: false, x, y, vx: 0, vy: 0 });
				}
				this.rebuild(Math.max(this.sim.alpha(), message.alpha));
				break;
			}
			case 'forces':
				this.forces = message.forces;
				if (this.sim) {
					this.stepsSinceStart = 0;
					this.rebuild(Math.max(this.sim.alpha(), 0.5));
				}
				break;
			case 'reheat':
				this.stepsSinceStart = 0;
				this.sim?.alpha(message.alpha);
				break;
			case 'drag': {
				const node = this.nodes[message.index];
				if (!node || !this.sim) return;
				node.fx = node.x = message.x;
				node.fy = node.y = message.y;
				this.dragged.add(message.index);
				this.sim.alphaTarget(DRAG_ALPHA_TARGET);
				break;
			}
			case 'release': {
				const node = this.nodes[message.index];
				if (node) node.fx = node.fy = null;
				this.dragged.delete(message.index);
				if (this.dragged.size === 0) this.sim?.alphaTarget(0);
				break;
			}
			case 'stop':
				if (this.timer !== null) this.timers.clearTimeout(this.timer);
				this.timer = null;
				this.sim = null;
				this.nodes = [];
				this.last = null;
				return;
		}
		this.schedule(0);
	}

	private addLinks(links: LinkMessage[]): void {
		for (const l of links) {
			const source = this.nodes[l.source];
			const target = this.nodes[l.target];
			if (source && target) this.links.push({ source, target, inVault: l.inVault });
		}
	}

	/** A simulation of the works in the layout now, from where they are and with the speed they have. */
	private rebuild(alpha: number): void {
		const inLayout = this.links.filter((l) => !(l.source as LayoutNode).off && !(l.target as LayoutNode).off);
		const sim = createChronologicalSimulation(this.nodes.filter((n) => !n.off), inLayout, this.forces, this.timeline).alpha(alpha);
		// The timeline's force holds the works inside their columns: it comes after the cap, which would let them out.
		const timeline = sim.force('timeline');
		if (timeline) sim.force('timeline', null);
		sim.force('speed', speedLimit(() => speedCap(this.stepsSinceStart)));
		if (timeline) sim.force('timeline', timeline);
		this.sim = sim;
		if (this.dragged.size > 0) this.sim.alphaTarget(DRAG_ALPHA_TARGET);
	}

	private get moving(): boolean {
		const sim = this.sim;
		return sim !== null && (sim.alpha() >= sim.alphaMin() || this.dragged.size > 0);
	}

	private schedule(delay: number): void {
		if (this.timer !== null) return;
		this.timer = this.timers.setTimeout(() => {
			this.timer = null;
			this.step();
		}, delay);
	}

	private step(): void {
		const sim = this.sim;
		if (!sim) return;
		const started = this.timers.now();
		if (this.moving) {
			sim.tick();
			this.stepsSinceStart++;
		}
		const positions = new Float32Array(this.nodes.length * 2);
		this.nodes.forEach((n, i) => {
			positions[i * 2] = n.x ?? 0;
			positions[i * 2 + 1] = n.y ?? 0;
		});
		// Frozen once nothing moves visibly any more (never while a work is dragged).
		const last = this.last;
		if (last && last.length === positions.length && this.dragged.size === 0) {
			let most = 0;
			let min = Infinity;
			let max = -Infinity;
			for (let i = 0; i < positions.length; i++) {
				const p = positions[i] ?? 0;
				most = Math.max(most, Math.abs(p - (last[i] ?? 0)));
				min = Math.min(min, p);
				max = Math.max(max, p);
			}
			const still = Math.max(FREEZE_MOVE, (max - min) * FREEZE_SHARE);
			this.stillSteps = most < still ? this.stillSteps + 1 : 0;
			if (this.stillSteps >= FREEZE_STEPS) sim.alpha(0);
		}
		// (The array sent is handed over to the other side: keep a copy.)
		this.last = positions.slice();
		const moving = this.moving;
		let timeline: TimelineShape | undefined;
		if (this.style === 'chronological' && this.timeline.changed) {
			this.timeline.changed = false;
			timeline = this.timeline.shape();
		}
		this.post({ graph: this.graph, positions, moving, ...(timeline ? { timeline } : {}) });
		if (moving) this.schedule(Math.max(0, STEP_INTERVAL - (this.timers.now() - started)));
	}
}
