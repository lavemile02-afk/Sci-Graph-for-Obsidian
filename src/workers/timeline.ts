/**
 * The chronological layout's columns: one per interval of years, finer for recent years, each
 * as wide as what it holds asks. The works stay strictly inside the column of their year; the
 * forces only move them up and down, and across their own column. No Obsidian or Pixi here.
 */
import type { LayoutNode } from './layout';

/** Width to height of the whole timeline. */
export const TIMELINE_ASPECT = 2.5;
/** The room of a work, in world units: gives a width of 180 × √n, the width the timeline already had. */
const AREA_PER_WORK = 12960;
const MIN_WIDTH = 1000;
/** Part of the width shared equally among the columns, so that a column of one work still has a place and a label. */
const EQUAL_SHARE = 0.4;
/** Key of the column of works of unknown year. */
export const UNKNOWN_COLUMN = -1;

export interface TimelineColumn {
	/** The first year of the column, or `UNKNOWN_COLUMN`. */
	key: number;
	label: string;
	count: number;
	left: number;
	right: number;
}

export interface TimelineShape {
	width: number;
	height: number;
	columns: TimelineColumn[];
}

/** The first year of the column of a year: 10 years before 1950, 5 until 1990, 2 until 2010, then each year. */
export function columnKey(year: number | null | undefined): number {
	if (year === null || year === undefined || !Number.isFinite(year)) return UNKNOWN_COLUMN;
	if (year < 1950) return Math.floor(year / 10) * 10;
	if (year < 1990) return 1950 + Math.floor((year - 1950) / 5) * 5;
	if (year < 2010) return 1990 + Math.floor((year - 1990) / 2) * 2;
	return Math.floor(year);
}

export const columnLabel = (key: number): string => (key === UNKNOWN_COLUMN ? '?' : String(key));

/** The size of the timeline for n works: its area grows with them, its proportions do not. */
export function timelineSize(n: number): { width: number; height: number } {
	const width = Math.max(MIN_WIDTH, Math.sqrt(TIMELINE_ASPECT * AREA_PER_WORK * n));
	return { width, height: width / TIMELINE_ASPECT };
}

