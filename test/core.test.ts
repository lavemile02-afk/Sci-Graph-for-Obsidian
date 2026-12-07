import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyOf, locateAnchor, makeAnchor } from '../src/core/anchors';
import { GraphIndex } from '../src/core/graphIndex';
import { norm, personId, randomToken, shortHash, workId } from '../src/core/ids';
import { mergeWorks, undoMerge } from '../src/core/merge';
import { Assertion, Status, WorkFile } from '../src/core/model';
import { displayed, ranked, sourceRank } from '../src/core/priority';
import { FileSystem, SciGraphStore, serialize } from '../src/core/store';

const work = (id: string, over: Partial<WorkFile> = {}): WorkFile => ({
	schema_version: 1, id, born_in: 'ep', redirect: null, note: null, external_ids: [], assertions: [], references: [], user_text: '', ...over,
});
const value = (predicate: string, v: string, source: string, status: Status = 'suggested', recorded = '2026-01-01T00:00:00Z'): Assertion => ({
	id: `a-${source}-${v}`, predicate, value: v, source, episode: 'ep', status, recorded,
});

test('work ids follow the vectors of the specification', () => {
	const cases: [string, number | string, string, string][] = [
		['Price', 2003, 'Hydrology and microclimate of a partly restored cutover bog, Quebec', 'price-2003-hydrology-7365'],
		['van den Brink', 1999, 'The Effects of pesticides: a review', 'van-den-brink-1999-effects-9677'],
		['Žák', 2010, 'Évolution de la tourbière', 'zak-2010-evolution-c01c'],
		['Payette', 2001, 'Écologie des tourbières du Québec-Labrador', 'payette-2001-ecologie-d81f'],
		['International Peatland Society', 2020, 'Strategy for responsible peatland management', 'international-peatland-s-2020-strategy-cc15'],
		['李', 2015, '泥炭地的碳储量及其变化', 'anon-2015-untitled-8c41'],
		['', '', '', 'anon-nd-untitled-1cd9'],
	];
	for (const [author, year, title, id] of cases) assert.equal(workId({ author, year, title }), id);
});

test('a work id takes the first free suffix, and is not derived from anything but its input', () => {
	const taken = new Set(['price-2003-hydrology-7365', 'price-2003-hydrology-7365-2']);
	const input = { author: 'Price', year: 2003, title: 'Hydrology and microclimate of a partly restored cutover bog, Quebec' };
	assert.equal(workId(input, (id) => taken.has(id)), 'price-2003-hydrology-7365-3');
	assert.match(workId({ author: 'A', year: 'n.d.', title: 'The of' }), /^a-nd-untitled-[0-9a-f]{4}$/);
	assert.equal(workId({ fallbackText: 'Some entry' }).endsWith(shortHash('some entry')), true);
});

test('normalizes for comparison, and names persons', () => {
	assert.equal(norm('  Évolution:  ÆON—Straße! '), 'evolution aeon strasse');
	assert.equal(personId('Price, J. S.'), 'price-j-s');
	assert.match(randomToken(6, () => 0.5), /^[a-z2-7]{6}$/);
});

test('the displayed value follows the order of the sources', () => {
	const all = [value('title', 'agent', 'agent', 'established'), value('title', 'estimate', 'local-estimate'), value('title', 'list', 'bibliography'), value('title', 'alex', 'openalex'), value('title', 'cross', 'crossref'), value('title', 'note', 'note'), value('title', 'me', 'user')];
	assert.deepEqual(ranked(all, 'title').map((a) => a.value), ['me', 'note', 'cross', 'alex', 'list', 'estimate', 'agent']);
	// Citations and classification: OpenAlex before Crossref.
	assert.ok(sourceRank('openalex', 'about') < sourceRank('crossref', 'about'));
	assert.ok(sourceRank('crossref', 'title') < sourceRank('openalex', 'title'));
	assert.ok(sourceRank('agent', 'title') < sourceRank('a-personal-source', 'title'));
});

test('suggested counts, rejected and superseded do not; a same source goes by status, then date', () => {
	const all = [value('title', 'gone', 'user', 'rejected'), value('title', 'old', 'user', 'superseded'), value('title', 'kept', 'note')];
	assert.equal(displayed(all, 'title'), 'kept');
	const same = [value('title', 'recent', 'openalex', 'suggested', '2026-02-01T00:00:00Z'), value('title', 'older', 'openalex', 'suggested', '2026-01-01T00:00:00Z'), value('title', 'sure', 'openalex', 'established', '2020-01-01T00:00:00Z')];
	assert.deepEqual(ranked(same, 'title').map((a) => a.value), ['sure', 'recent', 'older']);
});

