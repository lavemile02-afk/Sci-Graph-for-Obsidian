import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VectorHost, VectorService, VectorWork } from '../src/analysis/vectorService';
import { decodeShard } from '../src/analysis/vectorStore';
import { normalized } from '../src/analysis/vectors';
import { passageText } from '../src/analysis/workVectors';
import { sha256Hex, textKey } from '../src/core/sha256';
import { readGzipLines } from '../src/core/snapshot';
import type { FileSystem } from '../src/core/store';

const MODEL = { name: 'potion-base-8M', revision: 'f65d0f32', key: 'test-model-00000000', passageWords: 300, titled: true };
const LIST = `.sci-graph/cache/passages/${MODEL.key}.jsonl.gz`;
const DIMS = 8;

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

/** A paragraph of 25 words that depends on its seed, so that two seeds make two passages. */
const paragraph = (seed: string): string => Array.from({ length: 25 }, (_, i) => `${seed}${i}`).join(' ');

function setup(works: VectorWork[], notes: Record<string, string>, model: typeof MODEL = MODEL) {
	const fs = memory();
	const embedded: string[] = [];
	const state = { works, notes };
	const host: VectorHost = {
		fs,
		port: {
			keys: async (texts) => texts.map((t) => textKey(MODEL.key, t)),
			embed: async (texts) => {
				embedded.push(...texts);
				const vectors = new Float32Array(texts.length * DIMS);
				texts.forEach((t, i) => {
					const h = sha256Hex(t);
					for (let j = 0; j < DIMS; j++) vectors[i * DIMS + j] = parseInt(h.slice(j * 2, j * 2 + 2), 16) - 127.5;
				});
				return { keys: texts.map((t) => textKey(MODEL.key, t)), vectors, dims: DIMS };
			},
		},
		works: async () => state.works,
		body: async (note) => state.notes[note] ?? null,
		pause: async () => undefined,
		now: () => 0,
		log: () => undefined,
	};
	return { fs, embedded, state, service: new VectorService(host, model) };
}

/** Every vector held in the model's shard files. */
function stored(fs: ReturnType<typeof memory>): number {
	let n = 0;
	for (const [path, data] of fs.files) if (/\/[0-9a-f]{2}\.bin$/.test(path)) n += decodeShard(data as Uint8Array)?.records.length ?? 0;
	return n;
}

const A: VectorWork = { id: 'a', title: 'Peat A', abstract: '', note: 'A.md' };
const B: VectorWork = { id: 'b', title: 'Peat B', abstract: '', note: 'B.md' };
const G: VectorWork = { id: 'g', title: 'A ghost', abstract: 'Its abstract.', note: null };
const bodyA = `# Intro\n\n${paragraph('alpha')}\n\n# Methods\n\n${paragraph('beta')}\n`;
const bodyB = `# Intro\n\n${paragraph('gamma')}\n`;

test('a first run embeds every text once and writes the shards and model.json; the passage list once asked', async () => {
	const { fs, embedded, service } = setup([A, B, G], { 'A.md': bodyA, 'B.md': bodyB });
	const report = await service.run();
	assert.equal(fs.files.has(LIST), false, 'the list waits until the works are placed');
	await service.writePassages();
	// Two passages of A, one of B, and the title and abstract of the ghost.
	assert.equal(report.passages, 3);
	assert.equal(report.withPassages, 2);
	assert.equal(report.texts, 4);
	assert.equal(report.embedded, 4);
	assert.equal(embedded.length, 4);
	assert.ok(embedded.includes('A ghost. Its abstract.'));
	assert.ok(embedded.includes(passageText('Peat A', 'Methods', paragraph('beta'))));
	assert.equal(stored(fs), 4);
	const info = JSON.parse(String(fs.files.get(`.sci-graph/vectors/${MODEL.key}/model.json`))) as { dims: number; revision: string };
	assert.equal(info.dims, DIMS);
	assert.equal(info.revision, MODEL.revision);
	const rows: { id: string; work: string; section: string; kind: string }[] = [];
	await readGzipLines(fs.files.get(LIST) as Uint8Array, (line) => rows.push(JSON.parse(line) as (typeof rows)[number]));
	assert.equal(rows.length, 3);
	assert.deepEqual(rows.map((r) => r.work).sort(), ['a', 'a', 'b']);
	assert.deepEqual(Object.keys(rows[0] ?? {}).sort(), ['exact', 'id', 'kind', 'prefix', 'section', 'words', 'work']);
	assert.equal(service.workVectors().size, 3);
});

test('a second run with nothing changed embeds nothing and gives the same work vectors', async () => {
	const { embedded, service, fs } = setup([A, B, G], { 'A.md': bodyA, 'B.md': bodyB });
	await service.run();
	const before = new Map(service.workVectors());
	embedded.length = 0;
	const shardFiles = [...fs.files.entries()].filter(([p]) => p.endsWith('.bin'));
	const report = await service.run();
	assert.equal(report.embedded, 0);
	assert.equal(report.reused, 4);
	assert.equal(report.shardsWritten, 0);
	assert.equal(embedded.length, 0);
	for (const [p, d] of shardFiles) assert.deepEqual(fs.files.get(p), d);
	for (const [id, v] of before) assert.deepEqual(service.workVectors().get(id), v);
});

