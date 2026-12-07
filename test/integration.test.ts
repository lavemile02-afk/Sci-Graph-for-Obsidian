import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shardOf, storedPart, storedWork } from '../src/core/ghosts';
import { GraphIndex } from '../src/core/graphIndex';
import { mergeWorks, undoMerge } from '../src/core/merge';
import { counts, WorkFile } from '../src/core/model';
import { displayedText, valueLines } from '../src/core/priority';
import { Corpus, NoteInput } from '../src/ingest/corpus';
import { readFrontmatter } from '../src/ingest/frontmatter';
import { discardGhostChanges, fileNameOf, firstFolderOf, hasChanges, newNoteText, noteFrontmatter, parseTyped, setGhostValue, setUserText } from '../src/ingest/ghostActions';
import { counted, hasOrHave } from '../src/format/plural';
import { attachGhostTo, ghostCandidates, letterSimilarity, undoAttachment } from '../src/ingest/integration';
import { applyMigration, keywordLink, planIsEmpty, planMigration } from '../src/ingest/keyMigration';
import { applyTransfer, transferPlan } from '../src/ingest/transfer';

const note = (path: string, fm: Record<string, unknown> | null, text = ''): NoteInput => ({ path, frontmatter: fm, text });
const ENTRY = 'Clymo, R. S. (1970). The growth of Sphagnum: methods of measurement. Journal of Ecology, 58, 13-49. https://doi.org/10.1000/clymo1';
const NO_DOI = 'Roy, V. (2001). Water table dynamics of a restored peatland. J, 1.';
const citing = (entries: string[], path = 'C.md') => note(path, { title: 'Citing', author: ['Citing, A.'], issued: 2020 }, `# References\n\n${entries.join('\n\n')}\n`);

function build(notes: NoteInput[]): Corpus {
	const corpus = new Corpus(new GraphIndex());
	for (const n of notes) corpus.readNote(n);
	for (const n of notes) corpus.linkNote(n);
	return corpus;
}

const ghostOf = (corpus: Corpus): WorkFile => [...corpus.index.works.values()].find((w) => !w.note && !w.redirect) as WorkFile;
const CLYMO = { title: 'The growth of Sphagnum: methods of measurement', author: ['Clymo, R. S.'], issued: 1970, DOI: '10.1000/clymo1' };
const ROY = { title: 'Water table dynamics of a restored peatland', author: ['Roy, V.'], issued: 2001 };

// ----- Editing a ghost -----

test('what is typed on a ghost is the user\'s, over what the list said, which stays', () => {
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	setGhostValue(corpus, ghost, 'title', 'My own title');
	assert.equal(displayedText(ghost.assertions, 'title'), 'My own title');
	assert.ok(ghost.assertions.some((a) => a.predicate === 'title' && a.source === 'bibliography'));
	assert.deepEqual(storedPart(ghost, corpus.trusted)?.assertions.map((a) => [a.predicate, a.value]), [['title', 'My own title']]);
	assert.ok(corpus.dirtyShards.has(shardOf(ghost.id)));
	setGhostValue(corpus, ghost, 'title', 'Typed again');
	assert.equal(ghost.assertions.filter((a) => a.source === 'user').length, 1);
	assert.equal(displayedText(ghost.assertions, 'title'), 'Typed again');
});

test('an empty field, or the value of the other sources, takes the user\'s value back', () => {
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	const listed = displayedText(ghost.assertions, 'title');
	setGhostValue(corpus, ghost, 'title', 'Mine');
	setGhostValue(corpus, ghost, 'title', listed);
	assert.equal(ghost.assertions.filter((a) => a.source === 'user').length, 0);
	setGhostValue(corpus, ghost, 'publisher', 'Press');
	setGhostValue(corpus, ghost, 'publisher', '');
	assert.equal(storedPart(ghost, corpus.trusted), null);
});

