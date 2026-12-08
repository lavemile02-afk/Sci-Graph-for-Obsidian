import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadInPieces, onnxWorkerCount, PIECE_BYTES } from '../src/analysis/embedModel';

const whole = new Uint8Array(PIECE_BYTES * 2 + 10).map((_, i) => i % 251);
const file = { name: 'weights', url: 'https://example.org/weights', bytes: whole.length, sha256: '' };
const slice = (range: string) => {
	const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range) ?? [];
	return whole.slice(Number(from), Number(to) + 1).buffer;
};

test('a model file is asked piece by piece, and says how far it is', async () => {
	const got: number[] = [];
	const bytes = await downloadInPieces(file, async (range) => ({ status: 206, bytes: slice(range) }), (n) => got.push(n));
	assert.deepEqual(new Uint8Array(bytes), whole);
	assert.deepEqual(got, [PIECE_BYTES, PIECE_BYTES * 2, whole.length]);
});

test('a server that ignores the range gives the whole file at once; a short piece is refused', async () => {
	let asked = 0;
	const bytes = await downloadInPieces(file, async () => (asked++, { status: 200, bytes: whole.buffer }), () => {});
	assert.equal(bytes.byteLength, whole.length);
	assert.equal(asked, 1);
	await assert.rejects(downloadInPieces(file, async () => ({ status: 206, bytes: new ArrayBuffer(3) }), () => {}), /example\.org answered 206 with 3 bytes/);
});

test('the multilingual model gets workers by the machine: cores and memory, 1 to 4', () => {
	assert.equal(onnxWorkerCount(8, 8), 2);
	assert.equal(onnxWorkerCount(8, 16), 4);
	assert.equal(onnxWorkerCount(24, 64), 4);
	assert.equal(onnxWorkerCount(4, 32), 2);
	assert.equal(onnxWorkerCount(4, 4), 1);
	assert.equal(onnxWorkerCount(1, 2), 1);
});
