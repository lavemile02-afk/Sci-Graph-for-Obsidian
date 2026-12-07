import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dot, mulberry32, normalized } from '../src/analysis/vectors';

test('dot product and normalization', () => {
	assert.equal(dot(Float32Array.of(1, 2, 3), Float32Array.of(4, 5, 6)), 32);
	assert.deepEqual([...(normalized([3, 4]) ?? [])], [0.6000000238418579, 0.800000011920929]);
	assert.equal(normalized([0, 0]), null);
});

test('the seeded generator gives the same sequence as the copies it replaced', () => {
	const rand = mulberry32(1);
	assert.deepEqual(
		[1, 2, 3, 4, 5].map(() => rand()),
		[0.6270739405881613, 0.002735721180215478, 0.5274470399599522, 0.9810509674716741, 0.9683778982143849],
	);
	assert.equal(mulberry32(7)(), mulberry32(7)());
});
