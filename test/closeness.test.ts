import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closenessOf, mapCloseness, orderByCloseness, vectorCloseness } from '../src/analysis/closeness';
import { mulberry32, normalized } from '../src/analysis/vectors';

const unit = (...v: number[]): Float32Array => normalized(v) as Float32Array;

test('nearest works by cosine, closest first, without the work itself', () => {
	const c = vectorCloseness(
		new Map([
			['a', unit(1, 0)],
			['b', unit(1, 0.1)],
			['c', unit(1, 1)],
			['d', unit(0, 1)],
			['e', unit(-1, 0)],
		]),
	);
	assert.ok(c);
	assert.equal(c.source, 'vectors');
	assert.deepEqual(c.nearest('a', 3).map((r) => r.id), ['b', 'c', 'd']);
	assert.deepEqual(c.nearest('a', 10).map((r) => r.id), ['b', 'c', 'd', 'e']);
	assert.deepEqual(c.nearest('zz', 3), []);
	assert.ok(Math.abs((c.score('a', 'e') as number) + 1) < 1e-6);
	assert.equal(c.score('a', 'zz'), null);
});

test('without vectors the places on the map answer, and without both nothing does', () => {
	const positions = { ids: ['a', 'b', 'c'], xy: new Float32Array([0, 0, 1, 0, 5, 5]) };
	const c = closenessOf(new Map(), positions);
	assert.equal(c?.source, 'map');
	assert.deepEqual(c?.nearest('a', 2).map((r) => r.id), ['b', 'c']);
	assert.equal(closenessOf(new Map(), null), null);
	assert.equal(mapCloseness({ ids: [], xy: new Float32Array(0) }), null);
	assert.equal(closenessOf(new Map([['a', unit(1, 0)]]), positions)?.source, 'vectors');
});

test('works are ordered by closeness, those the measure cannot place last by year', () => {
	const c = vectorCloseness(new Map([['me', unit(1, 0)], ['near', unit(1, 0.2)], ['far', unit(0, 1)]]));
	const works = [
		{ id: 'far', year: 1990 },
		{ id: 'old', year: 1980 },
		{ id: 'near', year: 1970 },
		{ id: 'new', year: 2020 },
		{ id: 'undated', year: null },
	];
	assert.deepEqual(orderByCloseness('me', works, c).map((w) => w.id), ['near', 'far', 'new', 'old', 'undated']);
	assert.deepEqual(orderByCloseness('me', works, null).map((w) => w.id), ['new', 'far', 'old', 'near', 'undated']);
});

test('nearest neighbours of 51 000 works do not block the window', (t) => {
	const random = mulberry32(7);
	const vectors = new Map<string, Float32Array>();
	for (let i = 0; i < 51000; i++) vectors.set(`w${i}`, unit(...Array.from({ length: 256 }, () => random() - 0.5)));
	const built = performance.now();
	const c = vectorCloseness(vectors);
	const packing = performance.now() - built;
	assert.ok(c);
	c.nearest('w0', 10);
	const start = performance.now();
	for (let i = 1; i <= 20; i++) assert.equal(c.nearest(`w${i}`, 10).length, 10);
	const each = (performance.now() - start) / 20;
	t.diagnostic(`51 000 works x 256 dims: packing ${packing.toFixed(0)} ms, nearest ${each.toFixed(1)} ms`);
	assert.ok(each < 200);
});
