import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { storedPart } from '../src/core/ghosts';
import { GraphIndex } from '../src/core/graphIndex';
import { ImportMemory, ImportRecord, WorkFile } from '../src/core/model';
import { displayedText } from '../src/core/priority';
import { Corpus, NoteInput } from '../src/ingest/corpus';
import { readBibtex } from '../src/ingest/readBibtex';
import { readCslJson } from '../src/ingest/readCslJson';
import { readRis } from '../src/ingest/readRis';
import { applyImport, collectionsOf, decideProposal, IMPORT_KIND, IMPORT_SOURCE, newMemory, planImport, proposalsOf } from '../src/sources/bibliographyImport';
import { reviewEpisode, undoEpisode } from '../src/sources/episodeReview';
import { matchRecord, titleIndexOf } from '../src/sources/importMatch';

const fixture = (name: string): string => readFileSync(`test/fixtures/import/${name}`, 'utf8').replace(/\r\n/g, '\n');
const NOW = new Date('2026-11-21T10:00:00Z');

const note = (path: string, frontmatter: Record<string, unknown>, references: string[] = []): NoteInput => ({ path, frontmatter, text: `Body.\n\n## References\n\n${references.join('\n\n')}\n` });

/** The works of the test vault the fixtures speak of, as notes, and the ghosts their reference lists make. */
function vault(): Corpus {
	const notes = [
		note('Price 1996.md', { title: 'Hydrology and microclimate of a partly restored cutover bog, Québec', author: ['Price, J. S.'], issued: 1996, DOI: '10.1002/(sici)1099-1085(199610)10:10<1263::aid-hyp458>3.0.co;2-1', 'container-title': 'Hydrological Processes' }),
		note('Holden et Burt, 2003.md', { title: 'Hydrological studies on blanket peat: the significance of the acrotelm‐catotelm model', author: ['Holden, J.', 'Burt, T. P.'], issued: 2003, DOI: '10.1046/j.1365-2745.2003.00748.x' }),
		note('Boelter, 1968.md', { title: 'Important physical properties of peat materials', author: ['Boelter, D. H.'], issued: 1968 }),
		note('Boelter, 1965.md', { title: 'Hydraulic conductivity of peats', author: ['Boelter, D. H.'], issued: 1965, DOI: '10.1097/00010694-196510000-00001' }),
		note('Apori et al., 2022a.md', { title: 'Mapping the restoration of degraded peatland as a research area: A scientometric review', author: ['Apori, S. O.', 'McMillan, D.'], issued: 2022, DOI: '10.3389/fenvs.2022.942788' }),
		note('Apori et al., 2022b.md', { title: 'Mapping the restoration of degraded peatland as a field of research area: A scientometric review', author: ['Apori, S. O.', 'McMillan, D.'], issued: 2022, DOI: '10.21203/rs.3.rs-1900121/v2' }),
		note('Baird, 2009.md', { title: 'Carbon cycling in northern peatlands', issued: 2009, DOI: '10.1029/gm184' }),
		note('Payette et Rochefort, 2001.md', { title: 'Écologie des tourbières du Québec-Labrador', author: ['Payette, S.', 'Rochefort, L.'], issued: 2001 }),
		note('Ahmad et al., 2020.md', { title: 'Long-term rewetting of degraded peatlands restores hydrological buffer function', author: ['Ahmad, S.', 'Liu, H.'], issued: 2020, DOI: '10.1016/j.scitotenv.2020.141571' }, [
			'Heliotis, F.D., 1989. Water storage capacity of wetland used for wastewater treatment. Journal of Environmental Engineering 115 (4), 822–834.',
			'Holden, J., Burt, T.P., 2003. Runoff production in blanket peat covered catchments. Water Resour. Res. 39 (7).',
			'Loisel, J., Gallego-Sala, A.V., Amesbury, M.J., 2021. Expert assessment of future vulnerability of the global peatland carbon sink. Nat. Clim. Chang. 11, 70–77. https://doi.org/10.1038/s41558-020-00944-0',
			'Günther, A., Barthelmes, A., Huth, V., 2020. Prompt rewetting of drained peatlands reduces climate warming despite methane emissions. Nat. Commun. 11 (1), 1644.',
		]),
	];
	let seed = 7;
	// Seeded, so that ids are the same at every run, and never twice the same.
	const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	const corpus = new Corpus(new GraphIndex(), { now: () => NOW, random });
	for (const n of notes) corpus.readNote(n);
	for (const n of notes) corpus.linkNote(n);
	return corpus;
}

