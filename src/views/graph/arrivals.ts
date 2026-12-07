import type { GraphEdge, GraphNode } from '../../core/graphTypes';
import type { LayoutMessage } from '../../workers/layout';
import { AdaptiveBudget } from './budget';
import type { GraphScene } from './scene';
import { plausibleYear } from './timeAxis';

type PatchMessage = Extract<LayoutMessage, { type: 'patch' }>;
type NodeMessage = PatchMessage['add'][number];
type LinkMessage = PatchMessage['links'][number];

/** How often works waiting are handed to the layout: often enough to be seen arriving, rarely enough to cost little. */
const PATCH_MS = 250;
const PATCH_ALPHA = 0.3;
/** How often the counts are written while works arrive. */
const DESCRIBE_MS = 500;

/** What the arrivals need of the view. */
export interface ArrivalsHost {
	scene(): GraphScene;
	data(id: string): GraphNode | undefined;
	edgesOf(id: string): readonly GraphEdge[];
	send(message: PatchMessage): void;
	describe(): void;
}

const emptyPatch = (): { add: NodeMessage[]; links: LinkMessage[]; on: { index: number; x: number; y: number }[]; off: number[] } => ({ add: [], links: [], on: [], off: [] });

/**
 * Works waiting to arrive or to leave (decision 40), most relevant to arrive first, least relevant
 * to leave first: as many a frame as the window can take, and the layout told of them now and then.
 */
export class Arrivals {
	private queue: { id: string; arrive: boolean }[] = [];
	private queued = 0;
	private readonly budget = new AdaptiveBudget();
	private patch = emptyPatch();
	private lastPatch = 0;
	private lastDescribe = 0;

	constructor(private readonly host: ArrivalsHost) {}

	/** Works left to arrive or leave, for the measures. */
	get length(): number {
		return this.queue.length - this.queued;
	}

	set(queue: { id: string; arrive: boolean }[]): void {
		this.queue = queue;
		this.queued = 0;
	}

	clear(): void {
		this.queue = [];
		this.queued = 0;
		this.patch = emptyPatch();
	}

	/** Before each frame: true while works are still to come or go. */
	step(now: number): boolean {
		if (this.queued >= this.queue.length) return false;
		const started = performance.now();
		for (let n = this.budget.take(now); n > 0 && this.queued < this.queue.length; n--) {
			const item = this.queue[this.queued++];
			if (item) this.move(item.id, item.arrive);
		}
		const done = this.queued >= this.queue.length;
		if (done || now - this.lastPatch >= PATCH_MS) this.flush(now);
		this.budget.took(performance.now() - started);
		if (done) {
			this.queue = [];
			this.queued = 0;
			this.budget.rest();
			this.host.describe();
			return false;
		}
		if (now - this.lastDescribe >= DESCRIBE_MS) {
			this.lastDescribe = now;
			this.host.describe();
		}
		return true;
	}

	private move(id: string, arrive: boolean): void {
		const { patch } = this;
		const scene = this.host.scene();
		const known = scene.byId.get(id);
		if (!arrive) {
			if (!known) return;
			known.wanted = false;
			patch.off.push(known.index);
			return;
		}
		if (known) {
			scene.revive(known);
			patch.on.push({ index: known.index, x: known.x ?? 0, y: known.y ?? 0 });
			return;
		}
		const data = this.host.data(id);
		if (!data) return;
		const { node, links } = scene.addWork(data, this.host.edgesOf(id));
		patch.add.push({ x: node.x, y: node.y, depth: data.depth, radius: node.radius * scene.pointScale, year: plausibleYear(data.year) });
		for (const l of links) patch.links.push({ source: l.source.index, target: l.target.index, inVault: l.source.data.depth === 0 && l.target.data.depth === 0 });
	}

	private flush(now: number): void {
		this.lastPatch = now;
		const { add, links, on, off } = this.patch;
		if (add.length + on.length + off.length === 0) return;
		this.patch = emptyPatch();
		this.host.send({ type: 'patch', add, links, on, off, alpha: PATCH_ALPHA });
	}
}
