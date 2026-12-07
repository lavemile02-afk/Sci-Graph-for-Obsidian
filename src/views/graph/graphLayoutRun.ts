import { LayoutRunner } from '../../workers/layoutRunner';
import type { Forces, LayoutUpdate } from '../../workers/layout';
import type { GraphScene } from './scene';
import { fitsTimeline } from '../../workers/timeline';
import { RETURN_ALPHA, SETTLE_ALPHA } from './placement';
import { plausibleYear } from './timeAxis';

export type Positions = Record<string, Record<string, [number, number]>>;

/** What the layout's control asks of the view that owns it. */
interface LayoutHost {
	scene(): GraphScene;
	/** The forces the user set in the panel. */
	forces(): Forces;
	writePositions(positions: Positions): void;
	/** The layout is running (or has settled): the view shows a spinner if it lasts. */
	busy(on: boolean): void;
}

/**
 * The layout of the graph as the view runs it: the worker that computes the places, the graph it is
 * computing for (an answer about another graph is dropped), and the places kept from one session to
 * the next, by style.
 */
export class LayoutControl {
	runner: LayoutRunner | null = null;
	positions: Positions = {};
	private graph = 0;

	constructor(private readonly host: LayoutHost) {}

	open(win: Window, onUpdate: (update: LayoutUpdate) => void): void {
		this.runner = new LayoutRunner(win, onUpdate);
	}

	close(): void {
		this.runner?.destroy();
		this.runner = null;
		this.host.busy(false);
	}

	start(alpha: number): void {
		const scene = this.host.scene();
		this.host.busy(true);
		this.runner?.send({
			type: 'start',
			graph: ++this.graph,
			nodes: scene.nodes.map((n) => ({ x: n.x, y: n.y, depth: n.data.depth, radius: n.radius * scene.pointScale, year: plausibleYear(n.data.year), off: !n.wanted })),
			links: scene.links.map((l) => ({ source: l.source.index, target: l.target.index, inVault: l.source.data.depth === 0 && l.target.data.depth === 0 })),
			forces: { ...this.host.forces() },
			alpha,
			style: scene.style,
		});
	}

	/** Whether every work shown has a place (those the Visible works slider hides are out of the layout and have none). */
	keptAll(): boolean {
		return this.host.scene().nodes.every((n) => !n.wanted || n.x !== undefined);
	}

	/**
	 * Back to a style whose places were all kept at rest: the answers of the layout still running are dropped, then the
	 * layout starts with them and moves nothing (RETURN_ALPHA).
	 */
	resume(): void {
		this.graph++;
		// The timeline's columns follow the works shown: places kept from other works may lie outside them, and only a
		// layout that runs a few steps brings those works in (`timelineForce`).
		const scene = this.host.scene();
		const shown = scene.nodes.filter((n) => n.wanted).map((n) => ({ x: n.x, y: n.y, year: plausibleYear(n.data.year) }));
		this.start(scene.style === 'chronological' && !fitsTimeline(shown) ? SETTLE_ALPHA : RETURN_ALPHA);
	}

	/** A style without a layout (the Map): the layout running stops, and what it still sends is dropped. */
	halt(): void {
		this.graph++;
		this.runner?.send({ type: 'stop' });
		this.host.busy(false);
	}

	sendForces(): void {
		this.runner?.send({ type: 'forces', forces: { ...this.host.forces() } });
	}

	onUpdate(update: LayoutUpdate): void {
		if (update.graph !== this.graph) return;
		const scene = this.host.scene();
		this.host.busy(update.moving);
		scene.applyLayout(update);
		if (!update.moving) this.save();
	}

	private save(): void {
		const scene = this.host.scene();
		const places: Record<string, [number, number]> = { ...this.positions[scene.style] };
		for (const node of scene.nodes) {
			if (node.x !== undefined && node.y !== undefined) places[node.data.id] = [Math.round(node.x * 10) / 10, Math.round(node.y * 10) / 10];
		}
		this.positions[scene.style] = places;
		this.host.writePositions(this.positions);
	}
}
