import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleEdges, decodeBundles, positionsKey } from '../src/analysis/edgeBundles';
import { computeFullMap } from '../src/analysis/mapCompute';
import { orderedLinks } from '../src/analysis/mapStrings';
import { buildMapData, MapFiles, parsePlacedTexts } from '../src/analysis/mapFiles';
import { canUndo, MapHost, MapService, mapModelKey, MAX_PLACED, readMapFiles, undoMap } from '../src/analysis/mapService';
import type { VectorWork } from '../src/analysis/vectorService';
import type { FileSystem } from '../src/core/store';

const DIMS = 8;
const PER_CLUSTER = 30;
const THEMES = ['peat water methane', 'neural network training', 'galaxy redshift survey'];

/** A folder in memory. */
function memory(): FileSystem & { files: Map<string, string | Uint8Array> } {
	const files = new Map<string, string | Uint8Array>();
	const folders = new Set<string>();
	return {
		files,
		exists: async (p) => files.has(p) || folders.has(p),
		read: async (p) => String(files.get(p)),
		write: async (p, d) => void files.set(p, d),
		readBinary: async (p) => {
			const d = files.get(p) as Uint8Array;
			return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer;
		},
		writeBinary: async (p, d) => void files.set(p, Uint8Array.from(d)),
		replace: async (from, to) => {
			files.set(to, files.get(from) as string | Uint8Array);
			files.delete(from);
		},
		remove: async (p) => void files.delete(p),
		mkdir: async (p) => void folders.add(p),
		list: async (p) => [...files.keys()].filter((f) => f.startsWith(`${p}/`) && !f.slice(p.length + 1).includes('/')),
	};
}

/** Small deterministic noise in [-0.5, 0.5). */
function noise(seed: number): number {
	const x = Math.sin(seed * 12.9898) * 43758.5453;
	return x - Math.floor(x) - 0.5;
}

/** Three clusters of works around three distant centres. */
function corpus(): { works: VectorWork[]; vectors: Map<string, Float32Array> } {
	const works: VectorWork[] = [];
	const vectors = new Map<string, Float32Array>();
	THEMES.forEach((theme, c) => {
		for (let i = 0; i < PER_CLUSTER; i++) {
			const id = `w${c}-${String(i).padStart(2, '0')}`;
			works.push({ id, title: `${theme} study ${i}`, abstract: theme, note: null });
			vectors.set(id, Float32Array.from({ length: DIMS }, (_, d) => (d === c * 2 || d === c * 2 + 1 ? 5 : 0) + noise(c * 1000 + i * 10 + d)));
		}
	});
	return { works, vectors };
}

const MODEL = 'test-model-00000000';

function setup() {
	const fs = memory();
	const { works, vectors } = corpus();
	const citations: [string, string][] = works.slice(1).map((w, i) => [w.id, (works[i] as VectorWork).id]);
	/** The works read from their title and abstract, all of them here; the key stands for the hash of that text. */
	const textKeys = new Map(works.map((w) => [w.id, `${w.title}. ${w.abstract}`]));
	const host: MapHost = {
		textKeys: () => textKeys,
		fs,
		port: { compute: (job, onProgress) => computeFullMap(job, { progress: onProgress }), bundle: (positions, links) => bundleEdges(positions, orderedLinks(links)), cancel: () => undefined },
		works: async () => works,
		citations: () => citations,
		drawnLinks: async () => [],
		body: async () => null,
		vectors: () => vectors,
		pause: async () => undefined,
		now: () => new Date('2026-11-16T10:00:00Z'),
	};
	return { fs, works, vectors, textKeys, host, service: new MapService(host) };
}

