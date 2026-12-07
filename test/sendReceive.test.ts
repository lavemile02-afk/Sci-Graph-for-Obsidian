import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeShard, encodeShard, quantize } from '../src/analysis/vectorStore';
import { workText } from '../src/analysis/workVectors';
import { storedWork } from '../src/core/ghosts';
import { GraphIndex } from '../src/core/graphIndex';
import type { EpisodeFile } from '../src/core/model';
import { textKey } from '../src/core/sha256';
import { emptySheet, type Sheet } from '../src/core/sheets';
import type { FileSystem } from '../src/core/store';
import { parseManifest, placeImage, safePath } from '../src/core/workPackage';
import { readZip, ZipWriter } from '../src/core/zip';
import { applyReceive, Choice, planReceive, readPackage, ReceiveHost } from '../src/export/receiveWorks';
import { planSend, SendHost, writePackage } from '../src/export/sendWorks';
import { Corpus } from '../src/ingest/corpus';
import { withoutProperties } from '../src/ingest/noteText';
import { sectionsOf } from '../src/ingest/sections';
import { filterRows, SendRow } from '../src/ui/sendFilters';

const MODEL = { key: 'potion-test', passageWords: 300, titled: true };
const INFO = { schema_version: 4, model: 'potion-test', revision: 'abc', dims: 4, storage: 'int8', key: 'sha256-64' };
const utf8 = new TextEncoder();
const NOW = new Date('2026-12-05T12:00:00Z');

class Memory implements FileSystem {
	readonly files = new Map<string, Uint8Array>();
	exists = async (path: string) => this.files.has(path) || [...this.files.keys()].some((k) => k.startsWith(`${path}/`));
	read = async (path: string) => new TextDecoder().decode(this.files.get(path));
	write = async (path: string, data: string) => void this.files.set(path, utf8.encode(data));
	readBinary = async (path: string) => new Uint8Array(this.files.get(path) as Uint8Array).buffer;
	writeBinary = async (path: string, data: Uint8Array) => void this.files.set(path, new Uint8Array(data));
	replace = async (from: string, to: string) => {
		this.files.set(to, this.files.get(from) as Uint8Array);
		this.files.delete(from);
	};
	remove = async (path: string) => void this.files.delete(path);
	mkdir = async () => undefined;
	list = async (path: string) => [...this.files.keys()].filter((k) => k.startsWith(`${path}/`));
}

/** `key: value` lines are enough for these notes. */
const frontmatter = (text: string): Record<string, unknown> | null => {
	const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
	return block ? Object.fromEntries(block.split('\n').map((line) => line.split(/: (.*)/s).slice(0, 2) as [string, string])) : null;
};

const NOTE = `---
title: Water tables of restored bogs
author: Price, Jonathan
issued: 2003
DOI: 10.1000/bog
rating: five
---

# Results

The water table rose to within ten centimetres of the surface two years after rewetting.

![](_page_0_Picture_1.jpeg)
`;

interface Vault {
	fs: Memory;
	notes: Map<string, Uint8Array>;
	corpus: Corpus;
	sheets: Map<string, Sheet>;
	episodes: EpisodeFile[];
}

const vault = (): Vault => ({ fs: new Memory(), notes: new Map(), corpus: new Corpus(new GraphIndex(), { now: () => NOW }), sheets: new Map(), episodes: [] });
const textOf = (v: Vault, path: string) => new TextDecoder().decode(v.notes.get(path));

function readNote(v: Vault, path: string): void {
	const text = textOf(v, path);
	const input = { path, text, frontmatter: frontmatter(text) };
	v.corpus.readNote(input);
	v.corpus.linkNote(input);
}

