import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStored, derivedId, emptyGhost, isRecomputed, shardOf, SHARDS, storedPart, storedWork } from '../src/core/ghosts';
import { GraphIndex } from '../src/core/graphIndex';
import { migrateFiles } from '../src/core/migrate';
import { SNAPSHOT_LAYOUT, SnapshotFile, StoredGhost, StoredWork, WorkFile } from '../src/core/model';
import { displayedText } from '../src/core/priority';
import { buildSnapshot, fingerprint, fromSnapshotGhost, gzipLines, readGzipLines, readSnapshotBytes, snapshotLines, toSnapshotRow } from '../src/core/snapshot';
import { FileSystem, SciGraphStore } from '../src/core/store';
import { retarget, rejectLink } from '../src/ingest/decisions';
import { Corpus, NoteInput } from '../src/ingest/corpus';

const trusted = (s: string) => s === 'user' || s === 'note';
const note = (path: string, fm: Record<string, unknown> | null, text = ''): NoteInput => ({ path, frontmatter: fm, text });
const CITING = note('C.md', { title: 'Citing', author: ['Citing, A.'], issued: 2020 }, '# References\n\nClymo, R. S. (1970). The growth of Sphagnum. Journal of Ecology, 58, 13-49. https://doi.org/10.1000/clymo1\n');

function build(notes: NoteInput[]): Corpus {
	const corpus = new Corpus(new GraphIndex());
	for (const n of notes) corpus.readNote(n);
	for (const n of notes) corpus.linkNote(n);
	return corpus;
}

const ghostOf = (corpus: Corpus): WorkFile => [...corpus.index.works.values()].find((w) => !w.note) as WorkFile;

/** What would be on disk: the files of the works with a note, as JSON, and the store. */
function disk(corpus: Corpus): { files: StoredWork[]; stored: StoredGhost[] } {
	const files = [...corpus.index.works.values()].filter((w) => w.note).map((w) => JSON.parse(JSON.stringify(storedWork(w, trusted))) as StoredWork);
	return { files, stored: SHARDS.flatMap((s) => Object.values(corpus.shardContent(s))) };
}

/** A corpus started again from what is on disk: with the snapshot, or reading every note again. */
async function restart(corpus: Corpus, how: 'rebuild' | 'snapshot', notes: NoteInput[]): Promise<Corpus> {
	const { files, stored } = disk(corpus);
	const snapshot = JSON.parse(JSON.stringify(await buildSnapshot(corpus.index.works.values(), 'x', {}, '2026-11-08T00:00:00Z', trusted))) as SnapshotFile;
	const migrated = migrateFiles(files, stored, trusted);
	const next = new Corpus(new GraphIndex());
	next.paths = { ...corpus.paths };
	for (const work of migrated.works) next.index.put(work);
	if (how === 'snapshot') {
		await next.loadSnapshot(snapshot, migrated.stored);
		return next;
	}
	await next.loadStoredGhosts(migrated.stored);
	for (const n of notes) next.readNote(n);
	for (const n of notes) next.linkNote(n);
	return next;
}

test('a ghost is in one of 16 files, always the same', () => {
	assert.ok(SHARDS.includes(shardOf('clymo-1970-growth-1234')));
	assert.equal(shardOf('clymo-1970-growth-1234'), shardOf('clymo-1970-growth-1234'));
	const seen = new Set(Array.from({ length: 400 }, (_, i) => shardOf(`work-${i}`)));
	assert.equal(seen.size, 16);
});

test('a ghost gets no file, and nothing of what a list says goes to the store or the episodes', () => {
	const corpus = build([CITING]);
	const ghost = ghostOf(corpus);
	assert.equal(displayedText(ghost.assertions, 'container-title'), 'Journal of Ecology');
	assert.deepEqual([...corpus.dirtyWorks], [corpus.paths['C.md']]);
	assert.equal(storedPart(ghost, trusted), null);
	for (const s of SHARDS) assert.deepEqual(corpus.shardContent(s), {});
	assert.deepEqual(corpus.finishEpisodes(), []);
});

