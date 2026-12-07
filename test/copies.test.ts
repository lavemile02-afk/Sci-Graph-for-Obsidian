import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storedPart } from '../src/core/ghosts';
import { GraphIndex } from '../src/core/graphIndex';
import { AssertionValue, EpisodeFile, WorkFile } from '../src/core/model';
import { Corpus, NoteInput } from '../src/ingest/corpus';
import { consolidateGhosts, findCopies, findProbableCopies, keepFirst, mergeCopies, undoCopies } from '../src/ingest/copies';

const citing = (entries: string[], path = 'C.md'): NoteInput => ({ path, frontmatter: { title: `Citing ${path}`, author: ['Citing, A.'], issued: 2020 }, text: `# References\n\n${entries.join('\n\n')}\n` });

function build(notes: NoteInput[]): Corpus {
	const corpus = new Corpus(new GraphIndex());
	for (const n of notes) corpus.readNote(n);
	for (const n of notes) corpus.linkNote(n);
	return corpus;
}

const ghosts = (c: Corpus): WorkFile[] => [...c.index.works.values()].filter((w) => !w.note && !w.redirect);

/** A ghost as an older version left it: with no regard for the ghosts already there. */
function oldGhost(corpus: Corpus, values: Record<string, AssertionValue>, doi?: string, isbn?: string): WorkFile {
	const author = Array.isArray(values.author) ? String(values.author[0]).split(',')[0] : '';
	const work = corpus.createWork('bibliography', null, { author, year: String(values.issued ?? ''), title: String(values.title ?? ''), fallbackText: 'x' });
	for (const [predicate, value] of Object.entries(values)) work.assertions.push({ id: `a-${work.id}-${predicate}`, predicate, value, source: 'bibliography', episode: 'ep-reading-bibliography', status: 'suggested', recorded: 'r' });
	const external = (scheme: string, value: string) => work.external_ids.push({ scheme, value, source: 'bibliography', episode: 'ep-reading-bibliography', status: 'suggested', recorded: 'r' });
	if (doi) external('doi', doi);
	if (isbn) external('isbn', isbn);
	corpus.index.put(work);
	return work;
}

const ROY = { title: 'Water table dynamics of a restored peatland', author: ['Roy, V.'], issued: 2001 };

// ----- A work is born once -----

test('every way of writing one reference makes one ghost', () => {
	const corpus = build([citing([
		'Clymo, R. S. and P. M. Hayward. 1982. The ecology of *Sphagnum.* p. 229-289. In A. J. E. Smith (ed.) Bryophyte Ecology.',
		'[Clymo, R.S., Hayward, P.M., 1982. The ecology of Sphagnum. In: Smith, A.J. (Ed.), Bryophyte Ecology. Chapman & Hall](http://refhub.elsevier.com/x)',
		'Clymo, R.S., and Hayward, P.M. 1982. The ecology of Sphagnum. In Bryophyte ecology. Edited by A.J.E. Smith.',
		'Clymo, R.S. & Hayward, P.M. (1982) The ecology of Sphagnum. Bryophyte Ecology (ed. A. J. E. Smith), pp. 229-289.',
	])]);
	assert.equal(ghosts(corpus).length, 1);
	assert.match(ghosts(corpus)[0]?.id ?? '', /^clymo-1982-ecology-[0-9a-f]{4}$/);
});

test('a year the reader takes elsewhere in the entry does not make a second ghost', () => {
	const corpus = build([citing([
		'Ivanov, K. E. 1981. Water movement in mirelands. London: Academic Press.',
		'Ivanov, K. E. 1981 Water movement in mirelands. Translated by A. Thomson & H. A. P. Ingram from: Ivanov, K. E. (1975) Vodoobmen.',
	])]);
	assert.equal(ghosts(corpus).length, 1);
});

test('an entry wrapped in a link finds the note of its work', () => {
	const notes: NoteInput[] = [{ path: 'Yu.md', frontmatter: { title: 'Northern peatland carbon stocks and dynamics: a review', author: ['Yu, Z.'], issued: 2012 }, text: '' }, citing(['[Yu, Z., 2012. Northern peatland carbon stocks and dynamics: a review. Biogeosciences 9](http://refhub.elsevier.com/y)'])];
	assert.equal(ghosts(build(notes)).length, 0);
});

test('copies left by an older version no longer multiply', () => {
	const corpus = build([]);
	oldGhost(corpus, ROY);
	oldGhost(corpus, ROY);
	const note = citing(['Roy, V. (2001). Water table dynamics of a restored peatland. J, 1.']);
	corpus.readNote(note);
	corpus.linkNote(note);
	assert.equal(ghosts(corpus).length, 2);
});