function sender(): { v: Vault; host: SendHost; id: string; key: string } {
	const v = vault();
	v.notes.set('Papers/Price/Price, 2003.md', utf8.encode(NOTE));
	v.notes.set('Papers/Price/_page_0_Picture_1.jpeg', new Uint8Array([1, 2, 3, 4]));
	readNote(v, 'Papers/Price/Price, 2003.md');
	const work = v.corpus.index.workOfNote('Papers/Price/Price, 2003.md');
	assert.ok(work);
	const catalogue = v.corpus.newEpisode('metadata', 'openalex');
	v.corpus.assert(work, 'openalex', { predicate: 'abstract', value: 'A catalogue abstract.' }, catalogue);
	v.corpus.assert(work, 'openalex', { predicate: 'container-title', value: 'Journal of Hydrology' }, catalogue);
	v.corpus.assert(work, 'user', { predicate: 'genre', value: 'My own word' }, catalogue);
	work.user_text = 'private';
	// The note's own passage has a vector, under the key its text gives.
	const body = withoutProperties(NOTE);
	const section = sectionsOf(body)[0];
	assert.ok(section);
	const sheet = emptySheet(work.id);
	const base = { episode: 'ep-old', status: 'established' as const, recorded: '2026-01-01T00:00:00Z' };
	sheet.sections[section.id] = { path: section.path, part: null, values: [
		{ ...base, id: 'x-1', slot: 'role', value: 'result' },
		{ ...base, id: 'x-2', slot: 'summary', value: 'The water table rose.', quote: 'The water table rose to within ten centimetres' },
		{ ...base, id: 'x-3', slot: 'entity', label: 'water table', facet: 'property', link: 'concept:mine', quote: 'The water table rose' },
		{ ...base, id: 'x-4', slot: 'entity', label: 'rejected', facet: 'property', quote: 'The water table', status: 'rejected' },
	] };
	v.sheets.set(work.id, sheet);
	const host: SendHost = {
		fs: v.fs,
		work: (id) => v.corpus.index.works.get(id),
		embeds: () => [{ link: '_page_0_Picture_1.jpeg', target: 'Papers/Price/_page_0_Picture_1.jpeg' }, { link: 'gone.png', target: null }, { link: 'Other note', target: 'Other note.md' }],
		size: (path) => v.notes.get(path)?.length ?? 0,
		bytes: async (path) => v.notes.get(path) as Uint8Array,
		body: async (path) => withoutProperties(textOf(v, path)),
		sheet: (id) => v.sheets.get(id),
		keywordLabel: () => undefined,
		models: [MODEL],
		pause: async () => undefined,
	};
	// A work with passages is keyed by them; this note is short, so its title and abstract are.
	const keys = [textKey(MODEL.key, workText('Water tables of restored bogs', 'A catalogue abstract.')), textKey(MODEL.key, 'Water tables of restored bogs. Results: The water table rose to within ten centimetres of the surface two years after rewetting.')];
	return { v, host, id: work.id, key: keys.join(' ') };
}

async function packageOf(s: ReturnType<typeof sender>, options: { extraction: boolean; catalogueAbstracts: boolean }): Promise<Blob> {
	// Vectors under both candidate keys: whichever the passages give is found.
	const records = s.key.split(' ').map((key) => ({ key, ...quantize(new Float32Array([1, 0, 0, 0])) }));
	await s.v.fs.write('.sci-graph/vectors/potion-test/model.json', JSON.stringify(INFO));
	for (const record of records) await s.v.fs.writeBinary(`.sci-graph/vectors/potion-test/${record.key.slice(0, 2)}.bin`, encodeShard(4, records.filter((r) => r.key.slice(0, 2) === record.key.slice(0, 2))));
	const plan = await planSend(s.host, [s.id]);
	assert.deepEqual(plan.missing, ['Price, 2003.md: gone.png']);
	assert.equal(plan.images, 1);
	const parts: Uint8Array[] = [];
	await writePackage(s.host, plan, { ...options, pluginVersion: '0.1.0', now: NOW }, async (b) => void parts.push(new Uint8Array(b)));
	return new Blob(parts as BlobPart[]);
}

function receiveHost(v: Vault): ReceiveHost {
	let n = 0;
	return {
		fs: v.fs,
		corpus: v.corpus,
		notes: async () => [...v.notes.keys()].filter((p) => p.endsWith('.md')).map((path) => ({ path, text: textOf(v, path) })),
		frontmatter,
		exists: async (path) => [...v.notes.keys()].some((k) => k.toLowerCase() === path.toLowerCase() || k.toLowerCase().startsWith(`${path.toLowerCase()}/`)),
		bytes: async (path) => v.notes.get(path) as Uint8Array,
		create: async (path, bytes) => {
			assert.ok(!v.notes.has(path), `${path} would be replaced`);
			v.notes.set(path, new Uint8Array(bytes));
		},
		// As Obsidian: a bare name is first a path from the root, then beside the note.
		resolves: (link, note) => [link, `${note.slice(0, note.lastIndexOf('/'))}/${link}`].find((p) => v.notes.has(p)) ?? null,
		readNotes: async (paths) => paths.forEach((path) => readNote(v, path)),
		workText: async (path) => {
			const body = withoutProperties(textOf(v, path));
			return { body, sections: sectionsOf(body), passages: [] };
		},
		sheets: { get: (id) => v.sheets.get(id), keep: async (sheets) => sheets.forEach((s) => v.sheets.set(s.work, s)) },
		changed: (episodes) => void v.episodes.push(...episodes),
		newExtractionEpisode: () => ({ id: 'ep-received-extraction' }) as EpisodeFile,
		newValueId: () => `x-new${++n}`,
		pause: async () => undefined,
	};
}

