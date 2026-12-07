import { scoreSuggestionsSoftly, Suggestion, WorkInfo } from '../../analysis/relevance';
import type { GraphEdge, GraphNode, WorkGraph } from '../../core/graphTypes';
import { GraphIndex, WORK_PREFIX } from '../../core/graphIndex';
import { counts, WorkFile } from '../../core/model';
import { citedByText, displayedText } from '../../core/priority';
import { sourceLabel } from '../../core/vocabulary';
import { workLabel } from '../../format/labels';
import { isNotAWork } from '../../ingest/corrections';

/**
 * The graph the view shows, from the in-memory graph: what is displayed, filtered,
 * and in which order works outside the folder appear (decision 40). No Obsidian here.
 */

export interface GraphFilters {
	/** For a work without a note to be shown. */
	minCitations: number;
	/** Citations, by the source that states them. A source not listed is shown. */
	edgeSources: Record<string, boolean>;
	/** Citations, by their status. */
	statuses: { suggested: boolean; established: boolean };
	/** Works without a note, by the sources that say something of them. */
	workSources: Record<string, boolean>;
	/** Show the works a catalogue says cite the literature notes, even though no note cites them. */
	citingWorks: boolean;
}

export const defaultFilters = (): GraphFilters => ({ minCitations: 1, edgeSources: {}, statuses: { suggested: true, established: true }, workSources: {}, citingWorks: false });

const enabled = (choices: Record<string, boolean>, source: string): boolean => choices[source] !== false;

const yearOf = (work: WorkFile): number | null => {
	const year = Number.parseInt(displayedText(work.assertions, 'issued').slice(0, 4), 10);
	return Number.isFinite(year) ? year : null;
};

const SOURCES_OF_WORK = new Set(['title', 'author', 'issued']);

const nodeOf = (work: WorkFile, language: string): GraphNode => ({
	id: work.id,
	depth: work.note ? 0 : 1,
	file: work.note ? { path: work.note } : null,
	doi: work.external_ids.find((e) => e.scheme === 'doi' && counts(e))?.value ?? null,
	openAlexId: work.external_ids.find((e) => e.scheme === 'openalex' && counts(e))?.value ?? null,
	label: workLabel(work, language),
	title: displayedText(work.assertions, 'title'),
	citedBy: 0,
	year: yearOf(work),
	sources: [...new Set(work.assertions.filter((a) => SOURCES_OF_WORK.has(a.predicate) && counts(a)).map((a) => a.source))],
	citedByText: citedByText(work.assertions, (source) => sourceLabel(source, language)),
	thin: !work.note && !displayedText(work.assertions, 'abstract'),
});

/** Every work and citation that the filters let through. Long: the hand is given back. */
export async function buildWorkGraph(index: GraphIndex, language: string, filters: GraphFilters = defaultFilters(), pause: () => Promise<void> = () => Promise.resolve()): Promise<WorkGraph> {
	const nodes = new Map<string, GraphNode>();
	const edges = new Map<string, GraphEdge>();
	for (const work of index.works.values()) {
		await pause();
		// What the user said is no work leaves the graph, with its links.
		if (work.redirect || isNotAWork(work)) continue;
		nodes.set(work.id, nodeOf(work, language));
		for (const a of work.assertions) {
			if (a.predicate !== 'cites' || !counts(a) || !a.object?.startsWith(WORK_PREFIX)) continue;
			if (!enabled(filters.edgeSources, a.source) || !(a.status === 'suggested' ? filters.statuses.suggested : filters.statuses.established)) continue;
			const target = index.resolve(a.object.slice(WORK_PREFIX.length));
			if (!target || target.id === work.id) continue;
			const key = `${work.id}\u0000${target.id}`;
			if (!edges.has(key)) edges.set(key, { source: work.id, target: target.id });
		}
	}
	const known = [...edges.values()].filter((e) => nodes.has(e.source) && nodes.has(e.target));
	for (const edge of known) {
		const cited = nodes.get(edge.target);
		if (cited) cited.citedBy++;
	}
	// The "Cited by" graph: works that cite the notes, which no note cites.
	const citingNotes = new Set(filters.citingWorks ? known.filter((e) => nodes.get(e.target)?.depth === 0 && nodes.get(e.source)?.depth !== 0).map((e) => e.source) : []);
	const kept = [...nodes.values()].filter((n) => n.depth === 0 || ((n.citedBy >= filters.minCitations || citingNotes.has(n.id)) && (n.sources ?? []).some((s) => enabled(filters.workSources, s))));
	const ids = new Set(kept.map((n) => n.id));
	return { nodes: kept, edges: known.filter((e) => ids.has(e.source) && ids.has(e.target)), leftOut: 0 };
}