test('editing another key leaves the ISBN and the DOI typed by the user', () => {
	const corpus = build([citing([NO_DOI])]);
	const ghost = ghostOf(corpus);
	setGhostValue(corpus, ghost, 'ISBN', '978-3-16-148410-0');
	setGhostValue(corpus, ghost, 'DOI', '10.1000/roy1');
	setGhostValue(corpus, ghost, 'publisher', 'Press');
	setGhostValue(corpus, ghost, 'publisher', 'Other press');
	setGhostValue(corpus, ghost, 'publisher', '');
	assert.deepEqual(ghost.external_ids.filter((e) => e.source === 'user').map((e) => e.scheme).sort(), ['doi', 'isbn']);
	setGhostValue(corpus, ghost, 'ISBN', '');
	assert.deepEqual(ghost.external_ids.filter((e) => e.source === 'user').map((e) => e.scheme), ['doi']);
});

test('persons are typed with semicolons, a year is a number, a DOI identifies the work', () => {
	assert.deepEqual(parseTyped('author', 'Roy, V.; Lee, K.'), ['Roy, V.', 'Lee, K.']);
	assert.equal(parseTyped('issued', '2001'), 2001);
	assert.equal(parseTyped('issued', '2001-05'), '2001-05');
	const corpus = build([citing([NO_DOI])]);
	const ghost = ghostOf(corpus);
	setGhostValue(corpus, ghost, 'DOI', 'https://doi.org/10.1000/ROY1');
	assert.deepEqual(corpus.index.withExternalId('doi', '10.1000/roy1').map((w) => w.id), [ghost.id]);
	setGhostValue(corpus, ghost, 'DOI', '');
	assert.deepEqual(corpus.index.withExternalId('doi', '10.1000/roy1'), []);
});

test('the edits of a day are one episode, written again as it grows', () => {
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	setGhostValue(corpus, ghost, 'title', 'A');
	const first = corpus.finishEpisodes();
	assert.equal(first.length, 1);
	assert.deepEqual(corpus.finishEpisodes(), [], 'nothing new, nothing to write');
	setGhostValue(corpus, ghost, 'publisher', 'P');
	const second = corpus.finishEpisodes();
	assert.equal(second[0]?.id, first[0]?.id);
	assert.equal(second[0]?.additions.length, 2);
});

test('Discard changes forgets what was written, and only that', () => {
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	const listed = displayedText(ghost.assertions, 'title');
	assert.equal(hasChanges(ghost), false);
	setGhostValue(corpus, ghost, 'title', 'Mine');
	setUserText(corpus, ghost, 'My text');
	assert.equal(hasChanges(ghost), true);
	discardGhostChanges(corpus, ghost);
	assert.equal(displayedText(ghost.assertions, 'title'), listed);
	assert.equal(ghost.user_text, '');
	assert.equal(storedPart(ghost, corpus.trusted), null);
});

test('Create note: CSL keys only, the same id, and what was stored goes to its file', () => {
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	const id = ghost.id;
	setGhostValue(corpus, ghost, 'abstract', 'My abstract');
	setUserText(corpus, ghost, 'My text');
	const frontmatter = noteFrontmatter(ghost);
	assert.deepEqual(Object.keys(frontmatter), ['title', 'author', 'issued', 'container-title', 'volume', 'page', 'DOI', 'abstract']);
	assert.equal(frontmatter.issued, 1970);
	assert.equal(fileNameOf('Roy: a/b, 2001'), 'Roy ab, 2001');
	corpus.attach(ghost, 'Docs/Clymo, 1970.md');
	const file = storedWork(ghost, corpus.trusted);
	assert.equal(file.id, id);
	assert.equal(file.user_text, 'My text');
	assert.deepEqual(file.assertions.map((a) => a.predicate), ['abstract']);
	assert.deepEqual(corpus.shardContent(shardOf(id)), {});
	assert.equal(corpus.index.workOfNote('Docs/Clymo, 1970.md')?.id, id);
	corpus.readNote(note('Docs/Clymo, 1970.md', frontmatter));
	assert.equal(corpus.index.works.size, 2, 'reading the new note makes no other work');
});