const receive = async (v: Vault, blob: Blob, choices = new Map<string, Choice>()) => {
	const pack = await readPackage(blob);
	const host = receiveHost(v);
	const rows = await planReceive(pack, host);
	return { rows, report: await applyReceive(pack, host, rows, choices, 'Received works') };
};

test('a work sent and received: same bytes, its images, vectors, statements and extraction', async () => {
	const s = sender();
	const blob = await packageOf(s, { extraction: true, catalogueAbstracts: false });
	const v = vault();
	const { rows, report } = await receive(v, blob);
	assert.equal(rows[0]?.match.kind, 'new');
	assert.deepEqual(report.problems, []);
	assert.equal(report.notes, 1);
	const folder = 'Received works/Price, 2003';
	assert.equal(textOf(v, `${folder}/Price, 2003.md`), NOTE);
	assert.deepEqual([...(v.notes.get(`${folder}/_page_0_Picture_1.jpeg`) ?? [])], [1, 2, 3, 4]);
	assert.ok(report.vectors >= 1);
	const shard = [...v.fs.files.keys()].find((k) => k.endsWith('.bin'));
	assert.ok(shard && decodeShard(v.fs.files.get(shard) as Uint8Array));

	const work = v.corpus.index.workOfNote(`${folder}/Price, 2003.md`);
	assert.ok(work);
	// What no catalogue answer of this vault could give back is kept in the work's file.
	const kept = storedWork(work, v.corpus.trusted);
	assert.ok(kept.assertions.some((a) => a.source === 'openalex' && a.predicate === 'container-title'));
	assert.ok(kept.assertions.some((a) => a.source === 'import' && a.value === 'My own word'), 'the sender’s own value is an import');
	assert.ok(!kept.assertions.some((a) => a.predicate === 'abstract'), 'the catalogue abstract stayed at home');
	assert.equal(kept.user_text, '');

	const values = Object.values(v.sheets.get(work.id)?.sections ?? {}).flatMap((x) => x.values);
	assert.deepEqual(values.map((x) => x.slot).sort(), ['entity', 'role', 'summary']);
	assert.ok(values.every((x) => x.status === 'suggested' && x.episode === 'ep-received-extraction' && !x.link));

	const notes = v.notes.size;
	const episodes = v.episodes.length;
	const again = await receive(v, blob);
	assert.equal(again.rows[0]?.match.kind, 'there');
	assert.equal(v.notes.size, notes);
	assert.equal(v.episodes.length, episodes);
	assert.deepEqual([again.report.notes, again.report.completed, again.report.valuesAdded, again.report.vectors], [0, 0, 0, 0]);
});

test('a work already there is completed and never replaced; an uncertain one waits', async () => {
	const s = sender();
	const blob = await packageOf(s, { extraction: true, catalogueAbstracts: true });
	const v = vault();
	const mine = NOTE.replace('rating: five', 'rating: one').replace('![](_page_0_Picture_1.jpeg)', 'My conversion.');
	v.notes.set('Mine.md', utf8.encode(mine));
	readNote(v, 'Mine.md');
	const { rows, report } = await receive(v, blob);
	assert.equal(rows[0]?.match.kind, 'there');
	assert.equal(textOf(v, 'Mine.md'), mine);
	assert.equal(v.notes.size, 1);
	assert.equal(report.completed, 1);
	assert.equal(report.valuesAdded, 3);

	const other = vault();
	other.notes.set('Alike.md', utf8.encode('---\ntitle: Water tables of restored bogs\nauthor: Someone, Else\nissued: 1999\n---\n\nText.\n'));
	readNote(other, 'Alike.md');
	const unsure = await receive(other, blob);
	assert.equal(unsure.rows[0]?.match.kind, 'uncertain');
	assert.equal(unsure.report.skipped, 1);
	assert.equal(other.notes.size, 1);
});

test('an image another file of the vault takes the place of is said', async () => {
	const s = sender();
	const v = vault();
	v.notes.set('_page_0_Picture_1.jpeg', new Uint8Array([9]));
	const { report } = await receive(v, await packageOf(s, { extraction: false, catalogueAbstracts: false }));
	assert.equal(report.problems.length, 1);
	assert.match(report.problems[0] ?? '', /shows _page_0_Picture_1\.jpeg, not Received works/);
});