test('a work file keeps no entry, no parsed value, nothing the note gives back', () => {
	const corpus = build([CITING]);
	const file = storedWork(corpus.index.workOfNote('C.md') as WorkFile, trusted);
	assert.deepEqual(file.assertions, []);
	assert.deepEqual(file.external_ids, []);
	assert.deepEqual(file.references, []);
	assert.equal(file.schema_version, 4);
	assert.equal(file.note, 'C.md');
});

test('a work file keeps a decision on a link, with the anchor of its entry and nothing else of it', () => {
	const corpus = build([CITING]);
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	rejectLink(corpus, work.id, work.references[0]?.id ?? '');
	const file = storedWork(work, trusted);
	assert.equal(file.references.length, 1);
	assert.deepEqual(Object.keys(file.references[0] ?? {}).sort(), ['anchor', 'id']);
	assert.deepEqual(file.assertions.map((a) => [a.predicate, a.status]), [['cites', 'rejected']]);
});

test('what the user decides is kept; what a list says is recomputed, under the same ids', async () => {
	const corpus = build([CITING]);
	const ghost = ghostOf(corpus);
	const title = ghost.assertions.find((a) => a.predicate === 'title');
	assert.ok(title);
	title.status = 'rejected';
	const volume = ghost.assertions.find((a) => a.predicate === 'volume');
	assert.ok(volume);
	volume.status = 'established';
	ghost.user_text = 'What I wrote.';
	ghost.assertions.push({ id: 'a-user01', predicate: 'abstract', value: 'My abstract', source: 'user', episode: 'ep', status: 'established', recorded: 'x' });
	ghost.assertions.push({ id: 'a-agent1', predicate: 'about', object: 'keyword:peat', source: 'agent', episode: 'ep', status: 'suggested', recorded: 'x' });
	const stored = storedPart(ghost, trusted);
	assert.deepEqual(stored?.assertions.map((a) => a.id).sort(), [title.id, volume.id, 'a-agent1', 'a-user01'].sort());
	assert.equal(stored?.user_text, 'What I wrote.');

	for (const how of ['rebuild', 'snapshot'] as const) {
		const again = ghostOf(await restart(corpus, how, [CITING]));
		assert.equal(again.id, ghost.id, how);
		assert.equal(again.user_text, 'What I wrote.', how);
		assert.equal(again.assertions.find((a) => a.id === title.id)?.status, 'rejected', how);
		assert.equal(again.assertions.find((a) => a.id === volume.id)?.status, 'established', how);
		assert.equal(displayedText(again.assertions, 'title'), '', how);
		assert.equal(displayedText(again.assertions, 'abstract'), 'My abstract', how);
		assert.equal(again.assertions.filter((a) => a.predicate === 'volume').length, 1, how);
		assert.equal(again.external_ids[0]?.value, '10.1000/clymo1', how);
	}
});

test('a ghost with something kept is found again, even when another note comes first and calls it otherwise', async () => {
	const corpus = build([CITING]);
	const ghost = ghostOf(corpus);
	ghost.user_text = 'Kept.';
	const earlier = note('A.md', { title: 'A', author: ['A, B.'], issued: 2019 }, '# References\n\nClymo, R. S. (1970). Growth of Sphagnum, as this note words it. J. Ecol., 58. https://doi.org/10.1000/clymo1\n');
	const again = await restart(corpus, 'rebuild', [earlier, CITING]);
	const ghosts = [...again.index.works.values()].filter((w) => !w.note);
	assert.deepEqual(ghosts.map((g) => g.id), [ghost.id]);
	assert.equal(ghosts[0]?.user_text, 'Kept.');
	assert.equal(again.index.citersOf(ghost.id).length, 2);
});

