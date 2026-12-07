import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locateAnchor } from '../src/core/anchors';
import { GraphIndex } from '../src/core/graphIndex';
import { isbn10to13, isbnsOfProperty, usableDoi } from '../src/core/identifiers';
import { counts, WorkFile } from '../src/core/model';
import { displayedList, displayedText } from '../src/core/priority';
import { parseEntry } from '../src/ingest/bibliography';
import { retarget, rejectLink, attachMoved, refuseMove, proposeMoves } from '../src/ingest/decisions';
import { Corpus, locateEntries, NoteInput } from '../src/ingest/corpus';
import { doiInText, keywordNames, readFrontmatter, splitPersons } from '../src/ingest/frontmatter';
import { parseAuthors } from '../src/ingest/authors';
import { parseReference } from '../src/ingest/referenceParser';

const reference = (text: string) => {
	const entry = parseEntry(text, 0);
	assert.ok(entry, text);
	return parseReference(entry);
};

test('old keys are read through aliases', () => {
	const m = readFrontmatter({ Type: 'Article', Titre: 'T', Auteurs: 'Ahmad, S., Liu, H.', Annee: '2020', Journal: 'J', Volume: '749', Numero: '2', Pages: '10–20', DOI: 'https://doi.org/10.1000/ABC1', ISSN: '1061-2971, 1526-100X', Langue: 'en', Editeur: 'P', Lieu: 'Q', Edition: '2', Directeurs: 'Roy, V.', Keywords: ['a b', 'c'], Citation: 'Ahmad…', Statut: 'lu', Zotero: 'x' });
	assert.deepEqual(m.values, { type: 'article-journal', title: 'T', author: ['Ahmad, S.', 'Liu, H.'], editor: ['Roy, V.'], issued: 2020, 'container-title': 'J', publisher: 'P', 'publisher-place': 'Q', edition: '2', issue: '2', page: '10-20', language: 'en', DOI: '10.1000/abc1', ISSN: ['1061-2971', '1526-100X'], volume: '749' });
	assert.deepEqual(m.keywords, ['a b', 'c']);
	assert.equal(m.citation, 'Ahmad…');
	assert.deepEqual(m.flags, []);
	assert.deepEqual(m.externalIds.filter((e) => e.scheme === 'issn').map((e) => e.value), ['1061-2971', '1526-100X']);
});

test('a note with standard keys reads the same, and one without any is conforming', () => {
	const m = readFrontmatter({ type: 'article-journal', title: 'T', author: ['Payette, Serge'], issued: 2001, keywords: ['[[Peatland restoration]]', '[[C N ratio|C:N ratio]]'], aliases: 'Titre traduit' });
	assert.equal(m.values.issued, 2001);
	assert.deepEqual(m.values.author, ['Payette, Serge']);
	assert.deepEqual(m.keywords, ['Peatland restoration', 'C:N ratio']);
	assert.deepEqual(m.otherTitles, ['Titre traduit']);
	assert.deepEqual(readFrontmatter(null).values, {});
	assert.deepEqual(readFrontmatter({}).flags, []);
});

test('what cannot be converted is flagged, never guessed', () => {
	assert.deepEqual(readFrontmatter({ type: 'Concept' }).flags, ['type']);
	assert.equal(readFrontmatter({ type: 'Concept' }).values.type, undefined);
	assert.deepEqual(readFrontmatter({ Annee: 'vers 1990' }).flags, ['issued']);
	assert.deepEqual(readFrontmatter({ Journal: 'J', Titre_ouvrage: 'B' }).flags, ['container-title']);
	assert.equal(readFrontmatter({ Journal: 'J', Titre_ouvrage: 'B' }).values['container-title'], 'J');
	assert.deepEqual(readFrontmatter({ Editeur: 'E', Institution: 'I' }).flags, ['publisher']);
	assert.equal(readFrontmatter({ Institution: 'I' }).values.publisher, 'I');
	const org = readFrontmatter({ Auteurs: 'Venables, W. N., Smith, D. M., R Core Team' });
	assert.deepEqual(org.flags, ['author']);
	assert.equal((org.values.author as string[]).length, 1);
});

test('a page range of Markmill is not a number of pages; `Pages` and `pages` are two keys', () => {
	assert.equal(readFrontmatter({ pages: '12-30' }).values['number-of-pages'], undefined);
	assert.equal(readFrontmatter({ pages: 340 }).values['number-of-pages'], '340');
	assert.equal(readFrontmatter({ Pages: '340' }).values['number-of-pages'], undefined);
	assert.equal(readFrontmatter({ Pages: '340' }).values.page, '340');
});