test('Create note: what the user wrote becomes the body of the note, and leaves the work', () => {
	assert.equal(newNoteText('title: T\n', 'My text'), '---\ntitle: T\n---\n\nMy text\n');
	assert.equal(newNoteText('title: T\n', ''), '---\ntitle: T\n---\n');
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	setUserText(corpus, ghost, 'My text');
	corpus.attach(ghost, 'Docs/Clymo, 1970.md');
	setUserText(corpus, ghost, '');
	assert.equal(storedWork(ghost, corpus.trusted).user_text, '');
});

test('the folder of a new note, for a query: the first one holding its notes', () => {
	assert.equal(firstFolderOf(['b/z.md', 'a/c/y.md', 'a/x.md', 'root.md']), 'a');
	assert.equal(firstFolderOf(['root.md']), '');
	assert.equal(firstFolderOf([]), '');
});

test('two sources saying the same thing are one line, with both', () => {
	const statement = (value: string, source: string) => ({ id: `a-${source}-${value}`, predicate: 'type', value, source, episode: 'ep', status: 'established' as const, recorded: 'r' });
	const lines = valueLines([statement('book', 'note'), statement('book', 'user'), statement('report', 'bibliography')], 'type');
	assert.deepEqual(lines.map((l) => [l.value, l.statements.map((a) => a.source)]), [['book', ['user', 'note']], ['report', ['bibliography']]]);
});

test('counts agree with their noun', () => {
	assert.equal(counted(1, 'note'), '1 note');
	assert.equal(counted(2, 'note'), '2 notes');
	assert.equal(counted(0, 'work'), '0 works');
	assert.equal(`${counted(1, 'note')} ${hasOrHave(1)}`, '1 note has');
	assert.equal(hasOrHave(3), 'have');
});

// ----- The id of a work (decision 13) -----

test('an id is made once, at birth, from what is known then', () => {
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	assert.match(ghost.id, /^clymo-1970-growth-[0-9a-f]{4}$/, 'a ghost is named from its entry');
	setGhostValue(corpus, ghost, 'title', 'Another title');
	assert.match(ghost.id, /^clymo-1970-growth-/, 'a correction does not change it');

	const only = new Corpus(new GraphIndex());
	const bare = only.readNote(note('Clymo, 1970.md', { DOI: '10.1000/other' }));
	assert.match(bare.id, /^anon-nd-untitled-[0-9a-f]{4}$/, 'a note with only a DOI knows no more than that');
	const id = bare.id;
	only.readNote(note('Clymo, 1970.md', { DOI: '10.1000/other', title: 'The growth of Sphagnum', author: ['Clymo, R. S.'], issued: 1970 }));
	assert.equal(only.index.workOfNote('Clymo, 1970.md')?.id, id, 'properties written later do not change it');
});

test('a note with only the DOI of a ghost takes the id of that ghost', () => {
	const corpus = build([citing([ENTRY])]);
	const id = ghostOf(corpus).id;
	const work = corpus.readNote(note('Clymo, 1970.md', { DOI: '10.1000/clymo1' }));
	assert.equal(work.id, id);
});

// ----- Empty old keys, and the pair they hid -----

const TREMBLAY = { Type: null, Titre: 'Water table drawdown in bogs', Auteurs: null, Annee: null, Journal: null, DOI: null, Keywords: null, Citation: null, Citation_texte: null, Statut: null, Zotero: null, type: null, title: 'Water table drawdown in bogs', author: ['Tremblay, A.'], issued: 2012, 'container-title': null, keywords: null };
const TREMBLAY_ENTRY = 'Tremblay, A. (2012). Water table drawdown in bogs. Wetlands, 3, 5-9.';