test('the time of a reading never chooses among the values of two entries', () => {
	const read = (at: string, title: string, id: string) => ({ ...value('title', title, 'bibliography', 'suggested', at), id });
	const one = [read('2026-01-01T00:00:00Z', 'A', 'a-2'), read('2026-02-01T00:00:00Z', 'B', 'a-1')];
	const other = [read('2026-02-01T00:00:00Z', 'A', 'a-2'), read('2026-01-01T00:00:00Z', 'B', 'a-1')];
	assert.equal(displayed(one, 'title'), 'B');
	assert.equal(displayed(other, 'title'), 'B');
});

test('an anchor is found by its text, by its surroundings among several, with spaces changed, or not at all', () => {
	const body = 'Intro.\n\nSmith, J. (2001). Title.\n\nMiddle.\n\nSmith, J. (2001). Title.\n\nEnd.';
	const second = body.lastIndexOf('Smith');
	const anchor = makeAnchor(body, second, second + 'Smith, J. (2001). Title.'.length);
	assert.equal(anchor.prefix.endsWith('Middle.\n\n'), true);
	assert.equal(locateAnchor(body, anchor)?.start, second);
	const moved = `A new first line.\n${body}`;
	assert.equal(moved.slice(locateAnchor(moved, anchor)?.start, (locateAnchor(moved, anchor)?.start ?? 0) + 5), 'Smith');
	assert.equal(locateAnchor(moved, anchor)?.start, second + 'A new first line.\n'.length);
	assert.ok(locateAnchor(body.replace(/Smith, J\. \(2001\)/g, 'Smith,  J.\n(2001)'), anchor));
	assert.equal(locateAnchor('Nothing like it.', anchor), null);
	assert.equal(locateAnchor(body, { ...anchor, exact: '' }), null);
});

test('context never cuts a character in two', () => {
	const body = `${'😀'.repeat(40)}X${'😀'.repeat(40)}`;
	const at = body.indexOf('X');
	const anchor = makeAnchor(body, at, at + 1);
	assert.equal(Array.from(anchor.prefix).length, 32);
	assert.equal(Array.from(anchor.suffix).length, 32);
	assert.equal(anchor.prefix.includes('�'), false);
});

test('the body leaves out the frontmatter, and an unclosed block is not one', () => {
	assert.equal(bodyOf('---\ntitle: T\n---\nText\r\nMore'), 'Text\nMore');
	assert.equal(bodyOf('---\ntitle: T\nText'), '---\ntitle: T\nText');
	assert.equal(bodyOf('No properties'), 'No properties');
});

test('the index finds works by external id, author and year, note and citation, and forgets old keys', () => {
	const index = new GraphIndex();
	const doi = { scheme: 'doi', value: '10.1/a', source: 'note', episode: 'ep', status: 'established' as Status, recorded: 'x' };
	const a = work('a', { note: 'A.md', external_ids: [doi], assertions: [value('author', 'Price, J. S.', 'note'), value('issued', '2003', 'note')] });
	const b = work('b', { assertions: [{ id: 'c', predicate: 'cites', object: 'work:a', source: 'bibliography', episode: 'ep', status: 'suggested', recorded: 'x' }] });
	index.put(a);
	index.put(b);
	assert.equal(index.withExternalId('doi', '10.1/a')[0]?.id, 'a');
	assert.equal(index.withAuthorYear('price|2003')[0]?.id, 'a');
	assert.equal(index.workOfNote('A.md')?.id, 'a');
	assert.deepEqual(index.citersOf('a').map((c) => c.from), ['b']);
	index.put({ ...b, assertions: [{ ...(b.assertions[0] as Assertion), status: 'rejected' }] });
	assert.deepEqual(index.citersOf('a'), []);
	index.put({ ...a, note: 'B.md', external_ids: [] });
	assert.equal(index.workOfNote('A.md'), null);
	assert.deepEqual(index.withExternalId('doi', '10.1/a'), []);
});