/** The columns of a set of works, left to right, centered on 0; the column "?" comes last, set apart. */
export function timelineShape(years: readonly (number | null | undefined)[]): TimelineShape {
	const { width, height } = timelineSize(years.length);
	const counts = new Map<number, number>();
	for (const year of years) {
		const key = columnKey(year);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const keys = [...counts.keys()].filter((k) => k !== UNKNOWN_COLUMN).sort((a, b) => a - b);
	if (counts.has(UNKNOWN_COLUMN)) keys.push(UNKNOWN_COLUMN);
	const hasGap = counts.has(UNKNOWN_COLUMN) && keys.length > 1;
	const equal = keys.length === 0 ? 0 : (width * EQUAL_SHARE) / (keys.length + (hasGap ? 1 : 0));
	const shared = width * (1 - EQUAL_SHARE);
	const total = Math.max(1, years.length);
	let at = -width / 2;
	const columns = keys.map((key) => {
		if (key === UNKNOWN_COLUMN && hasGap) at += equal;
		const count = counts.get(key) ?? 0;
		const left = at;
		at += equal + (shared * count) / total;
		return { key, label: columnLabel(key), count, left, right: at };
	});
	return { width, height, columns };
}

/**
 * Whether every work stands inside its column and the height of the timeline that its works would have: places kept at
 * rest from another set of works (other filters, other years) do not, and a layout that moves nothing would leave them there.
 */
export function fitsTimeline(works: readonly { x?: number; y?: number; year?: number | null }[]): boolean {
	const shape = timelineShape(works.map((w) => w.year));
	const columns = new Map(shape.columns.map((c) => [c.key, c]));
	return works.every((w) => {
		const c = columns.get(columnKey(w.year));
		return c !== undefined && w.x !== undefined && w.y !== undefined && w.x >= c.left && w.x <= c.right && Math.abs(w.y) <= shape.height / 2;
	});
}

interface Span {
	left: number;
	right: number;
}

/** A share of the way to the goal, at each step of the layout: columns grow, they do not jump. */
const GLIDE = 0.12;
const CLOSE_ENOUGH = 0.25;

/** The columns as they are now, gliding towards the shape asked: works arriving change the widths of all. */
export class TimelineMotion {
	private readonly at = new Map<number, Span>();
	private previous = new Map<number, Span>();
	private goal: TimelineShape = { width: MIN_WIDTH, height: MIN_WIDTH / TIMELINE_ASPECT, columns: [] };
	height = 0;
	/** Whether works can already be told to start inside their column: false for the first works of a layout. */
	started = false;
	/** Set when the columns moved since the last time the view was told. */
	changed = true;

	setGoal(shape: TimelineShape): void {
		this.goal = shape;
		if (this.at.size === 0) {
			for (const c of shape.columns) this.at.set(c.key, { left: c.left, right: c.right });
			this.height = shape.height;
			this.changed = true;
			return;
		}
		const keys = new Set(shape.columns.map((c) => c.key));
		for (const key of this.at.keys()) if (!keys.has(key)) this.at.delete(key);
		// A new column opens from the edge of the column before it.
		let edge = -shape.width / 2;
		for (const c of shape.columns) {
			const known = this.at.get(c.key);
			if (known) edge = known.right;
			else this.at.set(c.key, { left: edge, right: edge });
		}
		this.changed = true;
	}

	/** One step towards the goal; true if a column moved, and `previous` then holds where it was. */
	step(): boolean {
		let moved = false;
		for (const c of this.goal.columns) {
			const span = this.at.get(c.key);
			if (span && (Math.abs(span.left - c.left) > CLOSE_ENOUGH || Math.abs(span.right - c.right) > CLOSE_ENOUGH)) moved = true;
		}
		if (Math.abs(this.height - this.goal.height) > CLOSE_ENOUGH) moved = true;
		if (!moved) {
			if (this.height !== this.goal.height || this.goal.columns.some((c) => this.at.get(c.key)?.left !== c.left || this.at.get(c.key)?.right !== c.right)) this.settle();
			return false;
		}
		this.previous = new Map([...this.at].map(([key, span]) => [key, { ...span }]));
		for (const c of this.goal.columns) {
			const span = this.at.get(c.key);
			if (!span) continue;
			span.left += (c.left - span.left) * GLIDE;
			span.right += (c.right - span.right) * GLIDE;
		}
		this.height += (this.goal.height - this.height) * GLIDE;
		this.changed = true;
		return true;
	}

	private settle(): void {
		for (const c of this.goal.columns) {
			const span = this.at.get(c.key);
			if (span) Object.assign(span, { left: c.left, right: c.right });
		}
		this.height = this.goal.height;
		this.changed = true;
	}

	column(key: number): Span | undefined {
		return this.at.get(key);
	}

	columnBefore(key: number): Span | undefined {
		return this.previous.get(key);
	}

	/** The columns as they stand. */
	shape(): TimelineShape {
		const columns = this.goal.columns.map((c) => ({ ...c, ...(this.at.get(c.key) ?? {}) }));
		return { width: this.goal.width, height: this.height, columns };
	}
}

/** How a step keeps a work's speed in d3-force: its position moves by the speed times this. */
const SPEED_KEPT = 0.6;
const HOME_X_PULL = 0.6;
const HOME_Y_PULL = 0.25;
const ACROSS_KEPT = 0.1;
const ALONG_KEPT = 0.3;
/** The room kept between a work's center and the edge of its column, when the column is wide enough. */
const COLUMN_PADDING = 4;
/** A work outside its column (the style has just changed) goes to its place in this many steps, in a straight line: a quarter of a second. */
export const ENTER_STEPS = 15;

/** A low-discrepancy sequence in two dimensions (R2): the places lean evenly over the column, without aligning. */
const SEQUENCE_U = 0.7548776662;
const SEQUENCE_V = 0.569840291;

export interface TimelineForce {
	(alpha: number): void;
	initialize(nodes: LayoutNode[]): void;
}

/**
 * Each work leans to a place of its own in its column, so the columns fill evenly and the
 * citations can move it up or down; then it is held strictly inside the column and the height.
 * To be the last force of the simulation.
 */
export function timelineForce(motion: TimelineMotion): TimelineForce {
	let nodes: LayoutNode[] = [];
	let keyOf: (n: LayoutNode) => number = () => UNKNOWN_COLUMN;
	let counter = 0;
	const force = ((alpha: number) => {
		const moved = motion.step();
		for (const n of nodes) {
			const key = keyOf(n);
			const c = motion.column(key);
			if (!c) continue;
			if (moved) {
				const old = motion.columnBefore(key);
				if (old) {
					const width = old.right - old.left;
					const share = width > 1e-6 ? ((n.x ?? 0) - old.left) / width : 0.5;
					n.x = c.left + share * (c.right - c.left);
				}
			}
			const room = Math.min(COLUMN_PADDING, (c.right - c.left) / 2);
			const low = c.left + room;
			const high = c.right - room;
			const half = motion.height / 2;
			const u = n.homeU ?? 0.5;
			const v = n.homeV ?? 0.5;
			const homeX = low + (high - low) * u;
			const homeY = (v - 0.5) * 2 * half;
			const x = n.x ?? 0;
			const y = n.y ?? 0;
			// Outside its column (the style has just changed): straight to its own place, all the way, in a few
			// steps and whatever the other forces say, or the works would stop along the edges of the columns,
			// or wander across the axis for long seconds (owner, 2026-11-09).
			if (!n.entering && (x < low || x > high || y < -half || y > half)) n.entering = ENTER_STEPS;
			if (n.entering) {
				n.vx = (homeX - x) / n.entering / SPEED_KEPT;
				n.vy = (homeY - y) / n.entering / SPEED_KEPT;
				n.entering--;
				continue;
			}
			// What the other forces ask counts little across the column, or the repulsion would press the works against its edges.
			n.vx = (n.vx ?? 0) * ACROSS_KEPT + (homeX - x) * HOME_X_PULL * alpha;
			n.vy = (n.vy ?? 0) * ALONG_KEPT + (homeY - y) * HOME_Y_PULL * alpha;
			const nextX = x + n.vx * SPEED_KEPT;
			const nextY = y + n.vy * SPEED_KEPT;
			if (nextX < low) n.vx = (low - x) / SPEED_KEPT;
			else if (nextX > high) n.vx = (high - x) / SPEED_KEPT;
			if (nextY < -half) n.vy = (-half - y) / SPEED_KEPT;
			else if (nextY > half) n.vy = (half - y) / SPEED_KEPT;
		}
	}) as TimelineForce;
	force.initialize = (list: LayoutNode[]) => {
		nodes = list;
		keyOf = (n: LayoutNode) => columnKey(n.year);
		for (const n of list) {
			if (n.homeU !== undefined) continue;
			counter++;
			n.homeU = (counter * SEQUENCE_U) % 1;
			n.homeV = (counter * SEQUENCE_V) % 1;
			// A work arriving starts in its column: it fades in there, rather than crossing the timeline.
			const c = motion.started ? motion.column(keyOf(n)) : undefined;
			if (c) {
				n.x = c.left + (c.right - c.left) * n.homeU;
				n.y = (n.homeV - 0.5) * motion.height;
				n.vx = 0;
				n.vy = 0;
			}
		}
		motion.started = true;
	};
	return force;
}
