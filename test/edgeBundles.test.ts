import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxOf, BundleField, bundleEdges, decodeBundles, encodeBundles, positionsKey, selectEdges, smoothBundles } from '../src/analysis/edgeBundles';

/** Two columns of works 10 units apart, `n` per column, 0.15 apart vertically; work i on the left cites work n + i. */
function parallel(n: number): { positions: Float32Array; edges: Uint32Array } {
	const positions = new Float32Array(4 * n);
	const edges = new Uint32Array(2 * n);
	for (let i = 0; i < n; i++) {
		positions.set([0, i * 0.15], 2 * i);
		positions.set([10, i * 0.15], 2 * (n + i));
		edges.set([i, n + i], 2 * i);
	}
	return { positions, edges };
}

/** Mean distance between the midpoints of the lines taken in pairs, the middle point of each. */
function midpointSpread(offsets: Uint32Array, points: Float32Array): number {
	const mids: [number, number][] = [];
	for (let k = 0; k + 1 < offsets.length; k++) {
		const mid = Math.floor((offsets[k]! + offsets[k + 1]!) / 2);
		mids.push([points[2 * mid]!, points[2 * mid + 1]!]);
	}
	let sum = 0;
	let count = 0;
	for (let a = 0; a < mids.length; a++) {
		for (let b = a + 1; b < mids.length; b++) {
			sum += Math.hypot(mids[a]![0] - mids[b]![0], mids[a]![1] - mids[b]![1]);
			count++;
		}
	}
	return sum / count;
}

test('parallel edges come closer in the middle while their ends stay fixed', async () => {
	const { positions, edges } = parallel(12);
	const bundles = await bundleEdges(positions, edges);
	assert.equal(bundles.offsets.length, 13);
	const straight = new Uint32Array(13);
	const straightPoints = new Float32Array(24 * 2);
	for (let k = 0; k < 12; k++) {
		straight[k + 1] = 2 * (k + 1);
		straightPoints.set([0, k * 0.15, 10, k * 0.15], 4 * k);
	}
	assert.ok(midpointSpread(bundles.offsets, bundles.points) < 0.6 * midpointSpread(straight, straightPoints));
	for (let k = 0; k < 12; k++) {
		const first = 2 * bundles.offsets[k]!;
		const last = 2 * bundles.offsets[k + 1]! - 2;
		assert.ok(Math.abs(bundles.points[first]!) < 1e-4 && Math.abs(bundles.points[first + 1]! - k * 0.15) < 1e-4);
		assert.ok(Math.abs(bundles.points[last]! - 10) < 1e-4 && Math.abs(bundles.points[last + 1]! - k * 0.15) < 1e-4);
	}
});

test('the result is the same on every run, with or without a pause callback', async () => {
	const { positions, edges } = parallel(8);
	const a = await bundleEdges(positions, edges, { pause: () => Promise.resolve() });
	const b = await bundleEdges(positions, edges);
	assert.deepEqual(a.points, b.points);
	assert.deepEqual(a.offsets, b.offsets);
});

test('edges are deduplicated, and loops, unknown works and zero-length edges are dropped', () => {
	const positions = new Float32Array([0, 0, 1, 1, 1, 1, 5, 5]);
	const box = boxOf(positions);
	const chosen = selectEdges(positions, new Uint32Array([0, 1, 1, 0, 2, 2, 1, 2, 0, 9, 0, 3]), 100, box);
	// (0, 1) once for both directions, (0, 3) kept; (2, 2) loop, (1, 2) same spot, (0, 9) unknown dropped.
	const pairs = [[chosen[0]!, chosen[1]!], [chosen[2]!, chosen[3]!]].sort((p, q) => p[1]! - q[1]!);
	assert.equal(chosen.length, 4);
	assert.deepEqual(pairs, [[0, 1], [0, 3]]);
});

test('beyond the cap the long edges come first, each group in the order given', () => {
	const n = 60;
	const positions = new Float32Array(2 * n);
	for (let i = 0; i < n; i++) positions.set([i < 30 ? i * 0.001 : 10 + i * 0.001, 0], 2 * i);
	const pairs: number[] = [];
	for (let i = 0; i < 30; i++) for (let j = 30; j < 60; j++) pairs.push(i, j);
	for (let i = 0; i < 29; i++) pairs.push(i, i + 1); // short, same place
	const box = boxOf(positions);
	const forward = selectEdges(positions, new Uint32Array(pairs), 500, box);
	assert.equal(forward.length / 2, 500);
	assert.deepEqual(Array.from(forward), pairs.slice(0, 1000));
	// 900 long edges exist, so no short one is kept.
	for (let e = 0; e < forward.length; e += 2) assert.ok(forward[e + 1]! >= 30);
	const all = selectEdges(positions, new Uint32Array(pairs), 5000, box);
	assert.equal(all.length / 2, 900 + 29);
});