test('splits old author strings only when they surely are pairs', () => {
	assert.deepEqual(splitPersons('He, H., Li, Z.').persons, ['He, H.', 'Li, Z.']);
	assert.deepEqual(splitPersons('Gouvernement du Québec').persons, ['Gouvernement du Québec']);
	assert.deepEqual(splitPersons('Roy, V.; Payette, S.').persons, ['Roy, V.', 'Payette, S.']);
	assert.equal(splitPersons('Institute, Novosibirsk, Russia').sure, false);
});

test('reads keywords as quoted links, text, and the unquoted form', () => {
	assert.deepEqual(keywordNames(['[[A]]', '[[B|C]]']), ['A', 'C']);
	assert.deepEqual(keywordNames([['A'], ['B']]), ['A', 'B']);
	assert.deepEqual(keywordNames('a, b; c'), ['a', 'b', 'c']);
	assert.deepEqual(keywordNames(undefined), []);
});

test('identifiers: ISBN forms, and DOIs plainly damaged by the conversion', () => {
	assert.equal(isbn10to13('0-306-40615-2'), '9780306406157');
	assert.equal(isbn10to13('nope'), null);
	assert.deepEqual(isbnsOfProperty('978-0-12-823981-0, 0-306-40615-2'), ['9780128239810', '9780306406157']);
	assert.equal(usableDoi('https://doi.org/10.1016/ABC1.'), '10.1016/abc1');
	assert.equal(usableDoi('10.1016/abc1.pdf'), null);
	assert.equal(usableDoi('10.1016/s0022\\(97\\)00037'), null);
	assert.equal(usableDoi('10.1002/x%3c1263'), null);
	assert.equal(usableDoi('not a doi'), null);
});

test('a DOI cut at a line break names no work, and two unrelated works never meet on one', () => {
	assert.equal(usableDoi('10.1016/j.'), null);
	assert.equal(usableDoi('10.1126/science.'), null);
	assert.equal(usableDoi('10.1016/j.jhydrol.2015.04.061'), '10.1016/j.jhydrol.2015.04.061');
	const body = '# References\n\nHolden, J. (2005). Peatland hydrology and carbon release. J, 1. https://doi.org/10.1000/1234\n\nRoy, V. (2001). Soil chemistry of old forests. K, 2. https://doi.org/10.1000/1234\n';
	const corpus = build([note('C.md', { title: 'C', author: ['C, D.'], issued: 2020 }, body)]);
	const targets = cited(corpus, corpus.index.workOfNote('C.md') as WorkFile);
	assert.equal(new Set(targets).size, 2);
});

test('the DOI of a note in its text is before its reference list and near its start', () => {
	assert.equal(doiInText('See https://doi.org/10.1000/own1.\n\n# References\n\nhttps://doi.org/10.1000/other1'), '10.1000/own1');
	assert.equal(doiInText('Text.\n\n# References\n\nhttps://doi.org/10.1000/other1'), null);
	assert.equal(doiInText(`${'x'.repeat(6000)} https://doi.org/10.1000/far1`), null);
	assert.equal(doiInText('https://doi.org/10.1000/damaged1.pdf'), null);
});

test('parses authors in the usual forms', () => {
	assert.deepEqual(parseAuthors('Price, J. S., Quinty, F., & Rochefort, L.').authors, ['Price, J. S.', 'Quinty, F.', 'Rochefort, L.']);
	assert.deepEqual(parseAuthors('Keller J, Smith AB').authors, ['Keller, J', 'Smith, AB']);
	assert.deepEqual(parseAuthors('Gorham, E., and B. Jones').authors, ['Gorham, E.', 'Jones, B.']);
	assert.deepEqual(parseAuthors('J. Keller').authors, ['Keller, J.']);
	assert.deepEqual(parseAuthors('Van den Brink, P.').authors, ['Van den Brink, P.']);
	const etAl = parseAuthors('Price, J. S. et al.');
	assert.deepEqual(etAl, { authors: ['Price, J. S.'], etAl: true });
	assert.deepEqual(parseAuthors('Environment Canada').authors, ['Environment Canada']);
});

