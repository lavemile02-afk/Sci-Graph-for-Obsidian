import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCorpusIndex, SearchHost } from '../src/analysis/searchBuild';
import { CorpusIndex, fuse, fuseKeeping, GUARDED_TOP, searchCorpus, VectorRows } from '../src/analysis/searchCore';
import { excerpt, fold, highlight, terms } from '../src/analysis/searchText';
import { VectorService, VectorWork } from '../src/analysis/vectorService';
import { quantize } from '../src/analysis/vectorStore';
import { topOf, WordIndex } from '../src/analysis/wordIndex';
import { sha256Hex, textKey } from '../src/core/sha256';
import type { FileSystem } from '../src/core/store';

const none = async (): Promise<void> => undefined;

test('terms are folded, without one-letter words, function words or a plural ending, in English and French', () => {
	assert.equal(fold('Été ÉCOSYSTÈMES'), 'ete ecosystemes');
	assert.deepEqual(terms("The water tables of the peatlands"), ['water', 'table', 'peatland']);
	assert.deepEqual(terms("L'eau des tourbières et les niveaux d'eau"), ['eau', 'tourbiere', 'niveau', 'eau']);
	// "ss" keeps its s; a short word keeps it too; digits are words.
	assert.deepEqual(terms('Mass loss gas CO2 in 2020'), ['mass', 'loss', 'gas', 'co2', '2020']);
	assert.deepEqual(terms(''), []);
});

test('highlighting marks the words searched for and keeps every character', () => {
	const text = "Les tourbières (peatlands) stockent l'eau.";
	const pieces = highlight(text, new Set(terms('tourbiere eau')));
	assert.equal(pieces.map((p) => p.text).join(''), text);
	assert.deepEqual(pieces.filter((p) => p.hit).map((p) => p.text), ['tourbières', 'eau']);
	assert.deepEqual(highlight('nothing here', new Set(['peat'])), [{ text: 'nothing here', hit: false }]);
});

test('an excerpt is cut around the first word searched for', () => {
	const words = Array.from({ length: 100 }, (_, i) => `w${i}`);
	words[60] = 'methane';
	const cut = excerpt(words.join(' '), new Set(['methane']), 20);
	assert.ok(cut.startsWith('… w55 '), cut);
	assert.ok(cut.includes('methane') && cut.endsWith(' …'), cut);
	assert.equal(excerpt('short text', new Set(['x'])), 'short text');
	assert.ok(excerpt(words.join(' '), new Set(['absent']), 20).startsWith('w0 '));
});

test('BM25 ranks the document where the rare term is frequent first, and favours short documents', async () => {
	const index = new WordIndex();
	index.add(terms('peat peat peat water'));
	index.add(terms('water water forest'));
	index.add(terms('peat water forest soil carbon nitrogen phosphorus sulfur iron'));
	index.add(terms('forest'));
	assert.throws(() => index.search(['peat'], 1));
	await index.pack();
	assert.equal(index.size, 4);
	assert.equal(index.documentFrequency('peat'), 2);
	const hits = index.search(terms('peat'), 10);
	assert.deepEqual(hits.map((h) => h.doc), [0, 2]);
	assert.ok((hits[0]?.score ?? 0) > (hits[1]?.score ?? 0));
	// A term typed twice counts once; an unknown term adds nothing.
	assert.deepEqual(index.search(terms('peat peat unknown'), 10), hits);
	assert.deepEqual(index.search(terms('forest'), 1).map((h) => h.doc), [3]);
	assert.deepEqual(index.search([], 5), []);
	assert.throws(() => index.add(['late']));
});

test('topOf keeps the best scores above zero, ties by document number', () => {
	const scores = Float32Array.from([0, 3, 1, 3, 2, -1]);
	assert.deepEqual(topOf(scores, 3).map((s) => s.doc), [1, 3, 4]);
	assert.deepEqual(topOf(scores, 10).map((s) => s.doc), [1, 3, 4, 2]);
	assert.deepEqual(topOf(scores, 2, [3, 2, 1]).map((s) => s.doc), [1, 3]);
});

