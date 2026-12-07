import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepAlpha, stringOrder } from '../src/analysis/mapStrings';

const pairs = (links: Uint32Array): string[] => Array.from({ length: links.length / 2 }, (_, i) => `${links[2 * i]}>${links[2 * i + 1]}`);

test('every note has its best string before any note has a second; the links that do not count come last', () => {
	// Notes 0 and 1; note 0 cites 2, 3, 4 and 1; note 1 cites 4. Work 5 cites note 1. 6 cites 4 and 3: drawn only.
	const graph = new Uint32Array([0, 2, 0, 3, 0, 4, 0, 1, 1, 4, 5, 1]);
	const order = pairs(stringOrder(7, (row) => row < 2, graph, new Uint32Array([6, 3, 6, 4])));
	assert.equal(order.length, 8, 'each link once');
	// The first turn: the link between the two notes, which is the best of both.
	assert.equal(order[0], '0>1');
	// Then note 1's second link comes with note 0's second: the ghost two notes cite is the best of both lists left.
	assert.deepEqual(order.slice(1, 3).sort(), ['0>4', '1>4']);
	assert.ok(order.indexOf('5>1') < order.indexOf('0>2') || order.indexOf('5>1') < order.indexOf('0>3'), 'a note with fewer links does not wait for the others to run out');
	assert.deepEqual(order.slice(6), ['6>4', '6>3'], 'the work most notes cite first');
});

test('a step of strings fades in between the zoom before and its own', () => {
	assert.equal(stepAlpha(1, 1, 1), 1, 'the first step is always there');
	assert.equal(stepAlpha(1, 1, 2), 0);
	assert.ok(Math.abs(stepAlpha(Math.SQRT2, 1, 2) - 0.5) < 1e-9);
	assert.equal(stepAlpha(8, 2, 4), 1);
});
