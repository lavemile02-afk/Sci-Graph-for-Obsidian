import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GraphIndex } from '../src/core/graphIndex';
import { Assertion, WorkFile } from '../src/core/model';
import type { GraphNode, WorkGraph } from '../src/core/graphTypes';
import { AdaptiveBudget } from '../src/views/graph/budget';
import { spacedMarks } from '../src/views/graph/timeAxisMarks';
import { refreshNodes, SceneNode } from '../src/views/graph/sceneNode';
import { buildWorkGraph, defaultFilters, graphKey, percentForCount, relevanceOrder, shownOf, subgraph, visibleIds, withoutIsolated } from '../src/views/graph/graphModel';
import { LayoutLoop, LayoutMessage, LayoutUpdate } from '../src/workers/layout';

let n = 0;
const value = (predicate: string, v: string | number | string[], source = 'bibliography'): Assertion => ({ id: `a${++n}`, predicate, value: v, source, episode: 'ep', status: 'suggested', recorded: 'r' });
const cite = (to: string, source = 'bibliography', status: Assertion['status'] = 'suggested'): Assertion => ({ id: `a${++n}`, predicate: 'cites', object: `work:${to}`, source, episode: 'ep', status, recorded: 'r', reference: `r${n}` });

function work(id: string, note: string | null, assertions: Assertion[] = [], more: Partial<WorkFile> = {}): WorkFile {
	return { schema_version: 3, id, born_in: 'ep', redirect: null, note, external_ids: [], references: [], user_text: '', assertions: [value('title', `Title ${id}`), value('issued', 2000), ...assertions], ...more };
}

function indexOf(works: WorkFile[]): GraphIndex {
	const index = new GraphIndex();
	for (const w of works) index.put(w);
	return index;
}

const corpus = () => indexOf([
	work('a', 'A.md', [cite('g1'), cite('g2'), cite('b')]),
	work('b', 'B.md', [cite('g1'), cite('g3')]),
	work('g1', null),
	work('g2', null),
	work('g3', null, [cite('a')]),
	work('g4', null),
]);

test('the graph has the works and citations of the index, redirects followed', async () => {
	const index = indexOf([work('a', 'A.md', [cite('old')]), work('old', null, [], { redirect: 'new' }), work('new', null)]);
	const graph = await buildWorkGraph(index, 'en');
	assert.deepEqual(graph.nodes.map((x) => x.id).sort(), ['a', 'new']);
	assert.deepEqual(graph.edges.map((e) => [e.source, e.target]), [['a', 'new']]);
	assert.equal(graph.nodes.find((x) => x.id === 'new')?.citedBy, 1);
});

test('a work without citations is left out by the minimum, a note never', async () => {
	const graph = await buildWorkGraph(corpus(), 'en');
	assert.equal(graph.nodes.some((x) => x.id === 'g4'), false);
	const two = await buildWorkGraph(corpus(), 'en', { ...defaultFilters(), minCitations: 2 });
	assert.deepEqual(two.nodes.map((x) => x.id).sort(), ['a', 'b', 'g1']);
});

test('citations are filtered by their source and status; works by what says something of them', async () => {
	const index = indexOf([work('a', 'A.md', [cite('g1', 'bibliography'), cite('g2', 'openalex'), cite('g3', 'bibliography', 'established')]), work('g1', null), work('g2', null), work('g3', null)]);
	const bySource = await buildWorkGraph(index, 'en', { ...defaultFilters(), edgeSources: { openalex: false } });
	assert.deepEqual(bySource.nodes.map((x) => x.id).sort(), ['a', 'g1', 'g3']);
	const byStatus = await buildWorkGraph(index, 'en', { ...defaultFilters(), statuses: { suggested: false, established: true } });
	assert.deepEqual(byStatus.nodes.map((x) => x.id).sort(), ['a', 'g3']);
	const ofWorks = await buildWorkGraph(index, 'en', { ...defaultFilters(), workSources: { bibliography: false } });
	assert.deepEqual(ofWorks.nodes.map((x) => x.id), ['a']);
});

// ----- Decision 40 -----

