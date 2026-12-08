import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleEdges, decodeBundles, encodeBundles, smoothBundles } from '../src/analysis/edgeBundles';
import { lineEnds, linesShown } from '../src/analysis/mapStrings';

test('a bundled line shows only when the works at both its ends do, after the file and the smoothing', async () => {
	const xy = Float32Array.from({ length: 400 }, (_, i) => ((i * 7919) % 997) / 13 - 30);
	const edges = Uint32Array.from({ length: 600 }, (_, i) => (i * 37) % 200);
	const bundles = smoothBundles(decodeBundles(encodeBundles(await bundleEdges(xy, edges), 'k'), 'k')!);
	const ends = lineEnds(bundles, xy);
	assert.ok(!ends.ends.includes(-1), 'every end is found');
	const lines = bundles.offsets.length - 1;
	assert.equal(linesShown(ends, () => true).length, lines);
	assert.equal(linesShown(ends, () => false).length, 0);
	const some = linesShown(ends, (row) => row < 100);
	assert.ok(some.length > 0 && some.length < lines);
	for (const line of some) {
		for (const point of [bundles.offsets[line]!, bundles.offsets[line + 1]! - 1]) {
			const near = (row: number) => Math.hypot(xy[2 * row]! - bundles.points[2 * point]!, xy[2 * row + 1]! - bundles.points[2 * point + 1]!) < 0.01;
			assert.ok(Array.from({ length: 100 }, (_, row) => row).some(near), `line ${line} ends on a work shown`);
		}
	}
});
