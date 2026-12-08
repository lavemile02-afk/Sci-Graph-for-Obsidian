// Five bugs seen by reading the code (night of 2026-11-29), each shown here before it was fixed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInThisContext } from 'node:vm';
import { carryNames } from '../src/analysis/mapService';
import { buildMapData, MapData, MapName } from '../src/analysis/mapFiles';
import { catalogues } from '../src/sources/catalogue';
import type { Fetcher, HttpAnswer } from '../src/sources/catalogueHttp';
import { SemanticScholarClient, stoppableSleep } from '../src/sources/semanticScholarClient';
import { SheetsController } from '../src/ui/sheetsController';
import { MapControl } from '../src/views/graph/mapControl';
import { MapLayer, MapLayerFrame } from '../src/views/graph/mapLayer';
import { mapFrameOf } from '../src/views/graph/mapPlace';

const answer = (status: number, json: unknown): Promise<HttpAnswer> => Promise.resolve({ status, text: '', json, headers: {} });

test('a DOI that cannot be put in a Crossref filter is not taken for one Crossref does not know', async () => {
	const fetcher: Fetcher = () => answer(200, { message: { items: [] } });
	const { crossref } = catalogues(fetcher, () => ({ email: '', apiKey: '' }), Date.now, () => Promise.resolve());
	const looked = await crossref.byDois(['10.1000/a,b', '10.1000/gone']);
	assert.deepEqual(looked.unknown, ['10.1000/gone'], 'the first was never sent');
});

test('the inbox is not watched again after the plugin unloads', async () => {
	const timers: (() => void)[] = [];
	// Node has no window; the controller only needs its timers.
	Object.assign(runInThisContext('this') as object, { window: { setTimeout: (run: () => void) => timers.push(run), clearTimeout: () => undefined } });
	let release: () => void = () => undefined;
	const plugin = { ready: true, store: { ensureInbox: () => Promise.resolve(), inboxFiles: () => new Promise<string[]>((r) => (release = () => r([]))) }, index: {}, corpus: {}, vectors: {}, settings: { writeIndex: false } };
	const sheets = new SheetsController(plugin as unknown as ConstructorParameters<typeof SheetsController>[0]);
	sheets.start();
	// The inbox is being read when the plugin unloads.
	timers[0]?.();
	await new Promise((r) => setImmediate(r));
	sheets.destroy();
	const before = timers.length;
	release();
	await new Promise((r) => setImmediate(r));
	assert.equal(timers.length, before, 'no new poll');
});

test('the files of index/ are planned only while they are asked for', () => {
	const delays: (number | undefined)[] = [];
	let cleared = 0;
	Object.assign(runInThisContext('this') as object, { window: { setTimeout: (_run: () => void, ms?: number) => delays.push(ms), clearTimeout: () => cleared++ } });
	const plugin = { ready: true, store: {}, index: {}, corpus: {}, vectors: {}, settings: { writeIndex: false } };
	const sheets = new SheetsController(plugin as unknown as ConstructorParameters<typeof SheetsController>[0]);
	sheets.indexSoon();
	assert.equal(delays.length, 0);
	plugin.settings.writeIndex = true;
	sheets.settingsChanged();
	assert.deepEqual(delays, [3000]);
	// Another setting changing plans nothing more; turning it off drops what was planned.
	sheets.settingsChanged();
	assert.equal(delays.length, 1);
	plugin.settings.writeIndex = false;
	sheets.settingsChanged();
	assert.equal(cleared, 1);
});

test('the strings of the hovered work are drawn again when the works shown change', () => {
	const layer = new MapLayer();
	const node = { data: { id: 'a' }, neighbors: new Set() };
	let asked = 0;
	layer.setData({ index: new Map([['a', 0]]), xy: new Float32Array(2), levels: [], ids: ['a'] } as unknown as MapData, { box: { x: 0, y: 0, size: 1 }, offsets: new Uint32Array(1), points: new Float32Array(0) }, mapFrameOf(new Float32Array([0, 0, 1, 1])));
	layer.setTheme({ background: { color: 0 }, text: { color: 0, alpha: 1 }, focused: { color: 0, alpha: 1 }, incoming: { color: 0, alpha: 1 } } as unknown as Parameters<MapLayer['setTheme']>[0]);
	const frame = (shown: number) => ({ scale: 1, worldX: 0, worldY: 0, screen: { width: 100, height: 100 }, now: 0, focus: node, level: 1, extra: null, shown: String(shown), node: () => undefined, visible: () => true, drawnRadius: () => 1, citations: () => (asked++, { out: [], inward: [] }) }) as unknown as MapLayerFrame;
	layer.draw(frame(1));
	layer.draw(frame(1));
	assert.equal(asked, 1, 'nothing changed: not made again');
	layer.draw(frame(2));
	assert.equal(asked, 2);
});

test('a slow reading of the map never replaces a newer one', async () => {
	let version = 1;
	let slow = true;
	const turns = async (): Promise<void> => {
		for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
	};
	let finishSlow: () => void = () => undefined;
	const adapter = {
		stat: () => Promise.resolve({ mtime: version, size: 1 }),
		exists: (path: string) => Promise.resolve(path.endsWith('positions.tsv')),
		read: async () => {
			const text = `id\tx\ty\nv${version}\t1.0000\t2.0000\n`;
			if (slow) {
				slow = false;
				await new Promise<void>((r) => (finishSlow = r));
			}
			return text;
		},
		readBinary: () => Promise.resolve(new ArrayBuffer(0)),
	};
	const map = new MapControl({ vault: { adapter } } as unknown as ConstructorParameters<typeof MapControl>[0]);
	const older = map.load(() => true);
	await turns();
	version = 2;
	const newer = map.load(() => true);
	// The newer reading gets all the time it needs before the older one ends.
	await turns();
	finishSlow();
	await Promise.all([older, newer]);
	assert.deepEqual(map.data?.ids, ['v2']);
});

test('two regions given the same name by the user both follow their works', () => {
	const ids = ['a', 'b', 'c', 'd'];
	const data = (labels: number[]): MapData => {
		const region = (n: number) => ({ n, parent: -1, x: n, y: 0, works: 2, name: '', terms: [] });
		return buildMapData({ info: null, positions: { ids, xy: Float32Array.from([0, 0, 0, 0, 1, 0, 1, 0]) }, labels: { ids, levels: [Int32Array.from(labels)] }, regions: [[region(0), region(1)]], names: null });
	};
	const name = (anchors: string[]): MapName => ({ name: 'Methods', level: 0, anchors, recorded: '2026-11-29T00:00:00Z', from: 'user' });
	const carried = carryNames(data([0, 0, 1, 1]), [name(['a']), name(['c'])], data([1, 1, 0, 0]));
	assert.deepEqual(carried.map((e) => [...e.anchors].sort()), [['a', 'b'], ['c', 'd']]);
});

test('Stop ends the wait of a busy Semantic Scholar', async () => {
	let waits = 0;
	let stopped = false;
	const client = new SemanticScholarClient(() => answer(429, null), () => 0, () => {
		// Pressed during the first wait.
		waits++;
		stopped = true;
		return Promise.resolve();
	});
	await assert.rejects(client.papers(['10.1000/a'], undefined, () => stopped));
	assert.equal(waits, 1, 'no longer wait after it');
	const started = Date.now();
	await stoppableSleep(60_000, () => true);
	assert.ok(Date.now() - started < 1000);
});
