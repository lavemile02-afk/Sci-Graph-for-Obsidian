import assert from 'node:assert/strict';
import test from 'node:test';
import { migrateFiles } from '../src/core/migrate';
import { migrateV4 } from '../src/core/migrateV4';
import { SCHEMA_VERSION, StoredWork } from '../src/core/model';
import { FileSystem, SciGraphStore, serialize } from '../src/core/store';

/** A folder in memory that knows its folders, as the adapter does; `list` gives what is directly in one. */
function memory(): FileSystem & { text: Map<string, string>; dirs: Set<string> } {
	const text = new Map<string, string>();
	const dirs = new Set<string>();
	const directly = (p: string, keys: Iterable<string>): string[] => [...keys].filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/'));
	return {
		text,
		dirs,
		exists: (p) => Promise.resolve(text.has(p) || dirs.has(p)),
		read: (p) => (text.has(p) ? Promise.resolve(text.get(p) ?? '') : Promise.reject(new Error('ENOENT'))),
		write: (p, d) => { text.set(p, d); return Promise.resolve(); },
		readBinary: () => Promise.resolve(new ArrayBuffer(0)),
		writeBinary: () => Promise.resolve(),
		replace: (a, b) => { text.set(b, text.get(a) ?? ''); text.delete(a); return Promise.resolve(); },
		remove: (p) => { text.delete(p); return Promise.resolve(); },
		mkdir: (p) => { dirs.add(p); return Promise.resolve(); },
		list: (p) => Promise.resolve(directly(p, text.keys())),
		folders: (p) => Promise.resolve(directly(p, dirs)),
		removeFolder: (p) => { dirs.delete(p); return Promise.resolve(); },
	};
}

const NOW = new Date('2026-11-15T10:20:30.456Z');
const OLD_NAMES = { schema_version: 1, renames: [
	{ name: 'Peat', kind: 'group', anchors: ['a', 'b'] },
	{ name: 'Bogs', kind: 'leaf', anchors: ['c'] },
	{ name: 'Wetlands', kind: 'domain', anchors: ['a'] },
	{ name: '  ', kind: 'leaf', anchors: [] },
	{ name: 'Odd', kind: 'other', anchors: [] },
] };

function v3(): ReturnType<typeof memory> {
	const fs = memory();
	fs.text.set('.sci-graph/paths.json', serialize({ schema_version: 3, paths: { 'A.md': 'a' } }));
	fs.text.set('.sci-graph/region-names.json', JSON.stringify(OLD_NAMES));
	fs.dirs.add('.sci-graph/cache');
	fs.dirs.add('.sci-graph/cache/meaning');
	fs.dirs.add('.sci-graph/cache/meaning/deep');
	fs.text.set('.sci-graph/cache/meaning/tree.json', '{}');
	fs.text.set('.sci-graph/cache/meaning/deep/vectors.bin', 'x');
	fs.text.set('.sci-graph/cache/snapshot.jsonl.gz', 'kept');
	fs.text.set('.sci-graph/works/a.json', '{}');
	return fs;
}

const namesOf = (fs: ReturnType<typeof memory>): { schema_version: number; names: { name: string; level: number; anchors: string[]; recorded: string; from: string }[] } =>
	JSON.parse(fs.text.get('.sci-graph/map/names.json') ?? '{}') as never;

test('a version-3 folder is migrated: names, former cache, witness', async () => {
	const fs = v3();
	const result = await migrateV4(fs, NOW);
	assert.deepEqual(result, { ran: true, names: 3, removed: 2 });
	const file = namesOf(fs);
	assert.equal(file.schema_version, 4);
	assert.deepEqual(file.names, [
		{ name: 'Peat', level: 1, anchors: ['a', 'b'], recorded: '2026-11-15T10:20:30Z', from: 'v3' },
		{ name: 'Bogs', level: 2, anchors: ['c'], recorded: '2026-11-15T10:20:30Z', from: 'v3' },
		{ name: 'Wetlands', level: 0, anchors: ['a'], recorded: '2026-11-15T10:20:30Z', from: 'v3' },
	]);
	assert.ok(fs.text.get('.sci-graph/map/names.json')?.startsWith('{\n\t"schema_version": 4'));
	assert.ok(fs.text.get('.sci-graph/map/names.json')?.endsWith('}\n'));
	assert.equal(fs.text.has('.sci-graph/region-names.json'), false);
	assert.equal(fs.text.get('.sci-graph/region-names.v3.json'), JSON.stringify(OLD_NAMES));
	assert.equal(fs.dirs.has('.sci-graph/cache/meaning'), false);
	assert.equal(fs.dirs.has('.sci-graph/cache/meaning/deep'), false);
	assert.deepEqual(JSON.parse(fs.text.get('.sci-graph/paths.json') ?? ''), { schema_version: 4, paths: { 'A.md': 'a' } });
	// What is not part of the migration stays.
	assert.equal(fs.text.get('.sci-graph/cache/snapshot.jsonl.gz'), 'kept');
	assert.equal(fs.text.get('.sci-graph/works/a.json'), '{}');
	assert.deepEqual([...fs.text.keys()].filter((k) => k.includes('.tmp-')), []);
});

test('a version-4 folder is left as it is', async () => {
	const fs = v3();
	fs.text.set('.sci-graph/paths.json', serialize({ schema_version: 4, paths: {} }));
	const before = new Map(fs.text);
	assert.deepEqual(await migrateV4(fs, NOW), { ran: false, names: 0, removed: 0 });
	assert.deepEqual(fs.text, before);
	assert.equal(fs.dirs.has('.sci-graph/cache/meaning'), true);
});

