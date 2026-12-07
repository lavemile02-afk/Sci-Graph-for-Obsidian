import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cslForReference, cslItem, cslName, cslOfWork, CslItem, inferredType, readyCslItem, unpublishedThesis } from '../src/format/csl';
import { workChoice, workLabel } from '../src/format/labels';
import { polish, renderReferences } from '../src/format/references';
import { ReferenceService } from '../src/format/service';
import { startEngine } from '../src/format/wasmEngine';
import { emptyGhost } from '../src/core/ghosts';
import { AssertionValue } from '../src/core/model';

const values = (fields: Record<string, AssertionValue>) => (key: string): AssertionValue | undefined => fields[key];

test('names follow the mapping: particles, spaced initials, organizations', () => {
	assert.deepEqual(cslName('van der Velde, Y.'), { family: 'Velde', 'non-dropping-particle': 'van der', given: 'Y.' });
	assert.deepEqual(cslName('Van den Brink, P.'), { family: 'Van den Brink', given: 'P.' });
	assert.deepEqual(cslName('Le Prestre, P.'), { family: 'Le Prestre', given: 'P.' });
	assert.deepEqual(cslName('Payette, J.C.'), { family: 'Payette', given: 'J. C.' });
	assert.deepEqual(cslName('R Core Team'), { literal: 'R Core Team' });
});

test('a work becomes CSL-JSON, and a missing type is a document', () => {
	const item = cslItem('x', values({ title: 'T', author: ['Roy, V.'], issued: '2001-05', ISSN: ['1', '2'], page: '10-20', 'source-file': 'a.pdf' }), ['Peat', 'Water']);
	assert.deepEqual(item, { id: 'x', type: 'document', title: 'T', author: [{ family: 'Roy', given: 'V.' }], issued: { 'date-parts': [[2001, 5]] }, page: '10-20', ISSN: '1', keyword: 'Peat, Water', custom: { 'source-file': 'a.pdf' } });
});

test('the export takes displayed values, and keywords by their label', () => {
	const work = emptyGhost('g', 'ep');
	const a = (value: string, source: string) => ({ id: `a-${source}`, predicate: 'title', value, source, episode: 'ep', status: 'established' as const, recorded: 'r' });
	work.assertions.push(a('Listed', 'bibliography'), a('Mine', 'user'), { id: 'a-k', predicate: 'about', object: 'keyword:water-table', source: 'note', episode: 'ep', status: 'established', recorded: 'r' });
	const item = cslOfWork(work, (id) => (id === 'water-table' ? 'Water table' : undefined));
	assert.equal(item.title, 'Mine');
	assert.equal(item.keyword, 'Water table');
});

test('apostrophes become typographic, and a title keeps its own mark alone', () => {
	assert.equal(polish("l'eau et O'Loughlin's 'word'"), 'l’eau et O’Loughlin’s ‘word’');
	assert.equal(polish('Does it work?. Journal'), 'Does it work? Journal');
	assert.equal(polish('Wow!.'), 'Wow!');
	assert.equal(polish('Inc.. and 1.5'), 'Inc.. and 1.5');
});

// The cases below come from the Zotero sample (bench/references-private/zotero-report.md, decision 79).
test("the Zotero sample's repairs: a name's apostrophe, a title's colon, a year-only date", () => {
	assert.equal(polish("Van 'T Hoff, J. H. (1884). Études."), 'Van ’T Hoff, J. H. (1884). Études.');
	assert.equal(polish('Guidelines (Version 2):. Defense Technical Information Center.'), 'Guidelines (Version 2): Defense Technical Information Center.');
	assert.equal(polish('CRAAQ. (2016,). Guide.'), 'CRAAQ. (2016). Guide.');
	assert.equal(polish('Price, J. (2016a,). Guide.'), 'Price, J. (2016a). Guide.');
	assert.equal(polish('Roy, V. (2016, March 3). Page.'), 'Roy, V. (2016, March 3). Page.');
});

