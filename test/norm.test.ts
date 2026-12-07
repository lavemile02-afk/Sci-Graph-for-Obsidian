import { test } from 'node:test';
import assert from 'node:assert/strict';
import { norm, wideHash, withoutLooseAccents } from '../src/core/ids';

// `norm` takes a shorter way for plain ASCII. Ids on disk are made from its result: both ways must agree to the character.

const long = (text: string): string =>
	withoutLooseAccents(text)
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/ß/g, 'ss')
		.replace(/æ/g, 'ae')
		.replace(/œ/g, 'oe')
		.replace(/ø/g, 'o')
		.replace(/ł/g, 'l')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();

test('norm gives what the full reduction gives, for every ASCII character and for mixed texts', () => {
	const ascii = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i));
	for (const c of ascii) for (const text of [c, `a${c}b`, `${c} a ${c}`, `Ab${c} cd9`]) assert.equal(norm(text), long(text), JSON.stringify(text));
	for (const text of ['', '  The Growth of Sphagnum (1970): 13-49.  ', 'Schw¨arzel B´erub´e', 'Gu¨ nther', 'x` y', 'Œuvre – Ære ß Łódź', 'ﬁn ２０２０', 'a\u0000b\u0001c', '𝔸 𝟙']) {
		assert.equal(norm(text), long(text), JSON.stringify(text));
	}
});

test('wideHash is unchanged', () => {
	assert.deepEqual(['', 'a', 'note\u0001title\u0001the growth of sphagnum', 'Łódź'].map(wideHash), ['811c9dc5', 'e40c292c', 'a7cbc543', '2e8ad834']);
});