test('a ghost whose title the user corrected still receives its entries', async () => {
	const noDoi = note('C.md', { title: 'Citing', author: ['Citing, A.'], issued: 2020 }, '# References\n\nRoy, V. (2001). Water table in a restored bog. J, 1.\n');
	const corpus = build([noDoi]);
	const ghost = ghostOf(corpus);
	ghost.assertions.push({ id: 'a-user01', predicate: 'title', value: 'Something else entirely', source: 'user', episode: 'ep', status: 'established', recorded: 'x' });
	const again = await restart(corpus, 'rebuild', [noDoi]);
	assert.deepEqual([...again.index.works.values()].filter((w) => !w.note).map((g) => g.id), [ghost.id]);
	assert.equal(again.index.citersOf(ghost.id).length, 1);
});

test('a link the user chose survives every restart, and its ghost keeps its id', async () => {
	const other = note('D.md', { title: 'D', author: ['D, E.'], issued: 2021 }, '# References\n\nRoy, V. (2001). Another work of the list. J, 1.\n');
	const notes = [CITING, other];
	const corpus = build(notes);
	const citing = corpus.index.workOfNote('C.md') as WorkFile;
	const target = [...corpus.index.works.values()].find((w) => !w.note && w.id.startsWith('roy')) as WorkFile;
	retarget(corpus, citing.id, citing.references[0]?.id ?? '', target.id);
	for (const how of ['rebuild', 'snapshot'] as const) {
		const again = await restart(corpus, how, notes);
		const work = again.index.workOfNote('C.md') as WorkFile;
		assert.deepEqual(work.assertions.filter((a) => a.predicate === 'cites' && a.status === 'established').map((a) => a.object), [`work:${target.id}`], how);
		assert.ok(again.index.works.has(target.id), how);
		assert.equal(work.references[0]?.parsed.issued, 1970, how);
	}
});

test('the id of an entry follows its text: other entries or new spaces do not change it', () => {
	const first = note('C.md', { title: 'C', author: ['C, D.'], issued: 2020 }, '# References\n\nRoy, V. (2001). A work of the list. J, 1.\n');
	const corpus = build([first]);
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	const id = work.references[0]?.id;
	rejectLink(corpus, work.id, id ?? '');
	const changed = note('C.md', { title: 'C', author: ['C, D.'], issued: 2020 }, '# References\n\nAdam, B. (1999). A first entry now. K, 3.\n\nRoy, V. (2001). A  work of the  list. J, 1.\n');
	corpus.linkNote(changed);
	const again = work.references.find((r) => r.anchor.exact.startsWith('Roy'));
	assert.equal(again?.id, id);
	assert.equal(again?.orphaned, undefined);
	assert.equal(work.references[0]?.anchor.exact.startsWith('Adam'), true);
	assert.deepEqual(work.assertions.filter((a) => a.predicate === 'cites' && a.reference === id).map((a) => a.status), ['rejected']);
});

test('the snapshot gives the same works as reading the notes again', async () => {
	const notes = [CITING, note('D.md', { title: 'D', author: ['D, E.'], issued: 2021 }, '# References\n\nRoy, V. (2001). Another work of the list. J, 1.\n')];
	const corpus = build(notes);
	const shape = (c: Corpus) => [...c.index.works.values()].map((w) => [w.id, w.assertions.map((a) => [a.id, a.predicate, a.value, a.object, a.status, a.reference]).sort(), w.external_ids.map((e) => e.value), w.references.map((r) => [r.id, r.anchor, r.parsed])]).sort();
	assert.deepEqual(shape(await restart(corpus, 'snapshot', notes)), shape(await restart(corpus, 'rebuild', notes)));
	const snapshot = await buildSnapshot(corpus.index.works.values(), 'x', { 'C.md': [1, 2] }, 'now', trusted);
	assert.equal(snapshot.rows.length, corpus.index.works.size);
	assert.deepEqual(await readSnapshotBytes(await gzipLines(await snapshotLines(snapshot))), snapshot);
	const row = toSnapshotRow(ghostOf(corpus), trusted);
	assert.equal(fromSnapshotGhost(row, 'now', trusted).id, row.i);
});

