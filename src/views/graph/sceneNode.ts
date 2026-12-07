import type { Particle, Text } from 'pixi.js';
import type { GraphEdge, GraphNode } from '../../core/graphTypes';
import { mixColor } from './colors';
import type { Theme, ThemeColor } from './theme';

export interface SceneNode {
	data: GraphNode;
	index: number;
	x?: number;
	y?: number;
	sprite: Particle;
	groupColor: ThemeColor | null;
	/** Its colour by region or by year ("Color by"), over the theme's and the groups' colours; none by groups. */
	tint?: ThemeColor | null;
	label: Text | null;
	radius: number;
	neighbors: Set<SceneNode>;
	/** Whether the slider and the filters want it shown. */
	wanted: boolean;
	/** How much of it is shown, from 0 to 1: leaving works fade out. */
	level: number;
}

export interface SceneLink {
	data: GraphEdge;
	source: SceneNode;
	target: SceneNode;
}

export const CIRCLE_TEXTURE_RADIUS = 32;
export const MAX_NODE_RADIUS = 40;
const NEIGHBOR_TINT = 0.75;

export function radiusOf(node: GraphNode): number {
	const r = node.depth === 0 ? 8 + Math.sqrt(node.citedBy) * 4.4 : 4 + Math.sqrt(node.citedBy) * 2.4;
	return Math.min(MAX_NODE_RADIUS, r);
}

const LEVEL_STEP = 0.12;

/** Works arriving fade in, works leaving fade out; `glide` 1 reaches at once (reduced motion). True while one still fades. */
export function fadeWorks(nodes: readonly SceneNode[], glide: number | null): boolean {
	let fading = false;
	for (const node of nodes) {
		const goal = node.wanted ? 1 : 0;
		if (node.level === goal) continue;
		const step = goal - node.level;
		node.level = Math.abs(step) < 0.02 ? goal : node.level + step * (glide ?? LEVEL_STEP);
		fading = true;
	}
	return fading;
}

/** What painting a work needs of the frame. */
export interface NodePaint {
	focus: SceneNode | null;
	level: number;
	lerp: (a: number, b: number) => number;
	theme: Theme;
	cited: ReadonlySet<SceneNode>;
	citing: ReadonlySet<SceneNode>;
	/** The hovered work during a selection, or one of its neighbors: dimmed less. */
	nearExtra(node: SceneNode): boolean;
	drawnRadius(node: SceneNode): number;
	outOfTime(node: SceneNode): boolean;
	matches(node: SceneNode): boolean;
	/** A text filter is set: what it matches is drawn in full whatever the level of detail. */
	filtering: boolean;
	/** The level of detail: how strongly the work is drawn at this zoom, from 0 to 1. */
	strength(node: SceneNode): number;
}

/** A work's level of detail, in full when it stands out, is linked to the work that does, or is searched for. */
function detailOf(node: SceneNode, f: NodePaint, near: boolean): number {
	const strength = f.strength(node);
	if (strength >= 1 || f.nearExtra(node) || (f.filtering && f.matches(node))) return 1;
	return f.focus && near ? f.lerp(strength, 1) : strength;
}

/**
 * What is said of the works already drawn, when the graph itself (its works and citations) is the one shown: a new
 * title or year, a note created. True if any work was told something new.
 */
export function refreshNodes(nodes: readonly SceneNode[], data: ReadonlyMap<string, GraphNode>, renamed: (node: SceneNode) => void): boolean {
	let changed = false;
	for (const node of nodes) {
		const now = data.get(node.data.id);
		if (!now || now === node.data) continue;
		node.data = now;
		node.radius = radiusOf(now);
		renamed(node);
		changed = true;
	}
	return changed;
}

/** The links whose two works are known, each noted as the other's neighbor. */
export function linksOf(edges: readonly GraphEdge[], byId: ReadonlyMap<string, SceneNode>): SceneLink[] {
	return edges.flatMap((data) => {
		const source = byId.get(data.source);
		const target = byId.get(data.target);
		if (!source || !target) return [];
		source.neighbors.add(target);
		target.neighbors.add(source);
		return [{ data, source, target }];
	});
}

/** Writes a work's sprite: place, size, tint and opacity. */
export function paintNode(node: SceneNode, f: NodePaint): void {
	const { focus, level, lerp, theme } = f;
	const near = !focus || node === focus || focus.neighbors.has(node) || f.cited.has(node) || f.citing.has(node);
	const base = node === focus && level > 0.5 ? theme.focused : (node.tint ?? (node.data.depth === 0 ? (node.groupColor ?? theme.node) : theme.outside));
	const sprite = node.sprite;
	sprite.x = node.x ?? 0;
	sprite.y = node.y ?? 0;
	const cited = focus && node !== focus && f.cited.has(node);
	const citing = focus && node !== focus && f.citing.has(node);
	const arrowColor = cited && citing ? mixColor(theme.focused.color, theme.incoming.color, 0.5) : cited ? theme.focused.color : citing ? theme.incoming.color : null;
	// Each write of a particle's tint or alpha recomputes its color (a third of the repaint of all the works while they move), and most keep theirs from one frame to the next.
	const tint = arrowColor === null ? base.color : mixColor(base.color, arrowColor, NEIGHBOR_TINT * level);
	if (sprite.tint !== tint) sprite.tint = tint;
	// A particle has no `visible`: an alpha of 0 draws nothing.
	const alpha = node.level > 0 && !f.outOfTime(node) ? node.level * base.alpha * (near ? 1 : lerp(1, f.nearExtra(node) ? 0.6 : 0.2)) * (f.matches(node) ? 1 : 0.2) * detailOf(node, f, near) : 0;
	if (sprite.alpha !== alpha) sprite.alpha = alpha;
	// A work not drawn has no size either: the graphics card then has nothing to fill for it.
	const scale = alpha > 0 ? f.drawnRadius(node) / CIRCLE_TEXTURE_RADIUS : 0;
	sprite.scaleX = scale;
	sprite.scaleY = scale;
}
