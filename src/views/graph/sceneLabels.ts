import { Container, Text } from 'pixi.js';
import type { Theme } from './theme';
import { LabelBox, labelOpacity, MAX_SHOWN_LABELS, placeLabels } from './labels';
import { Pacer } from './pacer';
import type { SceneNode } from './scene';

/** Labels keep at least these sizes on screen, in pixels, whatever the zoom. */
const LABEL_SIZE = 12;
const FOCUS_LABEL_SIZE = 14;
/** Before a label exists its width is guessed from its length, in pixels per character at size 12. */
const GUESSED_CHARACTER = 6.2;
const GUESSED_HEIGHT = 17;
/** New labels are made a few at a time: the first zoom into a dense region must not stall a frame. */
const NEW_LABELS_PER_FRAME = 24;
/** Above this many label objects, those not shown go back to the pool. */
const KEPT_LABELS = 400;
/** Of the neighbors of the hovered work: the notes, and this many others. */
const MAX_NEIGHBOR_LABELS = 40;
/** Of the neighbors of the work hovered during a selection. */
const MAX_EXTRA_LABELS = 20;

/** What the labels need to know of the scene for a frame. */
export interface LabelFrame {
	scale: number;
	focus: SceneNode | null;
	/** The work hovered during a selection: named too, behind the selection. */
	extra: SceneNode | null;
	level: number;
	lerp: (a: number, b: number) => number;
	screen: { width: number; height: number };
	worldX: number;
	worldY: number;
	filtering: boolean;
	/** The radius from which a label appears, in pixels on screen. */
	threshold: number;
	matches(node: SceneNode): boolean;
	outOfTime(node: SceneNode): boolean;
	drawnRadius(node: SceneNode): number;
	/** The works on screen and those the label rule may name. */
	forEachOnScreen(visit: (node: SceneNode) => void): void;
}

interface Candidate {
	node: SceneNode;
	box: LabelBox;
	alpha: number;
}

/** The labels of the graph: made only for what is shown, and used again for other works. */
export class SceneLabels {
	readonly layer = new Container();
	private readonly holders = new Set<SceneNode>();
	private readonly pool: Text[] = [];
	private theme: Theme | null = null;
	private readonly pacer = new Pacer();
	private lastFocus: SceneNode | null = null;

	setTheme(theme: Theme): void {
		this.theme = theme;
		for (const node of this.holders) if (node.label) this.styleOf(node.label, theme);
		for (const label of this.pool) this.styleOf(label, theme);
	}

	private styleOf(label: Text, theme: Theme): void {
		label.style.fill = theme.text.color;
		label.style.fontFamily = theme.fontFamily;
	}

	/** The label of a work, made now if it has none. */
	ensure(node: SceneNode): Text {
		if (node.label) return node.label;
		let label = this.pool.pop();
		if (label) label.text = node.data.label;
		else {
			label = new Text({ text: node.data.label, style: { fontSize: LABEL_SIZE, fill: this.theme?.text.color ?? 0xdddddd, fontFamily: this.theme?.fontFamily } });
			label.anchor.set(0.5, 0);
			label.resolution = 2;
			this.layer.addChild(label);
		}
		label.visible = false;
		node.label = label;
		this.holders.add(node);
		return label;
	}

	/** A work leaves the graph. */
	drop(node: SceneNode): void {
		const label = node.label;
		if (!label) return;
		this.holders.delete(node);
		node.label = null;
		label.visible = false;
		this.pool.push(label);
	}

	/** The name of a work changed. */
	rename(node: SceneNode): void {
		if (node.label && node.label.text !== node.data.label) node.label.text = node.data.label;
	}

	private tierOf(node: SceneNode, focus: SceneNode | null, extra: SceneNode | null): number {
		if (node === focus) return 5;
		const base = node.data.depth === 0 ? 1 : 0;
		if (focus && focus.neighbors.has(node)) return base + 3;
		if (node === extra) return 3;
		return extra && extra.neighbors.has(node) ? base + 1 : base;
	}

