import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keyed, stableKey } from '../src/ingest/importRecord';
import { fromLatex, readBibtex } from '../src/ingest/readBibtex';
import { readCslJson } from '../src/ingest/readCslJson';
import { readRis } from '../src/ingest/readRis';
import { formatOf } from '../src/sources/bibliographyImport';

const fixture = (name: string): string => readFileSync(`test/fixtures/import/${name}`, 'utf8').replace(/\r\n/g, '\n');

// ----- RIS -----

test('a Zotero RIS file gives one record per entry, with wrapped fields joined', () => {
	const records = readRis(fixture('zotero.ris'));
	assert.equal(records.length, 9);
	const [price] = records;
	assert.equal(price?.type, 'article-journal');
	assert.equal(price?.title, 'Hydrology and microclimate of a partly restored cutover bog, Québec');
	assert.deepEqual(price?.authors, ['Price, Jonathan S.']);
	assert.equal(price?.year, 1996);
	assert.equal(price?.doi, '10.1002/(sici)1099-1085(199610)10:10<1263::aid-hyp458>3.0.co;2-1');
	assert.equal(price?.journal, 'Hydrological Processes');
	assert.equal(price?.page, '1263-1272');
	assert.match(price?.abstract ?? '', /those of a natural bog\. Restoration raised/);
	assert.deepEqual(price?.keywords, ['cutover bog', 'restoration']);
	// ISSNs in SN are not ISBNs; the access date (Y2) is not the year.
	assert.deepEqual(price?.isbn, []);
	const chapter = records[2];
	assert.equal(chapter?.type, 'chapter');
	assert.equal(chapter?.journal, 'Proceedings of the Third International Peat Congress');
	assert.equal(chapter?.publisher, 'National Research Council of Canada');
	// A title alone is still an entry.
	assert.deepEqual(records[7], { ...records[7], title: 'Hydraulic conductivity of peats', authors: [], year: null, doi: null });
});

test('a ResearchRabbit RIS file: names first-name first, A1 and T1, a DOI in the address, Windows line ends, no last ER', () => {
	const records = readRis(fixture('researchrabbit.ris').replace(/\n/g, '\r\n'));
	assert.equal(records.length, 5);
	assert.deepEqual(records[0]?.authors.slice(0, 2), ['Rochefort, Line', 'Quinty, François']);
	assert.match(records[0]?.abstract ?? '', /after peat extraction that was developed/);
	const apori = records[2];
	assert.equal(apori?.title, 'Mapping the restoration of degraded peatland as a research area: A scientometric review');
	assert.deepEqual(apori?.authors, ['Apori, Samuel Obeng', 'McMillan, Deirdre']);
	assert.equal(apori?.year, 2022);
	assert.equal(apori?.doi, '10.3389/fenvs.2022.942788');
	assert.equal(apori?.journal, 'Frontiers in Environmental Science');
	assert.equal(records[4]?.doi, '10.2307/2003354');
});

// ----- BibTeX -----

test('LaTeX accents, protecting braces and dashes become plain text', () => {
	assert.equal(fromLatex('G{\\"u}nther'), 'Günther');
	assert.equal(fromLatex('Gu{\\^e}n{\\\'e}-Nanchen'), 'Guêné-Nanchen');
	assert.equal(fromLatex('{\\\'E}cologie des tourbi{\\`e}res'), 'Écologie des tourbières');
	assert.equal(fromLatex('Fran\\c{c}ois \\v{S}t\\v epán'), 'François Štěpán');
	assert.equal(fromLatex('{{Title}} of \\emph{Sphagnum}'), 'Title of Sphagnum');
	assert.equal(fromLatex('Gr{\\o}nlund and {\\ss}'), 'Grønlund and ß');
	assert.equal(fromLatex('1263--1272'), '1263–1272');
	assert.equal(fromLatex('Mart\\\'{\\i}nez'), 'Martínez');
});