test('a name already taken gets a suffix', async () => {
	const s = sender();
	const blob = await packageOf(s, { extraction: false, catalogueAbstracts: false });
	const v = vault();
	v.notes.set('received works/price, 2003/x.png', new Uint8Array([9]));
	await receive(v, blob);
	assert.ok(v.notes.has('Received works/Price, 2003 2/Price, 2003.md'));
});

async function zipOf(files: Record<string, string>): Promise<Blob> {
	const parts: Uint8Array[] = [];
	const zip = new ZipWriter(async (b) => void parts.push(new Uint8Array(b)));
	for (const [name, text] of Object.entries(files)) await zip.add(name, utf8.encode(text));
	await zip.finish();
	return new Blob(parts as BlobPart[]);
}

test('a package that could write where it should not is refused', async () => {
	const work = { id: 'a-1', title: 'T', note: 'T.md', files: [] as object[], extraction: false };
	const manifest = (change: object) => JSON.stringify({ format: 'sci-graph-works', version: 1, models: [], works: [{ ...work, ...change }] });
	for (const bad of [
		{ note: '../T.md' },
		{ note: '.hidden.md' },
		{ note: 'T.js' },
		{ id: '../x' },
		{ files: [{ path: '.config/plugins/x.png', link: 'x.png', from: 'vault' }] },
		{ files: [{ path: '../x.png', link: 'x.png', from: 'beside' }] },
		{ files: [{ path: 'C:/x.png', link: 'x.png', from: 'vault' }] },
		{ files: [{ path: 'main.js', link: 'main.js', from: 'beside' }] },
	]) {
		assert.throws(() => parseManifest(manifest(bad)), /refused/, JSON.stringify(bad));
	}
	assert.throws(() => parseManifest(JSON.stringify({ format: 'sci-graph-works', version: 2, models: [], works: [] })), /later version/);
	await assert.rejects(readPackage(await zipOf({ 'manifest.json': manifest({}) })), /missing/);
	await assert.rejects(readPackage(new Blob([utf8.encode('not a zip')])), /zip/);
	const good = await zipOf({ 'a.txt': 'hello hello hello' });
	const bytes = new Uint8Array(await good.arrayBuffer());
	// A byte of the stored data changed: the entry no longer reads.
	bytes[30 + 'a.txt'.length + 2] = (bytes[30 + 'a.txt'.length + 2] as number) ^ 0xff;
	const entry = (await readZip(new Blob([bytes]))).get('a.txt');
	await assert.rejects(async () => entry?.read());
});

test('where an image goes', () => {
	assert.deepEqual(placeImage('p.png', 'A/p.png', 'A'), { path: 'p.png', link: 'p.png', from: 'beside' });
	assert.deepEqual(placeImage('p.png', 'Attachments/p.png', 'A'), { path: 'p.png', link: 'p.png', from: 'beside' });
	assert.deepEqual(placeImage('img/p.png', 'A/img/p.png', 'A'), { path: 'img/p.png', link: 'img/p.png', from: 'beside' });
	assert.deepEqual(placeImage('Att/p.png', 'Att/p.png', 'A'), { path: 'Att/p.png', link: 'Att/p.png', from: 'vault' });
	assert.equal(placeImage('../p.png', 'p.png', 'A'), null);
	assert.equal(safePath('a/CON.png'), false);
});

test('the filters of the list all hold', () => {
	const rows: SendRow[] = [
		{ id: 'a', title: 'Peat', authors: 'Price', year: 2003, properties: { tags: ['bog', 'water'], read: true }, collections: ['c'] },
		{ id: 'b', title: 'Sand', authors: 'Ng', year: null, properties: {}, collections: [] },
	];
	const none = { text: '', from: null, to: null, collection: '', properties: [] };
	const ids = (filter: object) => filterRows(rows, { ...none, ...filter }).map((r) => r.id);
	assert.deepEqual(ids({}), ['a', 'b']);
	assert.deepEqual(ids({ from: 2000 }), ['a']);
	assert.deepEqual(ids({ text: 'ng' }), ['b']);
	assert.deepEqual(ids({ collection: 'c', properties: [{ key: 'tags', value: 'WAT' }, { key: 'read', value: '' }] }), ['a']);
	assert.deepEqual(ids({ properties: [{ key: 'tags', value: 'sand' }] }), []);
});