test('names that look like initials stay names', () => {
	assert.deepEqual(parseAuthors('Zhang, Y., C. C. Trettin, H. Li, and G. Sun').authors, ['Zhang, Y.', 'Trettin, C. C.', 'Li, H.', 'Sun, G.']);
	assert.deepEqual(parseAuthors('Price JS, Edwards TWD, Yi Y').authors, ['Price, JS', 'Edwards, TWD', 'Yi, Y']);
	assert.deepEqual(parseAuthors('Roelofs, Jan G.M.').authors, ['Roelofs, Jan G.M.']);
	assert.deepEqual(parseAuthors('Wright Jr., H. E.').authors, ['Wright, H. E.']);
});

test('a person after initials stays a person, and a particle after initials joins its name', () => {
	assert.deepEqual(parseAuthors('Strack M, Price J.').authors, ['Strack, M', 'Price, J.']);
	assert.deepEqual(parseAuthors('Jobin P, Caron J, Rochefort L.').authors, ['Jobin, P', 'Caron, J', 'Rochefort, L.']);
	assert.deepEqual(parseAuthors('Taminskas J., Linkevičienė R.').authors, ['Taminskas, J.', 'Linkevičienė, R.']);
	assert.deepEqual(parseAuthors('Stoffregen, H., & Genuchten, M. T. van').authors, ['Stoffregen, H.', 'van Genuchten, M. T.']);
});

test('the first year is the year, not an issue in parentheses', () => {
	const r = reference('Holden, J., 2005. Peatland hydrology and carbon release. Philos. Trans. 363 (1837), 2891-2913.');
	assert.equal(r.issued, 2005);
	assert.equal(r.title, 'Peatland hydrology and carbon release');
});

test('a numbered entry in no known shape is left out rather than guessed, its year and DOI kept', () => {
	const text = 'Gunnarsson, U. Global patterns of Sphagnum productivity. J.Bryol. 27, 269-279, https://doi.org/10.1179/174328205X70029 (2005).';
	const r = reference(text);
	assert.equal(r.author, undefined);
	assert.equal(r.title, undefined);
	assert.equal(r.issued, 2005);
});

test('numbered styles are read from a converted list', () => {
	const cases: [string, string, number][] = [
		['**25.** Turetsky MR, Benscoter B, Page S. Global vulnerability of peatlands to fire and carbon loss. Nature Geosci. 2014;8(1):11–4. https://doi.org/10.1038/ngeo2325', 'Global vulnerability of peatlands to fire and carbon loss', 2014],
		['Holden, J.; Wallage, Z.E. Water table dynamics in undisturbed, drained and restored blanket peat. *J. Hydrol.* **2011**, *402*, 103–114.', 'Water table dynamics in undisturbed, drained and restored blanket peat', 2011],
		['Radu, D. D. & Duval, T. P. Precipitation frequency alters peatland ecosystem structure. Glob. Change Biol. 24, 2051-2065 (2018).', 'Precipitation frequency alters peatland ecosystem structure', 2018],
	];
	for (const [text, title, year] of cases) {
		const r = reference(text);
		assert.equal(r.title, title);
		assert.equal(r.issued, year);
		assert.ok(r.author?.length);
	}
});

test('a question may have a subtitle, unless what follows is the journal', () => {
	assert.equal(reference('Aronson, J. 2010. Are benefits of restoration quantified? A meta-analysis of recent papers. Restoration Ecology 18: 143-154.').title, 'Are benefits of restoration quantified? A meta-analysis of recent papers');
	assert.equal(reference('Roy, V. (2001). Do bogs recover? Journal of Tests, 1, 1-2.').title, 'Do bogs recover?');
});

test('Copernicus style: any last author before the colon, and the year stuck to a link', () => {
	const r = reference('Moore, T. R., Prescott, C., and CIDET Working Group: Patterns of decomposition, Biogeochemistry, 72, 1-20, https://doi.org/10.1007/s10533-004-0079-5, 2005.');
	assert.equal(r.issued, 2005);
	assert.equal(r.title, 'Patterns of decomposition');
	assert.equal(r.author?.length, 3);
	assert.equal(reference('Winter, T. C.: A conceptual framework, Environ. Manage., 12, 605-620, https://doi.org[/10.1007/BF01867539,]1988.').issued, 1988);
});

test('parses a reference in APA', () => {
	assert.deepEqual(reference('Price, J. S. (1996). Hydrology and microclimate of a partly restored cutover bog, Quebec. *Hydrological Processes*, *10*(10), 1263–1272. https://doi.org/10.1002/abc1'), {
		DOI: '10.1002/abc1', issued: 1996, author: ['Price, J. S.'], title: 'Hydrology and microclimate of a partly restored cutover bog, Quebec', 'container-title': 'Hydrological Processes', volume: '10', issue: '10', page: '1263-1272',
	});
});

