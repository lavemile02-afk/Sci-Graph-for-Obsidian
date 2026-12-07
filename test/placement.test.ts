import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LayoutLink, LayoutNode } from '../src/workers/layout';
import { createChronologicalSimulation } from '../src/workers/shapes';
import { placeForStyle, RETURN_ALPHA, type Placeable } from '../src/views/graph/placement';

const forces = { repel: 90, linkDistance: 60 };

/** 60 works in 3 chains, years from 1990 to 2019: what the view holds (a scene node and its layout node share x and y). */
function graph(): { works: (Placeable & LayoutNode)[]; links: LayoutLink[] } {
	const works = Array.from({ length: 60 }, (_, i) => ({ data: { id: `w${i}` }, wanted: true, neighbors: new Set<Placeable>(), radius: 3 + (i % 4), depth: i % 6 ? 1 : 0, year: 1990 + (i % 30) }));
	const links: LayoutLink[] = works.slice(1).map((_, i) => ({ source: i + 1, target: i % 20 === 0 ? 0 : i, inVault: false }));
	return { works, links };
}

const placesOf = (works: (Placeable & LayoutNode)[]): Record<string, [number, number]> => Object.fromEntries(works.map((w) => [w.data.id, [w.x ?? NaN, w.y ?? NaN]]));
/** A fresh copy for each simulation: d3 replaces a link's ends by its nodes. */
const links = (base: LayoutLink[]): LayoutLink[] => base.map((l) => ({ ...l }));

test('Chronological, then the Map, then Chronological: the works are back where the columns had them', () => {
	const { works, links: base } = graph();
	createChronologicalSimulation(works, links(base), forces).tick(300);
	// The view keeps the places of a style at rest, rounded to a tenth.
	const kept = Object.fromEntries(Object.entries(placesOf(works)).map(([id, [x, y]]) => [id, [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as [number, number]]));
	// The Map puts every work somewhere else.
	works.forEach((w, i) => Object.assign(w, { x: i * 40, y: -i * 40, vx: 0, vy: 0 }));
	// Back to Chronological: the places of the Map are dropped, the columns' taken, and the layout not started again.
	assert.equal(placeForStyle(works, kept), works.length);
	for (const w of works) Object.assign(w, { vx: 0, vy: 0 });
	const sim = createChronologicalSimulation(works, links(base), forces).alpha(RETURN_ALPHA);
	while (sim.alpha() >= sim.alphaMin()) sim.tick();
	// Exactly where they were kept: a layout at rest is not at a balance of its forces, and a nudge set its loose works drifting.
	for (const w of works) {
		const [x, y] = kept[w.data.id] ?? [0, 0];
		assert.ok(Math.hypot((w.x ?? 0) - x, (w.y ?? 0) - y) < 1e-9, `${w.data.id} back at its place`);
	}
});

test('a style never kept at rest starts afresh, as at a first opening: no work keeps the former style\'s place', () => {
	const { works } = graph();
	works.forEach((w, i) => Object.assign(w, { x: i, y: -i }));
	assert.equal(placeForStyle(works, {}), 0);
	assert.ok(works.every((w) => w.x === undefined && w.y === undefined));
});
