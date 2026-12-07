import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchorOf, findQuote, foldTypography, quoteFinder } from '../src/core/quoteMatch';

test('a long note is searched in a time that grows with its length, and folded once for many quotes', () => {
	const text = `${'water table depth in peat '.repeat(40_000)}the last words`;
	const started = performance.now();
	const find = quoteFinder();
	for (let i = 0; i < 200; i++) assert.ok(find(text, 'The  last words'));
	// Quadratic folding took more than a minute on this length; folding it 200 times would take as long.
	assert.ok(performance.now() - started < 10_000);
});

// The typographic characters are written as themselves: they are what the test is about.
const LQ = '“';
const RQ = '”';
const FI = 'ﬁ';
const FFI = 'ﬃ';
const EN = '–';

test('typography is reduced: quotes, dashes, ligatures, special spaces, whitespace', () => {
	assert.equal(foldTypography(`${LQ}A${RQ} «B» „C${LQ}`), '"a" "b" "c"');
	assert.equal(foldTypography('it’s ‘x’ ‹y› ‚z'), "it's 'x' 'y' 'z");
	assert.equal(foldTypography('a‐b‑c‒d–e—f―g−h'), 'a-b-c-d-e-f-g-h');
	assert.equal(foldTypography('ﬁ ﬂ ﬀ ﬃ ﬄ ﬅ ﬆ'), 'fi fl ff ffi ffl st st');
	assert.equal(foldTypography('a b c d e'), 'a b c d e');
	assert.equal(foldTypography('  a \n\t b  '), 'a b');
});

test('NFC: a decomposed letter and its composed form meet', () => {
	assert.equal(foldTypography('été'), 'été');
	assert.ok(findQuote('un été chaud', 'été'));
});

test('a quote is found after both sides are folded, and given as a place in the original text', () => {
	const original = `The ${LQ}water table${RQ} rose\n  to within 10 cm ${EN} as ${FI}rst seen`;
	const text = `Intro. ${original}.`;
	const found = findQuote(text, 'The "water table" rose to within 10 cm - as first seen');
	assert.ok(found);
	assert.equal(text.slice(found.start, found.end), original);
});

test('a match after an astral character, with a ligature inside, maps back', () => {
	const text = `\u{1f600} the e${FFI}cient method`;
	const found = findQuote(text, 'efficient method');
	assert.ok(found);
	assert.equal(text.slice(found.start, found.end), `e${FFI}cient method`);
});

test('a quote that only looks like the text is not found', () => {
	assert.equal(findQuote('the water table rose', 'the water tables rose'), null);
	assert.equal(findQuote('the water table rose', '   '), null);
});

test('case, emphasis, sub- and superscripts, inline math and Obsidian links are not compared; the match is in the original text', () => {
	const text = 'La durée affecte les *Betula* spp. et le CO<sub>2</sub> à 5 mm yr<sup>-1</sup>, comme $R_{SOIL}$ au [[Québec]] et à [[Bois-des-Bel peatland|Bois-des-Bel]].';
	const at = (quote: string): string | null => {
		const found = findQuote(text, quote);
		return found ? text.slice(found.start, found.end) : null;
	};
	assert.equal(at('la durée affecte'), 'La durée affecte');
	assert.equal(at('les Betula spp.'), 'les *Betula* spp.');
	// The match ends on its last letter: a closing tag after it is not part of it.
	assert.equal(at('le CO2 à 5 mm yr-1'), 'le CO<sub>2</sub> à 5 mm yr<sup>-1');
	assert.equal(at('comme RSOIL au Québec'), 'comme $R_{SOIL}$ au [[Québec');
	assert.equal(at('à Bois-des-Bel.'), 'à [[Bois-des-Bel peatland|Bois-des-Bel]].');
	assert.equal(at('Bois-des-Bel peatland'), null, 'a link reads as the text it shows');
	assert.equal(foldTypography('*A* <em>b</em> [[c|D]]'), 'a b d');
});

test('a Markdown link reads as its text, nested ones too, and an escaping backslash is not compared', () => {
	const text = 'managed [\\(Günther et al., 2020](#page-8-0); [Joosten et al.,](#page-8-0) [2016;](#page-8-0) [[Rydin and Jeglum, 2013](obsidian://cite?note=Rydin)](#page-8-0)).';
	assert.equal(foldTypography(text), 'managed (günther et al., 2020; joosten et al., 2016; rydin and jeglum, 2013).');
	const found = findQuote(text, 'Joosten et al., 2016');
	assert.ok(found);
	assert.equal(text.slice(found.start, found.end), 'Joosten et al.,](#page-8-0) [2016');
	assert.equal(foldTypography('$5.7 \\pm 1.1$'), '5.7 \\pm 1.1', 'a backslash before a letter is math, not an escape');
});

test('the anchor is the selector of format spec 4.5: the text and the 32 points before it', () => {
	const body = `${'x'.repeat(50)}The water table rose here.`;
	const start = body.indexOf('The');
	const anchor = anchorOf(body, start, start + 9);
	assert.equal(anchor.exact, 'The water');
	assert.equal(anchor.prefix, 'x'.repeat(32));
	assert.deepEqual(Object.keys(anchor), ['exact', 'prefix']);
});