test('an empty key hides nothing, in either direction and whatever its case', () => {
	const read = readFrontmatter(TREMBLAY);
	assert.deepEqual(read.values, { title: 'Water table drawdown in bogs', author: ['Tremblay, A.'], issued: 2012 });
	assert.equal(readFrontmatter({ type: null, Type: 'Article' }).values.type, 'article-journal', 'the empty CSL key');
	assert.equal(readFrontmatter({ Titre: '', title: 'Kept' }).values.title, 'Kept', 'the empty old key');
	assert.equal(readFrontmatter({ doi: '10.1000/a', DOI: null }).values.DOI, '10.1000/a');
	assert.deepEqual(readFrontmatter({ keywords: null, Keywords: ['Peat'] }).keywords, ['Peat']);
	assert.equal(readFrontmatter({ page: '', Pages: '5-9' }).values.page, '5-9');
});

test('the note with empty old keys and the ghost of the same work are a pair', () => {
	const corpus = build([citing([TREMBLAY_ENTRY], 'Documents/No frontmatter.md')]);
	const ghost = ghostOf(corpus);
	const work = corpus.readNote(note('Documents/Tremblay, 2012.md', TREMBLAY));
	const [found] = ghostCandidates(corpus.index, work);
	assert.equal(found?.ghost.id, ghost.id);
	assert.equal(found?.score, 1);
});

// ----- Literature notes (the setting) -----

test('a work set aside is out of the graph, keeps its id, and comes back whole', () => {
	const corpus = build([note('Roots.md', ROY)]);
	const work = corpus.index.workOfNote('Roots.md') as WorkFile;
	const id = work.id;
	corpus.index.remove(id);
	corpus.setAside(work);
	assert.equal(corpus.index.workOfNote('Roots.md'), null);
	const citer = citing([NO_DOI], 'Documents/C.md');
	corpus.readNote(citer);
	corpus.linkNote(citer);
	const ghost = ghostOf(corpus);
	assert.notEqual(ghost.id, id, 'a ghost of the same work does not take the id on disk');
	assert.equal(corpus.readNote(note('Roots.md', ROY)).id, id, 'a literature note again');
	assert.equal(corpus.index.workOfNote('Roots.md')?.id, id);
});

test('a note set aside that is renamed or deleted is followed', () => {
	const corpus = build([note('Roots.md', ROY)]);
	const work = corpus.index.workOfNote('Roots.md') as WorkFile;
	corpus.index.remove(work.id);
	corpus.setAside(work);
	corpus.renameNote('Roots.md', 'Moved.md');
	assert.equal(work.note, 'Moved.md');
	assert.equal(corpus.readNote(note('Moved.md', ROY)).id, work.id);
	corpus.index.remove(work.id);
	corpus.setAside(work);
	corpus.removeNote('Moved.md');
	assert.equal(work.note, null, 'it stays, as a ghost');
	assert.equal(corpus.index.works.get(work.id), work);
});

// ----- Attaching -----

test('a note with the DOI of a ghost attaches, with what the ghost said kept for the transfer', () => {
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	corpus.readNote(note('P.md', { DOI: '10.1000/clymo1' }));
	assert.equal(corpus.paths['P.md'], ghost.id);
	const [attachment] = corpus.attachments;
	assert.equal(attachment?.path, 'P.md');
	assert.equal(attachment?.values.volume, '58');
	assert.equal(attachment?.values.title, CLYMO.title);
});

