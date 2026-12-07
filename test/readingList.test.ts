import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterReadingList, rankReadingList, removedIds } from '../src/analysis/readingList';
import type { GraphEdge, GraphNode, WorkGraph } from '../src/core/graphTypes';

const node = (id: string, depth: 0 | 1, year: number | null = null): GraphNode => ({ id, depth, file: null, doi: null, openAlexId: null, label: id, title: '', citedBy: 0, year });
const edge = (source: string, target: string): GraphEdge => ({ source, target });

// A, B, C are notes. `both` is cited by A and cites B; `old`, `new` and `unknown` are each cited by one note;
// `top` is cited by all three; `alone` is linked to works without a note only.
const graph: WorkGraph = {
	nodes: [node('A', 0), node('B', 0), node('C', 0), node('top', 1, 1990), node('both', 1, 2001), node('old', 1, 1980), node('new', 1, 2020), node('unknown', 1), node('citer', 1, 2024), node('alone', 1)],
	edges: [
		edge('A', 'top'), edge('B', 'top'), edge('C', 'top'),
		edge('A', 'both'), edge('both', 'B'),
		edge('A', 'old'), edge('A', 'unknown'), edge('A', 'new'),
		edge('citer', 'C'),
		edge('A', 'B'), edge('top', 'alone'),
	],
	leftOut: 0,
};
const ids = (rows: { node: GraphNode }[]) => rows.map((r) => r.node.id);

test('scores the notes citing a work plus the notes it cites, then year and id', async () => {
	const rows = await rankReadingList(graph, () => true);
	// `alone` is linked to no note and notes are not listed; among scores of 1, recent first, unknown last.
	assert.deepEqual(ids(rows), ['top', 'both', 'citer', 'new', 'old', 'unknown']);
	assert.deepEqual(rows.map((r) => r.score), [3, 2, 1, 1, 1, 1]);
	assert.deepEqual([ids(rows[1]!.citedBy.map((n) => ({ node: n }))), rows[1]!.cites.map((n) => n.id)], [['A'], ['B']]);
});

test('equal score and year go by id', async () => {
	const tied: WorkGraph = { nodes: [node('A', 0), node('z', 1), node('m', 1)], edges: [edge('A', 'z'), edge('A', 'm')], leftOut: 0 };
	assert.deepEqual(ids(await rankReadingList(tied, () => true)), ['m', 'z']);
});

test('a side ranks by what it names, not by the sum', async () => {
	const two: WorkGraph = {
		nodes: [node('A', 0), node('B', 0), node('C', 0), node('popular', 1), node('citing', 1)],
		edges: [edge('A', 'popular'), edge('B', 'popular'), edge('C', 'popular'), edge('popular', 'A'), edge('citing', 'A'), edge('citing', 'B')],
		leftOut: 0,
	};
	const rows = await rankReadingList(two, () => true);
	assert.deepEqual(ids(rows), ['popular', 'citing']);
	assert.deepEqual(ids(filterReadingList(rows, 'citing', null)), ['citing', 'popular']);
	assert.deepEqual(ids(filterReadingList(rows, 'cited', null)), ['popular']);
});

test('the filters hide rows and leave the scores', async () => {
	const rows = await rankReadingList(graph, () => true);
	assert.deepEqual(ids(filterReadingList(rows, 'cited', null)), ['top', 'both', 'new', 'old', 'unknown']);
	assert.deepEqual(ids(filterReadingList(rows, 'citing', null)), ['both', 'citer']);
	assert.deepEqual(ids(filterReadingList(rows, 'all', 2001)), ['both', 'citer', 'new']);
	assert.equal(filterReadingList(rows, 'citing', null)[0]?.score, 2);
});

test('a removed work leaves the list, also once merged into another', async () => {
	const removed = removedIds([{ id: 'former' }, { id: 'old' }, { id: 'gone' }], (id) => (id === 'former' ? 'top' : id === 'gone' ? null : id));
	assert.deepEqual([...removed].sort(), ['gone', 'old', 'top']);
	assert.deepEqual(ids(await rankReadingList(graph, (id) => !removed.has(id))), ['both', 'citer', 'new', 'unknown']);
});
