/**
 * More styles of layout, each giving the graph a shape that tells something:
 *
 * - "chronological": the works from left to right by year of publication.
 *
 * Like `layout.ts`, nothing here knows about Obsidian or PixiJS: it runs in
 * the layout's web worker.
 */
import { forceLink, forceManyBody, forceSimulation } from 'd3-force';
import type { Simulation } from 'd3-force';
import { collide, collideRadius, repelFor } from './forces';
import type { Forces, LayoutLink, LayoutNode } from './layout';
import { timelineForce, TimelineMotion, timelineShape } from './timeline';

type Sim = Simulation<LayoutNode, LayoutLink>;

const node = (nodes: LayoutNode[], end: LayoutLink['source']): LayoutNode | undefined =>
	typeof end === 'number' ? nodes[end] : typeof end === 'object' ? end : undefined;

/** Links counted per node, for their strength. */
function countDegrees(nodes: LayoutNode[], links: LayoutLink[]): void {
	for (const n of nodes) n.degree = 0;
	for (const l of links) {
		const s = node(nodes, l.source);
		const t = node(nodes, l.target);
		if (s) s.degree = (s.degree ?? 0) + 1;
		if (t) t.degree = (t.degree ?? 0) + 1;
	}
}

const ends = (l: LayoutLink) => [l.source as LayoutNode, l.target as LayoutNode] as const;

const weakestDegree = (l: LayoutLink) => Math.max(1, Math.min(ends(l)[0].degree ?? 1, ends(l)[1].degree ?? 1));
const repel = (forces: Forces, share: number) => repelFor(forces, share);

// ----- Chronological -----

/**
 * In the chronological layout, the works are drawn this much bigger (it is
 * wide, so seen from far): three times the radius they had before the radii
 * were doubled for every layout.
 */
export const CHRONOLOGICAL_POINT_SCALE = 1.5;

/** The works by year, in columns: `timeline.ts` holds them there; the forces only arrange them inside. */
/**
 * Cooling of the chronological layout, faster than d3's 0.0228: the works only lean to their places in
 * their columns, and the timeline was settling for about 20 s on the whole corpus (owner, 2026-11-09).
 */
const CHRONOLOGICAL_ALPHA_DECAY = 0.05;
/**
 * A coarser approximation of the repulsion than d3's 0.9: two thirds of a step's time on the whole corpus
 * was the repulsion, which barely counts across a column (ACROSS_KEPT); measured 257 → 175 ms a step.
 */
const CHRONOLOGICAL_THETA = 1.5;

export function createChronologicalSimulation(nodes: LayoutNode[], links: LayoutLink[], forces: Forces, motion = new TimelineMotion()): Sim {
	countDegrees(nodes, links);
	motion.setGoal(timelineShape(nodes.map((n) => n.year)));
	return forceSimulation<LayoutNode, LayoutLink>(nodes)
		.force('link', forceLink<LayoutNode, LayoutLink>(links).distance(forces.linkDistance).strength((l) => 0.1 / weakestDegree(l)))
		.force('charge', forceManyBody<LayoutNode>().strength(repel(forces, 0.5)).theta(CHRONOLOGICAL_THETA))
		.force('collide', collide((n) => collideRadius(n) * CHRONOLOGICAL_POINT_SCALE, (n) => n.radius * CHRONOLOGICAL_POINT_SCALE).strength(0.7))
		.force('timeline', timelineForce(motion))
		.alphaDecay(CHRONOLOGICAL_ALPHA_DECAY)
		.stop();
}