test('vector rows rank by cosine, whatever the scale of the Int8 vectors, and skip rows without a vector', async () => {
	const rows = new VectorRows(2, 4);
	rows.set(0, Int8Array.from([127, 0]));
	rows.set(1, Int8Array.from([10, 10]));
	rows.set(3, Int8Array.from([0, -100]));
	assert.equal(rows.filled, 3);
	assert.equal(rows.has(2), false);
	const hits = await rows.search(Float32Array.from([2, 1]), 10, none);
	assert.deepEqual(hits.map((h) => h.doc), [1, 0, 3]);
	assert.ok(Math.abs((hits[0]?.score ?? 0) - 3 / Math.sqrt(10)) < 1e-6);
	assert.ok(Math.abs((hits[2]?.score ?? 0) + 1 / Math.sqrt(5)) < 1e-6);
	assert.throws(() => rows.set(2, Int8Array.from([1, 2, 3])));
});

test('reciprocal rank fusion adds 1 / (k + rank) over the rankings', () => {
	const fused = fuse([
		[{ doc: 1, score: 9 }, { doc: 2, score: 5 }],
		[{ doc: 2, score: 0.9 }, { doc: 3, score: 0.8 }],
	], 60);
	assert.deepEqual(fused.map((s) => s.doc), [2, 1, 3]);
	assert.ok(Math.abs((fused[0]?.score ?? 0) - (1 / 62 + 1 / 61)) < 1e-12);
	assert.deepEqual(fuse([]), []);
});

test('the guarded fusion keeps the first documents of each ranking in the first ten, in fusion order', () => {
	// Documents 1-30 are in both rankings, in the same order; 100 is first in words only, 200 first in meaning only.
	const shared = Array.from({ length: 30 }, (_, i) => ({ doc: i + 1, score: 1 }));
	const words = [{ doc: 100, score: 1 }, ...shared];
	const meaning = [{ doc: 200, score: 1 }, ...shared];
	// Plain fusion: 1/61 for 100 and 200, below every shared document up to rank ~30.
	assert.ok(fuse([words, meaning]).findIndex((s) => s.doc === 100) > 20);
	const kept = fuseKeeping([words, meaning], 3);
	const top = kept.slice(0, GUARDED_TOP).map((s) => s.doc);
	// Guarded: 100, 200 and the shared 1 and 2 (first three of each side); four more shared ones fill the ten.
	assert.ok(top.includes(100) && top.includes(200), top.join(','));
	assert.deepEqual(top.filter((d) => d < 100), [1, 2, 3, 4, 5, 6, 7, 8]);
	// Nothing lost, and past the ten the plain order goes on.
	assert.equal(kept.length, fuse([words, meaning]).length);
	assert.deepEqual(kept.slice(GUARDED_TOP, GUARDED_TOP + 3).map((s) => s.doc), [9, 10, 11]);
	assert.deepEqual(fuseKeeping([words, meaning], 0), fuse([words, meaning]));
});

/** Three works: two notes of two passages, a ghost known by its title and abstract; vectors set by hand. */
async function smallIndex(): Promise<CorpusIndex> {
	const words = new WordIndex();
	const texts = ['peat water table depth', 'methane flux chamber', 'tourbière niveau eau nappe', 'carbon stock forest', 'peatland methane review abstract'];
	for (const t of texts) words.add(terms(t));
	await words.pack();
	const passage = (id: string) => ({ id, section: 'Results', kind: 'text' as const, exact: id, prefix: '' });
	const vectors = new VectorRows(2, 5);
	[[1, 0], [0, 1], [0.9, 0.1], [-1, 0], [0.1, 1]].forEach((v, i) => vectors.set(i, quantize(Float32Array.from(v)).q));
	return {
		model: 'test',
		works: [
			{ id: 'a', title: 'A', note: 'a.md' },
			{ id: 'b', title: 'B', note: 'b.md' },
			{ id: 'g', title: 'G', note: null },
		],
		docs: [
			{ work: 0, passage: passage('a1') },
			{ work: 0, passage: passage('a2') },
			{ work: 1, passage: passage('b1') },
			{ work: 1, passage: passage('b2') },
			{ work: 2, passage: null },
		],
		words,
		vectors,
	};
}