test("Zotero's items are made ready as the plugin's own: names, and the DOI of its Extra field", () => {
	const item: CslItem = {
		id: 'z',
		type: 'chapter',
		author: [{ family: 'Butler', given: 'James R.A.' }, { family: 'CRAAQ', given: '' }, { literal: 'R Core Team' }],
		note: 'Some note\nDOI: 10.1007/978-94-007-6907-6',
		URL: 'https://link.springer.com/10.1007/978-94-007-6907-6',
	};
	const ready = readyCslItem(item);
	assert.deepEqual(ready.author, [{ family: 'Butler', given: 'James R. A.' }, { literal: 'CRAAQ' }, { literal: 'R Core Team' }]);
	assert.equal(ready.DOI, '10.1007/978-94-007-6907-6');
	assert.equal(ready.URL, undefined);
	assert.equal(readyCslItem({ ...item, DOI: '10.1/x' }).URL, item.URL);
	assert.equal(item.DOI, undefined);
});

const article = (id: string, author: CslItem['author'], year: number, title: string): CslItem => ({ id, type: 'article-journal', author, issued: { 'date-parts': [[year]] }, title, 'container-title': 'Journal of Tests', volume: '1', page: '1-2' });
const person = (family: string, given = 'A.') => ({ family, given });
const engine = await startEngine();

test('the bundled engine writes APA 7, with its in-text label', async () => {
	const [one] = await renderReferences(engine, [article('a', [person('Price', 'J. S.'), person('Roy', 'V.'), person('Lee', 'K.')], 2003, 'A title')], 'en-US');
	assert.equal(one?.reference, 'Price, J. S., Roy, V., & Lee, K. (2003). A title. Journal of Tests, 1, 1–2.');
	assert.equal(one?.label, 'Price et al., 2003');
	assert.equal(one?.citation, '(Price et al., 2003)');
});

test('a particle stays before the name, and a journal title stays as written', async () => {
	const item = { ...cslItem('a', values({ type: 'article-journal', title: 'A title', author: ['van der Velde, Y.'], issued: 2021, 'container-title': 'Science of The Total Environment', volume: '1' })) };
	const [one] = await renderReferences(engine, [item], 'en-US');
	assert.equal(one?.reference, 'van der Velde, Y. (2021). A title. Science of The Total Environment, 1.');
});

test('names added to tell two works apart stay in the text, out of the list', async () => {
	const authors = (second: string) => [person('Bourgeois', 'B.'), person(second, 'E.'), person('Poulin', 'M.')];
	const list = await renderReferences(engine, [article('a', authors('Gonzalez'), 2016, 'First'), article('b', authors('Vanasse'), 2016, 'Second')], 'en-US');
	assert.equal(list[0]?.reference, 'Bourgeois, B., Gonzalez, E., & Poulin, M. (2016). First. Journal of Tests, 1, 1–2.');
	assert.equal(list[1]?.reference, 'Bourgeois, B., Vanasse, E., & Poulin, M. (2016). Second. Journal of Tests, 1, 1–2.');
	assert.match(list[0]?.citation ?? '', /Gonzalez/);
});

test('year letters reach both the list and the text, in the order of the style', async () => {
	const list = await renderReferences(engine, [article('b', [person('Roy')], 2001, 'Beta'), article('a', [person('Roy')], 2001, 'Alpha')], 'en-US');
	assert.equal(list[0]?.id, 'b');
	assert.match(list[1]?.reference ?? '', /\(2001a\)\. Alpha/);
	assert.match(list[0]?.reference ?? '', /\(2001b\)\. Beta/);
	assert.equal(list[1]?.label, 'Roy, 2001a');
});

test('a style that cannot be read is said, and APA 7 is used instead', async () => {
	const problems: unknown[] = [];
	const service = new ReferenceService(() => 'style.csl', () => Promise.resolve('not a style'), () => 'en-US', (error) => problems.push(error));
	const [one] = await service.render([article('a', [person('Roy', 'V.')], 2001, 'A title')]);
	assert.equal(problems.length, 1);
	assert.equal(one?.reference, 'Roy, V. (2001). A title. Journal of Tests, 1, 1–2.');
	await service.render([article('a', [person('Roy', 'V.')], 2001, 'A title')]);
	assert.equal(problems.length, 1, 'said once, until the style changes');
});