test('parses a reference without parentheses, and with a colon before the pages', () => {
	assert.deepEqual(reference('Gorham, E. 1991. Northern peatlands: role in the carbon cycle and probable responses to climatic warming. Ecological Applications 1: 182-195.'), {
		issued: 1991, author: ['Gorham, E.'], title: 'Northern peatlands: role in the carbon cycle and probable responses to climatic warming', 'container-title': 'Ecological Applications', volume: '1', page: '182-195',
	});
	assert.deepEqual(reference('Keller J, Smith AB (2001) Water table in Sphagnum spp. of a bog. J Hydrol 12(3):33–44'), {
		issued: 2001, author: ['Keller, J', 'Smith, AB'], title: 'Water table in Sphagnum spp. of a bog', 'container-title': 'J Hydrol', volume: '12', issue: '3', page: '33-44',
	});
});

test('parses a chapter and a book', () => {
	const chapter = reference('Craft, C. (2022). Peatlands. In W. J. Mitsch & J. G. Gosselink (Eds.), *Wetlands* (pp. 11–20). Wiley.');
	assert.equal(chapter.title, 'Peatlands');
	assert.equal(chapter['container-title'], 'Wetlands');
	assert.equal(chapter.page, '11-20');
	const book = reference('Rydin, H., & Jeglum, J. K. (2013). *The biology of peatlands* (2nd ed.). Oxford University Press.');
	assert.equal(book.title, 'The biology of peatlands');
	assert.deepEqual(book.author, ['Rydin, H.', 'Jeglum, J. K.']);
});

test('a question mark stays with its title, and an unclear field is left out', () => {
	assert.equal(reference('Roy, V. (2001). Do bogs recover? Journal of Tests, 1, 1-2.').title, 'Do bogs recover?');
	const bare = reference('Roy, V. (2001). A title with nothing after it');
	assert.equal(bare.volume, undefined);
	assert.equal(bare['container-title'], undefined);
	assert.deepEqual(reference('https://doi.org/10.1000/abc1 and more text here'), { DOI: '10.1000/abc1' });
});

// ----- The corpus -----

const note = (path: string, fm: Record<string, unknown> | null, body = ''): NoteInput => ({ path, frontmatter: fm, text: body });

function build(notes: NoteInput[], options: ConstructorParameters<typeof Corpus>[1] = {}): Corpus {
	const corpus = new Corpus(new GraphIndex(), options);
	for (const n of notes) corpus.readNote(n);
	for (const n of notes) corpus.linkNote(n);
	return corpus;
}

const PRICE = { title: 'Hydrology of a bog', author: ['Price, J. S.'], issued: 2003, DOI: '10.1000/price1' };

const cited = (corpus: Corpus, work: WorkFile) => work.assertions.filter((a) => a.predicate === 'cites' && counts(a)).map((a) => a.object?.replace('work:', ''));

test('a note becomes a work whose id is not written anywhere in the note, with sourced values', () => {
	const input = note('Docs/P.md', PRICE);
	const corpus = build([input]);
	const work = corpus.index.workOfNote('Docs/P.md');
	assert.ok(work);
	assert.equal(work.id, corpus.paths['Docs/P.md']);
	assert.equal(displayedText(work.assertions, 'title'), 'Hydrology of a bog');
	assert.equal(work.assertions.find((a) => a.predicate === 'title')?.status, 'established');
	assert.equal(work.assertions.find((a) => a.predicate === 'authored-by')?.rank, 1);
	assert.equal(work.external_ids[0]?.value, '10.1000/price1');
	assert.equal(input.text, '');
});

test('an entry links to the note of the cited work by DOI, or author, year and 60 % of the title', () => {
	const body = '# References\n\nPrice, J. S. (2003). Hydrology of a bog. J, 1. https://doi.org/10.1000/price1\n\nRoy, V. (2001). Water table in bogs today. J, 2.\n';
	const corpus = build([note('C.md', { title: 'Citing', author: ['Citing, A.'], issued: 2020 }, body), note('P.md', PRICE), note('R.md', { title: 'Water table in bogs', author: ['Roy, V.'], issued: 2001 })]);
	const citing = corpus.index.workOfNote('C.md');
	assert.ok(citing);
	const ids = cited(corpus, citing);
	assert.deepEqual(ids, [corpus.paths['P.md'], corpus.paths['R.md']]);
	assert.equal(citing.references.length, 2);
	assert.equal(citing.assertions.find((a) => a.predicate === 'cites')?.status, 'suggested');
	assert.deepEqual(corpus.index.citersOf(corpus.paths['P.md'] ?? '').map((c) => c.from), [citing.id]);
});

