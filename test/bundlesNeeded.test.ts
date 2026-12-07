import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundlesNeeded } from '../src/views/graph/bundlesNeeded';

test('strings are needed only for a map that has none and is not smoothing any', () => {
	assert.equal(bundlesNeeded(true, null, false), true);
	assert.equal(bundlesNeeded(true, null, true), false);
	assert.equal(bundlesNeeded(true, {}, false), false);
	assert.equal(bundlesNeeded(false, null, false), false);
});
