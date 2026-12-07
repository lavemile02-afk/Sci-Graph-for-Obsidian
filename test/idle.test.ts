import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSettings, settingsFrom } from '../src/ui/settingsRegistry';
import { IdleClock, IdleSettings } from '../src/views/graph/idle';
import { linkAt, pickString } from '../src/views/graph/idleStrings';
import { lineLength, nextWait, pulseAlong, reach, slice, visibleRun, volley } from '../src/views/graph/pulses';
import type { SceneLink } from '../src/views/graph/sceneNode';

const settings = (over: Partial<IdleSettings> = {}): IdleSettings => ({ enabled: true, delay: 10, ...over });
const view = { left: 0, top: 0, right: 100, bottom: 100 };

test('only a click counts as activity: the animation is due after the delay without a click, never when off', () => {
	const clock = new IdleClock(0);
	assert.equal(clock.due(9_000, settings(), false), false);
	assert.equal(clock.due(10_000, settings(), false), true);
	clock.click(10_000);
	assert.equal(clock.due(15_000, settings(), false), false);
	assert.equal(clock.due(20_000, settings(), true), false, 'not while it plays');
	assert.equal(clock.due(60_000, settings({ enabled: false }), false), false);
	// Three seconds at least, whatever the setting says.
	const quick = new IdleClock(0);
	assert.equal(quick.due(2_000, settings({ delay: 1 }), false), false);
	assert.equal(quick.due(3_000, settings({ delay: 1 }), false), true);
});

test('five minutes by default; a former save of 120 s becomes five minutes, once', () => {
	assert.equal(defaultSettings().idleDelay, 300);
	assert.equal(settingsFrom({ idleDelay: 120, idleSpeed: 5 }).idleDelay, 300);
	assert.equal(settingsFrom({ idleDelay: 45, idleSpeed: 5 }).idleDelay, 45, 'a delay chosen stays');
	assert.equal(settingsFrom({ idleDelay: 120 }).idleDelay, 120, 'chosen after the change');
});

test('the visible stretch of a line: cut to the view, even a straight link with both ends outside', () => {
	const run = visibleRun([-100, 50, 200, 50], view, 10);
	assert.ok(run.length >= 4);
	assert.ok(run.every((v, i) => (i % 2 ? v === 50 : v >= 0 && v <= 100)));
	assert.ok(lineLength(run) >= 80);
	assert.deepEqual(visibleRun([-100, -50, 200, -50], view, 10), []);
});

test('a slice of a line follows its turns', () => {
	const line = [0, 0, 10, 0, 10, 10];
	assert.equal(lineLength(line), 20);
	assert.deepEqual(slice(line, 5, 15), [5, 0, 10, 0, 10, 5]);
	assert.deepEqual(slice(line, 0, 20), line);
	assert.deepEqual(slice(line, 20, 30), []);
});

test('a pulse is short, runs from one end to the other, and is gone', () => {
	const pulse = pulseAlong([0, 0, 300, 0], 1, 0xff0000, 1000);
	assert.ok(pulse.duration >= 350 && pulse.duration <= 1100);
	assert.equal(pulseAlong([0, 0, 1e6, 0], 1, 0, 0).duration, 1100);
	assert.equal(reach(pulse, 999), null);
	let last = -1;
	for (let t = 1000; t < 1000 + pulse.duration; t += 16) {
		const at = reach(pulse, t);
		assert.ok(at && at.from >= 0 && at.to <= 300 && at.to - at.from <= pulse.tail + 1e-9 && at.to >= last);
		last = at.to;
	}
	assert.equal(reach(pulse, 1000 + pulse.duration), null);
});

test('volleys of one to three pulses, every one to four seconds', () => {
	assert.deepEqual([nextWait(0), nextWait(1)], [1000, 4000]);
	assert.deepEqual([volley(0), volley(0.999)], [1, 3]);
});

test('a string is picked among those on screen, long enough to be seen', () => {
	const lines = [[500, 500, 600, 600], [10, 10, 12, 10], [10, 20, 90, 20]];
	let i = 0;
	const found = pickString(() => lines[i++ % lines.length] ?? null, view, 1);
	assert.ok(found && found[1] === 20);
	assert.equal(pickString(() => lines[0] ?? null, view, 1), null);
});

test('a link with a work not shown gives no string', () => {
	const link = { source: { x: 1, y: 2 }, target: { x: 3, y: 4 } } as unknown as SceneLink;
	assert.deepEqual(linkAt([link], 0, () => false), [1, 2, 3, 4]);
	assert.equal(linkAt([link], 0, () => true), null);
	assert.equal(linkAt([], 0, () => false), null);
});
