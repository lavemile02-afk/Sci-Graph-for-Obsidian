import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearestNeighbours, unitVectors } from '../src/analysis/mapLayout';
import { computeRegions, isNested } from '../src/analysis/mapRegions';
import type { RegionLevel } from '../src/analysis/mapRegions';
import { clusters } from './mapClusters';

/** Share of the works of each region that belong to its commonest cluster, the worst region first. */
function purity(level: RegionLevel, truth: number[]): number {
	const worst: number[] = [];
	for (const region of level.regions) {
		const counts = new Map<number, number>();
		level.labels.forEach((l, i) => l === region.n && counts.set(truth[i] as number, (counts.get(truth[i] as number) ?? 0) + 1));
		worst.push(Math.max(...counts.values()) / region.works);
	}
	return Math.min(...worst);
}

function setup(per = 40) {
	const { vectors, coarse, fine } = clusters(3, per);
	const knn = nearestNeighbours(unitVectors(vectors), 10);
	// Places from the first two axes: the regions only read them for their centres.
	const positions = new Float32Array(2 * vectors.length);
	vectors.forEach((v, i) => {
		positions[2 * i] = v[0] ?? 0;
		positions[2 * i + 1] = v[1] ?? 0;
	});
	return { knn, positions, coarse, fine, n: vectors.length };
}

test('regions follow the clusters, level by level, and are nested', () => {
	const { knn, positions, coarse, fine, n } = setup();
	const levels = computeRegions(knn, positions, { targets: [[3, 3], [6, 6]] });
	assert.equal(levels.length, 2);
	assert.equal(levels[0]?.regions.length, 3);
	assert.equal(levels[1]?.regions.length, 6);
	assert.ok(purity(levels[0], coarse) >= 0.95);
	assert.ok(purity(levels[1], fine) >= 0.9);
	assert.ok(isNested(levels));
	for (const level of levels) {
		assert.equal(level.labels.length, n);
		assert.equal(level.regions.reduce((s, r) => s + r.works, 0), level.labels.filter((l) => l >= 0).length);
		// Numbered from the biggest.
		level.regions.forEach((r, k) => assert.equal(r.n, k));
		for (let k = 1; k < level.regions.length; k++) assert.ok((level.regions[k - 1]?.works ?? 0) >= (level.regions[k]?.works ?? 0));
	}
	// The parent of a fine region is the coarse region its works have.
	for (const region of levels[1]?.regions ?? []) {
		const member: number = Array.from(levels[1]?.labels ?? []).findIndex((l) => l === region.n);
		assert.equal(region.parent, levels[0]?.labels[member]);
	}
	assert.equal(levels[0]?.regions[0]?.parent, -1);
});

test('the centre of a region is the mean place of its works', () => {
	const { knn, positions } = setup();
	const [level] = computeRegions(knn, positions, { targets: [[3, 3]] });
	const region = level?.regions[0];
	let x = 0;
	let count = 0;
	level?.labels.forEach((l, i) => {
		if (l === 0) {
			x += positions[2 * i] ?? 0;
			count++;
		}
	});
	assert.equal(region?.works, count);
	assert.ok(Math.abs((region?.x ?? 0) - x / count) < 1e-4);
});

test('a community under the minimum is unassigned, and the levels stay nested', () => {
	const { vectors } = clusters(3, 40);
	// Four works of their own subject, far from every cluster: too few to be a region.
	for (let i = 0; i < 4; i++) vectors.push(Float32Array.from({ length: 24 }, (_, d) => (d === 10 ? 1 : 0.02 * ((i + d) % 3))));
	const knn = nearestNeighbours(unitVectors(vectors), 10);
	const levels = computeRegions(knn, new Float32Array(2 * vectors.length), { targets: [[3, 3], [6, 6]] });
	assert.equal(levels[1]?.regions.length, 6);
	assert.deepEqual([...(levels[1]?.labels.slice(-4) ?? [])], [-1, -1, -1, -1]);
	assert.ok(isNested(levels));
});
test('the same graph and seed give the same regions', () => {
	const { knn, positions } = setup();
	const a = computeRegions(knn, positions, { targets: [[3, 3], [6, 6]], seed: 3 });
	const b = computeRegions(knn, positions, { targets: [[3, 3], [6, 6]], seed: 3 });
	assert.deepEqual(a.map((l) => [...l.labels]), b.map((l) => [...l.labels]));
});