test('an entry outside the corpus becomes a ghost filled from the reference, shared by those who cite it', () => {
	const entry = '# References\n\nClymo, R. S. (1970). The growth of Sphagnum: methods of measurement. Journal of Ecology, 58, 13-49.\n';
	const corpus = build([note('A.md', { title: 'A', author: ['A, B.'], issued: 2000 }, entry), note('B.md', { title: 'B', author: ['B, C.'], issued: 2001 }, entry)]);
	const a = corpus.index.workOfNote('A.md');
	const b = corpus.index.workOfNote('B.md');
	assert.ok(a && b);
	const [ghostId] = cited(corpus, a);
	assert.equal(cited(corpus, b)[0], ghostId);
	const ghost = corpus.index.works.get(ghostId ?? '');
	assert.equal(ghost?.note, null);
	assert.equal(displayedText(ghost?.assertions ?? [], 'container-title'), 'Journal of Ecology');
	assert.equal(ghost?.assertions.find((x) => x.predicate === 'title')?.source, 'bibliography');
	assert.equal(ghost?.assertions.find((x) => x.predicate === 'title')?.status, 'suggested');
	assert.match(ghostId ?? '', /^clymo-1970-growth-/);
	assert.deepEqual(displayedList(ghost?.assertions ?? [], 'author'), ['Clymo, R. S.']);
});

test('two works of one author and year: parts of a study are not taken for each other, and doubt makes proposals', () => {
	const parts = [note('I.md', { title: 'Peatland restoration part one of the study', author: ['Roy, V.'], issued: 2001 }), note('II.md', { title: 'Peatland restoration part two of the study', author: ['Roy, V.'], issued: 2001 })];
	const citing = note('C.md', { title: 'Citing', author: ['Citing, A.'], issued: 2020 }, '# References\n\nRoy, V. (2001). Peatland restoration part of the study. J, 1.\n');
	const corpus = build([...parts, citing]);
	const work = corpus.index.workOfNote('C.md');
	assert.deepEqual(cited(corpus, work as WorkFile), []);
	assert.equal(work?.references[0]?.proposals?.length, 2);
});

test('a title too far from any note of the same author and year is another work, not a match', () => {
	const corpus = build([note('R.md', { title: 'Water table dynamics', author: ['Roy, V.'], issued: 2001 }), note('C.md', { title: 'Citing', author: ['Citing, A.'], issued: 2020 }, '# References\n\nRoy, V. (2001). Soil chemistry of old forests. J, 1.\n')]);
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	const [target] = cited(corpus, work);
	assert.notEqual(target, corpus.paths['R.md']);
	assert.equal(corpus.index.works.get(target ?? '')?.note, null);
});

test('a translation is recognized through its aliases', () => {
	const corpus = build([note('T.md', { title: 'Biologie des tourbières', author: ['Rydin, H.'], issued: 2013, aliases: ['The biology of peatlands'] }), note('C.md', { title: 'C', author: ['C, D.'], issued: 2020 }, '# References\n\nRydin, H. (2013). The biology of peatlands. Oxford University Press, 1.\n')]);
	assert.deepEqual(cited(corpus, corpus.index.workOfNote('C.md') as WorkFile), [corpus.paths['T.md']]);
});

test('a note never cites itself, and its own reference is not an entry', () => {
	const own = 'Price, J. S. (2003). Hydrology of a bog. J, 1. https://doi.org/10.1000/price1';
	const corpus = build([note('P.md', { ...PRICE, Citation: own }, `# References\n\n${own}\n`)]);
	const work = corpus.index.workOfNote('P.md') as WorkFile;
	assert.equal(work.references.length, 0);
	const second = build([note('P.md', PRICE, `# References\n\n${own}\n`)]);
	assert.deepEqual(cited(second, second.index.workOfNote('P.md') as WorkFile), []);
});

