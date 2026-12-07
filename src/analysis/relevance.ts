import type { GraphNode, WorkGraph } from '../core/graphTypes';

/**
 * How much a work outside the vault matters to it: the order of the "Visible works" slider (the reading
 * list has its own score, `readingList.ts`). A plain sum of a few signals, the first one weighing most:
 * how many works of the vault cite the work.
 */

/** What is known of a work beyond the graph. */
export interface WorkInfo {
	year: number | null;
	/** OpenAlex ids of the works it cites. */
	references: string[];
}

export interface Suggestion {
	node: GraphNode;
	score: number;
}

/** Weights of the signals; a work of the vault citing the work counts 1. */
export const WEIGHTS = {
	citesVault: 0.5,
	/** Each work outside the vault citing it; at most OUTSIDE_MAX in all. */
	outsideCiter: 0.1,
	outsideMax: 1,
	/** Co-citation: this much when cited along with every work of the vault's core. */
	coCitation: 0.5,
	/** Recency: 0 for works RECENT_YEARS old or more, full for this year's. */
	recency: 0.2,
	recentYears: 30,
} as const;

const round = (n: number) => Math.round(n * 100) / 100;

/** The scores, unsorted, giving the hand back: a corpus has tens of thousands of works. */
export async function scoreSuggestionsSoftly(graph: WorkGraph, info: (node: GraphNode) => WorkInfo | null, thisYear: number, pause: () => Promise<void>): Promise<Suggestion[]> {
	const steps = suggestionSteps(graph, info, thisYear);
	let step = steps.next();
	while (!step.done) {
		await pause();
		step = steps.next();
	}
	return step.value;
}

function* suggestionSteps(graph: WorkGraph, info: (node: GraphNode) => WorkInfo | null, thisYear: number): Generator<void, Suggestion[]> {
	const byId = new Map(graph.nodes.map((n) => [n.id, n]));
	const vaultByOpenAlexId = new Map<string, GraphNode>();
	for (const n of graph.nodes) if (n.depth === 0 && n.openAlexId) vaultByOpenAlexId.set(n.openAlexId, n);

	const vaultCiters = new Map<string, Set<GraphNode>>();
	const citesVault = new Map<string, Set<GraphNode>>();
	const outsideCiters = new Map<string, number>();
	const add = (map: Map<string, Set<GraphNode>>, key: string, node: GraphNode) => {
		const set = map.get(key) ?? new Set<GraphNode>();
		set.add(node);
		map.set(key, set);
	};
	for (const edge of graph.edges) {
		yield;
		const from = byId.get(edge.source);
		const to = byId.get(edge.target);
		if (!from || !to || (to.depth === 0 && from.depth === 0)) continue;
		if (to.depth !== 0 && from.depth === 0) add(vaultCiters, to.id, from);
		else if (to.depth !== 0) outsideCiters.set(to.id, (outsideCiters.get(to.id) ?? 0) + 1);
		else add(citesVault, from.id, to);
	}
	const outside = graph.nodes.filter((n) => n.depth !== 0);
	const infos = new Map<string, WorkInfo | null>();
	// The references of a work outside the vault may name works of the vault
	// that the graph does not link to it (depth 2 not loaded).
	for (const n of outside) {
		yield;
		const known = info(n);
		infos.set(n.id, known);
		for (const ref of known?.references ?? []) {
			const cited = vaultByOpenAlexId.get(ref);
			if (cited) add(citesVault, n.id, cited);
		}
	}

	// Co-citation: the works cited by several works of the vault (its "core"),
	// cited along with the work by at least one work of the vault.
	const coreByCiter = new Map<GraphNode, number[]>();
	// Each work of the core by a number, so that a union of lists is counted with marks and not with sets.
	const core = new Map<string, number>();
	for (const [id, citers] of vaultCiters) {
		yield;
		if (citers.size < 2) continue;
		const k = core.size;
		core.set(id, k);
		for (const citer of citers) {
			// Pushed, and not copied: this list reaches thousands for a corpus.
			const list = coreByCiter.get(citer);
			if (list) list.push(k);
			else coreByCiter.set(citer, [k]);
		}
	}
	/** The last work for which each work of the core was counted. */
	const counted = new Uint32Array(core.size);
	let turn = 0;

	const suggestions: Suggestion[] = [];
	for (const node of outside) {
		yield;
		const citers = vaultCiters.get(node.id);
		const own = core.get(node.id);
		let coCited = 0;
		if (citers?.size === 1) {
			// Most works: one citer, whose list names each work once and not this one (it is not of the core).
			for (const citer of citers) coCited = coreByCiter.get(citer)?.length ?? 0;
		} else if (citers) {
			turn++;
			if (own !== undefined) counted[own] = turn;
			for (const citer of citers) {
				for (const k of coreByCiter.get(citer) ?? []) {
					if (counted[k] === turn) continue;
					counted[k] = turn;
					coCited++;
				}
			}
		}
		const known = infos.get(node.id) ?? null;
		const year = known?.year ?? (node.entry?.year ? Number.parseInt(node.entry.year, 10) || null : null);
		const cites = [...(citesVault.get(node.id) ?? [])];
		const others = outsideCiters.get(node.id) ?? 0;
		const age = year === null ? null : thisYear - year;
		const coreSize = core.size - (own === undefined ? 0 : 1);
		const score =
			(citers?.size ?? 0) +
			WEIGHTS.citesVault * cites.length +
			Math.min(WEIGHTS.outsideMax, WEIGHTS.outsideCiter * others) +
			(coreSize > 0 ? (WEIGHTS.coCitation * coCited) / coreSize : 0) +
			(age === null ? 0 : WEIGHTS.recency * Math.min(1, Math.max(0, 1 - age / WEIGHTS.recentYears)));
		suggestions.push({ node, score: round(score) });
	}
	return suggestions;
}
