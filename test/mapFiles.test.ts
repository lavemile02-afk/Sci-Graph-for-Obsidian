import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleEdges, encodeBundles, positionsKey } from '../src/analysis/edgeBundles';
import {
	buildMapData,
	MapRegion,
	parseMapInfo,
	parseNames,
	parsePositions,
	parseRegionLabels,
	parseRegions,
	readMapBundles,
	roundedPositions,
	serializeMapInfo,
	serializeNames,
	serializePositions,
	serializeRegionLabels,
	serializeRegions,
} from '../src/analysis/mapFiles';

const INFO = { schema_version: 4, model: 'potion-base-8m-3f2a9c1e', vector: 'passages-mean', umap: { neighbors: 15, min_dist: 0.05, metric: 'cosine', seed: 42, epochs: 200 }, computed: '2026-11-14T23:04:09Z', works: 3, levels: 2 };

const POSITIONS = 'id\tx\ty\na\t1.0000\t2.0000\nb\t-1.5000\t0.2500\nc\t3.1234\t-4.0000\n';
const LABELS = 'id\tl0\tl1\na\t0\t1\nb\t0\t0\nc\t1\t-\n';
const REGIONS: MapRegion[][] = [
	[
		{ n: 0, works: 2, x: 0, y: 1, parent: -1, name: 'peat · peatland', terms: ['peat', 'peatland'] },
		{ n: 1, works: 1, x: 3, y: -4, parent: -1, name: 'cell · structure', terms: ['cell', 'structure'] },
	],
	[
		{ n: 0, works: 1, x: -1.5, y: 0.25, parent: 0, name: 'water table', terms: ['water table'] },
		{ n: 1, works: 1, x: 1, y: 2, parent: 0, name: 'methane', terms: ['methane'] },
	],
];

test('the map files are read back as they were written', () => {
	assert.deepEqual(parseMapInfo(serializeMapInfo(INFO)), INFO);
	const positions = parsePositions(POSITIONS);
	assert.ok(positions);
	assert.deepEqual(positions.ids, ['a', 'b', 'c']);
	assert.equal(serializePositions(positions), POSITIONS);
	const labels = parseRegionLabels(LABELS);
	assert.ok(labels);
	assert.deepEqual([...(labels.levels[1] ?? [])], [1, 0, -1]);
	assert.equal(serializeRegionLabels(labels), LABELS);
	assert.deepEqual(parseRegions(serializeRegions(REGIONS)), REGIONS);
	const names = [{ name: 'Peat hydrology', level: 1, anchors: ['a'], recorded: '2026-11-14T23:04:09Z', from: 'user' }];
	assert.deepEqual(parseNames(serializeNames(names)), names);
	assert.ok(serializeNames(names).startsWith('{\n\t"schema_version": 4,'));
});

test('damaged files read as null; a bad line or value is skipped, not fatal', () => {
	assert.equal(parsePositions('x\ty\n1\t2\n'), null);
	assert.equal(parseRegionLabels('id\tlevel0\na\t0\n'), null);
	assert.equal(parseRegions('{"n": 0}'), null);
	assert.equal(parseRegions('[[{"n": 0, "x": 1'), null);
	assert.equal(parseNames('[]'), null);
	assert.equal(parseMapInfo('{"model": "x"}'), null);
	// Windows line ends, a BOM, a line with a missing number and one with text instead of a number.
	const positions = parsePositions('\uFEFFid\tx\ty\r\na\t1\t2\r\nb\t3\r\nc\tx\t1\r\nd\t-1e-3\t0\r\n');
	assert.deepEqual(positions?.ids, ['a', 'd']);
	assert.deepEqual([...(parseRegionLabels('id\tl0\na\t?\nb\t\nc\t2\n')?.levels[0] ?? [])], [-1, -1, 2]);
	// A region without a centre is skipped; a name without anchors too.
	assert.deepEqual(parseRegions('[[{"n": 0, "x": 1, "y": 2}, {"n": 1}]]')?.[0]?.map((r) => r.n), [0]);
	assert.deepEqual(parseNames('{"names": [{"name": "A", "level": 0}, {"name": "B", "level": 0, "anchors": ["a"]}]}')?.map((n) => n.name), ['B']);
});

