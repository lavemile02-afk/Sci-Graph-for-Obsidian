import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appearZoom, fineFade, fitScaleOf, mapFrameOf, medianNearest, nameAlpha, pointPixels, worldX, worldY } from '../src/views/graph/mapPlace';
import { isDark, oklch, regionColors, yearColor, yearSpan } from '../src/views/graph/mapColors';
import { defaultColorBy, graphStateFrom } from '../src/views/graph/graphHost';
import { LAYOUT_STYLES } from '../src/workers/layout';

/** A square grid of `side` × `side` works, `gap` apart. */
function grid(side: number, gap: number): Float32Array {
	const xy = new Float32Array(side * side * 2);
	for (let i = 0; i < side * side; i++) xy.set([(i % side) * gap, Math.floor(i / side) * gap], 2 * i);
	return xy;
}

test('the median nearest neighbour is found, on a grid and on random points', () => {
	assert.ok(Math.abs(medianNearest(grid(40, 0.1)) - 0.1) < 1e-6);
	// Random points: compared with the brute force on a sample.
	let seed = 7;
	const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	const xy = Float32Array.from({ length: 3000 }, () => random() * 10);
	const n = xy.length / 2;
	const exact: number[] = [];
	for (let i = 0; i < n; i++) {
		let best = Infinity;
		for (let j = 0; j < n; j++) if (j !== i) best = Math.min(best, Math.hypot((xy[2 * i] ?? 0) - (xy[2 * j] ?? 0), (xy[2 * i + 1] ?? 0) - (xy[2 * j + 1] ?? 0)));
		exact.push(best);
	}
	exact.sort((a, b) => a - b);
	assert.ok(Math.abs(medianNearest(xy, n) - (exact[Math.floor(n / 2)] ?? 0)) < 1e-6);
	assert.equal(medianNearest(new Float32Array([1, 1])), 0);
});

test('the map frame centres the map, puts y up, and sets the neighbours ten units apart', () => {
	const xy = grid(120, 0.02);
	const f = mapFrameOf(xy);
	assert.ok(Math.abs(f.nearest - 10) < 1e-3);
	assert.ok(Math.abs(worldX(f, 1.19)) < 1e-3);
	assert.ok(worldY(f, 2.38) < worldY(f, 0));
	// A small map is not made smaller than a thousand units across.
	assert.ok(mapFrameOf(grid(10, 0.02)).nearest > 10);
	assert.ok(f.box.x0 < 0 && f.box.x1 > 0 && f.box.y0 < 0 && f.box.y1 > 0);
	// A view of 1000 × 800 fits the box's longer side in 92 % of the shorter screen side.
	const fit = fitScaleOf(f, 1000, 800);
	assert.ok(Math.abs(fit * (f.box.y1 - f.box.y0) - 736) < 1);
	// A map of a single place still has a frame.
	assert.ok(Number.isFinite(mapFrameOf(new Float32Array([2, 2, 2, 2])).unit));
});

test('names appear by level as the view zooms in, and the finest fade out when points come apart', () => {
	assert.deepEqual([0, 1, 2].map((l) => appearZoom(l, 3)), [1, 1.5, 3]);
	const f = mapFrameOf(grid(100, 0.01));
	const fit = fitScaleOf(f, 1000, 800);
	const fade = fineFade(f, fit, 3);
	assert.ok(fade.from < fade.to);
	// At the fitted view: only the coarse names.
	assert.equal(nameAlpha(0, 3, fit, fit, fade), 1);
	assert.equal(nameAlpha(1, 3, fit, fit, fade), 0);
	assert.equal(nameAlpha(2, 3, fit * 2, fit, fade), 0);
	assert.equal(nameAlpha(1, 3, fit * 2, fit, fade), 1);
	assert.equal(nameAlpha(2, 3, fit * 4, fit, fade), 1);
	// Once neighbours are 30 pixels apart on screen the fine names are gone, the others stay.
	const close = Math.max(30 / f.nearest, fade.to);
	assert.equal(nameAlpha(2, 3, close, fit, fade), 0);
	assert.equal(nameAlpha(1, 3, close, fit, fade), 1);
	assert.ok(fade.to * f.nearest >= 30 - 1e-9);
	// A note is bigger than a ghost; points grow, but slower than the zoom.
	assert.ok(pointPixels(true, 1) > pointPixels(false, 1));
	assert.ok(pointPixels(false, 10) > pointPixels(false, 1) && pointPixels(false, 10) < 10 * pointPixels(false, 1));
});

test('colours: one hue per coarse region, shades for the middle level, a scale for the years', () => {
	assert.equal(oklch(1, 0, 0), 0xffffff);
	assert.equal(oklch(0, 0, 0), 0x000000);
	assert.ok(isDark(0x1e1e1e));
	assert.ok(!isDark(0xffffff));
	const coarse = [
		{ n: 0, x: 1, y: 0, works: 10, parent: -1 },
		{ n: 1, x: -1, y: 0, works: 10, parent: -1 },
		{ n: 2, x: 0, y: 1, works: 10, parent: -1 },
	];
	const middle = [
		{ n: 0, x: 1, y: 0.2, works: 5, parent: 0 },
		{ n: 1, x: 1, y: -0.2, works: 5, parent: 0 },
		{ n: 2, x: -1, y: 0, works: 10, parent: 1 },
	];
	const dark = regionColors(coarse, middle, true);
	assert.equal(new Set(dark.coarse.values()).size, 3);
	assert.notEqual(dark.middle.get(0), dark.middle.get(1));
	// A single middle region of a coarse one has its colour.
	assert.equal(dark.middle.get(2), dark.coarse.get(1));
	// Lighter on a dark theme than on a light one.
	const light = regionColors(coarse, middle, false);
	const lum = (c: number) => ((c >> 16) & 0xff) + ((c >> 8) & 0xff) + (c & 0xff);
	assert.ok(lum(dark.coarse.get(0) ?? 0) > lum(light.coarse.get(0) ?? 0));
	assert.notEqual(yearColor(0, true), yearColor(1, true));
	assert.ok(lum(yearColor(1, true)) > lum(yearColor(0, true)));
	assert.deepEqual(yearSpan([1850, ...Array.from({ length: 98 }, (_, i) => 1990 + (i % 30)), 2025]), [1990, 2019]);
	assert.equal(yearSpan([]), null);
});

test('the Map is a style of the menu, first; Color by is kept per style and an old value falls back to the default', () => {
	assert.equal(Object.keys(LAYOUT_STYLES)[0], 'map');
	assert.equal(graphStateFrom({ style: 'map' }).style, 'map');
	const state = graphStateFrom({ colorBy: { map: 'year', default: 'meaning', gone: 'region' } as never });
	assert.deepEqual(state.colorBy, { map: 'year' });
	assert.equal(defaultColorBy('map'), 'region');
	assert.equal(defaultColorBy('chronological'), 'groups');
	assert.deepEqual(graphStateFrom({ colorBy: 'meaning' as never }).colorBy, {});
});
