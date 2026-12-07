import type { SceneEdges } from './sceneEdges';
import type { SceneLink, SceneNode } from './sceneNode';

const FOCUS_FADE_STEP = 0.3;

/**
 * Which work stands out, and how much (owner, 2026-11-10). The selected work stays in front with
 * its links and neighbors while the pointer goes elsewhere, the camera moves or the zoom changes;
 * without a selection, the hovered work does, as before. During a selection, the hovered work's
 * links are drawn as well, more discreetly: the `extra` work.
 */
export class SceneFocus {
	selected: SceneNode | null = null;
	hovered: SceneNode | null = null;
	/** The work drawn in front; it stays while its light fades out. */
	shown: SceneNode | null = null;
	/** From 0 to 1: how much the shown work stands out. */
	level = 0;
	cited = new Set<SceneNode>();
	citing = new Set<SceneNode>();
	extra: SceneNode | null = null;

	constructor(private readonly edges: SceneEdges) {}

	private get target(): SceneNode | null {
		return this.selected ?? this.hovered;
	}

	/** The selection or the hover changed: the links to draw follow. */
	update(links: readonly SceneLink[]): void {
		const target = this.target;
		if (target && target !== this.shown) {
			this.shown = target;
			this.showLinks(links);
		}
		const extra = this.selected && this.hovered !== this.selected ? this.hovered : null;
		if (extra !== this.extra) {
			this.extra = extra;
			this.edges.setExtra(extra ? links.filter((l) => l.source === extra) : [], extra ? links.filter((l) => l.target === extra) : []);
		}
	}

	/** The links of the shown work, again: the graph changed. */
	showLinks(links: readonly SceneLink[]): void {
		const focus = this.shown;
		const out = focus ? links.filter((l) => l.source === focus) : [];
		const inward = focus ? links.filter((l) => l.target === focus) : [];
		this.cited = new Set(out.map((l) => l.target));
		this.citing = new Set(inward.map((l) => l.source));
		this.edges.setFocus(out, inward);
	}

	/** The new graph holds other objects for the same works. */
	remap(byId: ReadonlyMap<string, SceneNode>, links: readonly SceneLink[]): void {
		const remap = (n: SceneNode | null) => (n ? (byId.get(n.data.id) ?? null) : null);
		this.selected = remap(this.selected);
		this.hovered = remap(this.hovered);
		this.shown = remap(this.shown);
		if (!this.shown) this.level = 0;
		this.extra = null;
		this.showLinks(links);
		this.update(links);
	}

	/** One frame's step of the light. True while it still changes. */
	step(glide: number | null, links: readonly SceneLink[]): boolean {
		let again = false;
		const goal = this.target ? 1 : 0;
		if (this.level !== goal) {
			const step = goal - this.level;
			this.level = Math.min(1, Math.max(0, Math.abs(step) < 0.02 ? goal : this.level + step * (glide ?? FOCUS_FADE_STEP)));
			again = true;
		}
		if (this.level === 0 && !this.target && this.shown) {
			this.shown = null;
			this.showLinks(links);
		}
		return again;
	}

	/** Whether a work is the extra one or one of its neighbors. */
	nearExtra(node: SceneNode): boolean {
		const extra = this.extra;
		return extra !== null && (node === extra || extra.neighbors.has(node));
	}
}
