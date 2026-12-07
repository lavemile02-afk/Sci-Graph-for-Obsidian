import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passageText, workText, workVector } from '../src/analysis/workVectors';

test('texts follow the forms of the spec', () => {
	assert.equal(passageText('Peat', 'Methods > Site', 'We sampled.'), 'Peat. Methods > Site: We sampled.');
	assert.equal(workText('Peat', 'About water.'), 'Peat. About water.');
	assert.equal(workText('Peat', ''), 'Peat');
	assert.equal(workText('Peat'), 'Peat');
});

test('the work vector is the normalized mean of text passages, else all, else the fallback', () => {
	const fallback = Float32Array.of(0, 0, 1);
	const text = (v: number[]) => ({ kind: 'text', vector: Float32Array.from(v) });
	const table = { kind: 'table', vector: Float32Array.of(0, 1, 0) };
	const mean = workVector([text([1, 0, 0]), text([0, 1, 0]), table], fallback);
	assert.ok(mean);
	assert.ok(Math.abs((mean[0] ?? 0) - Math.SQRT1_2) < 1e-6 && Math.abs((mean[1] ?? 0) - Math.SQRT1_2) < 1e-6 && mean[2] === 0);
	assert.deepEqual([...(workVector([table, { kind: 'caption', vector: null }], fallback) ?? [])], [0, 1, 0]);
	assert.equal(workVector([{ kind: 'text', vector: null }], fallback), fallback);
	assert.equal(workVector([], null), null);
});