test('two different DOIs stay two ghosts, even under one title', () => {
	const corpus = build([citing([
		'Roy, V. (2001). Water table dynamics of a restored peatland. J, 1. https://doi.org/10.1000/one1',
		'Roy, V. (2001). Water table dynamics of a restored peatland. J, 2. https://doi.org/10.1000/two2',
	])]);
	assert.equal(ghosts(corpus).length, 2);
});

// ----- Finding copies -----

test('copies are certain by DOI, or by first author, year and title', () => {
	const corpus = build([]);
	const a = oldGhost(corpus, ROY);
	const b = oldGhost(corpus, { ...ROY, title: 'WATER table dynamics of a restored peatland!' });
	const c = oldGhost(corpus, { ...ROY, title: 'Another subject altogether, in the same year' });
	const d = oldGhost(corpus, { title: 'Peat', author: ['Lee, K.'], issued: 1999 }, '10.1000/same1');
	const e = oldGhost(corpus, { title: 'Peat and water', author: ['Lee, K. M.'], issued: 1999 }, '10.1000/same1');
	const groups = findCopies(corpus.index);
	assert.equal(groups.length, 2);
	assert.deepEqual(groups.map((g) => [...g.copies, g.keep].map((w) => w.id).sort()), [[d.id, e.id].sort(), [a.id, b.id].sort()]);
	assert.deepEqual(groups.map((g) => g.reasons), [['doi'], ['identity']]);
	assert.equal(groups.flatMap((g) => [g.keep, ...g.copies]).includes(c), false);
});

test('what is not certain is not merged: other DOIs, unrelated works on one DOI, chapters of a book, a fragment for a title', () => {
	const corpus = build([]);
	oldGhost(corpus, ROY, '10.1000/one1');
	oldGhost(corpus, ROY, '10.1000/two2');
	oldGhost(corpus, { title: 'Hydrology of bogs and fens', author: ['Aaa, B.'], issued: 2000 }, '10.1000/cut1');
	oldGhost(corpus, { title: 'Insects of the boreal zone', author: ['Zzz, C.'], issued: 2010 }, '10.1000/cut1');
	oldGhost(corpus, { title: 'Chapter on hydrology of bogs', author: ['Lee, K.'], issued: 2005 }, undefined, '9781234567897');
	oldGhost(corpus, { title: 'Insects and other animals', author: ['Lee, K.'], issued: 2005 }, undefined, '9781234567897');
	oldGhost(corpus, { title: 'Peat', author: ['Lee, K.'], issued: 1999 });
	oldGhost(corpus, { title: 'Peat', author: ['Lee, K.'], issued: 1999 });
	assert.deepEqual(findCopies(corpus.index), []);
});

test('a DOI cut by the conversion is the same DOI', () => {
	const corpus = build([]);
	oldGhost(corpus, ROY, '10.1000/abc1def');
	oldGhost(corpus, ROY, '10.1000/abc1');
	assert.equal(findCopies(corpus.index).length, 1);
});

test('titles alike without being the same are proposed, not merged', () => {
	const corpus = build([]);
	const a = oldGhost(corpus, { ...ROY, title: 'Water table dynamics of restored peatlands in Quebec' });
	const b = oldGhost(corpus, { ...ROY, title: 'Water-table dynamics of restored peatlands, in Quebec, the' });
	assert.deepEqual(findCopies(corpus.index), []);
	const [pair] = findProbableCopies(corpus.index);
	assert.deepEqual([pair?.a.id, pair?.b.id].sort(), [a.id, b.id].sort());
});

// ----- Which work is kept -----

