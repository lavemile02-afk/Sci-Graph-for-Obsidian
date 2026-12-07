import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numberedText, readNumbered, sentenceAround, sentenceRanges } from '../src/core/sentences';

const cut = (text: string): string[] => sentenceRanges(text).map((r) => text.slice(r.start, r.end));

test('sentences end at a period, ! or ? followed by a capital, not after abbreviations or initials', () => {
	assert.deepEqual(cut('The bog dried. It burned in 1999! Why? Nobody knows.'), ['The bog dried.', 'It burned in 1999!', 'Why?', 'Nobody knows.']);
	assert.deepEqual(cut('As shown by Price et al. (2003) and Fig. 2, see e.g. Smith. J. M. Waddington agrees.'), ['As shown by Price et al. (2003) and Fig. 2, see e.g. Smith.', 'J. M. Waddington agrees.']);
	assert.deepEqual(cut('It rose (Price et al., 2003). "Then" it fell.'), ['It rose (Price et al., 2003).', '"Then" it fell.']);
	assert.deepEqual(cut('  no final period'), ['no final period']);
});

test('the sentence around a stretch, several when it crosses a boundary', () => {
	const text = 'First one. Second (Price, 2003) here. Third.';
	const at = text.indexOf('Price, 2003');
	const s = sentenceAround(text, at, at + 11);
	assert.equal(text.slice(s.start, s.end), 'Second (Price, 2003) here.');
	const across = sentenceAround(text, text.indexOf('one'), text.indexOf('Second') + 3);
	assert.equal(text.slice(across.start, across.end), 'First one. Second (Price, 2003) here.');
});
test('the numbered text and back', () => {
	const text = 'One here. Two (Price, 2003). Three.';
	const ranges = sentenceRanges(text);
	const numbered = numberedText(text, ranges);
	assert.equal(numbered, '[P1] One here. [P2] Two (Price, 2003). [P3] Three.');
	assert.deepEqual(readNumbered(numbered), { text, sentences: ranges });
});