test('Undo gives the ghost back as it was, the note its own work, and it is not attached again', () => {
	const corpus = build([citing([ENTRY])]);
	const ghost = ghostOf(corpus);
	const before = ghost.assertions.length;
	const input = note('P.md', { DOI: '10.1000/clymo1', title: 'Other' });
	corpus.readNote(input);
	undoAttachment(corpus, corpus.attachments[0] as (typeof corpus.attachments)[number]);
	assert.equal(ghost.note, null);
	assert.equal(ghost.assertions.length, before);
	assert.ok(corpus.removedWorks.has(ghost.id));
	assert.equal(corpus.paths['P.md'], undefined);
	const own = corpus.readNote(input);
	assert.notEqual(own.id, ghost.id);
	assert.equal(ghost.note, null);
	assert.deepEqual(own.assertions.filter((a) => a.predicate === 'same-as').map((a) => [a.object, a.status]), [[`work:${ghost.id}`, 'rejected']]);
	assert.ok(own.assertions.filter((a) => a.predicate === 'same-as').every((a) => storedWork(own, corpus.trusted).assertions.includes(a)));
});

test('same author, year and title proposes the ghost; nothing is attached without the user', () => {
	const corpus = build([citing([NO_DOI])]);
	const ghost = ghostOf(corpus);
	const work = corpus.readNote(note('R.md', ROY));
	assert.notEqual(work.id, ghost.id);
	assert.deepEqual(corpus.attachments, []);
	const [candidate] = ghostCandidates(corpus.index, work);
	assert.equal(candidate?.ghost.id, ghost.id);
	assert.deepEqual(candidate?.reasons.slice(0, 1), ['same author and year']);
});

test('parts of a study, and works with two different DOIs, are not proposed', () => {
	const study = 'Étude de quatre érablières du Québec en relation avec le milieu pédologique : ';
	const corpus = build([citing([`Roy, V. (2001). ${study}I. Microrelief, fertilité des sols, et dépérissement. J, 1. https://doi.org/10.1000/a1`])]);
	const twoDois = corpus.readNote(note('A.md', { title: `Etude de quatre érablières du Québec en relation avec le milieu pédologique : I. Microrelief, fertilité des sols, et dépérissement`, author: ['Roy, V.'], issued: 2001, DOI: '10.1000/a2' }));
	assert.deepEqual(ghostCandidates(corpus.index, twoDois), []);
	const part = corpus.readNote(note('B.md', { title: `Etude de quatre érablières du Québec en relation avec le milieu pédologique : II. Paramètres physiologiques et dépérissement`, author: ['Roy, V.'], issued: 2001 }));
	assert.deepEqual(ghostCandidates(corpus.index, part), []);
});

test('a slip of the conversion in a title, or a DOI it damaged, still proposes the ghost', () => {
	assert.ok(letterSimilarity('Subsidence of low moor peat soils in the western Netherlands', 'Subsidence of low moor peat soil in the western Netherlands') >= 0.9);
	assert.ok(letterSimilarity('Watertable control indices for drainage of agricultural land', 'Water table control indices for drainage of agricultural land') >= 0.9);
	assert.ok(letterSimilarity('A study of the first thing', 'Something else altogether') < 0.5);
	const corpus = build([citing(['Moore, P. A. (2021). Peat depth as a control on Sphagnum moisture stress. Hyp, 1. https://doi.org/10.1002/hyp.14117/format/pdf'])]);
	const ghost = ghostOf(corpus);
	const work = corpus.readNote(note('M.md', { title: 'Peat depth as a control on Sphagnum moisture stress', author: ['Moore, P. A.'], issued: 2021, DOI: '10.1002/hyp.14117' }));
	assert.equal(work.note, 'M.md');
	assert.deepEqual(ghostCandidates(corpus.index, work).map((c) => c.ghost.id), [ghost.id]);
});

test('Not the same work is kept, and never proposed again', () => {
	const corpus = build([citing([NO_DOI])]);
	const ghost = ghostOf(corpus);
	const work = corpus.readNote(note('R.md', ROY));
	corpus.refuseGhost('R.md', ghost.id);
	assert.deepEqual(ghostCandidates(corpus.index, work), []);
	assert.ok(storedWork(work, corpus.trusted).assertions.some((a) => a.predicate === 'same-as' && a.status === 'rejected'));
});

