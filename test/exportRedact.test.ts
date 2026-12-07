import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { buildPlan, exportReport } from '../src/core/exportPlan';
import { redactionOf, redactText } from '../src/core/exportRedact';
import { copyPlan, listFolder } from '../src/export/corpusCopy';

const assertion = (source: string, predicate: string, value: string) => ({ id: `a-${source}-${predicate}`, predicate, source, value, episode: 'e', status: 'suggested', recorded: 'now' });

const work = (assertions: ReturnType<typeof assertion>[]) => ({ schema_version: 4, id: 'w', assertions });

test('the files that can hold a catalogue abstract are known by their path', () => {
	assert.equal(redactionOf('.sci-graph/works/a.json'), 'work');
	assert.equal(redactionOf('.sci-graph/ghosts/3.json'), 'ghosts');
	assert.equal(redactionOf('.sci-graph/cache/snapshot.jsonl.gz'), 'snapshot');
	assert.equal(redactionOf('.sci-graph/catalogues/ep-1/0000.jsonl.gz'), 'records');
	assert.equal(redactionOf('.sci-graph/catalogues/ep-1.jsonl.gz'), 'records');
	assert.equal(redactionOf('.sci-graph/catalogues/state.json'), 'state');
	assert.equal(redactionOf('.sci-graph/vectors/m/00.bin'), null, 'the vectors are copied as they are');
	assert.equal(redactionOf('.sci-graph/map/a.json'), null, 'and the map');
	assert.equal(redactionOf('Corpus/a.md'), null);
});

test('a work file loses the abstracts of catalogues only: those of the note, the user and an import stay', () => {
	const text = JSON.stringify(work([
		assertion('openalex', 'abstract', 'from OpenAlex'),
		assertion('crossref', 'abstract', 'from Crossref'),
		assertion('semanticscholar', 'abstract', 'from Semantic Scholar'),
		assertion('note', 'abstract', 'from the note'),
		assertion('user', 'abstract', 'from the user'),
		assertion('import', 'abstract', 'from an import'),
		assertion('openalex', 'title', 'a title'),
	]));
	const done = redactText('work', text);
	assert.equal(done.removed, 3);
	const kept = (JSON.parse(done.text) as ReturnType<typeof work>).assertions.map((a) => `${a.source}:${a.predicate}`);
	assert.deepEqual(kept, ['note:abstract', 'user:abstract', 'import:abstract', 'openalex:title']);
	const none = redactText('work', JSON.stringify(work([assertion('note', 'abstract', 'x')])));
	assert.equal(none.removed, 0);
	assert.equal(none.text, JSON.stringify(work([assertion('note', 'abstract', 'x')])), 'a file without any is left as it is');
});

test('a ghost shard, a snapshot and the answers of a catalogue are cleaned the same way', () => {
	const shard = redactText('ghosts', JSON.stringify({ schema_version: 4, shard: '0', ghosts: { g1: { id: 'g1', assertions: [assertion('crossref', 'abstract', 'c'), assertion('user', 'abstract', 'u')] }, g2: { id: 'g2', assertions: [] } } }));
	assert.equal(shard.removed, 1);
	assert.deepEqual((JSON.parse(shard.text) as { ghosts: Record<string, { assertions: { source: string }[] }> }).ghosts.g1?.assertions.map((a) => a.source), ['user']);

	const header = JSON.stringify({ schema_version: 4, built: 'now', fingerprint: 'f', notes: {} });
	const row = JSON.stringify({ i: 'w1', x: [], a: [['abstract', 'text', null, 'openalex', null, null], ['abstract', 'mine', null, 'note', null, null], ['title', 'T', null, 'openalex', null, null]] });
	const snapshot = redactText('snapshot', `${header}\n${row}\n`);
	assert.equal(snapshot.removed, 1);
	const [head, body] = snapshot.text.split('\n');
	assert.equal(head, header, 'the header is untouched');
	assert.deepEqual((JSON.parse(body ?? '') as { a: string[][] }).a.map((a) => `${a[3]}:${a[0]}`), ['note:abstract', 'openalex:title']);
	assert.ok(snapshot.text.endsWith('\n'));

	const records = [
		{ source: 'openalex', openalex: 'W1', values: { title: 'T', abstract: 'text' }, citedByCount: 3 },
		{ source: 'semanticscholar', doi: '10.1/x', values: { abstract: 'text' } },
		{ source: 'import', values: { abstract: 'stays' } },
	].map((r) => JSON.stringify(r)).join('\n');
	const answers = redactText('records', `${records}\n`);
	assert.equal(answers.removed, 2);
	const lines = answers.text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { values: Record<string, string>; citedByCount?: number });
	assert.deepEqual(lines[0]?.values, { title: 'T' });
	assert.equal(lines[0]?.citedByCount, 3, 'what else the record said stays');
	assert.deepEqual(lines[1]?.values, {});
	assert.deepEqual(lines[2]?.values, { abstract: 'stays' });
});

