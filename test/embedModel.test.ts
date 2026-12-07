import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onnxWorkerCount } from '../src/analysis/embedModel';

test('the multilingual model gets workers by the machine: cores and memory, 1 to 4', () => {
	assert.equal(onnxWorkerCount(8, 8), 2);
	assert.equal(onnxWorkerCount(8, 16), 4);
	assert.equal(onnxWorkerCount(24, 64), 4);
	assert.equal(onnxWorkerCount(4, 32), 2);
	assert.equal(onnxWorkerCount(4, 4), 1);
	assert.equal(onnxWorkerCount(1, 2), 1);
});