test('a book note stands for its chapters when a chapter DOI holds its ISBN; a chapter note is part-of its book', () => {
	const book = note('B.md', { type: 'book', title: 'Wetlands', author: ['Mitsch, W.'], issued: 2022, ISBN: '978-0-12-823981-0' });
	const chapter = note('Ch.md', { type: 'chapter', title: 'A chapter', author: ['Craft, C.'], issued: 2022, ISBN: '978-0-12-823981-0' });
	const citing = note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, '# References\n\nCraft, C. (2022). A part of it. In Wetlands. https://doi.org/10.1016/b978-0-12-823981-0.00012-5\n');
	const corpus = build([book, chapter, citing]);
	const chapterWork = corpus.index.workOfNote('Ch.md') as WorkFile;
	assert.equal(chapterWork.assertions.find((a) => a.predicate === 'part-of')?.object, `work:${corpus.paths['B.md']}`);
	const targets = cited(corpus, corpus.index.workOfNote('C.md') as WorkFile);
	assert.equal(targets.length, 1);
	// Both the book and the chapter carry the ISBN and no DOI: no uncertain match on the ISBN.
	assert.notEqual(targets[0], corpus.paths['B.md']);
	const alone = build([book, citing]);
	assert.deepEqual(cited(alone, alone.index.workOfNote('C.md') as WorkFile), [alone.paths['B.md']]);
});

test('a note added later that has the DOI of a ghost takes the ghost: same id, same citations', () => {
	const citing = note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, '# References\n\nPrice, J. S. (2003). Hydrology of a bog. J, 1. https://doi.org/10.1000/price1\n');
	const corpus = build([citing]);
	const ghostId = cited(corpus, corpus.index.workOfNote('C.md') as WorkFile)[0];
	const later = note('P.md', PRICE);
	corpus.readNote(later);
	assert.equal(corpus.paths['P.md'], ghostId);
	assert.equal(corpus.index.works.get(ghostId ?? '')?.note, 'P.md');
	assert.deepEqual(corpus.index.citersOf(ghostId ?? '').length, 1);
});

test('reading a note again adds nothing, keeps entry ids, and replaces only what the note itself said', () => {
	const body = '# References\n\nRoy, V. (2001). A work of the list. J, 1.\n';
	const first = note('C.md', { title: 'Old title', author: ['C, D.'], issued: 2023 }, body);
	const corpus = build([first]);
	corpus.finishEpisodes();
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	const before = work.assertions.length;
	const id = work.references[0]?.id;
	corpus.readNote(first);
	corpus.linkNote(first);
	assert.equal(work.assertions.length, before);
	assert.equal(corpus.finishEpisodes().length, 0);

	const changed = note('C.md', { title: 'New title', author: ['C, D.'], issued: 2023 }, `Added text.\n\n${body}`);
	corpus.readNote(changed);
	corpus.linkNote(changed);
	assert.equal(displayedText(work.assertions, 'title'), 'New title');
	assert.equal(work.assertions.find((a) => a.value === 'Old title'), undefined);
	assert.equal(work.references[0]?.id, id);
	assert.equal(work.references[0]?.anchor.prefix.endsWith('# References\n\n'), true);
});

test('an entry gone from the note goes with its link, and comes back with it', () => {
	const first = note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, '# References\n\nRoy, V. (2001). A work of the list. J, 1.\n');
	const corpus = build([first]);
	const second = note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, 'No list any more.\n');
	corpus.linkNote(second);
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	assert.deepEqual(work.references, []);
	assert.deepEqual(cited(corpus, work), []);
	corpus.linkNote(first);
	assert.equal(cited(corpus, work).length, 1);
	assert.equal(work.references.length, 1);
});

test('an entry gone from the note stays, orphaned, when a decision is about it', () => {
	const first = note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, '# References\n\nRoy, V. (2001). A work of the list. J, 1.\n');
	const corpus = build([first]);
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	const id = work.references[0]?.id ?? '';
	rejectLink(corpus, work.id, id);
	corpus.linkNote(note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, 'No list any more.\n'));
	assert.equal(work.references[0]?.orphaned, true);
	corpus.linkNote(first);
	assert.equal(work.references[0]?.orphaned, undefined);
	assert.equal(work.references[0]?.id, id);
	assert.deepEqual(cited(corpus, work), []);
});