test('a topic keeps its score and its episode through the snapshot', () => {
	const ghost = emptyGhost('w-topic', 'ep-1');
	ghost.assertions.push({ id: 'a1', predicate: 'about', object: 'topic:T1', source: 'openalex', score: 0.8, episode: 'ep-1', status: 'suggested', recorded: 'now' });
	const back = fromSnapshotGhost(toSnapshotRow(ghost, trusted), 'now', trusted);
	const topic = back.assertions.find((a) => a.predicate === 'about');
	assert.deepEqual([topic?.score, topic?.episode, topic?.object], [0.8, 'ep-1', 'topic:T1']);
});

test('the fingerprint follows the links decided, and the works with a note', () => {
	const corpus = build([CITING]);
	const before = fingerprint(corpus.index.works.values(), trusted);
	const bare = migrateFiles(disk(corpus).files, [], trusted).works;
	assert.equal(fingerprint(bare, trusted), before, 'what the files give and what is in memory agree');
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	const link = work.assertions.find((a) => a.predicate === 'cites');
	assert.ok(link);
	link.status = 'rejected';
	assert.notEqual(fingerprint(corpus.index.works.values(), trusted), before);
});

test('a note added with the DOI of a ghost takes it: same id, its file now, what was kept moved there, the rest left', () => {
	const corpus = build([CITING]);
	const ghost = ghostOf(corpus);
	const id = ghost.id;
	ghost.user_text = 'Written on the ghost.';
	ghost.assertions.push({ id: 'a-user01', predicate: 'abstract', value: 'Mine', source: 'user', episode: 'ep', status: 'established', recorded: 'x' });
	corpus.dirtyWorks.clear();
	corpus.dirtyShards.clear();
	const work = corpus.readNote(note('Clymo.md', { title: 'The growth of Sphagnum', author: ['Clymo, R. S.'], issued: 1970, DOI: '10.1000/clymo1' }));
	assert.equal(work.id, id);
	assert.equal(work.note, 'Clymo.md');
	assert.ok(corpus.dirtyWorks.has(id));
	assert.ok(corpus.dirtyShards.has(shardOf(id)));
	assert.deepEqual(corpus.shardContent(shardOf(id)), {});
	assert.equal(work.user_text, 'Written on the ghost.');
	assert.equal(displayedText(work.assertions, 'abstract'), 'Mine');
	assert.ok(work.assertions.every((a) => a.source !== 'bibliography'));
	assert.equal(corpus.index.citersOf(id).length, 1);
});

test('a deleted note loses its file and stays a ghost with its links, in the store', () => {
	const corpus = build([CITING]);
	const id = corpus.paths['C.md'] ?? '';
	corpus.dirtyWorks.clear();
	corpus.removeNote('C.md');
	assert.ok(corpus.removedWorks.has(id));
	assert.ok(!corpus.dirtyWorks.has(id));
	const stored = corpus.shardContent(shardOf(id))[id];
	assert.equal(stored?.references?.length, 1);
	assert.equal(stored?.references?.[0]?.parsed.issued, 1970);
	assert.ok(stored?.assertions.some((a) => a.predicate === 'title' && a.source === 'note'));
	assert.ok(stored?.assertions.some((a) => a.predicate === 'cites' && a.source === 'bibliography'));
	const back = corpus.readNote(note('C2.md', { title: 'Citing', author: ['Citing, A.'], issued: 2020 }));
	assert.notEqual(back.id, undefined);
});