test('a Zotero BibTeX file: macros, nested braces, multiline values, "and" lists, organizations', () => {
	const records = readBibtex(fixture('zotero.bib'));
	assert.equal(records.length, 8);
	const [ahmad, price, allan, payette, apori, bourgault, cooley, society] = records;
	assert.equal(ahmad?.journal, 'Science of The Total Environment');
	assert.deepEqual(ahmad?.authors, ['Ahmad, Shahid', 'Liu, Haojie', 'Günther, Anke', 'Couwenberg, John', 'Lennartz, Bernd']);
	assert.equal(ahmad?.abstract, 'Drained peatlands lose their capacity to buffer the water table. We compare rewetted and drained fens of north-eastern Germany.');
	assert.deepEqual(ahmad?.keywords, ['Fen', 'Rewetting', 'Water table']);
	assert.equal(ahmad?.citationKey, 'ahmad_long-term_2020');
	assert.equal(price?.title, 'Hydrology and microclimate of a partly restored cutover bog, Québec');
	assert.equal(price?.page, '1263-1272');
	assert.equal(price?.issue, '10');
	assert.deepEqual(allan?.authors.slice(0, 2), ['Allan, Julie M.', 'Guêné-Nanchen, Mélina']);
	assert.equal(payette?.type, 'book');
	assert.equal(payette?.title, 'Écologie des tourbières du Québec-Labrador');
	assert.equal(payette?.publisher, "Presses de l'Université Laval");
	assert.deepEqual(payette?.isbn, ['9782763777730']);
	assert.equal(payette?.language, 'french');
	assert.equal(apori?.doi, null);
	assert.equal(bourgault?.type, 'chapter');
	assert.equal(bourgault?.journal, 'Hydrological Processes');
	assert.equal(bourgault?.year, 2017);
	assert.deepEqual(bourgault?.authors, ['Bourgault, Marc-André', 'Larocque, Marie', 'Garneau, Michèle']);
	assert.equal(cooley?.title, 'An algorithm for the machine calculation of complex Fourier series');
	assert.equal(cooley?.doi, '10.1090/s0025-5718-1965-0178586-1');
	assert.deepEqual(society?.authors, ['International Peatland Society']);
	assert.equal(society?.type, 'document');
});

// ----- CSL-JSON -----

test('a Zotero CSL-JSON file: item keys, date-parts, raw and literal dates, literal names', () => {
	const records = readCslJson(fixture('zotero.json'));
	assert.equal(records.length, 5);
	const [price, rochefort, , dijkstra, society] = records;
	assert.equal(price?.zoteroKey, '7XK2QPZM');
	assert.equal(price?.citationKey, null);
	assert.equal(price?.year, 1992);
	assert.deepEqual(price?.authors, ['Price, Jonathan S.']);
	assert.equal(price?.doi, '10.1016/0022-1694(92)90083-8');
	assert.deepEqual(rochefort?.keywords, ['restoration', 'Sphagnum', 'moss layer transfer']);
	assert.equal(rochefort?.doi, '10.1023/a:1022011027946');
	assert.equal(dijkstra?.year, 1959);
	assert.deepEqual(society?.authors, ['International Peatland Society']);
	assert.equal(society?.year, 2020);
	assert.equal(society?.citationKey, 'ips_strategy_2020');
	assert.deepEqual(readCslJson('not json'), []);
	assert.equal(readCslJson('{"items": [{"title": "One"}]}').length, 1);
});

// ----- Keys -----

test('each record has a key that survives a new export: Zotero item, citation key, DOI, then its content', () => {
	const [ris] = readRis(fixture('zotero.ris'));
	const [csl] = readCslJson(fixture('zotero.json'));
	const [bib] = readBibtex(fixture('zotero.bib'));
	assert.equal(stableKey(csl ?? assert.fail()), 'zotero:7XK2QPZM');
	assert.equal(stableKey(bib ?? assert.fail()), 'cite:ahmad_long-term_2020');
	assert.equal(stableKey(ris ?? assert.fail()), 'doi:10.1002/(sici)1099-1085(199610)10:10<1263::aid-hyp458>3.0.co;2-1');
	const [boelter] = keyed(readRis(fixture('zotero.ris'))).filter((k) => k.record.title?.startsWith('Important'));
	assert.match(boelter?.key ?? '', /^hash:[0-9a-f]{16}$/);
	// The same entry twice in a file: two keys, in the order of the file.
	const twice = keyed([...readRis(fixture('zotero.ris')).slice(0, 1), ...readRis(fixture('zotero.ris')).slice(0, 1)]);
	assert.deepEqual(twice.map((k) => k.key.endsWith('#2')), [false, true]);
	assert.equal(twice[0]?.hash, twice[1]?.hash);
});

test('the format comes from the name, or from the text', () => {
	assert.equal(formatOf('My library.ris', ''), 'ris');
	assert.equal(formatOf('lib.bib', ''), 'bibtex');
	assert.equal(formatOf('lib.json', ''), 'csl-json');
	assert.equal(formatOf('export.txt', 'TY  - JOUR\nER  -'), 'ris');
	assert.equal(formatOf('export.txt', '@article{x, title={y}}'), 'bibtex');
	assert.equal(formatOf('export.txt', '  [ {"title": "x"} ]'), 'csl-json');
	assert.equal(formatOf('notes.txt', 'Some text.'), null);
});