const byNote = (corpus: Corpus, path: string): WorkFile => corpus.index.workOfNote(path) ?? assert.fail(path);
const ghostTitled = (corpus: Corpus, start: string): WorkFile => [...corpus.index.works.values()].find((w) => !w.note && displayedText(w.assertions, 'title').startsWith(start)) ?? assert.fail(start);
const record = (records: ImportRecord[], start: string): ImportRecord => records.find((r) => r.title?.startsWith(start)) ?? assert.fail(start);

function importFile(corpus: Corpus, records: ImportRecord[], memory: ImportMemory, undone: Set<string> = new Set()) {
	const plan = planImport(records, memory, corpus.index, undone);
	const episode = corpus.newEpisode(IMPORT_KIND, IMPORT_SOURCE);
	const told = applyImport(corpus, plan, memory, episode, NOW);
	return { plan, episode, told };
}

// ----- Matching -----

test('certain matches: the DOI, then author, year and title, then the very title and year', () => {
	const corpus = vault();
	const records = readRis(fixture('zotero.ris'));
	const titles = titleIndexOf(corpus.index);
	const match = (start: string) => matchRecord(record(records, start), corpus.index, titles);
	const certain = (start: string, target: WorkFile, reason: string) => assert.deepEqual(match(start), { kind: 'certain', target, reason });
	certain('Hydrology and microclimate', byNote(corpus, 'Price 1996.md'), 'doi');
	certain('Hydrological studies', byNote(corpus, 'Holden et Burt, 2003.md'), 'doi');
	certain('Important physical', byNote(corpus, 'Boelter, 1968.md'), 'author-year-title');
	certain('Water storage capacity', ghostTitled(corpus, 'Water storage capacity'), 'same-ghost');
	certain('Expert assessment', ghostTitled(corpus, 'Expert assessment'), 'doi');
	// No author on either side: the very title and the same year.
	certain('Carbon cycling', byNote(corpus, 'Baird, 2009.md'), 'title-year');
	// LaTeX accents read back: the same work as the note.
	const payette = record(readBibtex(fixture('zotero.bib')), 'Écologie');
	assert.equal(matchRecord(payette, corpus.index, titles).kind, 'certain');
});

test('uncertain matches are proposals, never links: several works fit, or a title without a year', () => {
	const corpus = vault();
	const records = readRis(fixture('zotero.ris'));
	const titles = titleIndexOf(corpus.index);
	const apori = matchRecord(record(records, 'Mapping the restoration'), corpus.index, titles);
	assert.equal(apori.kind, 'uncertain');
	assert.deepEqual(apori.kind === 'uncertain' ? apori.candidates.map((c) => c.target.note).sort() : [], ['Apori et al., 2022a.md', 'Apori et al., 2022b.md']);
	const alone = matchRecord(record(records, 'Hydraulic conductivity'), corpus.index, titles);
	assert.deepEqual(alone.kind === 'uncertain' ? alone.candidates.map((c) => [c.target.note, c.reasons]) : alone, [['Boelter, 1965.md', ['same title', 'no year to compare']]]);
	// The same title, another year: proposed, not made.
	const other = matchRecord({ ...record(records, 'Hydraulic conductivity'), year: 1972 }, corpus.index, titles);
	assert.deepEqual(other.kind === 'uncertain' ? other.candidates[0]?.reasons : other, ['same title', 'year 1965, not 1972']);
});

test('no match: a work the vault does not know', () => {
	const corpus = vault();
	const records = readRis(fixture('zotero.ris'));
	assert.deepEqual(matchRecord(record(records, 'Time, clocks'), corpus.index, titleIndexOf(corpus.index)), { kind: 'none' });
});