const NODE = (id: string, depth: 0 | 1, year: number | null = 2000): GraphNode => ({ id, depth, file: depth === 0 ? { path: id } : null, doi: null, openAlexId: null, label: id, title: id, citedBy: 0, year });
const big = (): WorkGraph => ({
	nodes: [NODE('f1', 0), NODE('f2', 0), ...['z', 'y', 'x', 'w'].map((id) => NODE(id, 1))],
	edges: [['f1', 'z'], ['f2', 'z'], ['f1', 'y'], ['x', 'f1']].map(([source, target]) => ({ source: source ?? '', target: target ?? '' })),
	leftOut: 0,
});

test('works outside the folder are ranked by relevance, both directions, ties by id', async () => {
	const order = await relevanceOrder(big(), undefined, 2026);
	assert.equal(order[0], 'z', 'cited by two works of the folder');
	assert.equal(order[1], 'y', 'cited by one');
	assert.equal(order[2], 'x', 'cites one');
	assert.equal(order[3], 'w', 'linked to none');
	assert.deepEqual(await relevanceOrder(big(), undefined, 2026), order, 'the same at every run');
	const tied: WorkGraph = { nodes: [NODE('f', 0), NODE('b', 1), NODE('a', 1), NODE('c', 1)], edges: [], leftOut: 0 };
	assert.deepEqual(await relevanceOrder(tied, undefined, 2026), ['a', 'b', 'c']);
});

test('0 % is the folder alone, 100 % is everything, and raising it only adds', async () => {
	const graph = big();
	const order = await relevanceOrder(graph, undefined, 2026);
	assert.deepEqual([...visibleIds(graph, order, 0)].sort(), ['f1', 'f2']);
	assert.equal(visibleIds(graph, order, 100).size, graph.nodes.length);
	let before = visibleIds(graph, order, 0);
	for (let p = 5; p <= 100; p += 5) {
		const now = visibleIds(graph, order, p);
		for (const id of before) assert.ok(now.has(id), `${id} leaves at ${p} %`);
		before = now;
	}
	assert.ok(visibleIds(graph, order, 25).has('z'), 'the most relevant first');
});

test('the default position shows about the works asked for', async () => {
	const graph = big();
	const order = await relevanceOrder(graph, undefined, 2026);
	assert.equal(percentForCount(graph, order, 4), 50);
	assert.equal(percentForCount(graph, order, 1), 0, 'never below the folder');
	assert.equal(percentForCount(graph, order, 100), 100);
});

test('works without citations can be hidden', () => {
	const graph = big();
	assert.ok(graph.nodes.some((x) => x.id === 'w'));
	assert.equal(withoutIsolated(graph).nodes.some((x) => x.id === 'w'), false);
});

test('a graph is identified by its works and citations', () => {
	assert.equal(graphKey(big()), graphKey(big()));
	assert.notEqual(graphKey(big()), graphKey(subgraph(big(), new Set(['f1', 'f2', 'z']))));
	const later = { ...big(), nodes: big().nodes.map((x) => ({ ...x, year: 2001 })) };
	assert.equal(graphKey(later), graphKey(big()), 'a year moves nothing');
	assert.notEqual(graphKey(later, true), graphKey(big(), true), 'but in the chronological style');
});

test('works already drawn take what is now said of them', () => {
	const drawn = big().nodes.map((data) => ({ data, radius: 0 }) as unknown as SceneNode);
	const renamed: string[] = [];
	const same = new Map(drawn.map((d) => [d.data.id, d.data]));
	assert.equal(refreshNodes(drawn, same, (d) => renamed.push(d.data.id)), false);
	const retitled = new Map(same).set('z', { ...NODE('z', 0), title: 'New', label: 'New' });
	assert.equal(refreshNodes(drawn, retitled, (d) => renamed.push(d.data.label)), true);
	assert.deepEqual(renamed, ['New']);
	assert.equal(drawn.find((d) => d.data.id === 'z')?.radius, 8, 'a ghost that got its note is drawn as one');
});

// ----- The layout -----

function loop(): { handle: (m: LayoutMessage) => void; run: () => LayoutUpdate[] } {
	const queue: (() => void)[] = [];
	const out: LayoutUpdate[] = [];
	const l = new LayoutLoop((u) => out.push(u), { setTimeout: (fn) => queue.push(fn), clearTimeout: () => undefined, now: () => 0 });
	return {
		handle: (m) => l.handle(m),
		run: () => {
			for (let i = 0; i < 400 && queue.length > 0; i++) queue.shift()?.();
			return out;
		},
	};
}

