import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPlan, checkDestination, exportReport } from '../src/core/exportPlan';

const plan = buildPlan({
	notes: [{ path: 'Corpus/a.md', size: 1000 }, { path: 'Corpus/b.md', size: 2000 }],
	sciGraph: [
		{ path: '.sci-graph/paths.json', size: 500 },
		{ path: '.sci-graph/vectors/m/00.bin', size: 4_000_000 },
		{ path: '.sci-graph/works/x.json.tmp-ab12cd', size: 10 },
	],
	plugin: [{ path: 'config/plugins/sci-graph/main.js', size: 3_000_000 }],
});

test('the plan counts and sizes each group and drops interrupted writes', () => {
	assert.deepEqual(plan.counts, { notes: 2, 'sci-graph': 2, plugin: 1 });
	assert.equal(plan.totalFiles, 5);
	assert.equal(plan.totalBytes, 3000 + 4_000_500 + 3_000_000);
	assert.ok(!plan.files.some((f) => f.file.path.includes('.tmp-')));
});

test('a path listed twice is planned once', () => {
	const twice = buildPlan({ notes: [{ path: 'a.md', size: 1 }], sciGraph: [{ path: 'a.md', size: 1 }], plugin: [] });
	assert.equal(twice.totalFiles, 1);
});

test('the destination must be outside the vault and empty', () => {
	const vaultRoot = 'C:\\Users\\me\\Vault';
	const check = (destination: string, entries: number | null) => checkDestination({ destination, vaultRoot, entries });
	assert.equal(check('D:\\Share\\Out', null), null);
	assert.equal(check('D:\\Share\\Out', 0), null);
	assert.match(check('D:\\Share\\Out', 3) ?? '', /not empty/);
	assert.match(check('c:\\users\\me\\vault', 0) ?? '', /inside this vault/);
	assert.match(check('C:\\Users\\me\\Vault\\Export\\', null) ?? '', /inside this vault/);
	assert.match(check('C:\\Users\\me', 0) ?? '', /inside the destination/);
	assert.equal(check('C:\\Users\\me\\Vault-copy', null), null);
	assert.match(check('', null) ?? '', /Choose/);
	assert.match(check('relative\\out', null) ?? '', /full path/);
});

test('the report names the counts and what is left out', () => {
	const text = exportReport({ date: '2026-11-21', pluginVersion: '0.1.0', plan, copied: 5, includesPlugin: true, withCatalogueAbstracts: true, abstractsLeftOut: 0 });
	assert.match(text, /Plugin version: 0\.1\.0/);
	assert.match(text, /Literature notes: 2/);
	assert.match(text, /Attachments/);
	assert.match(text, /models\//);
	assert.match(text, /data\.json/);
});
