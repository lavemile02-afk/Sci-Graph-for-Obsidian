import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LayoutLink, LayoutNode } from '../src/workers/layout';
import { createChronologicalSimulation } from '../src/workers/shapes';
import { columnKey, timelineShape, TimelineMotion, timelineSize, UNKNOWN_COLUMN } from '../src/workers/timeline';

const forces = { repel: 90, linkDistance: 60 };

/** Two dense groups of works joined by a single citation. */
function twoGroups(): { nodes: LayoutNode[]; links: LayoutLink[] } {
	const nodes: LayoutNode[] = Array.from({ length: 20 }, (_, i) => ({ depth: i % 10 === 0 ? 0 : 1, radius: 3, year: 1990 + i, x: (i * 37) % 50, y: (i * 53) % 50 }));
	const links: LayoutLink[] = [];
	for (const base of [0, 10]) for (let a = base; a < base + 10; a++) for (let b = a + 1; b < base + 10; b++) links.push({ source: a, target: b, inVault: false });
	links.push({ source: 3, target: 13, inVault: false });
	return { nodes, links };
}

const run = (sim: { tick: (n?: number) => unknown }) => sim.tick(400);

test('lays the works out by year in the chronological layout', () => {
	const { nodes, links } = twoGroups();
	run(createChronologicalSimulation(nodes, links, forces));
	const early = nodes.slice(0, 5).reduce((s, n) => s + (n.x ?? 0), 0) / 5;
	const late = nodes.slice(15).reduce((s, n) => s + (n.x ?? 0), 0) / 5;
	assert.ok(early < late - 300, `${early} < ${late}`);
});

const YEARS = [1685, 1693, 1697, 1832, 1901, 1949, 1950, 1955, 1963, 1989, 1990, 1991, 2003, 2009, 2010, 2011, 2024, 2025, null];

test('the column of a year: 10 years before 1950, 5 until 1990, 2 until 2010, then each year', () => {
	assert.equal(columnKey(1685), 1680);
	assert.equal(columnKey(1949), 1940);
	assert.equal(columnKey(1950), 1950);
	assert.equal(columnKey(1954), 1950);
	assert.equal(columnKey(1955), 1955);
	assert.equal(columnKey(1989), 1985);
	assert.equal(columnKey(1990), 1990);
	assert.equal(columnKey(1991), 1990);
	assert.equal(columnKey(2009), 2008);
	assert.equal(columnKey(2010), 2010);
	assert.equal(columnKey(2025), 2025);
	assert.equal(columnKey(null), UNKNOWN_COLUMN);
});

test('the timeline is about 2.5 times wider than high, and its area grows with the works', () => {
	const small = timelineSize(3000);
	const large = timelineSize(30000);
	assert.ok(Math.abs(small.width / small.height - 2.5) < 1e-9);
	assert.ok(Math.abs(small.width - 9859) < 1, String(small.width));
	assert.ok(Math.abs((large.width * large.height) / (small.width * small.height) - 10) < 1e-6);
	assert.equal(timelineSize(1).width, 1000);
});

test('the columns fill the width in order, each as wide as its works ask, the "?" last', () => {
	const years = [...Array.from({ length: 900 }, () => 2024), ...YEARS];
	const { width, columns } = timelineShape(years);
	assert.equal(columns[columns.length - 1]?.key, UNKNOWN_COLUMN);
	for (let i = 1; i < columns.length; i++) assert.ok((columns[i]?.left ?? 0) >= (columns[i - 1]?.right ?? 0) - 1e-6);
	assert.ok(Math.abs((columns[0]?.left ?? 0) + width / 2) < 1e-6);
	assert.ok(Math.abs((columns[columns.length - 1]?.right ?? 0) - width / 2) < 1e-6);
	const wide = columns.find((c) => c.key === 2024);
	const narrow = columns.find((c) => c.key === 2011);
	assert.ok(wide && narrow && wide.right - wide.left > (narrow.right - narrow.left) * 4);
	assert.ok(narrow && narrow.right > narrow.left);
});

test('every work ends strictly inside the column of its year, whatever the forces', () => {
	const works = [...YEARS, ...Array.from({ length: 180 }, (_, i) => 1900 + (i % 125))];
	const nodes: LayoutNode[] = works.map((year, i) => ({ depth: i % 7 ? 1 : 0, radius: 3 + (i % 5), year, x: (i * 37) % 3000 - 1500, y: (i * 53) % 900 - 450 }));
	const links: LayoutLink[] = nodes.slice(1).map((_, i) => ({ source: i + 1, target: (i * 13) % (i + 1), inVault: false }));
	const motion = new TimelineMotion();
	const sim = createChronologicalSimulation(nodes, links, forces, motion);
	sim.tick(200);
	const shape = motion.shape();
	const half = shape.height / 2;
	for (const n of nodes) {
		const column = shape.columns.find((c) => c.key === columnKey(n.year));
		assert.ok(column, String(n.year));
		assert.ok((n.x ?? 0) >= column.left && (n.x ?? 0) <= column.right, `${n.year}: ${n.x} in [${column.left}, ${column.right}]`);
		assert.ok(Math.abs(n.y ?? 0) <= half + 1e-6, `${n.y} within ${half}`);
	}
	// They use the height asked, and not one line in the middle.
	const ys = nodes.map((n) => n.y ?? 0);
	assert.ok(Math.max(...ys) - Math.min(...ys) > shape.height * 0.6);
});

test('when works arrive, the columns glide and the works move with them, inside their columns', () => {
	const year = (i: number) => (i % 2 ? 2000 : 2020);
	const motion = new TimelineMotion();
	const first: LayoutNode[] = Array.from({ length: 50 }, (_, i) => ({ depth: 1, radius: 3, year: year(i), x: 0, y: 0 }));
	const sim = createChronologicalSimulation(first, [], forces, motion);
	sim.tick(100);
	const before = motion.shape();
	const grown: LayoutNode[] = [...first, ...Array.from({ length: 400 }, (_, i) => ({ depth: 1, radius: 3, year: year(i), x: 0, y: 0 }))];
	const next = createChronologicalSimulation(grown, [], forces, motion);
	const at = (n: LayoutNode) => n.x ?? 0;
	const previous = first.map(at);
	next.tick(1);
	const moved = first.map((n, i) => Math.abs(at(n) - (previous[i] ?? 0)));
	const wider = timelineSize(450).width - before.width;
	assert.ok(Math.max(...moved) < wider * 0.4, `no jump: ${Math.max(...moved)} of ${wider}`);
	next.tick(120);
	const shape = motion.shape();
	assert.ok(Math.abs(shape.width - timelineSize(450).width) < 1);
	for (const n of grown) {
		const c = shape.columns.find((k) => k.key === columnKey(n.year));
		assert.ok(c && at(n) >= c.left && at(n) <= c.right);
	}
	// A work that arrives starts in its column.
	assert.ok(grown[60]?.homeU !== undefined);
});