test('the work kept: a note, then an informative id, that of the title most read first, then the oldest', () => {
	const work = (id: string, more: Partial<WorkFile> = {}): WorkFile => ({ schema_version: 3, id, born_in: 'ep', redirect: null, note: null, external_ids: [], assertions: [], references: [], user_text: '', ...more });
	const order = (...works: WorkFile[]) => [...works].sort(keepFirst).map((w) => w.id);
	assert.deepEqual(order(work('roy-2001-water-1a2b'), work('anon-nd-untitled-0001', { note: 'A.md' })), ['anon-nd-untitled-0001', 'roy-2001-water-1a2b']);
	assert.deepEqual(order(work('roy-2001-water-1a2b'), work('roy-2001-water-1a2b-9', { user_text: 'Mine.' })), ['roy-2001-water-1a2b', 'roy-2001-water-1a2b-9'], 'the text moves, the id stays');
	const tied = [work('klove-2017-can-9445'), work('klove-2017-future-b5d8')];
	assert.deepEqual([...tied].sort((a, b) => keepFirst(a, b, 'future')).map((w) => w.id), ['klove-2017-future-b5d8', 'klove-2017-can-9445']);
	assert.deepEqual(order(work('anon-nd-untitled-0c02'), work('loisel-2014-database-0201-8'), work('loisel-2014-database-0201')), ['loisel-2014-database-0201', 'anon-nd-untitled-0c02', 'loisel-2014-database-0201-8']);
	assert.deepEqual(order(work('roy-nd-water-1a2b'), work('roy-2001-water-1a2b')), ['roy-2001-water-1a2b', 'roy-nd-water-1a2b']);
	assert.deepEqual(order(work('rydin-1993-mechanisms-7666-12'), work('rydin-1993-mechanisms-7666-5')), ['rydin-1993-mechanisms-7666-5', 'rydin-1993-mechanisms-7666-12'], '-5 was born before -12');
});

test('a merge does not keep an anonymous id over an informative one', () => {
	const corpus = build([]);
	const bare = oldGhost(corpus, { title: ROY.title, author: ROY.author, issued: ROY.issued });
	const anon = corpus.createWork('bibliography', null, { fallbackText: '10.1000/x1' });
	anon.assertions.push(...bare.assertions.map((a) => ({ ...a, id: `${a.id}-anon` })));
	corpus.index.put(anon);
	assert.match(anon.id, /^anon-nd-untitled-/);
	assert.equal(findCopies(corpus.index)[0]?.keep.id, bare.id);
});

// ----- After a reading -----

test('ghosts that meet only once filled in become one after the reading, and citations follow', async () => {
	const corpus = build([]);
	const bare = oldGhost(corpus, ROY, '10.1000/roy1');
	const named = oldGhost(corpus, ROY);
	const citer = citing(['Roy, V. (2001). Water table dynamics of a restored peatland. J, 1.'], 'A.md');
	corpus.readNote(citer);
	corpus.linkNote(citer);
	const links = corpus.index.workOfNote('A.md')?.assertions.filter((a) => a.predicate === 'cites') ?? [];
	assert.equal(links.length, 1);
	assert.equal(await consolidateGhosts(corpus), 1);
	assert.equal(ghosts(corpus).length, 1);
	const [left] = ghosts(corpus);
	assert.ok(left === bare || left === named);
	assert.equal(corpus.index.citersOf(left?.id ?? '').length, 1);
	assert.equal(left?.external_ids.some((e) => e.value === '10.1000/roy1'), true, 'what the other knew stays');
	assert.equal(await consolidateGhosts(corpus), 0, 'nothing more');
});

test('a copy holding something of the user is left to the merge, and the one that keeps something stays', async () => {
	const corpus = build([]);
	const plain = oldGhost(corpus, ROY);
	const mine = oldGhost(corpus, ROY);
	mine.user_text = 'What I wrote.';
	assert.equal(await consolidateGhosts(corpus), 0, 'the text must move: that is the merge');
	assert.equal(corpus.index.works.get(plain.id), plain);
	assert.equal(corpus.index.works.get(mine.id), mine);
	const a = build([]);
	const b = oldGhost(a, ROY);
	b.user_text = 'One.';
	const c = oldGhost(a, ROY);
	c.user_text = 'Two.';
	assert.equal(await consolidateGhosts(a), 0, 'two with something to keep need an episode');
	assert.equal(findCopies(a.index).length, 1);
});

// ----- Merging, and undoing it -----

/** Two notes citing two copies of one work, one copy holding what the user wrote. */
function withCopies(): { corpus: Corpus; keep: WorkFile; copy: WorkFile } {
	const corpus = build([citing(['Roy, V. (2001). Water table dynamics of a restored peatland. J, 1.'], 'A.md'), citing(['Roy, V. (2001). Water table dynamics of a restored peatland. Journal, 1.'], 'B.md')]);
	const [keep] = ghosts(corpus) as [WorkFile];
	const copy = oldGhost(corpus, { ...ROY, volume: '7' });
	copy.user_text = 'What I wrote.';
	corpus.assert(copy, 'user', { predicate: 'publisher', value: 'Mine' });
	const citer = corpus.index.workOfNote('B.md');
	if (!citer) throw new Error('no citer');
	const link = citer.assertions.find((a) => a.predicate === 'cites');
	if (link) link.object = `work:${copy.id}`;
	corpus.index.put(citer);
	corpus.index.put(copy);
	return { corpus, keep, copy };
}