test('the file round-trips within the quantization error, and a damaged or foreign file gives null', async () => {
	const { positions, edges } = parallel(6);
	const bundles = await bundleEdges(positions, edges);
	const key = positionsKey(positions);
	assert.match(key, /^[0-9a-f]{16}$/);
	const bytes = encodeBundles(bundles, key);
	const back = decodeBundles(bytes, key);
	assert.ok(back);
	assert.deepEqual(back.offsets, bundles.offsets);
	const tolerance = bundles.box.size / 65535;
	for (let i = 0; i < bundles.points.length; i++) assert.ok(Math.abs(back.points[i]! - bundles.points[i]!) <= tolerance);

	assert.equal(decodeBundles(bytes, positionsKey(new Float32Array([1, 2, 3, 4]))), null);
	assert.equal(decodeBundles(bytes.slice(0, bytes.length - 3), key), null);
	assert.equal(decodeBundles(bytes.slice(0, 10), key), null);
	const wrongMagic = bytes.slice();
	wrongMagic[0] = 0x58;
	assert.equal(decodeBundles(wrongMagic, key), null);
	const wrongCount = bytes.slice();
	wrongCount[32] = wrongCount[32]! + 1;
	assert.equal(decodeBundles(wrongCount, key), null);
});

/** The largest turn between consecutive segments of a polyline, in degrees. */
function largestTurn(points: Float32Array): number {
	let worst = 0;
	for (let i = 2; i + 3 < points.length; i += 2) {
		const a = Math.atan2(points[i + 1]! - points[i - 1]!, points[i]! - points[i - 2]!);
		const b = Math.atan2(points[i + 3]! - points[i + 1]!, points[i + 2]! - points[i]!);
		worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))));
	}
	return (worst * 180) / Math.PI;
}

test('smoothing rounds the corners of every line and keeps its ends', () => {
	// A zig-zag of right angles, then a straight edge of two points.
	const zigzag = new Float32Array(2 * 21);
	for (let i = 0; i <= 20; i++) zigzag.set([i, i % 2], 2 * i);
	const points = new Float32Array([...zigzag, 0, 5, 20, 5]);
	assert.ok(largestTurn(zigzag) > 89);
	const smooth = smoothBundles({ box: { x: 0, y: 0, size: 21 }, offsets: new Uint32Array([0, 21, 23]), points });
	const first = smooth.points.subarray(0, 2 * smooth.offsets[1]!);
	assert.ok(largestTurn(first) < 20, `largest turn ${largestTurn(first)}`);
	assert.deepEqual(Array.from(first.subarray(0, 2)), [0, 0]);
	assert.deepEqual(Array.from(first.subarray(first.length - 2)), [20, 0]);
	assert.deepEqual(Array.from(smooth.points.subarray(first.length)), [0, 5, 20, 5]);
});

const lengthOf = (points: Float32Array): number => {
	let total = 0;
	for (let i = 2; i < points.length; i += 2) total += Math.hypot(points[i]! - points[i - 2]!, points[i + 1]! - points[i - 1]!);
	return total;
};

test('an acute turn is rounded into an arc that stays on its path', () => {
	// Twenty steps along x, then twenty turned by 150 degrees.
	const hairpin = new Float32Array(2 * 41);
	for (let i = 0; i <= 40; i++) {
		const back = Math.max(0, i - 20);
		hairpin.set([Math.min(i, 20) - back * Math.cos(Math.PI / 6), back * Math.sin(Math.PI / 6)], 2 * i);
	}
	assert.ok(largestTurn(hairpin) > 149);
	const smooth = smoothBundles({ box: { x: 0, y: 0, size: 41 }, offsets: new Uint32Array([0, 41]), points: hairpin }).points;
	assert.ok(largestTurn(smooth) <= 25, `largest turn ${largestTurn(smooth)}`);
	assert.deepEqual(Array.from(smooth.subarray(0, 2)), [0, 0]);
	assert.deepEqual(Array.from(smooth.subarray(smooth.length - 2)), Array.from(hairpin.subarray(80)));
	assert.ok(Math.abs(lengthOf(smooth) / lengthOf(hairpin) - 1) < 0.05, `length ${lengthOf(smooth)} of ${lengthOf(hairpin)}`);
});

test('an edge routed on the field of the bundles keeps its ends and is drawn toward them', async () => {
	const { positions, edges } = parallel(12);
	const bundles = await bundleEdges(positions, edges);
	const field = new BundleField(bundles);
	// A new edge between two further works at the same heights as the bundle's ends, off its middle.
	const routed = field.route(new Float32Array([0, 0.4, 10, 1.4]));
	assert.equal(routed.offsets.length, 2);
	const n = routed.offsets[1]!;
	assert.ok(n > 2);
	assert.ok(Math.abs(routed.points[0]!) < 1e-4 && Math.abs(routed.points[1]! - 0.4) < 1e-4);
	assert.ok(Math.abs(routed.points[2 * n - 2]! - 10) < 1e-4 && Math.abs(routed.points[2 * n - 1]! - 1.4) < 1e-4);
	// Straight, the middle would be at height 0.9, between the bundle's two trunks (about 0.54 and 1.11): it joins the nearer one.
	const middle = routed.points[2 * Math.floor(n / 2) + 1]!;
	assert.ok(Math.min(Math.abs(middle - 0.544), Math.abs(middle - 1.106)) < 0.05);
	assert.equal(field.route(new Float32Array(0)).offsets.length, 1);
});