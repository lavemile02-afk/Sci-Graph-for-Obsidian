import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeMap, exactNeighbours, nearestNeighbours, placeNew, unitVectors } from '../src/analysis/mapLayout';
import { mapNeighbours } from './mapMetrics';
import { clusters } from './mapClusters';


test('nearest neighbours: sorted, without self, and close to the exact ones', () => {
	const { vectors } = clusters(3, 40);
	const unit = unitVectors(vectors);
	const knn = nearestNeighbours(unit, 10);
	assert.equal(knn.k, 10);
	const rows = [0, 17, 90, 200];
	const exact = exactNeighbours(unit, 10, rows);
	let found = 0;
	rows.forEach((row, q) => {
		const truth = new Set(exact[q]);
		for (let r = 0; r < 10; r++) {
			const j = knn.indices[row * 10 + r] as number;
			assert.notEqual(j, row);
			if (truth.has(j)) found++;
			if (r > 0) assert.ok((knn.similarities[row * 10 + r] as number) <= (knn.similarities[row * 10 + r - 1] as number));
		}
	});
	assert.ok(found / 40 >= 0.9, `recall ${found / 40}`);
});

test('the map keeps clusters apart and gives the same places for the same seed', async () => {
	const { vectors, coarse } = clusters(3, 40);
	const steps: number[] = [];
	const a = await computeMap(vectors, { epochs: 150, seed: 7, pause: async (epoch) => void steps.push(epoch) });
	const b = await computeMap(vectors, { epochs: 150, seed: 7 });
	const other = await computeMap(vectors, { epochs: 150, seed: 8 });
	assert.equal(steps.length, 150);
	assert.deepEqual([...a.positions], [...b.positions]);
	assert.notDeepEqual([...a.positions], [...other.positions]);
	assert.equal(a.positions.length, 2 * vectors.length);
	// On the map, the ten nearest works of a work are nearly all of its own cluster.
	const near = mapNeighbours(a.positions, 10, Array.from({ length: vectors.length }, (_, i) => i));
	let same = 0;
	near.forEach((row, i) => row.forEach((j) => coarse[i] === coarse[j] && same++));
	assert.ok(same / (10 * vectors.length) >= 0.9, `share ${same / (10 * vectors.length)}`);
});
test('a work arriving later is placed among its nearest works', async () => {
	const { vectors, coarse } = clusters(3, 40);
	const { positions } = await computeMap(vectors, { epochs: 150 });
	const unit = unitVectors(vectors);
	// A new work made of the first work and a little noise: next to the first work, in its cluster.
	const near = Float32Array.from(unit[0] as Float32Array, (x, d) => x + (d % 2 ? 0.02 : -0.02));
	const place = placeNew(unitVectors([near])[0] as Float32Array, unit, positions);
	assert.ok(place);
	const [x, y] = place;
	const toFirst = Math.hypot(x - (positions[0] as number), y - (positions[1] as number));
	let nearestOther = Infinity;
	for (let j = 0; j < vectors.length; j++) if (coarse[j] !== 0) nearestOther = Math.min(nearestOther, Math.hypot(x - (positions[2 * j] as number), y - (positions[2 * j + 1] as number)));
	assert.ok(toFirst < nearestOther, 'nearer its own cluster than any work of another');
	// The mean of two works, with only those two to choose from, lands on the segment between them.
	const mid = Float32Array.from(unit[0] as Float32Array, (x0, d) => x0 + (unit[1] as Float32Array)[d]!);
	const between = placeNew(unitVectors([mid])[0] as Float32Array, unit, positions, 2) as [number, number];
	const [x0, y0, x1, y1] = [positions[0], positions[1], positions[2], positions[3]] as number[];
	assert.ok(between[0] >= Math.min(x0!, x1!) - 1e-4 && between[0] <= Math.max(x0!, x1!) + 1e-4);
	assert.ok(between[1] >= Math.min(y0!, y1!) - 1e-4 && between[1] <= Math.max(y0!, y1!) + 1e-4);
	assert.equal(placeNew(unit[0] as Float32Array, [], positions), null);
});