test('the state forgets that abstracts were asked, so the colleague can ask them', () => {
	const state = redactText('state', JSON.stringify({ dois: { a: 'W1' }, abstractsAt: { W1: 1 }, s2AbstractsAt: { a: 2 }, typesAt: { W1: 3 } }));
	assert.deepEqual(JSON.parse(state.text), { dois: { a: 'W1' }, typesAt: { W1: 3 } });
});

test('the copy leaves the abstracts of catalogues out unless asked, byte for byte elsewhere, and never touches the source', async () => {
	const root = mkdtempSync(join(tmpdir(), 'sg-redact-test-'));
	try {
		const vault = join(root, 'vault');
		const sg = join(vault, '.sci-graph');
		for (const folder of ['works', 'catalogues/ep-1', 'cache', 'vectors']) mkdirSync(join(sg, folder), { recursive: true });
		const workText = JSON.stringify(work([assertion('openalex', 'abstract', 'secret'), assertion('note', 'abstract', 'mine')]));
		const clean = JSON.stringify(work([assertion('user', 'title', 'T')]));
		const record = `${JSON.stringify({ source: 'openalex', openalex: 'W1', values: { abstract: 'secret', title: 'T' } })}\n`;
		writeFileSync(join(sg, 'works', 'a.json'), workText);
		writeFileSync(join(sg, 'works', 'b.json'), clean);
		writeFileSync(join(sg, 'catalogues', 'ep-1', '0000.jsonl.gz'), gzipSync(record));
		writeFileSync(join(sg, 'vectors', 'v.bin'), Buffer.from([1, 2, 3]));
		const plan = buildPlan({ notes: [], sciGraph: await listFolder(vault, '.sci-graph'), plugin: [] });

		const without = join(root, 'without');
		const result = await copyPlan(plan, vault, without, () => undefined, () => false, false);
		assert.equal(result.failures.length, 0);
		assert.equal(result.abstractsLeftOut, 1, 'counted once, in the answers a catalogue gave');
		assert.ok(!readFileSync(join(without, '.sci-graph', 'works', 'a.json'), 'utf8').includes('secret'));
		assert.ok(readFileSync(join(without, '.sci-graph', 'works', 'a.json'), 'utf8').includes('mine'));
		assert.equal(readFileSync(join(without, '.sci-graph', 'works', 'b.json'), 'utf8'), clean);
		const copied = gunzipSync(readFileSync(join(without, '.sci-graph', 'catalogues', 'ep-1', '0000.jsonl.gz'))).toString('utf8');
		assert.deepEqual((JSON.parse(copied) as { values: unknown }).values, { title: 'T' });
		assert.deepEqual([...readFileSync(join(without, '.sci-graph', 'vectors', 'v.bin'))], [1, 2, 3]);
		assert.equal(readFileSync(join(sg, 'works', 'a.json'), 'utf8'), workText, 'the vault is not changed');

		const withAll = join(root, 'with');
		const full = await copyPlan(plan, vault, withAll, () => undefined, () => false, true);
		assert.equal(full.abstractsLeftOut, 0);
		assert.equal(readFileSync(join(withAll, '.sci-graph', 'works', 'a.json'), 'utf8'), workText);
		assert.equal(gunzipSync(readFileSync(join(withAll, '.sci-graph', 'catalogues', 'ep-1', '0000.jsonl.gz'))).toString('utf8'), record);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('EXPORT.txt says whether the abstracts of catalogues were left out', () => {
	const plan = buildPlan({ notes: [], sciGraph: [], plugin: [] });
	const facts = { date: '2026-11-21', pluginVersion: '0.1.0', plan, copied: 0, includesPlugin: false };
	const left = exportReport({ ...facts, withCatalogueAbstracts: false, abstractsLeftOut: 42 });
	assert.match(left, /42 left out/);
	assert.match(left, /Semantic Scholar/);
	assert.match(left, /not included/);
	const kept = exportReport({ ...facts, withCatalogueAbstracts: true, abstractsLeftOut: 0 });
	assert.doesNotMatch(kept, /left out/);
	assert.match(kept, /are included/);
});