test('the search fuses both sides and groups the documents by work, best work first', async () => {
	const index = await smallIndex();
	const words = await searchCorpus(index, { terms: terms('methane'), vector: null }, 'both', none);
	// Without a vector, "both" is the words side alone.
	assert.deepEqual(words.ranked.map((h) => h.doc).sort(), [1, 4]);
	assert.ok(words.ranked.every((h) => h.meaningRank === null && h.wordRank !== null));
	const meaning = await searchCorpus(index, { terms: terms('methane'), vector: Float32Array.from([1, 0]) }, 'meaning', none);
	assert.deepEqual(meaning.ranked.map((h) => h.doc), [0, 2, 4, 1, 3]);
	assert.deepEqual(meaning.works.map((w) => w.work.id), ['a', 'b', 'g']);
	assert.deepEqual(meaning.works[0]?.docs.map((d) => d.doc), [0, 1]);
	const both = await searchCorpus(index, { terms: terms('methane'), vector: Float32Array.from([0, 1]) }, 'both', none, { works: 2, perWork: 1 });
	// Passage 1 and the ghost are first by words and by meaning: they lead.
	assert.deepEqual(both.ranked.slice(0, 2).map((h) => h.doc).sort(), [1, 4]);
	assert.equal(both.works.length, 2);
	assert.ok(both.works.every((w) => w.docs.length === 1));
	const nothing = await searchCorpus(index, { terms: [], vector: null }, 'both', none);
	assert.deepEqual(nothing.works, []);
});

/** A folder in memory. */
function memory(): FileSystem {
	const files = new Map<string, string | Uint8Array>();
	const folders = new Set<string>();
	return {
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

test('the index is built from the notes and finds the vectors the vector service computed for the same texts', async () => {
	const model = { name: 'potion-base-8M', revision: 'f65d0f32', key: 'test-model-00000000', passageWords: 30, titled: true };
	const fs = memory();
	const para = (seed: string): string => Array.from({ length: 25 }, (_, i) => `${seed}${i}`).join(' ');
	const notes: Record<string, string> = { 'a.md': `# Methods\n\n${para('peat')}\n\n# Results\n\n${para('flux')}\n`, 'b.md': 'too short' };
	const works: VectorWork[] = [
		{ id: 'a', title: 'Peat', abstract: '', note: 'a.md' },
		{ id: 'b', title: 'Short note', abstract: 'Its abstract', note: 'b.md' },
		{ id: 'g', title: 'A ghost', abstract: 'about methane', note: null },
		{ id: 'empty', title: '', abstract: '', note: null },
	];
	const DIMS = 4;
	const host: SearchHost = { fs, works: async () => works, body: async (n) => notes[n] ?? null, pause: none, now: () => 0, log: () => undefined };
	// Before any vector: words only.
	const before = await buildCorpusIndex(host, model);
	assert.equal(before.index.vectors, null);
	assert.deepEqual(before.report, { works: 4, passages: 2, workDocs: 2, terms: before.report.terms, withVectors: 0, seconds: 0 });
	const service = new VectorService(
		{
			...host,
			port: {
				keys: async (texts) => texts.map((t) => textKey(model.key, t)),
				embed: async (texts) => {
					const vectors = new Float32Array(texts.length * DIMS);
					texts.forEach((t, i) => {
						const h = sha256Hex(t);
						for (let j = 0; j < DIMS; j++) vectors[i * DIMS + j] = parseInt(h.slice(j * 2, j * 2 + 2), 16) - 127.5;
					});
					return { keys: texts.map((t) => textKey(model.key, t)), vectors, dims: DIMS };
				},
			},
		},
		model,
	);
	await service.run();
	const { index, report } = await buildCorpusIndex(host, model);
	assert.equal(report.withVectors, 4);
	assert.deepEqual(index.docs.map((d) => [index.works[d.work]?.id, d.passage?.section ?? null]), [['a', 'Methods'], ['a', 'Results'], ['b', null], ['g', null]]);
	assert.equal(index.docs[0]?.passage?.exact, para('peat').slice(0, 80));
	const found = await searchCorpus(index, { terms: terms('flux3 methane'), vector: null }, 'words', none);
	assert.deepEqual(found.works.map((w) => w.work.id).sort(), ['a', 'g']);
	// The ghost's own vector finds the ghost first.
	const vector = service.workVectors().get('g') as Float32Array;
	const meaning = await searchCorpus(index, { terms: [], vector }, 'meaning', none);
	assert.equal(meaning.ranked[0]?.doc, 3);
});
