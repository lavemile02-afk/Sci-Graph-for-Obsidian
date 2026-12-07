import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GraphEdge, GraphNode, WorkGraph } from '../src/core/graphTypes';
import { scoreSuggestionsSoftly, WEIGHTS, WorkInfo } from '../src/analysis/relevance';

const node = (id: string, depth: 0 | 1, openAlexId: string | null = null): GraphNode => ({
	id,
	depth,
	file: null,
	doi: null,
	openAlexId,
	label: id,
	title: '',
	citedBy: 0,
});
const edge = (source: string, target: string): GraphEdge => ({ source, target });

// Three works of the vault; A cites X, Y and Z, B cites X and Y, C cites X;
// W (outside) cites the vault's work A and is cited by no one.
const graph: WorkGraph = {
	nodes: [node('A', 0, 'WA'), node('B', 0, 'WB'), node('C', 0, 'WC'), node('X', 1), node('Y', 1), node('Z', 1), node('W', 1), node('V', 1)],
	edges: [edge('A', 'X'), edge('B', 'X'), edge('C', 'X'), edge('A', 'Y'), edge('B', 'Y'), edge('A', 'Z'), edge('A', 'B'), edge('X', 'V'), edge('Y', 'V')],
	leftOut: 0,
};
const infos: Record<string, WorkInfo> = {
	W: { year: 2024, references: ['WA', 'WB', 'W999'] },
	Z: { year: 1990, references: [] },
};

const scored = async () => (await scoreSuggestionsSoftly(graph, (n) => infos[n.id] ?? null, 2026, () => Promise.resolve())).sort((a, b) => b.score - a.score);

test('scores first the works most cited by the vault, and only works outside it', async () => {
	const ranked = await scored();
	assert.deepEqual(
		ranked.map((s) => s.node.id),
		['X', 'Y', 'Z', 'W', 'V'],
	);
	assert.ok(ranked.every((s) => s.node.depth !== 0));
});

// The order of the "Visible works" slider must stay what it was before the reading list.
test('each signal weighs what it did', async () => {
	const by = new Map((await scored()).map((s) => [s.node.id, s.score]));
	// Z: one citer, co-cited with both core works (0.5), published 1990 (no recency).
	assert.equal(by.get('Z'), 1.5);
	// W: cites two works of the vault (1), 2024 (0.19).
	assert.equal(by.get('W'), 1.19);
	// V: two citers outside the vault.
	assert.equal(by.get('V'), 0.2);
});

test('the co-citation of many works is that of the union of their citers\' core works', async () => {
	let seed = 7;
	const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const nodes = Array.from({ length: 220 }, (_, i) => ({ id: `w${i}`, depth: i < 20 ? 0 : 1 })) as unknown as Parameters<typeof scoreSuggestionsSoftly>[0]['nodes'];
	const keys = new Set(Array.from({ length: 700 }, () => `w${random(20)} w${20 + random(200)}`));
	const edges = [...keys].map((k) => ({ source: k.split(' ')[0] as string, target: k.split(' ')[1] as string }));
	const citers = new Map<string, string[]>();
	for (const e of edges) citers.set(e.target, [...(citers.get(e.target) ?? []), e.source]);
	const core = [...citers].filter(([, c]) => c.length >= 2).map(([id]) => id);
	const out = await scoreSuggestionsSoftly({ nodes, edges, leftOut: 0 }, () => null, 2026, () => Promise.resolve());
	assert.ok(core.length > 50 && out.some((s) => citers.get(s.node.id)?.length === 1));
	for (const { node, score } of out) {
		const own = citers.get(node.id) ?? [];
		const together = core.filter((id) => id !== node.id && citers.get(id)?.some((c) => own.includes(c))).length;
		const size = core.length - (core.includes(node.id) ? 1 : 0);
		assert.equal(score, Math.round((own.length + (WEIGHTS.coCitation * together) / size) * 100) / 100, node.id);
	}
});