test('A recomputation starts from the places on file, of the same model only', async () => {
	const { fs, host, service } = setup();
	const given: (Float32Array | undefined)[] = [];
	const port = host.port;
	const compute = port.compute.bind(port);
	port.compute = (job, onProgress) => (given.push(job.init), compute(job, onProgress));
	await service.recompute(MODEL);
	const first = (await readMapFiles(fs))?.positions;
	await service.recompute(MODEL);
	await service.recompute('another-model-00000000');
	assert.equal(given[0], undefined);
	assert.deepEqual([...(given[1] ?? [])], [...(first?.xy ?? [])]);
	assert.equal(given[2], undefined);
});

const TEXTS = '.sci-graph/map/texts.tsv';

test('A work whose title and abstract changed is placed again, once, and Undo puts the file of texts back', async () => {
	const { fs, vectors, textKeys, service } = setup();
	await service.recompute(MODEL);
	const first = String(fs.files.get(TEXTS));
	assert.equal(parsePlacedTexts(first)?.get('w0-00'), textKeys.get('w0-00'));
	// An abstract found later, which speaks of the third theme.
	textKeys.set('w0-00', 'enriched');
	vectors.set('w0-00', vectors.get('w2-00') as Float32Array);
	assert.equal(await service.placeNew(MODEL), 1);
	assert.equal(parsePlacedTexts(String(fs.files.get(TEXTS)))?.get('w0-00'), 'enriched');
	assert.equal(await service.placeNew(MODEL), 0, 'not pending any more');
	// A work that gains passages is no longer read from that text: its row goes.
	textKeys.delete('w0-01');
	assert.equal(await service.placeNew(MODEL), 1);
	assert.equal(parsePlacedTexts(String(fs.files.get(TEXTS)))?.has('w0-01'), false);
	const enriched = String(fs.files.get(TEXTS));
	await service.recompute(MODEL);
	await undoMap(fs);
	assert.equal(String(fs.files.get(TEXTS)), enriched);
});

test('A map without the file of texts takes the keys of the moment at its first update, and moves nothing', async () => {
	const { fs, textKeys, service } = setup();
	await service.recompute(MODEL);
	const positions = String(fs.files.get('.sci-graph/map/positions.tsv'));
	fs.files.delete(TEXTS);
	textKeys.set('w0-00', 'enriched before the file existed');
	assert.equal(await service.placeNew(MODEL), 0);
	assert.equal(parsePlacedTexts(String(fs.files.get(TEXTS)))?.get('w0-00'), 'enriched before the file existed');
	assert.equal(String(fs.files.get('.sci-graph/map/positions.tsv')), positions);
});

test('Recompute writes the map files, and they read back as the map with its bundles', async () => {
	const { fs, service } = setup();
	const report = await service.recompute(MODEL);
	assert.equal(report?.works, 3 * PER_CLUSTER);
	for (const f of ['map.json', 'positions.tsv', 'regions.tsv', 'regions.json']) assert.ok(fs.files.has(`.sci-graph/map/${f}`), f);
	assert.ok([...fs.files.keys()].every((k) => !k.includes('.tmp-')), 'no temporary file is left');
	const files = await readMapFiles(fs);
	assert.equal(files?.info?.works, 3 * PER_CLUSTER);
	assert.equal(files?.info?.model, 'test-model-00000000');
	assert.equal(await mapModelKey(fs), MODEL, 'updates read the model from map.json');
	const map = buildMapData(files);
	assert.equal(map.ids.length, 3 * PER_CLUSTER);
	assert.ok(map.levels.length >= 1);
	const bytes = fs.files.get('.sci-graph/cache/bundles.bin') as Uint8Array;
	assert.ok(decodeBundles(bytes, map.key), 'the bundles are keyed by the positions as the file holds them');
});

