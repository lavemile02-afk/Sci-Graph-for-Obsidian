import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { passageId, sha256Bytes, sha256Hex, textKey } from '../src/core/sha256';

const reference = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

test('known SHA-256 vectors', () => {
	assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
	assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	assert.equal(
		sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
		'248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
	);
});

test('agrees with node:crypto on lengths around the block boundaries, long and non-ASCII texts', () => {
	for (let n = 0; n < 200; n++) assert.equal(sha256Hex('x'.repeat(n)), reference('x'.repeat(n)), `length ${n}`);
	const long = 'The water table of the peatland. '.repeat(5000);
	assert.equal(sha256Hex(long), reference(long));
	const accents = 'Étude des tourbières : 氷河期の泥炭 🌱 naïve café';
	assert.equal(sha256Hex(accents), reference(accents));
	assert.equal(sha256Bytes(new Uint8Array(0)).length, 32);
});

test('text keys and passage ids are prefixes of the hash', () => {
	assert.equal(textKey('potion-base-8m-3f2a9c1e', 'hello'), reference('potion-base-8m-3f2a9c1e\nhello').slice(0, 16));
	assert.notEqual(textKey('model-a', 'hello'), textKey('model-b', 'hello'));
	assert.equal(passageId('abc'), 'ba7816bf8f01');
});
