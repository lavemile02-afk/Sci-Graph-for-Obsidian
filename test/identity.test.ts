import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GraphIndex } from '../src/core/graphIndex';
import { nameKey, norm, shortHash, workId } from '../src/core/ids';
import { parseEntry, yearsIn } from '../src/ingest/bibliography';
import { plausibleYear } from '../src/views/graph/yearRange';
import { Corpus, NoteInput } from '../src/ingest/corpus';
import { readFrontmatter } from '../src/ingest/frontmatter';
import { WRITTEN_KEYS } from '../src/ingest/integration';
import { parseReference } from '../src/ingest/referenceParser';

const idOf = (author: string): string => workId({ author, year: 2002, title: 'Soil physical characteristics' }).replace(/-2002-.*$/, '');

test('accents leave a name, and particles stay in it', () => {
	const cases: [string, string][] = [
		['Lévesque', 'levesque'],
		['Mène', 'mene'],
		['Müller', 'muller'],
		['Gröger', 'groger'],
		['Sørensen', 'sorensen'],
		['Weiß', 'weiss'],
		['Çelik', 'celik'],
		['van der Velde', 'van-der-velde'],
		['de la Cruz', 'de-la-cruz'],
		['von Müller', 'von-muller'],
		['Le Prestre', 'le-prestre'],
		["D'Amour", 'd-amour'],
	];
	for (const [name, id] of cases) assert.equal(idOf(name), id, name);
});

test('accents the conversion left as characters of their own leave a name too', () => {
	const cases: [string, string, string][] = [
		['Schw¨arzel', 'schwarzel', 'Schwärzel'],
		['B´erub´e', 'berube', 'Bérubé'],
		['Gu¨ nther', 'gunther', 'Günther'],
		['Mu¨ ller', 'muller', 'Müller'],
		['Benkov´a', 'benkova', 'Benková'],
		['Gonz�alez', 'gonzalez', 'González'],
		['Franc¸ois', 'francois', 'François'],
	];
	for (const [broken, id, right] of cases) {
		assert.equal(idOf(broken), id, broken);
		assert.equal(nameKey(broken), nameKey(right), broken);
	}
});

test('a title with loose accents is the same title', () => {
	const broken = 'La chimie des tourbi`eres du Qu´ebec';
	const right = 'La chimie des tourbières du Québec';
	assert.equal(norm(broken), norm(right));
	assert.equal(shortHash(norm(broken)), shortHash(norm(right)));
	assert.equal(norm('Ecology of Sphagnum'), 'ecology of sphagnum');
});

test('the kind of a thesis is read from a note, and written on a new one', () => {
	assert.equal(readFrontmatter({ type: 'thesis', genre: 'Doctoral dissertation' }).values.genre, 'Doctoral dissertation');
	assert.ok(WRITTEN_KEYS.includes('genre'));
});

// ----- Years -----

test('a page range, an identifier or a publication number is not a year', () => {
	const cases: [string, string | null][] = [
		['754 Botany, 97(9), 1511-1531. doi: 10.3732/ajb.1000055', null],
		['Biological Conservation 143 (7): 1571-1586. https://doi.org/10.1016/j.biocon.2010.04.003', null],
		['Development 29: 2082–2091. https://doi.org/10.1002/ldr.2812', null],
		['Ecology and Evolution 13: 1164–1176. https://doi.org/10.1111/2041-210x.13830', null],
		['final INRS R-1580, soumis au MDDELCC en mars 2015, Québec, Canada: 246p.', '2015'],
		['Canada Soil Survey Committee, The Canadian System, Publication No. 1646, Ottawa, 1978.', '1978'],
		['King, W. (1685), On the bogs and loughs of Ireland, Philos. Trans. 15, 948-960.', '1685'],
		['Roy, V. (1999-2000). A study over two winters of the bog. J, 1.', '1999'],
		['Roy, V. 2003. Peat, 1999-2000 data. J, 1.', '2003'],
	];
	for (const [text, year] of cases) assert.equal(parseEntry(text, 0)?.year ?? null, year, text);
});

test('the parser takes no year from them either', () => {
	const entry = parseEntry('754 Botany, 97(9), 1511-1531. doi: 10.3732/ajb.1000055', 0);
	assert.ok(entry);
	assert.equal(parseReference(entry).issued, undefined);
});

test('a date to come is no year', () => {
	assert.deepEqual(yearsIn('Smith, A. 2082. Something', 2026), []);
	assert.deepEqual(yearsIn('Smith, A. 2027. In press', 2026).map((y) => y.year), ['2027']);
});