test('a changed note embeds only its new text', async () => {
	const { embedded, service, state } = setup([A, B], { 'A.md': bodyA, 'B.md': bodyB });
	await service.run();
	embedded.length = 0;
	state.notes['A.md'] = `${bodyA}\n# Results\n\n${paragraph('delta')}\n`;
	const report = await service.run();
	assert.equal(report.embedded, 1);
	assert.deepEqual(embedded, [passageText('Peat A', 'Results', paragraph('delta'))]);
});

test('a run reports the works whose passages differ from the previous passage list, and not those with a new title only', async () => {
	const { service, state } = setup([A, B, G], { 'A.md': bodyA, 'B.md': bodyB });
	const run = async (): Promise<string[]> => {
		const { changed } = await service.run();
		await service.writePassages();
		return changed;
	};
	assert.deepEqual(await run(), [], 'with no previous list nothing is said to have changed');
	assert.deepEqual(await run(), []);
	state.notes['A.md'] = `${bodyA}\n# Results\n\n${paragraph('delta')}\n`;
	state.works = [{ ...A, title: 'Another title' }, B, G];
	assert.deepEqual(await run(), ['a']);
	state.notes['B.md'] = '';
	assert.deepEqual(await run(), ['b'], 'a note that lost all its passages');
});

test('a changed note stays changed until its work is placed: a failed or cancelled update leaves the list before it', async () => {
	const { fs, service, state } = setup([A, B], { 'A.md': bodyA, 'B.md': bodyB });
	await service.run();
	await service.writePassages();
	const listed = fs.files.get(LIST);
	state.notes['A.md'] = `${bodyA}\n# Results\n\n${paragraph('delta')}\n`;
	// The placing failed: the caller does not write the list.
	assert.deepEqual((await service.run()).changed, ['a']);
	assert.equal(fs.files.get(LIST), listed);
	// Cancelled: nothing to write, even if asked.
	await service.run(undefined, { cancelled: true });
	await service.writePassages();
	assert.equal(fs.files.get(LIST), listed);
	assert.deepEqual((await service.run()).changed, ['a'], 'found again');
	await service.writePassages();
	assert.deepEqual((await service.run()).changed, []);
});

test('the multilingual model reads passages of its own size, with the section path but not the title, and keeps its own list', async () => {
	const words = (seed: string, n: number): string => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(' ');
	const model = { name: 'paraphrase-multilingual-MiniLM-L12-v2', revision: '66fc00f5', key: 'minilm-test-00000000', passageWords: 60, titled: false };
	const { fs, embedded, service } = setup([A], { 'A.md': `# Methods\n\n${words('m', 100)}\n` }, model);
	await service.run();
	await service.writePassages();
	assert.deepEqual(embedded.sort(), [`Methods: ${words('m', 60)}`, `Methods: ${words('m', 100).split(' ').slice(60).join(' ')}`].sort());
	assert.ok(fs.files.has(`.sci-graph/cache/passages/${model.key}.jsonl.gz`));
	assert.ok(fs.files.has(`.sci-graph/vectors/${model.key}/model.json`));
	assert.equal(fs.files.has(LIST), false);
});

test('vectors no text asks for are pruned after a complete run only', async () => {
	const { fs, service, state } = setup([A, B], { 'A.md': bodyA, 'B.md': bodyB });
	await service.run();
	assert.equal(stored(fs), 3);
	state.works = [A];
	// Cancelled before it embedded anything: not a complete computation, so the vector of B stays.
	const cancelled = await service.run(undefined, { cancelled: true });
	assert.equal(cancelled.complete, false);
	assert.equal(stored(fs), 3);
	const complete = await service.run();
	assert.equal(complete.complete, true);
	assert.equal(stored(fs), 2);
});

test('the vector of a work is the mean of its text passages, without tables; a work without passages uses its title and abstract', async () => {
	const table = `| a | b |\n|---|---|\n| ${paragraph('t')} | x |\n`;
	const { service } = setup([A, G], { 'A.md': `${bodyA}\n${table}` });
	await service.run();
	const vectorOf = (text: string): Float32Array => {
		const h = sha256Hex(text);
		return Float32Array.from({ length: DIMS }, (_, j) => parseInt(h.slice(j * 2, j * 2 + 2), 16) - 127.5);
	};
	const sum = new Float32Array(DIMS);
	for (const [section, seed] of [['Intro', 'alpha'], ['Methods', 'beta']] as const) vectorOf(passageText('Peat A', section, paragraph(seed))).forEach((x, j) => (sum[j] = (sum[j] as number) + x));
	const expected = normalized(sum) as Float32Array;
	const got = service.workVectors().get('a') as Float32Array;
	// Int8 storage costs a little precision.
	for (let j = 0; j < DIMS; j++) assert.ok(Math.abs((got[j] as number) - (expected[j] as number)) < 0.02, `component ${j}`);
	const ghost = service.workVectors().get('g') as Float32Array;
	const own = normalized(vectorOf('A ghost. Its abstract.')) as Float32Array;
	for (let j = 0; j < DIMS; j++) assert.ok(Math.abs((ghost[j] as number) - (own[j] as number)) < 0.02);
});