test('Attach: the ghost keeps its id and its citers, the former work redirects, and it can be undone', () => {
	const notes = [citing([NO_DOI])];
	const corpus = build(notes);
	const ghost = ghostOf(corpus);
	const id = ghost.id;
	const citer = corpus.index.workOfNote('C.md') as WorkFile;
	setUserText(corpus, ghost, 'On the ghost');
	const work = corpus.readNote(note('R.md', ROY));
	const formerId = work.id;
	const attachment = attachGhostTo(corpus, work, ghost);
	assert.ok(attachment);
	assert.equal(corpus.paths['R.md'], id);
	assert.equal(corpus.index.workOfNote('R.md')?.id, id);
	assert.equal(ghost.user_text, 'On the ghost');
	assert.equal(displayedText(ghost.assertions, 'title'), ROY.title);
	assert.equal(corpus.index.works.get(formerId)?.redirect, id);
	assert.equal(corpus.index.resolve(formerId)?.id, id);
	assert.equal(corpus.index.citersOf(id).length, 1);
	assert.ok(storedPart(corpus.index.works.get(formerId) as WorkFile, corpus.trusted)?.redirect, 'the redirect is stored');

	undoAttachment(corpus, attachment);
	assert.equal(ghost.note, null);
	assert.equal(corpus.paths['R.md'], formerId);
	assert.equal(corpus.index.works.get(formerId)?.redirect, null);
	assert.equal(corpus.index.workOfNote('R.md')?.id, formerId);
	assert.equal(corpus.index.citersOf(id).length, 1);
	assert.ok(citer.assertions.some((a) => a.predicate === 'cites' && a.object === `work:${id}` && counts(a)));
	assert.deepEqual(ghostCandidates(corpus.index, corpus.index.workOfNote('R.md') as WorkFile), []);
});

test('a citation of the note\'s former work follows the attachment', () => {
	const later = note('D.md', { title: 'D', author: ['D, E.'], issued: 2022 }, '# References\n\nPrice, J. (2003). Hydrology of a bog and more. J, 1.\n');
	const corpus = build([citing([NO_DOI]), note('P.md', { title: 'Hydrology of a bog and more', author: ['Price, J.'], issued: 2003 }), later]);
	const ghost = [...corpus.index.works.values()].find((w) => !w.note && !w.redirect) as WorkFile;
	const target = corpus.index.workOfNote('P.md') as WorkFile;
	attachGhostTo(corpus, target, ghost);
	assert.equal(corpus.index.citersOf(ghost.id).length, 2);
	assert.equal(corpus.index.citersOf(target.id).length, 0);
});

test('a note merged into another stays quiet, and the merge can be undone', () => {
	const corpus = build([note('A.md', { title: 'First title', author: ['Roy, V.'], issued: 2001 }), note('B.md', { title: 'Second title', author: ['Roy, V.'], issued: 2001 })]);
	const from = corpus.index.workOfNote('B.md') as WorkFile;
	const into = corpus.index.workOfNote('A.md') as WorkFile;
	mergeWorks(from, into, { episode: 'ep', recorded: 'r' });
	const count = into.assertions.length;
	const again = corpus.readNote(note('B.md', { title: 'Second title changed', author: ['Roy, V.'], issued: 2001 }));
	assert.equal(again.id, into.id);
	assert.equal(into.assertions.length, count);
	assert.ok(into.assertions.some((a) => a.value === 'Second title' && a.merged_from === from.id), 'kept: it cannot be read again under this work');
	undoMerge(from, into);
	corpus.readNote(note('A.md', { title: 'First title', author: ['Roy, V.'], issued: 2001 }));
	assert.equal(from.redirect, null);
	assert.equal(corpus.index.workOfNote('B.md')?.id, from.id);
	assert.ok(!into.assertions.some((a) => a.merged_from));
});

// ----- Writing frontmatter -----