test('a year out of range goes to the unknown column, and never stretches the timeline', () => {
	assert.equal(plausibleYear(1499, 2026), null);
	assert.equal(plausibleYear(1500, 2026), 1500);
	assert.equal(plausibleYear(1685, 2026), 1685);
	assert.equal(plausibleYear(2027, 2026), 2027);
	assert.equal(plausibleYear(2082, 2026), null);
	assert.equal(plausibleYear(null, 2026), null);
});

// ----- The reader of entries itself -----

const YU = '[Yu, Z., 2012. Northern peatland carbon stocks and dynamics: a review. Biogeosciences 9](http://refhub.elsevier.com/S0925-8574(21)00179-8/rf0190)';

test('the reader sees the author and the year of an entry wrapped in a link', () => {
	const entry = parseEntry(YU, 0);
	assert.equal(entry?.firstAuthor, 'Yu');
	assert.equal(entry?.year, '2012');
	assert.deepEqual(entry?.authors, ['yu']);
	assert.equal(entry?.text, YU, 'the entry stays as written: its anchor depends on it');
});

test('the reader takes neither a year nor an author from the address of a link', () => {
	const entry = parseEntry('[Smith, A., Lee, B., 1999. A title of some length. J](http://x.org/2015/Other,a)', 0);
	assert.equal(entry?.year, '1999');
	assert.deepEqual(entry?.authors, ['smith', 'lee']);
});

test('the reader reads an entry split over several links', () => {
	const entry = parseEntry('[Gorham, E., 1991. Northern peatlands: Role in the carbon cycle and probable responses](http://refhub.elsevier.com/S0925-8574(21)00179-8/rf0190)  [to climatic warming. Ecol. Appl. 1, 182](http://refhub.elsevier.com/x)', 0);
	assert.equal(entry?.firstAuthor, 'Gorham');
	assert.equal(entry?.year, '1991');
});

test('the reader reads a name with a broken accent', () => {
	const cases: [string, string, string[]][] = [
		['Benkov´a, E., Michniewicz, M. 2003. Local gradients as a common module. Cell 115.', 'Benkova', ['benkova', 'michniewicz']],
		['Gu¨ nther, A, Barthelmes, A. (2020). Prompt rewetting of drained peatlands. Nat. Comm. 11.', 'Gunther', ['gunther', 'barthelmes']],
		['Gonz�alez E, Rochefort L. 2014. Drivers of success in 53 cutover bogs. Ecol. Eng. 68.', 'Gonzalez', ['gonzalez', 'rochefort']],
		['Schwärzel, K., Renger, M. 2002. Soil physical characteristics of peat soils. JPNSS 165.', 'Schwärzel', ['schwarzel', 'renger']],
	];
	for (const [text, first, authors] of cases) {
		const entry = parseEntry(text, 0);
		assert.equal(entry?.firstAuthor, first, text);
		assert.deepEqual(entry?.authors, authors, text);
	}
});

test('the address of a link leaves nothing in the title', () => {
	const entry = parseEntry('[Abdalla, M., 2016. Emissions of methane from northern peatlands: a](http://refhub.elsevier.com/S0925-8574(21)00179-8/rf0005) [review of management impacts. Ecol. Evol. 6](http://refhub.elsevier.com/y)', 0);
	assert.ok(entry);
	assert.equal(parseReference(entry).title, 'Emissions of methane from northern peatlands: a review of management impacts');
});

test('a work cited in a link, with broken accents and plainly is one ghost, named without its accents', () => {
	const note: NoteInput = { path: 'C.md', frontmatter: { title: 'Citing', author: ['Citing, A.'], issued: 2020 }, text: `# References\n\n${[
		'Schw¨arzel, K., Renger, M. 2002. Soil physical characteristics of peat soils. J. Plant Nutr. 165.',
		'[Schwärzel, K., Renger, M., 2002. Soil physical characteristics of peat soils. J. Plant Nutr. 165](http://refhub.elsevier.com/S0925-8574(21)00179-8/rf0190)',
		'Schwärzel, K., Renger, M. (2002). Soil physical characteristics of peat soils. Journal of Plant Nutrition, 165.',
	].join('\n\n')}\n` };
	const corpus = new Corpus(new GraphIndex());
	corpus.readNote(note);
	corpus.linkNote(note);
	const ghosts = [...corpus.index.works.values()].filter((w) => !w.note);
	assert.equal(ghosts.length, 1);
	assert.match(ghosts[0]?.id ?? '', /^schwarzel-2002-soil-[0-9a-f]{4}$/);
});