test('Recompute moves the map before to previous/, and Undo puts it back once', async () => {
	const { fs, service } = setup();
	await service.recompute(MODEL);
	assert.equal(await canUndo(fs), false, 'the first map has nothing before it');
	const first = String(fs.files.get('.sci-graph/map/positions.tsv'));
	await service.recompute(MODEL);
	assert.equal(await canUndo(fs), true);
	assert.equal(String(fs.files.get('.sci-graph/map/previous/positions.tsv')), first);
	fs.files.set('.sci-graph/map/positions.tsv', 'id\tx\ty\nw0-00\t1.0000\t2.0000\n');
	assert.equal(await undoMap(fs), true);
	assert.equal(String(fs.files.get('.sci-graph/map/positions.tsv')), first);
	assert.equal(await canUndo(fs), false);
	assert.equal(await undoMap(fs), false);
});

test('Undo brings the strings of the map before back with its places', async () => {
	const { fs, service, vectors } = setup();
	await service.recompute(MODEL);
	const before = buildMapData((await readMapFiles(fs)) as MapFiles).key;
	vectors.set('w0-00', vectors.get('w1-00') as Float32Array);
	await service.recompute(MODEL);
	assert.notEqual(buildMapData((await readMapFiles(fs)) as MapFiles).key, before, 'the second map places the works elsewhere');
	await undoMap(fs);
	assert.ok(decodeBundles(fs.files.get('.sci-graph/cache/bundles.bin') as Uint8Array, before));
});

test('A map without its strings gets them back from the places on file, once', async () => {
	const { fs, service } = setup();
	assert.equal(await service.rebuildBundles(), false, 'no map, nothing to draw');
	await service.recompute(MODEL);
	assert.equal(await service.rebuildBundles(), false, 'the strings are there');
	fs.files.delete('.sci-graph/cache/bundles.bin');
	assert.equal(await service.rebuildBundles(), true);
	const key = buildMapData((await readMapFiles(fs)) as MapFiles).key;
	assert.ok(decodeBundles(fs.files.get('.sci-graph/cache/bundles.bin') as Uint8Array, key));
	fs.files.delete('.sci-graph/cache/bundles.bin');
	assert.equal(await service.rebuildBundles(), false, 'asked once per set of places in a session');
});

test('A name the user gave a region follows it to the recomputed map, with new anchors', async () => {
	const { fs, service } = setup();
	await service.recompute(MODEL);
	const files = await readMapFiles(fs);
	const map = buildMapData(files as NonNullable<typeof files>);
	const level = map.levels[0];
	const biggest = [...(level?.regions.values() ?? [])][0];
	assert.ok(level && biggest);
	const anchors = map.ids.filter((_, row) => level.labels[row] === biggest.n).slice(0, 5);
	fs.files.set('.sci-graph/map/names.json', JSON.stringify({ schema_version: 4, names: [{ name: 'My region', level: 0, anchors, recorded: '2026-11-14T00:00:00Z', from: 'user' }] }));
	await service.recompute(MODEL);
	const after = await readMapFiles(fs);
	const named = buildMapData(after as NonNullable<typeof after>).levels[0]?.regions;
	assert.equal([...(named?.values() ?? [])].filter((r) => r.name === 'My region').length, 1);
	assert.equal(after?.names?.length, 1);
	assert.equal(after?.names?.[0]?.name, 'My region');
	assert.equal(after?.names?.[0]?.recorded, '2026-11-14T00:00:00Z');
});