/** What the graph itself knows of a work, for the slider's order. */
export const infoOfNode = (node: GraphNode): WorkInfo => ({ year: node.year ?? null, references: [] });

/**
 * Works outside the folder, most relevant first (decision 40). The score counts the folder's works
 * it cites and those citing it; equal scores go by id, so that the order is the same at every run.
 */
export async function relevanceOrder(graph: WorkGraph, info: (node: GraphNode) => WorkInfo | null = infoOfNode, thisYear = new Date().getFullYear(), pause: () => Promise<void> = () => Promise.resolve()): Promise<string[]> {
	const scored = await scoreSuggestionsSoftly(graph, info, thisYear, pause);
	await pause();
	return scored.sort((a: Suggestion, b: Suggestion) => b.score - a.score || (a.node.id < b.node.id ? -1 : 1)).map((s) => s.node.id);
}

/** The works shown at a position of the slider: 0 % only the folder, 100 % everything, and always the most relevant. */
export function visibleIds(graph: WorkGraph, order: readonly string[], percent: number): Set<string> {
	const shown = new Set(graph.nodes.filter((n) => n.depth === 0).map((n) => n.id));
	const count = Math.round((Math.min(100, Math.max(0, percent)) / 100) * order.length);
	for (const id of order.slice(0, count)) shown.add(id);
	return shown;
}

/** Which works the Map shows: those the notes cite, those citing the notes, or all. Notes are in both. */
export const SIDES = { both: 'Both', cited: 'Cited', citing: 'Citing' };
export type Side = keyof typeof SIDES;

/** Of these works, those of a side: positions never change, the others are only hidden. */
export function onSide(graph: WorkGraph, side: Side, ids: ReadonlySet<string>): ReadonlySet<string> {
	if (side === 'both') return ids;
	const notes = new Set(graph.nodes.filter((n) => n.depth === 0).map((n) => n.id));
	const kept = new Set(notes);
	for (const { source, target } of graph.edges) {
		if (side === 'cited' ? notes.has(source) : notes.has(target)) kept.add(side === 'cited' ? target : source);
	}
	return new Set([...ids].filter((id) => kept.has(id)));
}

/** The position of the slider that shows about this many works. */
export function percentForCount(graph: WorkGraph, order: readonly string[], wanted: number): number {
	if (order.length === 0) return 100;
	const inFolder = graph.nodes.length - order.length;
	return Math.min(100, Math.max(0, (100 * (wanted - inFolder)) / order.length));
}

/** The citations of each work, either way. */
export function edgesByWork(graph: WorkGraph): Map<string, GraphEdge[]> {
	const out = new Map<string, GraphEdge[]>();
	const add = (id: string, edge: GraphEdge) => {
		const list = out.get(id);
		if (list) list.push(edge);
		else out.set(id, [edge]);
	};
	for (const edge of graph.edges) {
		add(edge.source, edge);
		add(edge.target, edge);
	}
	return out;
}

/** "864 (343 shown)", or "864" when all are shown. */
export const shownOf = (total: number, shown: number): string => (shown === total ? String(total) : `${total} (${shown} shown)`);

export const subgraph = (graph: WorkGraph, ids: ReadonlySet<string>): WorkGraph => ({
	nodes: graph.nodes.filter((n) => ids.has(n.id)),
	edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
	leftOut: 0,
});

/** Without the works that cite and are cited by none of those shown. */
export function withoutIsolated(graph: WorkGraph): WorkGraph {
	const linked = new Set(graph.edges.flatMap((e) => [e.source, e.target]));
	return { ...graph, nodes: graph.nodes.filter((n) => linked.has(n.id)) };
}

/** What identifies a graph to lay out: its works and citations, never object identity. */
export function graphKey(graph: WorkGraph, years = false): string {
	return `${graph.nodes.length}\u0001${graph.nodes.map((n) => (years ? `${n.id}\u0002${n.year ?? ''}` : n.id)).join('\u0000')}\u0001${graph.edges.map((e) => `${e.source}>${e.target}`).join('\u0000')}`;
}