test('a path to no file is said once, and APA 7 is used instead', async () => {
	const problems: unknown[] = [];
	let path = 'wrong.csl';
	const service = new ReferenceService(() => path, () => Promise.reject(new Error('ENOENT')), () => 'en-US', (error) => problems.push(error));
	const item = article('a', [person('Roy', 'V.')], 2001, 'A title');
	const [one] = await service.render([item]);
	assert.equal(one?.reference, 'Roy, V. (2001). A title. Journal of Tests, 1, 1–2.');
	await service.render([item]);
	assert.equal(problems.length, 1);
	path = 'other.csl';
	await service.render([item]);
	assert.equal(problems.length, 2, 'another wrong path is said too');
});

const statement = (predicate: string, value: AssertionValue, source = 'note') => ({ id: `a-${predicate}-${source}`, predicate, value, source, episode: 'ep', status: 'established' as const, recorded: 'r' });

test('without a type, a reference is read as what its fields say, and the type is written nowhere', async () => {
	const journal = emptyGhost('g', 'ep');
	journal.assertions.push(statement('author', ['Clymo, R. S.']), statement('issued', 1970), statement('title', 'The growth of Sphagnum'), statement('container-title', 'Journal of Ecology'), statement('volume', '58'), statement('page', '13-49'));
	const item = cslForReference(journal);
	assert.equal(item.type, 'article-journal');
	const [one] = await renderReferences(engine, [item], 'en-US');
	assert.equal(one?.reference, 'Clymo, R. S. (1970). The growth of Sphagnum. Journal of Ecology, 58, 13–49.');
	assert.equal(cslOfWork(journal).type, 'document', 'an export says only what is known (specification 8.6)');
	assert.equal(journal.assertions.some((a) => a.predicate === 'type'), false);
});

test('an unpublished thesis says so, with its university after it', async () => {
	const work = { ...emptyGhost('t', 'ep'), note: 'T.md' };
	work.assertions.push(statement('type', 'thesis'), statement('genre', 'Doctoral dissertation'), statement('author', ['Howie, S. A.']), statement('issued', 2013), statement('title', 'Bogs and their laggs'), statement('publisher', 'Simon Fraser University'));
	const [one] = await renderReferences(engine, [cslForReference(work, undefined, { apaInEnglish: true })], 'en-US');
	assert.equal(one?.reference, 'Howie, S. A. (2013). Bogs and their laggs [Unpublished doctoral dissertation]. Simon Fraser University.');
	assert.equal(unpublishedThesis({ id: 'm', type: 'thesis', genre: "Master's thesis" }).genre, "Unpublished master's thesis");
	assert.equal(unpublishedThesis({ id: 'm', type: 'thesis', genre: 'Unpublished PhD thesis' }).genre, 'Unpublished PhD thesis', 'said once');
	assert.equal(cslOfWork(work).genre, 'Doctoral dissertation', 'an export says what is known');
});

test('a published thesis has its university beside its kind, then where it is', async () => {
	const thesis = (more: Partial<CslItem>): CslItem => unpublishedThesis({ id: 't', type: 'thesis', author: [person('Howie', 'S. A.')], issued: { 'date-parts': [[2013]] }, title: 'Bogs and their laggs', genre: 'Doctoral dissertation', publisher: 'Simon Fraser University', ...more });
	const [archive] = await renderReferences(engine, [thesis({ archive: 'ProQuest Dissertations' })], 'en-US');
	assert.equal(archive?.reference, 'Howie, S. A. (2013). Bogs and their laggs [Doctoral dissertation, Simon Fraser University]. ProQuest Dissertations.');
	const [url] = await renderReferences(engine, [thesis({ URL: 'https://summit.sfu.ca/item/1' })], 'en-US');
	assert.equal(url?.reference, 'Howie, S. A. (2013). Bogs and their laggs [Doctoral dissertation, Simon Fraser University]. https://summit.sfu.ca/item/1');
});