	/**
	 * Places the labels of a frame. True if labels are still to be made in the next frames, or if
	 * this frame left them as they were (see `Pacer`): another frame is asked for.
	 */
	draw(frame: LabelFrame): boolean {
		const started = performance.now();
		// The labels follow the camera as part of the world: a pass a few frames late only shows a stale choice, while on 31,000 works a pass every frame filled the main thread.
		if (!this.pacer.due(started) && frame.focus === this.lastFocus) return true;
		const waiting = this.choose(frame);
		this.lastFocus = frame.focus;
		this.pacer.done(started, performance.now());
		return waiting;
	}

	private choose(frame: LabelFrame): boolean {
		for (const node of this.holders) if (node.label) node.label.visible = false;
		const candidates: Candidate[] = [];
		const seen = new Set<SceneNode>();
		const consider = (node: SceneNode) => {
			if (seen.has(node)) return;
			seen.add(node);
			const candidate = this.candidate(node, frame);
			if (candidate) candidates.push(candidate);
		};
		// What the pointer or the filter asked for is named wherever it is; then, what the rule names.
		if (frame.focus) {
			consider(frame.focus);
			let others = 0;
			for (const n of frame.focus.neighbors) if (n.data.depth === 0 || others++ < MAX_NEIGHBOR_LABELS) consider(n);
		}
		if (frame.extra) {
			consider(frame.extra);
			let others = 0;
			for (const n of frame.extra.neighbors) if (others++ < MAX_EXTRA_LABELS) consider(n);
		}
		for (const node of this.holders) consider(node);
		frame.forEachOnScreen(consider);
		const shown = placeLabels(candidates.map((c) => c.box), MAX_SHOWN_LABELS);
		let made = 0;
		let waiting = false;
		candidates.forEach((candidate, i) => {
			if (!shown[i]) return;
			const { node, alpha } = candidate;
			if (!node.label && made >= NEW_LABELS_PER_FRAME) {
				waiting = true;
				return;
			}
			if (!node.label) made++;
			this.place(this.ensure(node), node, alpha, frame);
		});
		this.keepFew();
		return waiting;
	}

	private keepFew(): void {
		if (this.holders.size <= KEPT_LABELS) return;
		for (const node of this.holders) {
			if (this.holders.size <= KEPT_LABELS) return;
			if (!node.label?.visible) this.drop(node);
		}
	}

	private candidate(node: SceneNode, f: LabelFrame): Candidate | null {
		if (!node.wanted || f.outOfTime(node) || node.x === undefined || node.y === undefined) return null;
		const radius = f.drawnRadius(node);
		const normal = f.filtering ? (f.matches(node) ? 1 : 0) : labelOpacity(radius * f.scale, f.threshold);
		let alpha = normal;
		if (f.focus) {
			const near = node === f.focus || f.focus.neighbors.has(node);
			const nearExtra = f.extra !== null && (node === f.extra || f.extra.neighbors.has(node));
			alpha = f.lerp(normal, near ? 1 : nearExtra ? 0.8 : normal * 0.1);
		}
		if (alpha <= 0.01) return null;
		const size = (node === f.focus ? FOCUS_LABEL_SIZE : LABEL_SIZE) / LABEL_SIZE;
		const label = node.label;
		// Its size at scale 1, whatever scale it was left at.
		const width = (label ? label.width / Math.abs(label.scale.x || 1) : node.data.label.length * GUESSED_CHARACTER) * size;
		const height = (label ? label.height / Math.abs(label.scale.y || 1) : GUESSED_HEIGHT) * size;
		const x = f.worldX + node.x * f.scale - width / 2;
		const y = f.worldY + (node.y + radius) * f.scale + 3;
		if (x > f.screen.width || y > f.screen.height || x + width < 0 || y + height < 0) return null;
		return { node, alpha: alpha * node.level, box: { x, y, width, height, priority: this.tierOf(node, f.focus, f.extra) * 1e6 + radius * f.scale } };
	}

	private place(label: Text, node: SceneNode, alpha: number, f: LabelFrame): void {
		label.visible = true;
		label.alpha = alpha;
		label.position.set(node.x ?? 0, (node.y ?? 0) + f.drawnRadius(node) + 3 / f.scale);
		label.scale.set((node === f.focus ? FOCUS_LABEL_SIZE : LABEL_SIZE) / LABEL_SIZE / f.scale);
	}
}
