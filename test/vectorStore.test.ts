import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VectorShards, decodeShard, dequantize, encodeShard, modelMatches, parseModelInfo, quantize, shardOf } from '../src/analysis/vectorStore';
import { dot, mulberry32, normalized } from '../src/analysis/vectors';

const DIMS = 256;
const randomVector = (rand: () => number): Float32Array => normalized(Float32Array.from({ length: DIMS }, () => rand() - 0.5)) as Float32Array;

test('quantization keeps the cosine to the original above 0.999', () => {
	const rand = mulberry32(7);
	let worst = 1;
	for (let i = 0; i < 200; i++) {
		const v = randomVector(rand);
		const { scale, q } = quantize(v);
		assert.ok(Math.max(...q.map(Math.abs)) === 127);
		const back = dequantize(q, scale);
		assert.ok(Math.abs(dot(back, back) - 1) < 1e-4, 'length 1');
		worst = Math.min(worst, dot(v, back));
	}
	assert.ok(worst >= 0.999, `worst cosine ${worst}`);
	assert.equal(quantize(new Float32Array(4)).scale, 0);
});

test('shard codec: header, sorted records, round trip', () => {
	const rand = mulberry32(3);
	const records = ['ab00000000000003', 'ab00000000000001', 'ab000000000000ff'].map((key) => ({ key, ...quantize(randomVector(rand)) }));
	const bytes = encodeShard(DIMS, records);
	assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), 'SGV1');
	assert.equal(bytes.length, 12 + 3 * (8 + 4 + DIMS));
	const view = new DataView(bytes.buffer);
	assert.equal(view.getUint32(4, true), 3);
	assert.equal(view.getUint32(8, true), DIMS);
	const decoded = decodeShard(bytes);
	assert.ok(decoded);
	assert.deepEqual(decoded.records.map((r) => r.key), ['ab00000000000001', 'ab00000000000003', 'ab000000000000ff']);
	const original = records.find((r) => r.key === 'ab00000000000003');
	const back = decoded.records[1];
	assert.deepEqual([...(back?.q ?? [])], [...(original?.q ?? [])]);
	assert.equal(back?.scale, Math.fround(original?.scale ?? 0));
});

test('a damaged or short shard file is rejected with null', () => {
	const bytes = encodeShard(DIMS, [{ key: '0100000000000000', ...quantize(randomVector(mulberry32(1))) }]);
	assert.equal(decodeShard(bytes.subarray(0, 8)), null);
	assert.equal(decodeShard(bytes.subarray(0, bytes.length - 1)), null);
	const wrongMagic = Uint8Array.from(bytes);
	wrongMagic[0] = 0x58;
	assert.equal(decodeShard(wrongMagic), null);
	assert.equal(decodeShard(new Uint8Array(0)), null);
	assert.throws(() => encodeShard(DIMS, [{ key: 'zz', scale: 1, q: new Int8Array(DIMS) }]));
});

test('VectorShards: put, get, changed shards, encode, load back, prune', () => {
	const rand = mulberry32(11);
	const store = new VectorShards(DIMS);
	const keys = ['aa00000000000009', 'aa00000000000002', 'aa00000000000005', 'bb00000000000001'];
	const vectors = new Map(keys.map((k) => [k, randomVector(rand)]));
	for (const [k, v] of vectors) store.put(k, v);
	assert.equal(store.size, 4);
	assert.deepEqual(store.changedShards(), ['aa', 'bb']);
	for (const [k, v] of vectors) assert.ok(dot(store.get(k) as Float32Array, v) > 0.999);
	assert.equal(store.get('aa00000000000003'), null);
	assert.equal(store.get('cc00000000000000'), null);

	const bytes = store.encode('aa');
	assert.deepEqual(store.changedShards(), ['bb']);
	assert.equal(shardOf('aa00000000000009'), 'aa');

	const reloaded = new VectorShards(DIMS);
	assert.equal(reloaded.load('aa', bytes), true);
	assert.equal(reloaded.load('bb', bytes), false, 'records of another shard');
	assert.equal(reloaded.load('aa', bytes.subarray(0, 20)), false);
	assert.equal(new VectorShards(128).load('aa', bytes), false, 'other dimensions');
	assert.ok(dot(reloaded.get('aa00000000000005') as Float32Array, vectors.get('aa00000000000005') as Float32Array) > 0.999);
	assert.deepEqual(reloaded.changedShards(), []);

	reloaded.prune(new Set(['aa00000000000002']));
	assert.equal(reloaded.size, 1);
	assert.equal(reloaded.get('aa00000000000009'), null);
	assert.deepEqual(reloaded.changedShards(), ['aa']);

	store.put('aa00000000000002', vectors.get('aa00000000000009') as Float32Array);
	assert.ok(dot(store.get('aa00000000000002') as Float32Array, vectors.get('aa00000000000009') as Float32Array) > 0.999, 'replaced');
	assert.equal(store.size, 4);
	assert.throws(() => store.put('aa00000000000002', new Float32Array(3)));
});

test('model.json validation', () => {
	const good = { schema_version: 4, model: 'potion-base-8M', revision: '3f2a9c1e', dims: 256, storage: 'int8', key: 'sha256-64' };
	const info = parseModelInfo(JSON.stringify(good));
	assert.ok(info);
	assert.equal(modelMatches(info, 256), true);
	assert.equal(modelMatches(info, 384), false);
	assert.equal(parseModelInfo(JSON.stringify({ ...good, storage: 'float16' })), null);
	assert.equal(parseModelInfo(JSON.stringify({ ...good, dims: 0 })), null);
	assert.equal(parseModelInfo('{'), null);
	assert.equal(parseModelInfo('null'), null);
});
