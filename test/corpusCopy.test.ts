import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { copyPlan, entriesOf, listFolder } from '../src/export/corpusCopy';
import { buildPlan } from '../src/core/exportPlan';

function scene() {
	const root = mkdtempSync(join(tmpdir(), 'sg-export-test-'));
	const vault = join(root, 'vault');
	const out = join(root, 'out');
	mkdirSync(join(vault, '.sci-graph', 'works'), { recursive: true });
	mkdirSync(join(vault, 'Corpus'), { recursive: true });
	writeFileSync(join(vault, '.sci-graph', 'paths.json'), '{}');
	writeFileSync(join(vault, '.sci-graph', 'works', 'a.json'), '{"a":1}');
	writeFileSync(join(vault, 'Corpus', 'a.md'), 'note');
	return { root, vault, out };
}

test('lists a folder with sizes, and copies it keeping the relative paths', async () => {
	const { root, vault, out } = scene();
	try {
		const sciGraph = await listFolder(vault, '.sci-graph');
		assert.deepEqual(sciGraph.map((f) => f.path).sort(), ['.sci-graph/paths.json', '.sci-graph/works/a.json']);
		const plan = buildPlan({ notes: [{ path: 'Corpus/a.md', size: 4 }], sciGraph, plugin: [] });
		const result = await copyPlan(plan, vault, out, () => undefined, () => false, true);
		assert.equal(result.files, 3);
		assert.equal(result.failures.length, 0);
		assert.equal(readFileSync(join(out, '.sci-graph', 'works', 'a.json'), 'utf8'), '{"a":1}');
		assert.equal(readFileSync(join(vault, 'Corpus', 'a.md'), 'utf8'), 'note');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('never overwrites a file already at the destination', async () => {
	const { root, vault, out } = scene();
	try {
		mkdirSync(join(out, 'Corpus'), { recursive: true });
		writeFileSync(join(out, 'Corpus', 'a.md'), 'theirs');
		const plan = buildPlan({ notes: [{ path: 'Corpus/a.md', size: 4 }], sciGraph: [], plugin: [] });
		const result = await copyPlan(plan, vault, out, () => undefined, () => false, true);
		assert.equal(result.files, 0);
		assert.equal(result.failures.length, 1);
		assert.equal(readFileSync(join(out, 'Corpus', 'a.md'), 'utf8'), 'theirs');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('stops when cancelled, and reports how an absent or full folder looks', async () => {
	const { root, vault, out } = scene();
	try {
		const plan = buildPlan({ notes: [{ path: 'Corpus/a.md', size: 4 }], sciGraph: [], plugin: [] });
		const result = await copyPlan(plan, vault, out, () => undefined, () => true, true);
		assert.equal(result.cancelled, true);
		assert.equal(existsSync(join(out, 'Corpus', 'a.md')), false);
		assert.equal(await entriesOf(out), null);
		assert.equal(await entriesOf(vault), 2);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
