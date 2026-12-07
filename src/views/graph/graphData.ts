import type { GraphIndex } from '../../core/graphIndex';
import type { WorkGraph } from '../../core/graphTypes';
import { buildWorkGraph, GraphFilters, relevanceOrder } from './graphModel';

/** Every work and citation the filters let through, and the works outside the folder by relevance. Read only. */
export interface GraphData {
	graph: WorkGraph;
	order: string[];
}

/** The Map and the other styles ask with different filters. */
const KEPT = 2;

/**
 * The last graphs built, shared by the views: reopening a graph of a corpus that did not change builds nothing again
 * (seconds on a laptop for a large corpus). `clear` whenever the corpus changes. No Obsidian here.
 */
export class GraphDataCache {
	private readonly kept = new Map<string, Promise<GraphData>>();

	get(index: GraphIndex, language: string, filters: GraphFilters, pause: () => Promise<void>, thisYear = new Date().getFullYear()): Promise<GraphData> {
		const key = JSON.stringify([language, thisYear, filters]);
		const held = this.kept.get(key);
		if (held) return held;
		const made = (async () => {
			const graph = await buildWorkGraph(index, language, filters, pause);
			await pause();
			return { graph, order: await relevanceOrder(graph, undefined, thisYear, pause) };
		})();
		this.kept.set(key, made);
		if (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value as string);
		made.catch(() => this.kept.delete(key));
		return made;
	}

	clear(): void {
		this.kept.clear();
	}
}