test('a ghost nothing cites and nothing keeps goes; one with something to keep stays', async () => {
	const corpus = build([CITING]);
	const ghost = ghostOf(corpus);
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	rejectLink(corpus, work.id, work.references[0]?.id ?? '');
	ghost.user_text = 'Kept';
	await corpus.pruneGhosts();
	assert.ok(corpus.index.works.has(ghost.id));
	ghost.user_text = '';
	await corpus.pruneGhosts();
	assert.ok(!corpus.index.works.has(ghost.id));
});

test('recomputed statements do not count as decided, whatever the trust', () => {
	const withNote = { note: 'C.md' };
	const ghost = { note: null };
	assert.ok(isRecomputed({ source: 'bibliography', status: 'suggested' }, withNote, trusted));
	assert.ok(isRecomputed({ source: 'note', status: 'established' }, withNote, trusted));
	assert.ok(!isRecomputed({ source: 'note', status: 'established' }, ghost, trusted));
	assert.ok(!isRecomputed({ source: 'bibliography', status: 'suggested', reference: 'r-1' }, ghost, trusted));
	assert.ok(!isRecomputed({ source: 'bibliography', status: 'established' }, withNote, trusted));
	assert.ok(!isRecomputed({ source: 'bibliography', status: 'rejected' }, withNote, trusted));
	assert.ok(!isRecomputed({ source: 'bibliography', status: 'suggested', merged_from: 'b' }, withNote, trusted));
	assert.ok(isRecomputed({ source: 'openalex', status: 'established' }, withNote, () => true));
	assert.ok(!isRecomputed({ source: 'agent', status: 'suggested' }, withNote, trusted));
	assert.ok(!isRecomputed({ source: 'user', status: 'established' }, withNote, trusted));
	assert.equal(derivedId({ predicate: 'title', value: 'A Title', source: 'openalex' }), derivedId({ predicate: 'title', value: 'a  title', source: 'openalex' }));
});

test('what the store keeps replaces a statement, and adds what it does not know', () => {
	const ghost = emptyGhost('g', 'ep1');
	ghost.assertions.push({ id: 'a-1', predicate: 'title', value: 'T', source: 'bibliography', episode: 'ep1', status: 'suggested', recorded: 'r' });
	applyStored(ghost, { id: 'g', born_in: 'ep0', redirect: null, external_ids: [], assertions: [{ id: 'a-1', predicate: 'title', value: 'T', source: 'bibliography', episode: 'ep1', status: 'rejected', recorded: 'r' }], user_text: 'x' });
	assert.equal(ghost.assertions.length, 1);
	assert.equal(ghost.assertions[0]?.status, 'rejected');
	assert.equal(ghost.born_in, 'ep0');
});

// ----- Older files -----

const ANCHOR = (exact: string) => ({ type: 'TextQuoteSelector' as const, exact, prefix: '', suffix: '' });
const OLD_ASSERTION = { episode: 'ep-2026-11-05-note-abcd', recorded: 'r' };

function oldWork(): StoredWork {
	return {
		schema_version: 2, id: 'c-2020-citing-1234', born_in: 'ep-2026-11-05-note-abcd', redirect: null, note: 'C.md', user_text: '',
		external_ids: [{ scheme: 'doi', value: '10.1/c', source: 'note', status: 'established', ...OLD_ASSERTION }],
		assertions: [
			{ id: 'a-1', predicate: 'title', value: 'Citing', source: 'note', status: 'established', ...OLD_ASSERTION },
			{ id: 'a-2', predicate: 'title', value: 'Old', source: 'note', status: 'superseded', ...OLD_ASSERTION },
			{ id: 'a-3', predicate: 'cites', object: 'work:kept-ghost', reference: 'r-1', source: 'bibliography', status: 'suggested', ...OLD_ASSERTION },
			{ id: 'a-4', predicate: 'cites', object: 'work:gone-ghost', reference: 'r-2', source: 'bibliography', status: 'rejected', ...OLD_ASSERTION },
			{ id: 'a-5', predicate: 'cites', object: 'work:chosen-ghost', reference: 'r-2', source: 'user', status: 'established', ...OLD_ASSERTION },
			{ id: 'a-6', predicate: 'about', object: 'keyword:peat', source: 'agent', status: 'suggested', ...OLD_ASSERTION },
		],
		references: [
			{ id: 'r-1', anchor: ANCHOR('First entry'), parsed: { title: 'First', issued: 2001 }, source: 'bibliography', episode: 'ep' },
			{ id: 'r-2', anchor: ANCHOR('Second entry'), parsed: { title: 'Second', DOI: '10.1/s' }, source: 'bibliography', episode: 'ep' },
			{ id: 'r-3', anchor: ANCHOR('Third entry'), parsed: { title: 'Third' }, source: 'bibliography', episode: 'ep' },
		],
	};
}

