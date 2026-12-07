import type { VectorWork } from '../analysis/vectorService';
import type { GraphIndex } from '../core/graphIndex';
import type { WorkGraph } from '../core/graphTypes';
import type { WorkFile } from '../core/model';
import { displayedText } from '../core/priority';
import { DOCUMENT_TYPE, isNonPublicationTitle, NON_PUBLICATION_TYPES } from '../core/vocabulary';
import { buildWorkGraph, GraphFilters } from '../views/graph/graphModel';

/** The works the graph shows with the filters at "Visible works" 100 % (the slider only hides on display). */
export async function graphWorks(index: GraphIndex, language: string, filters: GraphFilters, pause: () => Promise<void>): Promise<WorkFile[]> {
	const graph = await buildWorkGraph(index, language, filters, pause);
	return graph.nodes.flatMap((node) => index.works.get(node.id) ?? []);
}

/** Whether a work is a publication for the map: the type OpenAlex gave decides; without a type, only a title that names no publication leaves it out. */
export const isPublication = (work: WorkFile): boolean => {
	const type = displayedText(work.assertions, DOCUMENT_TYPE);
	return type ? !NON_PUBLICATION_TYPES.has(type) : !isNonPublicationTitle(displayedText(work.assertions, 'title'));
};

/** The filters of the Map's graph: the citing works are in it whatever the filter says (the Map hides them itself). */
export const mapFilters = (filters: GraphFilters): GraphFilters => ({ ...filters, citingWorks: true });

/**
 * The works of the map among those of its graph (`mapFilters`, every work of it: the slider only hides on display),
 * less what is not a publication (peer reviews, errata...). Same title as the graph's, else the note's file name.
 */
export function mapWorksOf(index: GraphIndex, graph: WorkGraph): VectorWork[] {
	const works: WorkFile[] = graph.nodes.flatMap((node) => index.works.get(node.id) ?? []);
	return works.filter(isPublication).map((work) => ({
		id: work.id,
		title: displayedText(work.assertions, 'title') || (work.note ?? '').replace(/^.*\//, '').replace(/\.md$/, ''),
		abstract: displayedText(work.assertions, 'abstract'),
		note: work.note,
	}));
}

/** The same from the corpus alone; the plugin's own map shares the graph its views built (`MapController`). */
export async function mapWorks(index: GraphIndex, language: string, filters: GraphFilters, pause: () => Promise<void>): Promise<VectorWork[]> {
	return mapWorksOf(index, await buildWorkGraph(index, language, mapFilters(filters), pause));
}
