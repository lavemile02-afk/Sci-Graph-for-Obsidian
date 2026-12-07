import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashText, noteLines } from '../src/core/indexFiles';
import { passagesOf } from '../src/ingest/passages';
import { sectionsOf } from '../src/ingest/sections';
import { INDEX_FORMAT } from '../src/sources/indexWriter';

// The files of `index/` are written again only when a note, a link or a sheet changed. A change of the code that cuts
// the notes or writes the lines must be said by raising INDEX_FORMAT: this pins what the current number writes.

const BODY = `# Peat\n\n## Introduction\n\n${'Peat grows slowly in a bog. It holds much water. '.repeat(40)}\n\n## Results\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nThe water table fell (Price, 2003).\n\n## References\n\nPrice, J. (2003). Hydrology of a bog.\n`;

test('the lines of a note are those of INDEX_FORMAT: if they change, raise it and pin them again', () => {
	const lines = noteLines({ work: 'w1', path: 'a.md', sections: sectionsOf(BODY), passages: passagesOf(BODY, 60), references: [{ id: 'r-1', text: 'Price, J. (2003).', target: null }] }, () => null);
	assert.deepEqual([INDEX_FORMAT, hashText(JSON.stringify(lines))], [1, '9f7aaaa480573']);
});
