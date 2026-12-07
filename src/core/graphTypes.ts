/**
 * The shape of a displayed graph, as the reused modules (`relevance.ts`,
 * `search.ts`) read it, built from the knowledge graph by the graph view.
 */

export interface GraphNode {
	/** The note's path, or a work's id. */
	id: string;
	depth: 0 | 1;
	/** The note of the work, if it has one. */
	file: { path: string } | null;
	doi: string | null;
	openAlexId: string | null;
	/** Short label, such as "Bourgeois et al., 2016". */
	label: string;
	title: string;
	/** Number of works of the graph that cite this one. */
	citedBy: number;
	/** In the cited-by graph: how many works of the vault this work outside it cites. */
	cites?: number;
	/** For a work known only from a reference list: the entry as written, and its year. */
	entry?: { text: string; year: string };
	year?: number | null;
	/** The sources that say what this work is. */
	sources?: string[];
	/** How many works cite it in all, as a catalogue said it and when: shown, never scored (owner, 2026-11-10). */
	citedByText?: string | null;
	/** A ghost with neither note nor abstract: its place on the map stands on its title alone, and it is drawn paler there. */
	thin?: boolean;
}

export interface GraphEdge {
	/** Id of the citing work. */
	source: string;
	/** Id of the cited work. */
	target: string;
}

export interface WorkGraph {
	nodes: GraphNode[];
	edges: GraphEdge[];
	/** Works left out because of the node limit. */
	leftOut: number;
}