const FORCES = { repel: 90, linkDistance: 60 };

test('works arrive and leave while the layout goes on, from where everything is', () => {
	const l = loop();
	l.handle({
		type: 'start', graph: 1, alpha: 0.01, forces: FORCES,
		nodes: [{ x: 10, y: 20, depth: 0, radius: 8, year: 2000 }, { x: -50, y: 70, depth: 1, radius: 4, year: 2000 }],
		links: [{ source: 0, target: 1, inVault: false }], style: 'chronological',
	});
	const first = l.run();
	const count = first.length;
	const before = first[count - 1]?.positions ?? new Float32Array();
	l.handle({ type: 'patch', add: [{ x: 12, y: 22, depth: 1, radius: 4, year: 2000 }], links: [{ source: 0, target: 2, inVault: false }], on: [], off: [], alpha: 0.3 });
	const updates = l.run();
	const firstAfter = updates[count]?.positions ?? new Float32Array();
	assert.equal(firstAfter.length, 6, 'the new work takes the next place');
	const moved = updates[updates.length - 1]?.positions ?? new Float32Array();
	assert.notEqual(moved[0], before[0], 'those already there move too');
});

test('a work that leaves stops taking part, and one that comes back starts where it is told', () => {
	const l = loop();
	l.handle({ type: 'start', graph: 1, alpha: 0.5, forces: FORCES, style: 'chronological', links: [], nodes: [{ x: 0, y: 0, depth: 0, radius: 8, year: 2000 }, { x: 40, y: 0, depth: 1, radius: 4, year: 2000 }] });
	l.run();
	l.handle({ type: 'patch', add: [], links: [], on: [], off: [1], alpha: 0.5 });
	const out = l.run();
	const at = out[out.length - 1]?.positions ?? new Float32Array();
	const left = [at[2], at[3]];
	const later = out[out.length - 2]?.positions ?? new Float32Array();
	assert.deepEqual([later[2], later[3]], left, 'it stays where it went out');
	// Told to start next to where it left (a place inside its column: elsewhere the timeline would bring it in).
	const told = { x: (left[0] ?? 0) + 5, y: (left[1] ?? 0) - 5 };
	l.handle({ type: 'patch', add: [], links: [], on: [{ index: 1, ...told }], off: [], alpha: 0.01 });
	const back = l.run();
	assert.ok(Math.hypot((back[back.length - 1]?.positions[2] ?? 0) - told.x, (back[back.length - 1]?.positions[3] ?? 0) - told.y) < 80);
});

test('the budget starts near 100 a second, and grows while frames are quick', () => {
	const quick = new AdaptiveBudget();
	let now = 0;
	let works = 0;
	for (let i = 0; i < 60; i++) works += quick.take((now += 16));
	assert.ok(works >= 80 && works < 500, String(works));
	assert.ok(quick.rate > 100);
});

test('the budget goes down when the arrivals make the frame slow, never to nothing', () => {
	const slow = new AdaptiveBudget();
	let now = 0;
	for (let i = 0; i < 60; i++) {
		slow.took(30);
		slow.take((now += 50));
	}
	assert.ok(slow.rate < 100, String(slow.rate));
	for (let i = 0; i < 2000; i++) {
		slow.took(40);
		slow.take((now += 80));
	}
	assert.equal(slow.rate >= 20, true, 'never to nothing');
});

test('the budget does not go down when the frame is slow for another reason', () => {
	const budget = new AdaptiveBudget();
	let now = 0;
	for (let i = 0; i < 200; i++) {
		budget.took(2);
		budget.take((now += 50));
	}
	assert.ok(budget.rate > 1000, `drawing is what costs, arrivals are cheap: ${budget.rate}`);
});

test('the count of a work says what is shown when it is not all', () => {
	assert.equal(shownOf(864, 343), '864 (343 shown)');
	assert.equal(shownOf(5, 5), '5');
});

test('the labels of the axis stay apart on screen, round years first', () => {
	const marks = [{ at: 0, rank: 0 }, { at: 30, rank: 3 }, { at: 60, rank: 0 }, { at: 200, rank: 1 }];
	assert.deepEqual([...spacedMarks(marks, 1, 72)].sort(), [1, 3]);
	assert.equal(spacedMarks(marks, 10, 72).size, 4, 'zoomed in, all of them');
});