test('a thesis without a kind assumes none', async () => {
	const item: CslItem = { id: 't', type: 'thesis', author: [person('Howie', 'S. A.')], issued: { 'date-parts': [[2013]] }, title: 'Bogs and their laggs', publisher: 'Simon Fraser University' };
	const [plain] = await renderReferences(engine, [unpublishedThesis(item)], 'en-US');
	assert.equal(plain?.reference, 'Howie, S. A. (2013). Bogs and their laggs. Simon Fraser University.');
	const [linked] = await renderReferences(engine, [{ ...item, URL: 'https://x.org/t' }], 'en-US');
	assert.equal(linked?.reference, 'Howie, S. A. (2013). Bogs and their laggs. Simon Fraser University. https://x.org/t');
});

test('a type is inferred from the fields, and a type given is kept', () => {
	const type = (fields: Record<string, string>) => inferredType({ id: 'x', type: 'document', ...fields });
	assert.equal(type({ 'container-title': 'J', issue: '2' }), 'article-journal');
	assert.equal(type({ 'container-title': 'J', page: '1-2' }), 'article-journal');
	assert.equal(type({ 'container-title': 'A book', publisher: 'P', page: '1-2' }), 'chapter');
	assert.equal(type({ 'container-title': 'J', volume: '1', publisher: 'Elsevier' }), 'article-journal');
	assert.equal(type({ publisher: 'P' }), 'book');
	assert.equal(type({ URL: 'https://x.org' }), 'webpage');
	assert.equal(type({ title: 'T' }), 'document');
	const report = emptyGhost('g', 'ep');
	report.assertions.push(statement('type', 'report'), statement('container-title', 'S'), statement('volume', '1'));
	assert.equal(cslForReference(report).type, 'report');
});

test('a note without metadata is referred to by its name', async () => {
	const work = { ...emptyGhost('g', 'ep'), note: 'Documents/Peatland restoration.md' };
	const item = cslForReference(work);
	assert.equal(item.title, 'Peatland restoration');
	assert.equal(cslOfWork(work).title, undefined, 'not in an export');
	const [one] = await renderReferences(engine, [item], 'en-US');
	assert.match(one?.reference ?? '', /^Peatland restoration\. \(n\.d\.\)/);
});

test('in French, the title of the sheet and the in-text citation say "et"', async () => {
	const work = { ...emptyGhost('p', 'ep'), note: 'A.md' };
	work.assertions.push(statement('type', 'article-journal'), statement('author', ['Payette, S.', 'Rochefort, L.']), statement('issued', 2001), statement('title', 'T'), statement('container-title', 'J'), statement('volume', '1'));
	assert.equal(workLabel(work, 'fr'), 'Payette et Rochefort, 2001');
	const [one] = await renderReferences(engine, [cslForReference(work)], 'fr-CA');
	assert.equal(one?.label, 'Payette et Rochefort, 2001');
	assert.equal(one?.citation, '(Payette et Rochefort, 2001)');
	const [english] = await renderReferences(engine, [cslForReference(work)], 'en-US');
	assert.equal(english?.citation, '(Payette & Rochefort, 2001)');
});

test('a line of a list says the label and the note, or the title of a ghost', () => {
	const note = { ...emptyGhost('p', 'ep'), note: 'Documents/CSL keys, 2003.md' };
	note.assertions.push(statement('author', ['Price, J. S.']), statement('issued', 2003), statement('title', 'Standard keys'));
	assert.equal(workChoice(note, 'en'), 'Price, 2003 — Documents/CSL keys, 2003');
	const ghost = emptyGhost('g', 'ep');
	ghost.assertions.push(statement('author', ['Roy, V.']), statement('issued', 1999), statement('title', 'A title'));
	assert.equal(workChoice(ghost, 'en'), 'Roy, 1999 — A title');
});

test('two identical references are still two works, with two letters', async () => {
	const same = (id: string) => article(id, [person('Venables'), person('Smith'), { literal: 'R Core Team' }], 2026, 'Same');
	const list = await renderReferences(engine, [same('a'), same('b')], 'en-US');
	assert.notEqual(list[0]?.reference, list[1]?.reference);
	assert.match(list[0]?.reference ?? '', /\(2026a\)/);
	assert.match(list[1]?.label ?? '', /2026b$/);
});
