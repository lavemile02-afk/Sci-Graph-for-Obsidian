import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LayoutLoop, LayoutMessage, LayoutUpdate, SPEED_CAP_STEPS, speedCap } from '../src/workers/layout';
import { columnKey, ENTER_STEPS } from '../src/workers/timeline';

function manualLoop() {
	const updates: LayoutUpdate[] = [];
	let pending: (() => void) | null = null;
	const loop = new LayoutLoop((u) => updates.push(u), {
		setTimeout: (fn) => {
			pending = fn;
			return 1;
		},
		clearTimeout: () => {
			pending = null;
		},
		now: () => 0,
	});
	const step = (times = 1) => {
		for (let i = 0; i < times && pending; i++) {
			const fn = pending;
			pending = null;
			fn();
		}
	};
	return { loop, updates, step, rest: () => step(1500) };
}

const forces = { repel: 90, linkDistance: 60 };
const nodes = (n: number) => Array.from({ length: n }, (_, i) => ({ depth: 0, radius: 5, x: i * 30, y: (i * 7) % 40, year: 1990 + (i % 30) }));
const chain = (n: number) => Array.from({ length: n - 1 }, (_, i) => ({ source: i, target: i + 1, inVault: true }));
const start = (): LayoutMessage => ({ type: 'start', graph: 1, nodes: nodes(40), links: chain(40), forces, alpha: 1, style: 'chronological' });

test('the first steps of a layout started again are limited, and the limit opens', () => {
	assert.ok(speedCap(0) < speedCap(10));
	assert.equal(speedCap(SPEED_CAP_STEPS), Infinity);
});

test('the chronological layout tells the view its columns', () => {
	const { loop, updates, rest } = manualLoop();
	loop.handle(start());
	rest();
	const told = updates.filter((u) => u.timeline);
	assert.ok(told.length >= 1);
	const shape = told.at(-1)?.timeline;
	assert.ok(shape && shape.columns.length > 1 && shape.height > 0);
});

test('works far outside their columns come in within a quarter of a second, and stay there', () => {
	const { loop, updates, rest } = manualLoop();
	loop.handle(start());
	rest();
	const before = updates.length;
	const at = updates[before - 1]?.positions ?? new Float32Array();
	const laid = nodes(40).map((n, i) => ({ ...n, x: (at[i * 2] ?? 0) * 3, y: (at[i * 2 + 1] ?? 0) * 3 + 800 }));
	loop.handle({ type: 'start', graph: 2, nodes: laid, links: chain(40), forces, alpha: 0.5, style: 'chronological' });
	rest();
	const shape = updates.filter((u) => u.timeline).at(-1)?.timeline;
	assert.ok(shape);
	const columnOf = (year: number) => shape.columns.find((c) => c.key === columnKey(year));
	const outside = (u: LayoutUpdate) => laid.filter((n, i) => {
		const c = columnOf(n.year);
		const x = u.positions[i * 2] ?? 0;
		const y = u.positions[i * 2 + 1] ?? 0;
		return !c || x < c.left - 0.5 || x > c.right + 0.5 || Math.abs(y) > shape.height / 2 + 0.5;
	}).length;
	const after = updates.slice(before);
	assert.ok(after.length > ENTER_STEPS);
	for (const [k, u] of after.entries()) if (k >= ENTER_STEPS) assert.equal(outside(u), 0, `step ${k}`);
	// And it comes to rest soon: fewer than 200 steps, about 3 s at the pace of the screen.
	assert.ok(after.length < 200, `${after.length} steps`);
	assert.equal(after.at(-1)?.moving, false);
});