test('a second opening does nothing more', async () => {
	const fs = v3();
	await migrateV4(fs, NOW);
	const after = new Map(fs.text);
	assert.equal((await migrateV4(fs, new Date('2027-01-01T00:00:00Z'))).ran, false);
	assert.deepEqual(fs.text, after);
});

test('a folder without region-names.json gets no names file', async () => {
	const fs = v3();
	fs.text.delete('.sci-graph/region-names.json');
	assert.deepEqual(await migrateV4(fs, NOW), { ran: true, names: 0, removed: 2 });
	assert.equal(fs.text.has('.sci-graph/map/names.json'), false);
	assert.equal(fs.text.has('.sci-graph/region-names.v3.json'), false);
	assert.deepEqual(JSON.parse(fs.text.get('.sci-graph/paths.json') ?? ''), { schema_version: 4, paths: { 'A.md': 'a' } });
});

test('the names are appended to an existing names file, without duplicates', async () => {
	const fs = v3();
	const mine = { name: 'Peat', level: 1, anchors: ['a', 'b'], recorded: '2026-11-14T00:00:00Z', from: 'user' };
	fs.text.set('.sci-graph/map/names.json', serialize({ schema_version: 4, names: [mine] }));
	await migrateV4(fs, NOW);
	const names = namesOf(fs).names;
	assert.deepEqual(names.map((n) => n.name), ['Peat', 'Bogs', 'Wetlands']);
	assert.deepEqual(names[0], mine);
});

test('a bare array is read as well as the object', async () => {
	const fs = v3();
	fs.text.set('.sci-graph/region-names.json', JSON.stringify([{ name: 'Fens', kind: 'leaf', anchors: ['z'] }]));
	await migrateV4(fs, NOW);
	assert.deepEqual(namesOf(fs).names.map((n) => [n.name, n.level]), [['Fens', 2]]);
});

test('an interrupted migration resumes after each step', async () => {
	const full = v3();
	await migrateV4(full, NOW);

	// Stopped after the names were written, before the file was renamed.
	const a = v3();
	await migrateV4(a, NOW);
	a.text.set('.sci-graph/region-names.json', a.text.get('.sci-graph/region-names.v3.json') ?? '');
	a.text.delete('.sci-graph/region-names.v3.json');
	a.text.set('.sci-graph/paths.json', serialize({ schema_version: 3, paths: { 'A.md': 'a' } }));
	a.dirs.add('.sci-graph/cache/meaning');
	a.text.set('.sci-graph/cache/meaning/tree.json', '{}');
	const resumedA = await migrateV4(a, new Date('2026-11-16T00:00:00Z'));
	assert.equal(resumedA.names, 0);
	assert.deepEqual(a.text, full.text);
	assert.deepEqual(a.dirs, full.dirs);

	// Stopped after the names, before the former cache went.
	const b = v3();
	b.text.set('.sci-graph/map/names.json', full.text.get('.sci-graph/map/names.json') ?? '');
	b.text.set('.sci-graph/region-names.v3.json', b.text.get('.sci-graph/region-names.json') ?? '');
	b.text.delete('.sci-graph/region-names.json');
	assert.equal((await migrateV4(b, NOW)).removed, 2);
	assert.deepEqual(b.text, full.text);
	assert.equal(b.dirs.has('.sci-graph/cache/meaning'), false);

	// Stopped after the cache went, before the witness: only paths.json is left to write.
	const c = v3();
	for (const k of ['.sci-graph/cache/meaning/tree.json', '.sci-graph/cache/meaning/deep/vectors.bin']) c.text.delete(k);
	c.dirs.delete('.sci-graph/cache/meaning');
	c.dirs.delete('.sci-graph/cache/meaning/deep');
	const resumedC = await migrateV4(c, NOW);
	assert.deepEqual([resumedC.names, resumedC.removed], [3, 0]);
	assert.deepEqual(c.text, full.text);
});

test('a paths.json that cannot be read stops the migration', async () => {
	const fs = v3();
	fs.text.set('.sci-graph/paths.json', '{');
	assert.equal((await migrateV4(fs, NOW)).ran, false);
	assert.equal(fs.text.has('.sci-graph/region-names.json'), true);
	assert.equal(fs.dirs.has('.sci-graph/cache/meaning'), true);
});

test('a work file of version 3 is read the same as one of version 4, and neither is migrated', async () => {
	const file = (schema_version: number): StoredWork => ({ schema_version, id: 'w', born_in: 'ep', redirect: null, note: 'A.md', external_ids: [], assertions: [], references: [], user_text: '' });
	const fs = memory();
	const store = new SciGraphStore(fs, () => Promise.resolve());
	const trusted = (): boolean => true;
	fs.dirs.add('.sci-graph/works');
	fs.text.set('.sci-graph/works/w.json', serialize(file(3)));
	const before = migrateFiles(await store.loadWorks(), [], trusted);
	assert.equal(before.older, false);
	assert.deepEqual(before.rewrite, []);
	await migrateV4(fs, NOW);
	const after = migrateFiles(await store.loadWorks(), [], trusted);
	assert.deepEqual(after, before);
	// An ordinary write takes the current number; version 2 is still migrated.
	assert.equal(before.works[0]?.schema_version, 3);
	assert.equal(SCHEMA_VERSION, 4);
	assert.equal(migrateFiles([file(2)], [], trusted).older, true);
	assert.deepEqual(migrateFiles([file(4)], [], trusted).works.map((w) => w.schema_version), [4]);
});
