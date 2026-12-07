import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onSide } from '../src/views/graph/graphModel';
import { defaultGraphState, graphStateFrom } from '../src/views/graph/graphHost';
import { appearOrder, cloudGrid, cloudTexels, LOD, lodAlpha, lodAt, mapBudget, MAP_POINTS, tieOf } from '../src/views/graph/mapDetail';

test('the fewer works on screen, the more of each is drawn', () => {
	assert.deepEqual(lodAt(25000, 1), { share: 1, size: 1, cloud: 0 });
	const subtle = lodAt(32000, 1);
	assert.ok(subtle.share > 0.85 && subtle.cloud < 0.1);
	const far = lodAt(150000, 1);
	assert.ok(far.share < 0.1 && far.size === 0.5 && far.cloud > 0.5);
	assert.deepEqual(lodAt(150000, 8), { share: 1, size: 1, cloud: 0 });
	// "Points before zooming" says how many are drawn.
	assert.ok(Math.abs(lodAt(150000, 1, 2 * LOD.budget).share - 2 * far.share) < 1e-9);
	assert.equal(lodAt(150000, 1, mapBudget('all')).share, 1);
	assert.equal(lodAt(150000, 1, mapBudget('all')).cloud, 0);
});

test('every choice of points is a count, and a value that is none gives the default', () => {
	assert.ok(Object.keys(MAP_POINTS).every((choice) => mapBudget(choice) > 0));
	assert.equal(mapBudget('15000'), 15000);
	assert.equal(mapBudget(''), LOD.budget);
});

test('the most cited work appears first, and every work is drawn at a share of 1', () => {
	const turn = appearOrder([1, 9, 0, 1], [2, 0, 0, 1]);
	assert.deepEqual([...turn], [0.5, 0, 0.75, 0.25]);
	assert.ok([...turn].every((t) => lodAlpha(t, 1) === 1));
	assert.equal(lodAlpha(0.75, 0.25), 0);
	assert.notEqual(tieOf('a'), tieOf('b'));
});

test('a cloud has the colour of its works where they are, and nothing far from them', () => {
	const grid = cloudGrid([10, 10, 10.5, 10, -5, 0], [0xff0000, 0xff0000, 0x00ff00], 30, 30);
	const texels = cloudTexels(grid);
	const at = (x: number, y: number) => [...texels.subarray(4 * (30 * y + x), 4 * (30 * y + x) + 4)];
	const [r, g, b, a] = at(10, 10) as [number, number, number, number];
	// Premultiplied, and the work outside the grid left out.
	assert.ok(a > 0 && r === a && g === 0 && b === 0);
	assert.deepEqual(at(25, 25), [0, 0, 0, 0]);
});

test('"Cited" and "Citing" keep the notes and the works on their side of them', () => {
	const node = (id: string, depth: 0 | 1) => ({ id, depth, file: null, doi: null, openAlexId: null, label: id, title: id, citedBy: 0 });
	const edge = (source: string, target: string) => ({ source, target });
	const graph = { nodes: [node('note', 0), node('cited', 1), node('citing', 1), node('both', 1), node('other', 1)], edges: [edge('note', 'cited'), edge('citing', 'note'), edge('note', 'both'), edge('both', 'note'), edge('citing', 'other')], leftOut: 0 };
	const all = new Set(graph.nodes.map((n) => n.id));
	assert.deepEqual([...onSide(graph, 'cited', all)], ['note', 'cited', 'both']);
	assert.deepEqual([...onSide(graph, 'citing', all)], ['note', 'citing', 'both']);
	assert.equal(onSide(graph, 'both', all), all);
	// What the slider hides stays hidden.
	assert.deepEqual([...onSide(graph, 'cited', new Set(['note', 'citing']))], ['note']);
});

test('the side is remembered, and an unknown one is left out', () => {
	assert.equal(graphStateFrom({ side: 'citing' }).side, 'citing');
	assert.equal(graphStateFrom({ side: 'gone' as never }).side, defaultGraphState().side);
});