test('a file of version 2 keeps only its decisions, under entry ids taken from the text', () => {
	const m = migrateFiles([oldWork()], [], trusted);
	assert.deepEqual(m.rewrite, ['c-2020-citing-1234']);
	assert.ok(m.older);
	const [work] = m.works;
	assert.ok(work);
	assert.deepEqual(work.assertions.map((a) => a.id), ['a-4', 'a-5', 'a-6']);
	assert.deepEqual(work.external_ids, []);
	assert.equal(work.references.length, 1);
	assert.equal(work.references[0]?.anchor.exact, 'Second entry');
	assert.match(work.references[0]?.id ?? '', /^r-[0-9a-f]{8}$/);
	assert.equal(work.assertions[0]?.reference, work.references[0]?.id);
	assert.equal(work.assertions[1]?.reference, work.references[0]?.id);
});

test('a ghost of the old store learns what entries call it, and a chosen ghost is kept', () => {
	const kept: StoredGhost = { id: 'kept-ghost', born_in: 'ep', redirect: null, external_ids: [], assertions: [], user_text: 'Mine' };
	const m = migrateFiles([oldWork()], [kept], trusted);
	assert.deepEqual(m.stored.find((g) => g.id === 'kept-ghost')?.identity, { title: 'First', issued: 2001 });
	const chosen = m.stored.find((g) => g.id === 'chosen-ghost');
	assert.equal(chosen?.pinned, true);
	assert.deepEqual(chosen?.identity, { title: 'Second', DOI: '10.1/s' });
	assert.equal(m.stored.some((g) => g.id === 'gone-ghost'), false);
	assert.ok(m.shards.has(shardOf('kept-ghost')));
	assert.ok(m.shards.has(shardOf('chosen-ghost')));
});

test('a ghost with its own file, of version 1, goes to the store', () => {
	const ghost: StoredWork = { schema_version: 1, id: 'g', born_in: 'ep', redirect: null, note: null, external_ids: [], references: [], user_text: 'Mine', assertions: [{ id: 'a-1', predicate: 'title', value: 'T', source: 'bibliography', status: 'suggested', ...OLD_ASSERTION }] };
	const m = migrateFiles([ghost], [], trusted);
	assert.deepEqual(m.removed, ['g']);
	assert.deepEqual(m.works, []);
	assert.equal(m.stored[0]?.user_text, 'Mine');
	assert.deepEqual(m.stored[0]?.assertions, []);
});

test('a file of the current version is left alone', () => {
	const file = storedWork(build([CITING]).index.workOfNote('C.md') as WorkFile, trusted);
	const m = migrateFiles([file], [], trusted);
	assert.deepEqual(m.rewrite, []);
	assert.equal(m.older, false);
	assert.equal(m.works.length, 1);
});

// ----- On disk -----

