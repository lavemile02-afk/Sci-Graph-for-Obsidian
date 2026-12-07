import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphIndex } from '../src/core/graphIndex';
import { GraphDataCache } from '../src/views/graph/graphData';
import { defaultFilters } from '../src/views/graph/graphModel';

const pause = () => Promise.resolve();

test('a graph is built once until the corpus changes, once for each set of filters', async () => {
	const index = new GraphIndex();
	const cache = new GraphDataCache();
	const first = await cache.get(index, 'en', defaultFilters(), pause, 2026);
	assert.equal(await cache.get(index, 'en', defaultFilters(), pause, 2026), first);
	const citing = await cache.get(index, 'en', { ...defaultFilters(), citingWorks: true }, pause, 2026);
	assert.notEqual(citing, first);
	assert.equal(await cache.get(index, 'en', defaultFilters(), pause, 2026), first);
	cache.clear();
	assert.notEqual(await cache.get(index, 'en', defaultFilters(), pause, 2026), first);
});