test('A work that arrives after the map is placed among its neighbours, without moving any other', async () => {
	const { fs, works, vectors, service } = setup();
	await service.recompute(MODEL);
	const before = (await readMapFiles(fs))?.positions;
	assert.ok(before);
	assert.equal(await service.placeNew(MODEL), 0, 'every work is placed');
	works.push({ id: 'w-new', title: 'peat water', abstract: '', note: null });
	vectors.set('w-new', Float32Array.from({ length: DIMS }, (_, d) => (d < 2 ? 5 : 0) + noise(99 + d)));
	assert.equal(await service.placeNew(MODEL), 1);
	const after = (await readMapFiles(fs))?.positions;
	assert.ok(after);
	assert.equal(after.ids.length, before.ids.length + 1);
	assert.deepEqual([...after.xy.slice(0, before.xy.length)], [...before.xy]);
	// It lands in the first cluster: nearer to its centre than to the others'.
	const centre = (c: number): [number, number] => {
		let x = 0;
		let y = 0;
		for (let i = 0; i < PER_CLUSTER; i++) {
			const row = before.ids.indexOf(`w${c}-${String(i).padStart(2, '0')}`);
			x += (before.xy[2 * row] ?? 0) / PER_CLUSTER;
			y += (before.xy[2 * row + 1] ?? 0) / PER_CLUSTER;
		}
		return [x, y];
	};
	const at: [number, number] = [after.xy[2 * before.ids.length] ?? 0, after.xy[2 * before.ids.length + 1] ?? 0];
	const distance = (c: number): number => Math.hypot(at[0] - centre(c)[0], at[1] - centre(c)[1]);
	assert.ok(distance(0) < distance(1) && distance(0) < distance(2));
	const bytes = fs.files.get('.sci-graph/cache/bundles.bin') as Uint8Array;
	assert.ok(decodeBundles(bytes, positionsKey(after.xy)), 'the bundles are keyed again for the new positions');
	assert.equal(await service.placeNew(MODEL), 0, 'a second call has nothing to place');
	const labels = (await readMapFiles(fs))?.labels;
	const regionOf = (id: string): number | undefined => labels?.levels[0]?.[labels.ids.indexOf(id)];
	assert.equal(regionOf('w-new'), regionOf('w0-00'), 'it takes the region of its cluster');
});

test('A changed work is placed again in its own row, with the regions of its new neighbours', async () => {
	const { fs, vectors, service } = setup();
	await service.recompute(MODEL);
	const before = (await readMapFiles(fs))?.positions;
	assert.ok(before);
	assert.equal(await service.placeNew(MODEL, ['w0-00']), 1, 'a work whose vector did not change is placed again where it falls');
	// Its text now speaks of the third theme.
	vectors.set('w0-00', Float32Array.from({ length: DIMS }, (_, d) => (d === 4 || d === 5 ? 5 : 0) + noise(7 + d)));
	assert.equal(await service.placeNew(MODEL, ['w0-00']), 1);
	const files = await readMapFiles(fs);
	assert.ok(files);
	assert.equal(files.positions.ids.length, before.ids.length, 'no row is added or lost');
	assert.deepEqual(files.positions.ids, before.ids, 'it keeps its row');
	const at = before.ids.indexOf('w0-00');
	assert.notDeepEqual([...files.positions.xy.subarray(2 * at, 2 * at + 2)], [...before.xy.subarray(2 * at, 2 * at + 2)], 'it moved');
	assert.deepEqual(files.labels?.ids, before.ids);
	const regionOf = (id: string): number | undefined => files.labels?.levels[0]?.[files.labels.ids.indexOf(id)];
	assert.equal(regionOf('w0-00'), regionOf('w2-00'), 'it takes the region of the third cluster');
	// The rows did not move: the bundles stay, keyed to the new places.
	assert.equal(fs.files.has('.sci-graph/cache/bundles.bin'), true);
	assert.equal(await service.placeNew(MODEL), 0);
});

test('More new works than the map places leave it behind (null), so that their notes are not marked up to date', async () => {
	const { works, vectors, service } = setup();
	await service.recompute(MODEL);
	for (let i = 0; i <= MAX_PLACED; i++) {
		works.push({ id: `n${i}`, title: 'new', abstract: '', note: null });
		vectors.set(`n${i}`, Float32Array.from({ length: DIMS }, (_, d) => noise(i * 7 + d)));
	}
	assert.equal(await service.placeNew(MODEL), null);
});

test('Placing new works does nothing when there is no map', async () => {
	const { service } = setup();
	assert.equal(await service.placeNew(MODEL), 0);
});