test('rejecting a link keeps it, and the same link does not come back; retargeting is the user\'s', () => {
	const citing = note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, '# References\n\nPrice, J. S. (2003). Hydrology of a bog. J, 1. https://doi.org/10.1000/price1\n');
	const corpus = build([note('P.md', PRICE), note('R.md', { title: 'R', author: ['Roy, V.'], issued: 2001 }), citing]);
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	const ref = work.references[0]?.id ?? '';
	rejectLink(corpus, work.id, ref);
	assert.deepEqual(cited(corpus, work), []);
	assert.equal(work.assertions.find((a) => a.predicate === 'cites')?.status, 'rejected');
	corpus.linkNote(citing);
	assert.ok(!cited(corpus, work).includes(corpus.paths['P.md']));

	const episodes = retarget(corpus, work.id, ref, corpus.paths['R.md'] ?? '');
	assert.deepEqual(cited(corpus, work).filter((c) => c === corpus.paths['R.md']).length, 1);
	assert.ok(episodes.some((e) => e.source === 'user'));
	assert.equal(work.assertions.find((a) => a.object === `work:${corpus.paths['R.md']}`)?.source, 'user');
	assert.equal(work.assertions.find((a) => a.object === `work:${corpus.paths['R.md']}`)?.status, 'established');
});

test('rejecting proposals stores each refusal, and they are not proposed again', () => {
	const parts = [note('I.md', { title: 'Peatland restoration part one of the study', author: ['Roy, V.'], issued: 2001 }), note('II.md', { title: 'Peatland restoration part two of the study', author: ['Roy, V.'], issued: 2001 })];
	const citing = note('C.md', { title: 'Citing', author: ['Citing, A.'], issued: 2020 }, '# References\n\nRoy, V. (2001). Peatland restoration part of the study. J, 1.\n');
	const corpus = build([...parts, citing]);
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	rejectLink(corpus, work.id, work.references[0]?.id ?? '');
	assert.equal(work.assertions.filter((a) => a.status === 'rejected').length, 2);
	corpus.linkNote(citing);
	assert.equal(work.references[0]?.proposals, undefined);
});

test('renames follow the note; a deleted note leaves a ghost', () => {
	const corpus = build([note('P.md', PRICE)]);
	const id = corpus.paths['P.md'];
	corpus.renameNote('P.md', 'Docs/Q.md');
	assert.equal(corpus.paths['Docs/Q.md'], id);
	assert.equal(corpus.paths['P.md'], undefined);
	assert.equal(corpus.index.workOfNote('Docs/Q.md')?.id, id);
	corpus.removeNote('Docs/Q.md');
	assert.equal(corpus.index.works.get(id ?? '')?.note, null);
	assert.deepEqual(corpus.paths, {});
});

test('a rename outside Obsidian is found by DOI, by ISBN, by author, year and title; otherwise it is proposed', () => {
	const noDoi = { title: 'Water table dynamics of a restored peatland', author: ['Roy, V.'], issued: 2001 };
	const isbn = { title: 'A book', author: ['Bee, A.'], issued: 1999, ISBN: '978-0-12-823981-0' };
	const vague = { title: 'Something else altogether', author: ['Vee, A.'], issued: 1990 };
	const corpus = build([note('P.md', PRICE), note('R.md', noDoi), note('B.md', isbn), note('V.md', vague)]);
	const ids = { ...corpus.paths };
	corpus.reconcile([]);
	assert.deepEqual(corpus.paths, {});
	corpus.readNote(note('P2.md', PRICE));
	corpus.readNote(note('B2.md', isbn));
	corpus.readNote(note('R2.md', noDoi));
	const fresh = corpus.readNote(note('V2.md', { ...vague, title: 'A new title of the same note' }));
	assert.equal(corpus.paths['P2.md'], ids['P.md']);
	assert.equal(corpus.paths['B2.md'], ids['B.md']);
	assert.equal(corpus.paths['R2.md'], ids['R.md']);
	assert.notEqual(fresh.id, ids['V.md']);
	proposeMoves(corpus, [fresh]);
	assert.deepEqual(corpus.moveProposals, [{ path: 'V2.md', work: ids['V.md'] }]);
	refuseMove(corpus, 'V2.md', ids['V.md'] ?? '');
	assert.deepEqual(corpus.moveProposals, []);
	proposeMoves(corpus, [fresh]);
	assert.deepEqual(corpus.moveProposals, []);
	attachMoved(corpus, 'V2.md', ids['V.md'] ?? '');
	assert.equal(corpus.paths['V2.md'], ids['V.md']);
});

