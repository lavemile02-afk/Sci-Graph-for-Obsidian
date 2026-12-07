import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapFrameOf, worldX, worldY } from '../src/views/graph/mapPlace';
import { MapTween, MOVE_MS, placesOf, reframe } from '../src/views/graph/mapTween';
import type { SceneNode } from '../src/views/graph/sceneNode';

const node = (id: string, x?: number, y?: number): SceneNode => ({ data: { id }, x, y, level: 1 }) as unknown as SceneNode;
const before = mapFrameOf(Float32Array.from([0, 0, 10, 10, 0, 10, 10, 0]));
const after = mapFrameOf(Float32Array.from([0, 0, 20, 20, 0, 20, 20, 0]));
const put = (n: SceneNode, x: number, y: number): void => void ([n.x, n.y] = [worldX(after, x), worldY(after, y)]);

test('works glide from their old places, a new one fades in at its place, a gone one keeps its place to the end', () => {
	const moved = node('a', worldX(before, 1), worldY(before, 2));
	const gone = node('b', worldX(before, 3), worldY(before, 4));
	const fresh = node('c');
	const was = placesOf(before, [moved, gone, fresh]);
	put(moved, 5, 6);
	gone.x = gone.y = undefined;
	put(fresh, 7, 8);
	const tween = new MapTween();
	assert.equal(tween.begin(was, after, [moved, gone, fresh]), true);
	assert.ok(Math.abs((moved.x as number) - worldX(after, 1)) < 1e-6, 'back where it was, in the new frame');
	assert.equal(fresh.level, 0);
	assert.equal(fresh.x, worldX(after, 7));
	assert.equal(tween.step(1000), 0);
	assert.equal(tween.step(1000 + MOVE_MS / 2), 0);
	assert.ok(Math.abs((moved.x as number) - worldX(after, 3)) < 1e-6, 'halfway');
	assert.ok(gone.x !== undefined);
	const settling = tween.step(1000 + MOVE_MS + 100);
	assert.ok(settling > 0 && settling < 1);
	assert.equal(moved.x, worldX(after, 5));
	assert.equal(tween.step(1000 + MOVE_MS + 1000), 1);
	assert.equal(gone.x, undefined);
	assert.equal(tween.running, false);
});

test('the same places in another frame are no move, and a view keeps showing the same part of the map', () => {
	const still = node('a', worldX(before, 1), worldY(before, 2));
	const was = placesOf(before, [still]);
	put(still, 1, 2);
	assert.equal(new MapTween().begin(was, after, [still]), false);
	assert.equal(still.x, worldX(after, 1));
	const camera = reframe({ x: worldX(before, 3), y: worldY(before, 4), scale: 2 }, before, after);
	assert.ok(Math.abs(camera.x - worldX(after, 3)) < 1e-6 && Math.abs(camera.y - worldY(after, 4)) < 1e-6);
	assert.ok(Math.abs(camera.scale * after.unit - 2 * before.unit) < 1e-9);
});