// ----- One reading, one episode -----

test('an import is one episode: statements suggested, new ghosts, proposals waiting, nothing in the notes', () => {
	const corpus = vault();
	const memory = newMemory('Bibliography/My library.ris', 'ris', NOW);
	const { episode, told } = importFile(corpus, readRis(fixture('zotero.ris')), memory);
	assert.deepEqual({ ...told }, { file: 'Bibliography/My library.ris', collection: 'My library', new: 9, changed: 0, unchanged: 0, removed: 0, matched: 6, created: 1, proposed: 2 });
	assert.equal(episode.source, 'import');
	assert.equal(episode.kind, IMPORT_KIND);
	assert.deepEqual(episode.import, told);
	const lamport = ghostTitled(corpus, 'Time, clocks');
	assert.equal(lamport.born_in, episode.id);
	assert.ok(lamport.assertions.every((a) => a.source === 'import' && a.status === 'suggested' && a.episode === episode.id));
	assert.ok(lamport.external_ids.some((e) => e.scheme === 'doi' && e.value === '10.1145/359545.359563'));
	assert.ok(lamport.assertions.some((a) => a.predicate === 'about' && a.object === 'keyword:distributed-systems'));
	// What cannot be computed again is kept: the new ghost has its place in the store.
	assert.ok(storedPart(lamport, corpus.trusted));
	// A note's own values stay first; only what it did not say is added.
	const price = byNote(corpus, 'Price 1996.md');
	assert.equal(displayedText(price.assertions, 'title'), 'Hydrology and microclimate of a partly restored cutover bog, Québec');
	assert.ok(!price.assertions.some((a) => a.source === 'import' && a.predicate === 'title'));
	assert.ok(price.assertions.some((a) => a.source === 'import' && a.predicate === 'abstract'));
	assert.ok(!price.external_ids.some((e) => e.source === 'import'));
	// The two uncertain entries wait, with what they may be.
	const waiting = proposalsOf(memory, new Set());
	assert.deepEqual(waiting.map(([, e]) => e.candidates?.length), [2, 1]);
	// The collection: every entry laid on a work.
	assert.equal(collectionsOf([memory], corpus.index, new Set()).get('My library')?.size, 7);
});

test('the review accepts or undoes the whole episode; an undone episode lets the file be read anew', async () => {
	const corpus = vault();
	const memory = newMemory('My library.ris', 'ris', NOW);
	const { episode } = importFile(corpus, readRis(fixture('zotero.ris')), memory);
	assert.ok((await reviewEpisode(corpus, episode, 'accepted', NOW)) > 0);
	assert.ok(ghostTitled(corpus, 'Time, clocks').assertions.every((a) => a.status === 'established'));
	await undoEpisode(corpus, episode, NOW);
	assert.ok(![...corpus.index.works.values()].some((w) => displayedText(w.assertions, 'title').startsWith('Time, clocks')));
	assert.ok(!byNote(corpus, 'Price 1996.md').assertions.some((a) => a.source === 'import'));
	const again = importFile(corpus, readRis(fixture('zotero.ris')), memory, new Set([episode.id]));
	assert.equal(again.told.new, 9);
});

test('a proposal decided: the entry joins the work chosen, or becomes a ghost note', () => {
	const corpus = vault();
	const memory = newMemory('My library.ris', 'ris', NOW);
	const { episode } = importFile(corpus, readRis(fixture('zotero.ris')), memory);
	const [apori = '', alone = ''] = proposalsOf(memory, new Set()).map(([key]) => key);
	const target = byNote(corpus, 'Apori et al., 2022a.md');
	assert.equal(decideProposal(corpus, memory, apori, target, episode), target);
	assert.equal(memory.entries[apori]?.match, 'chosen');
	assert.equal(memory.entries[apori]?.record, undefined);
	const made = decideProposal(corpus, memory, alone, 'new', episode);
	assert.equal(made?.born_in, episode.id);
	assert.deepEqual(episode.import && [episode.import.matched, episode.import.created, episode.import.proposed], [7, 2, 0]);
	assert.deepEqual(proposalsOf(memory, new Set()), []);
});