test('a merge copies everything, deletes nothing, redirects, and can be undone', () => {
	const shared = value('title', 'T', 'note');
	const from = work('from', { assertions: [shared, { id: 'a-c', predicate: 'cites', object: 'work:z', reference: 'r-1', source: 'bibliography', episode: 'ep', status: 'suggested', recorded: 'x' }], references: [{ id: 'r-1', anchor: { type: 'TextQuoteSelector', exact: 'e', prefix: '', suffix: '' }, parsed: {}, source: 'bibliography', episode: 'ep' }], external_ids: [{ scheme: 'doi', value: '10.1/x', source: 'note', episode: 'ep', status: 'established', recorded: 'x' }] });
	const into = work('into', { assertions: [{ ...shared }], references: [{ id: 'r-1', anchor: { type: 'TextQuoteSelector', exact: 'other', prefix: '', suffix: '' }, parsed: {}, source: 'bibliography', episode: 'ep' }] });
	mergeWorks(from, into, { episode: 'ep2', recorded: 'y' });
	assert.equal(from.redirect, 'into');
	assert.equal(from.assertions.length, 3);
	assert.equal(into.assertions.length, 3);
	assert.equal(new Set(into.assertions.map((a) => a.id)).size, 3);
	const moved = into.references.find((r) => r.merged_from === 'from');
	assert.notEqual(moved?.id, 'r-1');
	assert.equal(into.assertions.find((a) => a.predicate === 'cites')?.reference, moved?.id);
	assert.equal(into.external_ids.length, 1);

	const index = new GraphIndex();
	index.put(from);
	index.put(into);
	assert.equal(index.resolve('from')?.id, 'into');
	assert.equal(index.withExternalId('doi', '10.1/x')[0]?.id, 'into');

	undoMerge(from, into);
	assert.equal(from.redirect, null);
	assert.equal(into.assertions.length, 1);
	assert.equal(into.references.length, 1);
	assert.equal(into.external_ids.length, 0);
	assert.equal(from.assertions.find((a) => a.predicate === 'same-as')?.status, 'rejected');
});

test('a cycle of redirects reads the work under its own id', () => {
	const index = new GraphIndex();
	index.put(work('a', { redirect: 'b' }));
	index.put(work('b', { redirect: 'a' }));
	assert.equal(index.resolve('a')?.id, 'a');
});

/** A folder in memory, whose writes fail as many times as asked. */
function memory(failures = 0): FileSystem & { files: Map<string, string>; failed: number } {
	const files = new Map<string, string>();
	const fs = {
		files,
		failed: 0,
		exists: (p: string) => Promise.resolve(files.has(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)) || p === '.sci-graph' || p.startsWith('.sci-graph/')),
		read: (p: string) => Promise.resolve(files.get(p) ?? ''),
		readBinary: () => Promise.resolve(new ArrayBuffer(0)),
		writeBinary: () => Promise.resolve(),
		write: (p: string, d: string) => {
			if (fs.failed < failures) {
				fs.failed++;
				return Promise.reject(new Error('locked'));
			}
			files.set(p, d);
			return Promise.resolve();
		},
		replace: (a: string, b: string) => {
			files.set(b, files.get(a) ?? '');
			files.delete(a);
			return Promise.resolve();
		},
		remove: (p: string) => {
			files.delete(p);
			return Promise.resolve();
		},
		mkdir: () => Promise.resolve(),
		list: (p: string) => Promise.resolve([...files.keys()].filter((k) => k.startsWith(`${p}/`))),
	};
	return fs;
}

test('a write leaves no temporary file, retries after 0.5 s and 2 s, and logs a last failure without throwing', async () => {
	const waits: number[] = [];
	const sleep = (ms: number) => {
		waits.push(ms);
		return Promise.resolve();
	};
	const twice = memory(2);
	const store = new SciGraphStore(twice, sleep);
	assert.equal(await store.saveWork(work('a')), true);
	assert.deepEqual(waits, [500, 2000]);
	assert.deepEqual([...twice.files.keys()], ['.sci-graph/works/a.json']);

	const logged: string[] = [];
	const never = new SciGraphStore(memory(9), sleep, (message) => logged.push(message));
	assert.equal(await never.saveWork(work('a')), false);
	assert.equal(logged.length, 1);
});

test('files are read back, keep unknown fields, and a later or damaged version is never written over', async () => {
	const fs = memory();
	const store = new SciGraphStore(fs, () => Promise.resolve());
	await store.saveWork({ ...work('a'), ...{ later_field: 1 } });
	const text = fs.files.get('.sci-graph/works/a.json') ?? '';
	assert.equal(text, serialize(JSON.parse(text)));
	assert.ok(text.startsWith('{\n\t"schema_version": 1,\n\t"id": "a",'));
	assert.ok(text.endsWith('}\n'));
	const [back] = await store.loadWorks();
	assert.equal((back as unknown as { later_field: number }).later_field, 1);

	fs.files.set('.sci-graph/works/new.json', JSON.stringify({ ...work('new'), schema_version: 99 }));
	fs.files.set('.sci-graph/works/bad.json', '{ damaged');
	const again = new SciGraphStore(fs, () => Promise.resolve());
	assert.equal((await again.loadWorks()).length, 2);
	assert.equal(await again.saveWork({ ...work('new'), schema_version: 1 }), false);
	assert.equal(await again.saveWork(work('bad')), false);
	assert.equal(fs.files.get('.sci-graph/works/bad.json'), '{ damaged');
});