test('a merge carries citations and what was written, and the copy becomes a redirection', async () => {
	const { corpus, keep, copy } = withCopies();
	const [group] = findCopies(corpus.index);
	assert.equal(group?.copies.length, 1);
	const episode = await mergeCopies(corpus, findCopies(corpus.index));
	assert.equal(episode.kind, 'merge-copies');
	assert.equal(episode.source, 'user');
	if (!group) throw new Error('no group');
	const kept = group.keep;
	assert.equal(corpus.index.citersOf(kept.id).length, 2);
	const gone = kept === keep ? copy : keep;
	assert.equal(gone.redirect, kept.id);
	assert.equal(corpus.index.citersOf(gone.id).length, 0);
	assert.equal(corpus.index.resolve(gone.id)?.id, kept.id);
	assert.equal(kept.user_text, 'What I wrote.');
	assert.ok(kept.assertions.some((a) => a.predicate === 'publisher' && a.value === 'Mine'));
	assert.deepEqual(findCopies(corpus.index), [], 'nothing left to merge');
	assert.equal(storedPart(kept, corpus.trusted)?.assertions.filter((a) => a.source === 'bibliography').length, 0, 'what entries say is not stored');
});

test('what several copies hold is laid end to end under their names, and the undo gives each its own', async () => {
	const corpus = build([]);
	const first = oldGhost(corpus, ROY);
	const second = oldGhost(corpus, ROY);
	const third = oldGhost(corpus, ROY);
	second.user_text = 'Second text.';
	third.user_text = 'Third text.';
	const [group] = findCopies(corpus.index);
	assert.equal(group?.keep, first);
	const episode = await mergeCopies(corpus, findCopies(corpus.index));
	assert.equal(first.user_text, `— ${second.id} —\n\nSecond text.\n\n— ${third.id} —\n\nThird text.`);
	await undoCopies(corpus, episode);
	assert.equal(first.user_text, '');
	assert.equal(second.user_text, 'Second text.');
	assert.equal(third.user_text, 'Third text.');
});

test('the title most often read in the entries names the work kept', async () => {
	const corpus = build([citing([
		'Roy, V. (2001). Future options for peat soils and water. J, 1.',
		'Roy, V. (2001). Future options for peat soils and water. Journal, 1.',
		'Roy, V. (2001). Can management control emissions. Other, 2.',
	])]);
	const can = ghosts(corpus).find((g) => g.id.includes('-can-') || g.id.includes('-management-')) as WorkFile;
	const future = ghosts(corpus).find((g) => g.id.includes('-future-')) as WorkFile;
	assert.ok(can && future);
	can.assertions.push({ id: 'a-oa', predicate: 'title', value: 'Future options for peat soils and water', source: 'openalex', episode: 'ep', status: 'suggested', recorded: 'r' });
	corpus.index.put(can);
	assert.equal(findCopies(corpus.index)[0]?.keep, future);
});

test('an entry read after the merge goes to the kept work', async () => {
	const { corpus, copy } = withCopies();
	const [group] = findCopies(corpus.index);
	await mergeCopies(corpus, findCopies(corpus.index));
	const before = ghosts(corpus).length;
	const note = citing(['Roy, V. (2001). Water table dynamics of a restored peatland. Another journal, 3.'], 'D.md');
	corpus.readNote(note);
	corpus.linkNote(note);
	assert.equal(ghosts(corpus).length, before);
	assert.equal(corpus.index.citersOf(group?.keep.id ?? copy.id).length, 3);
});

test('the episode undoes the whole merge, even after a restart', async () => {
	const { corpus, keep, copy } = withCopies();
	const [group] = findCopies(corpus.index);
	const kept = group?.keep as WorkFile;
	const gone = kept === keep ? copy : keep;
	const citedBefore = corpus.index.citersOf(gone.id).length;
	const episode = JSON.parse(JSON.stringify(await mergeCopies(corpus, findCopies(corpus.index)))) as EpisodeFile;
	await undoCopies(corpus, episode);
	assert.equal(episode.review?.state, 'undone');
	assert.equal(gone.redirect, null);
	assert.equal(corpus.index.citersOf(gone.id).length, citedBefore);
	assert.equal(corpus.index.citersOf(kept.id).length, 2 - citedBefore);
	assert.equal(copy.user_text, 'What I wrote.');
	assert.equal(keep.user_text, '');
	assert.equal(kept.assertions.some((a) => a.merged_from), false);
	assert.equal(findCopies(corpus.index).length, 1, 'undone, not refused: the merge can be asked again');
});