test('a ghost is never attached by author, year and title without the user', () => {
	const citing = note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, '# References\n\nRoy, V. (2001). Water table dynamics of a restored peatland. J, 1.\n');
	const corpus = build([citing]);
	const ghostId = cited(corpus, corpus.index.workOfNote('C.md') as WorkFile)[0];
	const work = corpus.readNote(note('R.md', { title: 'Water table dynamics of a restored peatland', author: ['Roy, V.'], issued: 2001 }));
	assert.notEqual(work.id, ghostId);
});

test('a note that fits comes before a ghost holding the DOI of the entry', () => {
	const ghostFirst = note('A.md', { title: 'A', author: ['A, B.'], issued: 2000 }, '# References\n\nPrice, J. (2003). Another title given for it. J, 1. https://doi.org/10.1000/same1\n');
	const second = note('B.md', { title: 'B', author: ['B, C.'], issued: 2001 }, '# References\n\nPrice, J. (2003). Water table of a bog. J, 1. https://doi.org/10.1000/same1\n');
	const target = note('P.md', { title: 'Water table of a bog', author: ['Price, J.'], issued: 2003 });
	const corpus = build([ghostFirst, second, target]);
	assert.deepEqual(cited(corpus, corpus.index.workOfNote('B.md') as WorkFile), [corpus.paths['P.md']]);
});

test('a DOI shared by two notes makes two works', () => {
	const corpus = build([note('A.md', PRICE), note('B.md', PRICE)]);
	assert.notEqual(corpus.paths['A.md'], corpus.paths['B.md']);
});

test('reading notes leaves no episode, what a user does does; trust makes additions established', () => {
	const corpus = build([note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, '# References\n\nRoy, V. (2001). A work of the list. J, 1.\n')]);
	assert.deepEqual(corpus.finishEpisodes(), []);
	for (const work of corpus.index.works.values()) {
		for (const a of work.assertions) assert.equal(a.episode, `ep-reading-${a.source}`);
	}
	const citing = corpus.index.workOfNote('C.md') as WorkFile;
	const [ghost] = cited(corpus, citing);
	// Confirming the link the list made is a decision of the user: it is kept, with its episode.
	const decided = retarget(corpus, citing.id, citing.references[0]?.id ?? '', ghost ?? '');
	assert.deepEqual(decided.map((e) => e.source), ['user']);
	assert.equal(decided[0]?.additions.length, 1);

	const trusting = build([note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, '# References\n\nRoy, V. (2001). A work of the list. J, 1.\n')], { trusted: () => true });
	const c = trusting.index.workOfNote('C.md') as WorkFile;
	assert.equal(c.assertions.find((a) => a.predicate === 'cites')?.status, 'established');
});

test('anchors leave the list marker in the context, cover split entries, and are found again', () => {
	const body = '# References\n\n- Gorham, E. 1991. Northern peatlands: role in the carbon\n\n- cycle and probable responses to climatic warming. Ecol. Appl. 1: 182-195.\n\n12. Roy, V. (2001). Another work of the list. J, 1.\n';
	const found = locateEntries(body);
	assert.equal(found.length, 2);
	const first = found[0];
	assert.ok(first);
	assert.ok(body.slice(first.start, first.end).startsWith('Gorham'));
	assert.ok(body.slice(first.start, first.end).endsWith('182-195.'));
	assert.ok(body.slice(found[1]?.start, found[1]?.end).startsWith('Roy'));
	const corpus = build([note('C.md', { title: 'C', author: ['C, D.'], issued: 2023 }, body)]);
	const anchor = (corpus.index.workOfNote('C.md') as WorkFile).references[0]?.anchor;
	assert.ok(anchor);
	assert.equal(anchor.prefix.endsWith('- '), true);
	assert.equal(locateAnchor(`A new line.\n${body}`, anchor)?.start, first.start + 'A new line.\n'.length);
});

test('a note without frontmatter is a work named from its file', () => {
	const corpus = build([note('Docs/Some note.md', null, 'Text.')]);
	const work = corpus.index.workOfNote('Docs/Some note.md') as WorkFile;
	assert.match(work.id, /^anon-nd-untitled-[0-9a-f]{4}$/);
	assert.equal(work.assertions.length, 0);
});

test('a keyword of a note is an about assertion and an entity', () => {
	const corpus = build([note('K.md', { title: 'K', keywords: ['[[Water table]]'] })]);
	const work = corpus.index.workOfNote('K.md') as WorkFile;
	assert.equal(work.assertions.find((a) => a.predicate === 'about')?.object, 'keyword:water-table');
	assert.equal(corpus.index.entities.keyword.get('water-table')?.label, 'Water table');
});