function files(): FileSystem & { text: Map<string, string>; binary: Map<string, Uint8Array> } {
	const text = new Map<string, string>();
	const binary = new Map<string, Uint8Array>();
	return {
		text,
		binary,
		exists: (p) => Promise.resolve(text.has(p) || binary.has(p) || !p.endsWith('z') && !p.endsWith('.json')),
		read: (p) => Promise.resolve(text.get(p) ?? ''),
		write: (p, d) => { text.set(p, d); return Promise.resolve(); },
		readBinary: (p) => Promise.resolve((binary.get(p) ?? new Uint8Array()).slice().buffer),
		writeBinary: (p, d) => { binary.set(p, d); return Promise.resolve(); },
		replace: (a, b) => {
			if (text.has(a)) { text.set(b, text.get(a) ?? ''); text.delete(a); }
			if (binary.has(a)) { binary.set(b, binary.get(a) ?? new Uint8Array()); binary.delete(a); }
			return Promise.resolve();
		},
		remove: (p) => { text.delete(p); binary.delete(p); return Promise.resolve(); },
		mkdir: () => Promise.resolve(),
		list: (p) => Promise.resolve([...text.keys()].filter((k) => k.startsWith(`${p}/`))),
	};
}

test('the store writes 16 files at most, leaves no empty one, and reads them all back', async () => {
	const fs = files();
	const store = new SciGraphStore(fs, () => Promise.resolve());
	const kept = { id: 'g', born_in: 'ep', redirect: null, external_ids: [], assertions: [], user_text: 'x' };
	await store.saveShard('a', { g: kept });
	assert.deepEqual([...fs.text.keys()], ['.sci-graph/ghosts/a.json']);
	assert.deepEqual(await store.loadGhosts(), [kept]);
	await store.saveShard('a', {});
	assert.equal(fs.text.size, 0);
	assert.deepEqual(await store.loadGhosts(), []);
});

test('a listing that fails while a temporary file goes is tried again', async () => {
	const fs = files();
	fs.text.set('.sci-graph/works/a.json', JSON.stringify({ schema_version: 3, id: 'a' }));
	fs.text.set('.sci-graph/works/b.json.tmp-abcd', '{');
	const list = fs.list.bind(fs);
	let failures = 1;
	fs.list = (p) => (failures-- > 0 ? Promise.reject(new Error('ENOENT')) : list(p));
	const slept: number[] = [];
	const store = new SciGraphStore(fs, (ms) => { slept.push(ms); return Promise.resolve(); });
	assert.deepEqual((await store.loadWorks()).map((w) => w.id), ['a']);
	assert.deepEqual(slept, [500]);
});

test('the snapshot is compressed, read back, and ignored if damaged or of another version', async () => {
	const accents = await readSnapshotBytes(await gzipLines([`${JSON.stringify({ built: 'Été 2026' })}\n`]));
	assert.equal(accents.built, 'Été 2026');
	// Compressed part by part: many parts, a line longer than one, and nothing lost.
	const long = [`${'é'.repeat(600_000)}\n`, ...Array.from({ length: 40_000 }, (_, i) => `line ${i}\n`)];
	const read: string[] = [];
	await readGzipLines(await gzipLines(long), (line) => read.push(`${line}\n`));
	assert.deepEqual(read, long);
	const fs = files();
	const store = new SciGraphStore(fs, () => Promise.resolve(), () => undefined);
	assert.equal(await store.loadSnapshot(), null);
	const older = { schema_version: 4, built: 'now', fingerprint: 'f', notes: {}, rows: [] };
	await store.saveSnapshot(older);
	assert.equal(await store.loadSnapshot(), null, 'a snapshot of an older layout is built again');
	await store.saveSnapshot({ schema_version: 4, layout: SNAPSHOT_LAYOUT, built: 'now', fingerprint: 'f', notes: { 'A.md': [1, 2] }, rows: [{ i: 'g', x: [], a: [['title', 'T', null, 'bibliography', null, null]] }] });
	assert.deepEqual([...fs.binary.keys()], ['.sci-graph/cache/snapshot.jsonl.gz']);
	assert.equal((await store.loadSnapshot())?.rows[0]?.i, 'g');
	fs.binary.set('.sci-graph/cache/snapshot.jsonl.gz', new Uint8Array([1, 2, 3]));
	assert.equal(await store.loadSnapshot(), null);
	fs.binary.set('.sci-graph/cache/snapshot.jsonl.gz', await gzipLines([JSON.stringify({ schema_version: 2 })]));
	assert.equal(await store.loadSnapshot(), null);
});

