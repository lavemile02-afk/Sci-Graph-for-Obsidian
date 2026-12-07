import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipLines } from '../src/core/snapshot';
import type { FileSystem } from '../src/core/store';
import { CITING_REFERENCES, citingLinks, readCitingReferences } from '../src/sources/citingReferences';

test('the kept reference lists give the links between known works that the graph lacks', async () => {
	const files = new Map([
		[`${CITING_REFERENCES}/ep-1.jsonl.gz`, await gzipLines(['{"id":"W1","refs":["W9"]}\n', '{"id":"W2","refs":null}\n', 'broken\n'])],
		[`${CITING_REFERENCES}/ep-2.jsonl.gz`, await gzipLines(['{"id":"W1","refs":["W2","W3","W4","W1"]}\n'])],
	]);
	const fs = {
		exists: async () => true,
		list: async () => [...files.keys()].reverse(),
		readBinary: async (path: string) => (files.get(path) as Uint8Array).slice().buffer,
	} as unknown as FileSystem;
	const refs = await readCitingReferences(fs);
	assert.deepEqual([...refs], [['W1', ['W2', 'W3', 'W4', 'W1']], ['W2', []]], 'the later file replaces the line; a work not answered was asked all the same');
	const known = new Map([['W1', 'a'], ['W2', 'b'], ['W3', 'c']]);
	assert.deepEqual(await citingLinks(refs, known, [['a', 'c']]), [['a', 'b']]);
});
