import type { GraphNode, WorkGraph } from '../core/graphTypes';
import type { RemovedWork } from '../core/model';

/**
 * The reading list: what to download next. A work without a note scores one for each note that cites it and
 * one for each note it cites, equal weight and nothing else (owner, 2026-11-29): a score read in one line.
 */

export interface ReadingRow {
	node: GraphNode;
	/** Notes that cite the work. */
	citedBy: GraphNode[];
	/** Notes the work cites. */
	cites: GraphNode[];
	score: number;
	year: number | null;
}

/** All, only the works the notes cite, or only the works citing the notes. */
export type ReadingSide = 'all' | 'cited' | 'citing';

/** Score, then year (recent first, unknown last), then id: the same order at every run. */
const order = (a: ReadingRow, b: ReadingRow): number => b.score - a.score || (b.year ?? -Infinity) - (a.year ?? -Infinity) || (a.node.id < b.node.id ? -1 : 1);

/**
 * Every work without a note linked to at least one note, best first. `keep` leaves out what is not to be
 * listed (not a publication, removed from the list).
 */
export async function rankReadingList(graph: WorkGraph, keep: (id: string) => boolean, pause: () => Promise<void> = () => Promise.resolve()): Promise<ReadingRow[]> {
	const byId = new Map(graph.nodes.map((n) => [n.id, n]));
	const rows = new Map<string, ReadingRow>();
	const rowOf = (node: GraphNode): ReadingRow => {
		let row = rows.get(node.id);
		if (!row) rows.set(node.id, (row = { node, citedBy: [], cites: [], score: 0, year: node.year ?? null }));
		return row;
	};
	for (const edge of graph.edges) {
		await pause();
		const from = byId.get(edge.source);
		const to = byId.get(edge.target);
		if (!from || !to || from.depth === to.depth) continue;
		if (from.depth === 0) rowOf(to).citedBy.push(from);
		else rowOf(from).cites.push(to);
	}
	const out = [...rows.values()].filter((r) => keep(r.node.id));
	for (const r of out) r.score = r.citedBy.length + r.cites.length;
	await pause();
	return out.sort(order);
}

/**
 * What the list's filters let through. A side ranks by what it names (owner, 2026-11-29), equals staying
 * in the list's order; the score itself stays the whole one. A year asked for leaves out the unknown ones.
 */
export function filterReadingList(rows: readonly ReadingRow[], side: ReadingSide, fromYear: number | null): ReadingRow[] {
	const dated = rows.filter((r) => fromYear === null || (r.year !== null && r.year >= fromYear));
	if (side === 'all') return dated;
	const linked = (r: ReadingRow): number => (side === 'cited' ? r.citedBy : r.cites).length;
	return dated.filter((r) => linked(r) > 0).sort((a, b) => linked(b) - linked(a));
}

type Resolve = (id: string) => string | null;
const target = (id: string, resolve: Resolve): string => resolve(id) ?? id;

/** The works removed from the list (spec 11): a removed work merged into another takes its removal there. */
export const removedIds = (removed: readonly { id: string }[], resolve: Resolve): Set<string> => new Set(removed.map((r) => target(r.id, resolve)));

/** The removals with this one, once. */
export const withRemoval = (removed: readonly RemovedWork[], id: string, resolve: Resolve, recorded: string): RemovedWork[] =>
	removedIds(removed, resolve).has(target(id, resolve)) ? [...removed] : [...removed, { id, recorded }];

/** "Put back": every entry that names the work goes. */
export const putBack = (removed: readonly RemovedWork[], id: string, resolve: Resolve): RemovedWork[] => removed.filter((r) => target(r.id, resolve) !== target(id, resolve));
