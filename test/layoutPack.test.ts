import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { LayoutMessage } from '../src/workers/layout';
import { packMessage, unpackMessage } from '../src/workers/layoutPack';

test('a start message survives packing, with absent fields left out or null', () => {
	const message: LayoutMessage = {
		type: 'start',
		graph: 3,
		nodes: [
			{ x: 1.5, y: -2, depth: 0, radius: 4, year: 2001, off: false },
			{ depth: 1, radius: 2, year: null, off: true },
		],
		links: [{ source: 0, target: 1, inVault: false }, { source: 1, target: 0, inVault: true }],
		forces: { repel: 1, linkDistance: 2 },
		alpha: 1,
		style: 'chronological',
	};
	const { wire, transfer } = packMessage(message);
	assert.equal(transfer.length, 2);
	const back = unpackMessage(wire);
	assert.equal(back.type, 'start');
	if (back.type !== 'start') return;
	assert.deepEqual(back.nodes[0], { depth: 0, radius: 4, year: 2001, off: false, x: 1.5, y: -2 });
	assert.equal('x' in back.nodes[1]!, false);
	assert.equal(back.nodes[1]!.year, null);
	assert.equal(back.nodes[1]!.off, true);
	assert.deepEqual(back.links, message.links);
	assert.equal(back.graph, 3);
});

test('a patch survives packing; other messages pass through', () => {
	const patch: LayoutMessage = { type: 'patch', add: [{ depth: 0, radius: 1 }], links: [{ source: 0, target: 5, inVault: true }], on: [{ index: 1, x: 2, y: 3 }], off: [2], alpha: 0.5 };
	const back = unpackMessage(packMessage(patch).wire);
	assert.equal(back.type, 'patch');
	if (back.type !== 'patch') return;
	assert.equal(back.add[0]!.radius, 1);
	assert.deepEqual(back.links, patch.links);
	assert.deepEqual(back.on, patch.on);
	const stop: LayoutMessage = { type: 'stop' };
	assert.equal(packMessage(stop).wire, stop);
});