test('catalogue answers kept in cache/ move to catalogues/ once, and are read there', async () => {
	const fs = files();
	const removed: string[] = [];
	fs.folders = (p) => Promise.resolve(p === '.sci-graph/cache/catalogues' && [...fs.binary.keys()].some((k) => k.startsWith(`${p}/ep-b/`)) ? ['.sci-graph/cache/catalogues/ep-b'] : []);
	fs.removeFolder = (p) => { removed.push(p); return Promise.resolve(); };
	// The test folder lists what is below a folder at any depth; the adapter only what is directly in it.
	fs.list = (p) => Promise.resolve([...fs.text.keys(), ...fs.binary.keys()].filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/')));
	fs.text.set('.sci-graph/cache/catalogue-state.json', '{"dois":{"10.1/a":"W1"}}');
	fs.text.set('.sci-graph/cache/positions.json', '{}');
	fs.binary.set('.sci-graph/cache/catalogues/ep-a.jsonl.gz', await gzipLines(['{"n":1}\n']));
	fs.binary.set('.sci-graph/cache/catalogues/ep-b/0000.jsonl.gz', await gzipLines(['{"n":2}\n']));
	fs.binary.set('.sci-graph/cache/catalogues/ep-b/0001.jsonl.gz', await gzipLines(['{"n":3}\n']));
	const store = new SciGraphStore(fs, () => Promise.resolve());
	assert.equal(await store.moveCataloguesOutOfCache(), 4);
	assert.deepEqual([...fs.text.keys()].sort(), ['.sci-graph/cache/positions.json', '.sci-graph/catalogues/state.json']);
	assert.deepEqual([...fs.binary.keys()].sort(), ['.sci-graph/catalogues/ep-a.jsonl.gz', '.sci-graph/catalogues/ep-b/0000.jsonl.gz', '.sci-graph/catalogues/ep-b/0001.jsonl.gz']);
	assert.deepEqual(removed, ['.sci-graph/cache/catalogues/ep-b', '.sci-graph/cache/catalogues']);
	assert.deepEqual(await store.readCatalogueJson('state.json'), { dois: { '10.1/a': 'W1' } });
	assert.deepEqual(await store.readResponses('ep-b'), [{ n: 2 }, { n: 3 }]);
	// Nothing to move the second time; a file already at its new place is never written over.
	assert.equal(await store.moveCataloguesOutOfCache(), 0);
	fs.text.set('.sci-graph/cache/catalogue-state.json', '{"older":true}');
	assert.equal(await store.moveCataloguesOutOfCache(), 0);
	assert.deepEqual(await store.readCatalogueJson('state.json'), { dois: { '10.1/a': 'W1' } });
});

test('readings of notes stored by an older version go; other episodes stay', async () => {
	const fs = files();
	fs.text.set('.sci-graph/episodes/ep-a.json', JSON.stringify({ schema_version: 2, id: 'ep-a', source: 'note' }));
	fs.text.set('.sci-graph/episodes/ep-b.json', JSON.stringify({ schema_version: 2, id: 'ep-b', source: 'bibliography' }));
	fs.text.set('.sci-graph/episodes/ep-c.json', JSON.stringify({ schema_version: 2, id: 'ep-c', source: 'user' }));
	await new SciGraphStore(fs, () => Promise.resolve()).removeReadingEpisodes();
	assert.deepEqual([...fs.text.keys()], ['.sci-graph/episodes/ep-c.json']);
});
