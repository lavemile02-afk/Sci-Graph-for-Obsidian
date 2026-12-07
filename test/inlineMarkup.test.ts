import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inlineMarkup, plainMarkup } from '../src/format/inlineMarkup';

test('a subscript in a section name', () => {
	assert.deepEqual(inlineMarkup('Contemporary Oxidation and CO<sub>2</sub> Exchange Measurements'), [
		{ text: 'Contemporary Oxidation and CO' },
		{ text: '2', sub: true },
		{ text: ' Exchange Measurements' },
	]);
});

test('a superscript', () => {
	assert.deepEqual(inlineMarkup('m<sup>-2</sup>'), [{ text: 'm' }, { text: '-2', sup: true }]);
});

test('a reference with bold and italic Markdown', () => {
	const segments = inlineMarkup('**Lavoie, C. and Saint-Louis, A. 1999.** The spread of gray birch (*Betula populifolia*) ... **77**: 859–868.');
	assert.deepEqual(segments, [
		{ text: 'Lavoie, C. and Saint-Louis, A. 1999.', bold: true },
		{ text: ' The spread of gray birch (' },
		{ text: 'Betula populifolia', italic: true },
		{ text: ') ... ' },
		{ text: '77', bold: true },
		{ text: ': 859–868.' },
	]);
});

test('marks nest', () => {
	assert.deepEqual(inlineMarkup('**a *b* c**'), [{ text: 'a ', bold: true }, { text: 'b', bold: true, italic: true }, { text: ' c', bold: true }]);
	assert.deepEqual(inlineMarkup('<B>x<em>y</em></B>'), [{ text: 'x', bold: true }, { text: 'y', bold: true, italic: true }]);
	assert.deepEqual(inlineMarkup('***x***'), [{ text: 'x', bold: true, italic: true }]);
});

test('underscores and stars as emphasis', () => {
	assert.deepEqual(inlineMarkup('__a__ and _b_'), [{ text: 'a', bold: true }, { text: ' and ' }, { text: 'b', italic: true }]);
});

test('unmatched delimiters stay plain', () => {
	assert.deepEqual(inlineMarkup('a **b'), [{ text: 'a **b' }]);
	assert.deepEqual(inlineMarkup('a* b'), [{ text: 'a* b' }]);
});

test('a delimiter inside a word is not emphasis', () => {
	assert.deepEqual(inlineMarkup('snake_case_name'), [{ text: 'snake_case_name' }]);
	assert.deepEqual(inlineMarkup('a * b * c'), [{ text: 'a * b * c' }]);
	assert.deepEqual(inlineMarkup('2*3*4'), [{ text: '2*3*4' }]);
});

test('an unknown tag is dropped and its text kept', () => {
	assert.deepEqual(inlineMarkup('<span class="x">y</span> z<br/>'), [{ text: 'y z' }]);
	assert.equal(plainMarkup('a <!-- note --> b'), 'a  b');
});

test('entities are decoded once', () => {
	assert.deepEqual(inlineMarkup('a &amp; b &lt;c&gt; &quot;d&quot; it&#39;s&nbsp;e'), [{ text: 'a & b <c> "d" it\'s e' }]);
	assert.equal(plainMarkup('&amp;lt;'), '&lt;');
});

test('plainMarkup joins the text', () => {
	assert.equal(plainMarkup('CO<sub>2</sub> and **bold**'), 'CO2 and bold');
	assert.equal(plainMarkup('x < y'), 'x < y');
});
