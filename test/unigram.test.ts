import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookUp, normalize, pieceIds, preTokenize, readCharsMap, readUnigram, tokenIds } from '../src/analysis/unigram';

/**
 * A darts-clone trie that holds one key, the byte "A", whose replacement is "a": the root's child for a byte c sits at
 * 1 ^ c, and its leaf at the next unit. The units: offset in bits 10 and up, has-leaf bit 8, label in the low byte.
 */
function charsMap(): Uint8Array {
	const units = new Uint32Array(66);
	units[0] = 1 << 10;
	units[1 ^ 0x41] = 0x41 | (1 << 8) | (1 << 10);
	// The leaf: a value (offset 0 in the replacements), its top bit set so that it is no one's label.
	units[(1 ^ 0x41) ^ 1] = 0x80000000;
	const replacements = new TextEncoder().encode('a\0');
	const bytes = new Uint8Array(4 + units.byteLength + replacements.length);
	new DataView(bytes.buffer).setUint32(0, units.byteLength, true);
	bytes.set(new Uint8Array(units.buffer), 4);
	bytes.set(replacements, 4 + units.byteLength);
	return bytes;
}

const base64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

const json = (withMap: boolean): string =>
	JSON.stringify({
		normalizer: withMap ? { type: 'Precompiled', precompiled_charsmap: base64(charsMap()) } : null,
		added_tokens: [
			{ id: 0, content: '<s>', special: true },
			{ id: 1, content: '<pad>', special: true },
			{ id: 2, content: '</s>', special: true },
			{ id: 3, content: '<unk>', special: true },
		],
		model: {
			type: 'Unigram',
			unk_id: 3,
			vocab: [['<s>', 0], ['<pad>', 0], ['</s>', 0], ['<unk>', 0], ['▁peat', -2], ['▁pe', -3], ['at', -3], ['land', -2.5], ['▁', -4], ['l', -5], ['a', -5], ['n', -5], ['d', -5], ['▁a', -4]],
		},
	});

test('the character map: a key found in the trie is replaced, an unknown one is not', () => {
	const map = readCharsMap(charsMap());
	assert.equal(lookUp(map, new TextEncoder().encode('A')), 'a');
	assert.equal(lookUp(map, new TextEncoder().encode('B')), null);
	const t = readUnigram(json(true));
	assert.equal(normalize(t, 'A peatland'), 'a peatland');
	// Not plain ASCII: read grapheme by grapheme, the ones the map does not know kept.
	assert.equal(normalize(t, '\u00c1 A\u00e9'), '\u00c1 a\u00e9');
});

test('Metaspace: a "▁" before each word, and a cut before a "▁" inside one', () => {
	assert.deepEqual(preTokenize('peat  land\tx'), ['▁peat', '▁land', '▁x']);
	assert.deepEqual(preTokenize('a▁b'), ['▁a', '▁b']);
});

test('Viterbi takes the most probable cut, and unknown characters run together into one unknown piece', () => {
	const t = readUnigram(json(false));
	// "▁peat" (-2) + "land" (-2.5) beats "▁pe" + "at" + "land" (-8.5).
	assert.deepEqual(pieceIds(t, '▁peatland'), [4, 7]);
	assert.deepEqual(pieceIds(t, '▁peatxyz'), [4, 3]);
	// The special tokens are no pieces of words.
	assert.deepEqual(pieceIds(t, '<s>'), [3]);
});

test('the ids of a text start with <s>, end with </s>, and are cut to the model length', () => {
	const t = readUnigram(json(true));
	assert.deepEqual(tokenIds(t, 'A peatland'), [0, 13, 4, 7, 2]);
	const long = tokenIds(t, Array.from({ length: 200 }, () => 'peat').join(' '), 128);
	assert.equal(long.length, 128);
	assert.equal(long[0], 0);
	assert.equal(long[127], 2);
});