// ----- Reading the same file again -----

test('a new reading treats only new and changed entries, and reports removed ones without deleting them', () => {
	const corpus = vault();
	const memory = newMemory('My library.ris', 'ris', NOW);
	const text = fixture('zotero.ris');
	const first = importFile(corpus, readRis(text), memory);
	const lamport = ghostTitled(corpus, 'Time, clocks');
	const changed = text
		.replace('SN  - 0022-0477\n', 'SN  - 0022-0477\nAB  - Most runoff comes from the upper peat layer.\n')
		.replace(/TY {2}- JOUR\nTI {2}- Time, clocks[\s\S]*?ER {2}-\n/, '');
	const added = `${changed}\n${readFileSync('test/fixtures/import/researchrabbit.ris', 'utf8').split(/^ER {2}-$/m).slice(-1)[0] ?? ''}ER  -\n`;
	const second = importFile(corpus, readRis(added), memory);
	assert.deepEqual([second.told.new, second.told.changed, second.told.unchanged, second.told.removed], [1, 1, 7, 1]);
	// The changed entry stays on its work, which receives only what is new.
	const holden = byNote(corpus, 'Holden et Burt, 2003.md');
	assert.deepEqual(holden.assertions.filter((a) => a.episode === second.episode.id).map((a) => a.predicate), ['abstract']);
	// The removed entry's ghost stays, with what the first reading said.
	assert.ok(corpus.index.works.get(lamport.id)?.assertions.some((a) => a.episode === first.episode.id));
	assert.ok(memory.entries['doi:10.1145/359545.359563']?.removed);
	assert.equal(collectionsOf([memory], corpus.index, new Set()).get('My library')?.has(lamport.id), false);
	// The new entry: a ghost of its own.
	assert.ok(ghostTitled(corpus, 'An algorithm for the machine calculation'));
	// Nothing new: nothing is treated.
	const third = importFile(corpus, readRis(added), memory);
	assert.deepEqual([third.told.new, third.told.changed, third.told.unchanged, third.told.removed], [0, 0, 9, 0]);
	assert.equal(third.episode.additions.length, 0);
});

test('what the file said otherwise before is superseded by its new value, and comes back when that is undone', async () => {
	const corpus = vault();
	const memory = newMemory('My library.ris', 'ris', NOW);
	const text = fixture('zotero.ris');
	importFile(corpus, readRis(text), memory);
	const second = importFile(corpus, readRis(text.replace('EP  - 565', 'EP  - 566')), memory);
	assert.equal(second.told.changed, 1);
	const lamport = ghostTitled(corpus, 'Time, clocks');
	const pages = lamport.assertions.filter((a) => a.predicate === 'page').map((a) => [a.value, a.status]);
	assert.deepEqual(pages, [['558-565', 'superseded'], ['558-566', 'suggested']]);
	await undoEpisode(corpus, second.episode, NOW);
	assert.deepEqual(lamport.assertions.filter((a) => a.predicate === 'page').map((a) => [a.value, a.status]), [['558-565', 'suggested']]);
});

test('every format reaches the same works: CSL-JSON and ResearchRabbit', () => {
	const corpus = vault();
	const csl = importFile(corpus, readCslJson(fixture('zotero.json')), newMemory('zotero.json', 'csl-json', NOW));
	// Price 1992, Rochefort 2003 and the IPS report are not in this small vault; Günther 2020 is a ghost of a reference list.
	assert.deepEqual([csl.told.matched, csl.told.created, csl.told.proposed], [1, 4, 0]);
	const rabbit = importFile(corpus, readRis(fixture('researchrabbit.ris')), newMemory('researchrabbit.ris', 'ris', NOW));
	// Rochefort 2003 now known by its DOI (the CSL-JSON import made it); Apori by the DOI of its address; Holden's other 2003 paper is a ghost.
	assert.deepEqual([rabbit.told.matched, rabbit.told.created, rabbit.told.proposed], [3, 2, 0]);
});