test('the transfer fills empty keys by default, and shows the others to be ticked', () => {
	const values = { title: 'Ghost title', volume: '58', issued: 1970, author: ['Clymo, R. S.'] };
	const fm: Record<string, unknown> = { Titre: 'Note title', issued: 1970, publisher: '', other: 'x', author: [] };
	const rows = transferPlan(values, fm);
	assert.deepEqual(rows.map((r) => [r.key, r.write]), [['title', false], ['author', true], ['volume', true]]);
	assert.equal(rows[0]?.note, 'Note title');
	const before = JSON.stringify(fm);
	applyTransfer(fm, rows.map((r) => ({ ...r, write: false })));
	assert.equal(JSON.stringify(fm), before);
	applyTransfer(fm, rows);
	assert.deepEqual(fm, { Titre: 'Note title', issued: 1970, publisher: '', other: 'x', author: ['Clymo, R. S.'], volume: '58' });
	assert.deepEqual(transferPlan({}, null), []);
});

const OLD = { Type: 'Article', Titre: 'T', Auteurs: 'Roy, V.', Annee: '2001', Journal: 'J', Pages: '1–2', Keywords: ['Water table', 'C:N ratio'], statut: 'lu', Zotero: 'x', Citation: 'Roy (2001).', tags: ['a'] };

test('the migration adds CSL keys and removes nothing unless asked', () => {
	const fm: Record<string, unknown> = structuredClone(OLD);
	const plan = planMigration(fm);
	assert.deepEqual(plan.add.map((a) => a.key), ['type', 'title', 'author', 'issued', 'container-title', 'page']);
	assert.deepEqual(plan.oldKeys, ['Type', 'Titre', 'Auteurs', 'Annee', 'Journal', 'Pages', 'Keywords']);
	assert.deepEqual(plan.confirmedKeys, ['statut', 'Zotero']);
	assert.deepEqual(plan.keywords, ['[[Water table]]', '[[C N ratio|C:N ratio]]']);
	applyMigration(fm, plan, { removeOldKeys: false, removeConfirmedKeys: false });
	for (const key of Object.keys(OLD)) assert.deepEqual(fm[key], (OLD as Record<string, unknown>)[key], key);
	assert.equal(fm.issued, 2001);
	assert.equal(fm.page, '1-2');
	assert.deepEqual(fm.keywords, ['[[Water table]]', '[[C N ratio|C:N ratio]]']);
});

test('old keys go when asked, statut and Zotero only by their own confirmation, and never Citation', () => {
	const asked: Record<string, unknown> = structuredClone(OLD);
	applyMigration(asked, planMigration(asked), { removeOldKeys: true, removeConfirmedKeys: false });
	assert.equal(asked.Titre, undefined);
	assert.equal(asked.statut, 'lu');
	assert.equal(asked.Citation, 'Roy (2001).');
	assert.deepEqual(asked.tags, ['a']);
	const confirmed: Record<string, unknown> = structuredClone(OLD);
	applyMigration(confirmed, planMigration(confirmed), { removeOldKeys: false, removeConfirmedKeys: true });
	assert.equal(confirmed.Zotero, undefined);
	assert.equal(confirmed.Titre, 'T');
});

test('a value that cannot be converted keeps its old key, and nothing replaces a key already filled', () => {
	const fm: Record<string, unknown> = { Annee: 'vers 1990', Titre: 'Old', title: 'New' };
	const plan = planMigration(fm);
	assert.deepEqual(plan.add, []);
	applyMigration(fm, plan, { removeOldKeys: true, removeConfirmedKeys: true });
	assert.equal(fm.Annee, 'vers 1990');
	assert.equal(fm.title, 'New');
	assert.equal(fm.Titre, undefined);
	assert.equal(planIsEmpty(planMigration({ title: 'x' }), { removeOldKeys: true, removeConfirmedKeys: true }), true);
	assert.equal(keywordLink('Peat'), '[[Peat]]');
});
