import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oklch, regionColors, toOklch, yearColor } from '../src/views/graph/mapColors';
import { coloursOf, defaultPalette, paletteFrom, PALETTES, REGION_SLOTS, SLOTS } from '../src/views/graph/palette';
import { applyPalette, slotColour } from '../src/views/graph/paletteTheme';
import type { Theme } from '../src/views/graph/theme';

const c = (color: number) => ({ color, alpha: 1 });
const THEME: Theme = { node: c(0x999999), outside: c(0x5c5c5c), focused: c(0x7f6df2), incoming: c(0xe0913a), line: { color: 0x555555, alpha: 0.5 }, text: c(0xdddddd), background: c(0x1e1e1e), fontFamily: 'sans-serif' };

test('the automatic palette leaves the theme as it is', () => {
	const themed = applyPalette(THEME, coloursOf(defaultPalette()));
	assert.deepEqual(themed, { ...THEME, strings: undefined, regions: undefined, years: undefined });
});

test('a colour changed by hand is over its palette only, and the rest of its group stays', () => {
	const state = defaultPalette();
	state.edits.automatic = { region3: '#ff0000', links: '#00ff00' };
	const themed = applyPalette(THEME, coloursOf(state));
	assert.equal(themed.regions?.[2], 0xff0000);
	assert.equal(themed.regions?.length, REGION_SLOTS.length);
	assert.equal(themed.regions?.[0], Number.parseInt(slotColour(THEME, {}, 'region1').slice(1), 16));
	assert.equal(themed.strings, 0x00ff00);
	assert.deepEqual(themed.line, { color: 0x00ff00, alpha: 0.5 });
	assert.equal(themed.years, undefined);
	state.name = 'okabe';
	assert.equal(coloursOf(state).region3, PALETTES.okabe.colours.region3);
});

test('every ready-made palette sets every slot but those left automatic, as colours', () => {
	for (const [name, { colours }] of Object.entries(PALETTES)) {
		for (const [slot, value] of Object.entries(colours)) assert.match(value, /^#[0-9a-f]{6}$/, `${name} ${slot}`);
		if (name !== 'automatic') for (const slot of Object.keys(SLOTS)) if (slot !== 'others' && slot !== 'links') assert.ok(slot in colours, `${name} ${slot}`);
	}
});

test('no ready-made palette colours the links and strings', () => {
	for (const [name, { colours }] of Object.entries(PALETTES)) assert.ok(!('links' in colours), name);
});

test('what was saved is read back without what is no palette, slot or colour', () => {
	const read = paletteFrom({ name: 'gone', edits: { ember: { notes: '#abcdef', wrong: '#000000', citing: 'red' }, gone: { notes: '#000000' } } });
	assert.deepEqual(read, { name: 'automatic', edits: { ember: { notes: '#abcdef' } } });
	assert.deepEqual(paletteFrom(undefined), defaultPalette());
});

test('chosen region colours are taken in turn, the last never that of the first', () => {
	const regions = Array.from({ length: 5 }, (_, n) => ({ n, x: Math.cos(n), y: Math.sin(n), works: 1, parent: -1 }));
	const chosen = [0x111111, 0x222222, 0x333333, 0x444444];
	const { coarse } = regionColors(regions, [], true, chosen);
	const around = [...regions].sort((a, b) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x)).map((r) => coarse.get(r.n));
	assert.equal(new Set(around).size, 4);
	assert.ok(around.every((color, i) => color !== around[(i + 1) % around.length]));
});

test('a colour survives the way to OKLCH and back, and years go through the chosen stops', () => {
	for (const color of [0xe69f00, 0x0072b2, 0x999999]) assert.equal(oklch(...toOklch(color)), color);
	assert.equal(yearColor(0, true, [0x000000, 0x808080, 0xffffff]), 0x000000);
	assert.equal(yearColor(0.5, true, [0x000000, 0x808080, 0xffffff]), 0x808080);
	assert.equal(yearColor(1, true, [0x000000, 0x808080, 0xffffff]), 0xffffff);
});
