import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GESTURE, GestureTracker } from '../src/views/graph/gestures';

/** One press: down at `at`, up `ms` later, the pointer moved by `dx`, `dy` in between. */
function press(t: GestureTracker, work: string | null, at: number, ms: number, dx = 0, dy = 0, ctrl = false) {
	t.down({ work, at, x: 100, y: 100, ctrl });
	const moving = t.move(100 + dx, 100 + dy);
	return { gesture: t.up(at + ms), moving };
}

test('a short click on a work selects it', () => {
	assert.deepEqual(press(new GestureTracker(), 'w1', 0, 80).gesture, { kind: 'select', work: 'w1' });
});

test('a second short click on the same work soon after opens it; the first selected it already', () => {
	const t = new GestureTracker();
	assert.equal(press(t, 'w1', 0, 80).gesture.kind, 'select');
	assert.deepEqual(press(t, 'w1', 200, 80).gesture, { kind: 'open', work: 'w1' });
	// A third click starts again: it selects.
	assert.equal(press(t, 'w1', 400, 80).gesture.kind, 'select');
});

test('two clicks too far apart, or on two works, are two selections', () => {
	const t = new GestureTracker();
	press(t, 'w1', 0, 80);
	assert.equal(press(t, 'w1', 80 + GESTURE.doubleMs + 1, 80).gesture.kind, 'select');
	assert.deepEqual(press(t, 'w2', 600, 80).gesture, { kind: 'select', work: 'w2' });
});

test('a drag moves the work, whatever its duration, and changes no selection', () => {
	const short = press(new GestureTracker(), 'w1', 0, 60, 10, 0);
	assert.equal(short.moving, true);
	assert.deepEqual(short.gesture, { kind: 'drop', work: 'w1' });
	assert.deepEqual(press(new GestureTracker(), 'w1', 0, 2000, 0, -30).gesture, { kind: 'drop', work: 'w1' });
});

test('a move within the slop is still a click', () => {
	const r = press(new GestureTracker(), 'w1', 0, 80, GESTURE.slopPx - 1, 0);
	assert.equal(r.moving, false);
	assert.equal(r.gesture.kind, 'select');
});

test('a long press without moving does nothing, on a work or on the background', () => {
	assert.deepEqual(press(new GestureTracker(), 'w1', 0, GESTURE.clickMs).gesture, { kind: 'none' });
	assert.deepEqual(press(new GestureTracker(), null, 0, 900).gesture, { kind: 'none' });
});

test('a long press does not count as the first click of a double click', () => {
	const t = new GestureTracker();
	press(t, 'w1', 0, 600);
	assert.equal(press(t, 'w1', 700, 80).gesture.kind, 'select');
});

test('on the background: a short click clears the selection, a drag pans', () => {
	assert.deepEqual(press(new GestureTracker(), null, 0, 80).gesture, { kind: 'deselect' });
	const pan = press(new GestureTracker(), null, 0, 300, 50, 20);
	assert.equal(pan.moving, true);
	assert.deepEqual(pan.gesture, { kind: 'pan-end' });
});

test('Ctrl + click opens in a new tab', () => {
	assert.deepEqual(press(new GestureTracker(), 'w1', 0, 80, 0, 0, true).gesture, { kind: 'open-tab', work: 'w1' });
});

test('a press the window lost (pointercancel) neither selects nor opens', () => {
	const t = new GestureTracker();
	t.down({ work: 'w1', at: 0, x: 0, y: 0, ctrl: false });
	assert.deepEqual(t.up(50, true), { kind: 'none' });
});

test('a release without a press is nothing', () => {
	assert.deepEqual(new GestureTracker().up(10), { kind: 'none' });
});