test('the map keeps the placed works the corpus knows, and their regions', () => {
	const positions = parsePositions(POSITIONS);
	assert.ok(positions);
	const map = buildMapData({ info: INFO, positions, labels: parseRegionLabels(LABELS), regions: REGIONS, names: null }, (id) => id !== 'b');
	assert.deepEqual(map.ids, ['a', 'c']);
	assert.equal(map.index.get('c'), 1);
	assert.deepEqual([...map.xy], [1, 2, Math.fround(3.1234), -4]);
	assert.deepEqual([...(map.levels[0]?.labels ?? [])], [0, 1]);
	assert.deepEqual([...(map.levels[1]?.labels ?? [])], [1, -1]);
	assert.equal(map.levels[0]?.regions.get(1)?.name, 'cell · structure');
	// A label naming a region regions.json does not list is no region; a work regions.tsv does not list is in none.
	const odd = buildMapData({ info: null, positions, labels: parseRegionLabels('id\tl0\na\t7\n'), regions: [REGIONS[0] ?? []], names: null });
	assert.deepEqual([...(odd.levels[0]?.labels ?? [])], [-1, -1, -1]);
	// Without regions, the map still has its places.
	assert.equal(buildMapData({ info: null, positions, labels: null, regions: null, names: null }).levels.length, 0);
});

test('a user name goes to the region of its level that holds most of its anchors; later names win', () => {
	const positions = parsePositions(POSITIONS);
	assert.ok(positions);
	const names = [
		{ name: 'Wet ground', level: 0, anchors: ['a', 'b', 'c'], recorded: '', from: 'user' },
		{ name: 'Lost', level: 1, anchors: ['gone-1', 'gone-2'], recorded: '', from: 'user' },
		{ name: 'Peat', level: 0, anchors: ['b', 'zzz'], recorded: '', from: 'v3' },
		{ name: 'Too deep', level: 5, anchors: ['a'], recorded: '', from: 'user' },
	];
	const map = buildMapData({ info: null, positions, labels: parseRegionLabels(LABELS), regions: REGIONS, names });
	assert.equal(map.levels[0]?.regions.get(0)?.name, 'Peat');
	assert.equal(map.levels[0]?.regions.get(1)?.name, 'cell · structure');
	assert.equal(map.levels[1]?.regions.get(0)?.name, 'water table');
	// The regions of the file are not changed by the names laid over them.
	assert.equal(REGIONS[0]?.[0]?.name, 'peat · peatland');
});

test('the bundles are read for the positions of the file, and refused for others', async () => {
	const xy = new Float32Array([0, 0, 10, 0, 0, 10, 10, 10, 5, 5]);
	const text = serializePositions({ ids: ['a', 'b', 'c', 'd', 'e'], xy });
	const positions = parsePositions(text);
	assert.ok(positions);
	const bundles = await bundleEdges(roundedPositions(xy), new Uint32Array([0, 3, 1, 2]), { grid: 32, cycles: 1, advect: 1 });
	const bytes = encodeBundles(bundles, positionsKey(roundedPositions(xy)));
	// Only some works known: the key is still that of the whole file.
	const map = buildMapData({ info: null, positions, labels: null, regions: null, names: null }, (id) => id !== 'e');
	const read = await readMapBundles(bytes, map);
	assert.ok(read);
	assert.equal(read.offsets.length, bundles.offsets.length);
	const moved = parsePositions(text.replace('5.0000\t5.0000', '5.0000\t5.0001'));
	assert.ok(moved);
	assert.equal(await readMapBundles(bytes, buildMapData({ info: null, positions: moved, labels: null, regions: null, names: null })), null);
	assert.equal(await readMapBundles(bytes.slice(0, 30), map), null);
	// Rounded as the file writes them, the positions give the key back.
	assert.equal(positionsKey(roundedPositions(new Float32Array([1.23456789, -2.5]))), positionsKey(parsePositions('id\tx\ty\na\t1.2346\t-2.5000\n')?.xy ?? new Float32Array()));
});

test('a position that rounds to a negative zero keeps the key of the file it is written to', () => {
	const xy = roundedPositions(new Float32Array([-0.00001, 2.5]));
	const read = parsePositions(serializePositions({ ids: ['a'], xy }));
	assert.equal(positionsKey(xy), positionsKey(read?.xy ?? new Float32Array()));
});
