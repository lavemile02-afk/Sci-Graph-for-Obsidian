import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putBack, removedIds, withRemoval } from '../src/analysis/readingList';
import { isReadingList, readingNote, readingNotePath } from '../src/format/readingNote';

test('the exported note says what it is and keeps each work to one row', () => {
	const note = readingNote([{ title: 'Peat | water\nflow [[x]]', year: 2001, reference: 'A, B. (2001).', doi: '10.1/a(b)c', isbn: '', url: '', citedBy: 3, cites: 0 }]);
	assert.ok(note.startsWith('---\nsci-graph: reading-list\n---\n'));
	const rows = note.trim().split('\n').filter((l) => l.startsWith('| '));
	// The heading, the line under it, one work.
	assert.equal(rows.length, 3);
	const row = rows[2] ?? '';
	assert.ok(row.includes('Peat \\| water flow \\[\\[x]]'));
	assert.ok(row.includes('[10.1/a(b)c](https://doi.org/10.1/a%28b%29c)'));
	assert.ok(row.includes('?q=Peat%20%7C%20water'));
	assert.equal(row.split(/(?<!\\)\|/).length, 12);
});

test('only the mark makes a reading list', () => {
	assert.equal(isReadingList({ 'sci-graph': 'reading-list' }), true);
	assert.equal(isReadingList({ 'sci-graph': 'other' }), false);
	assert.equal(isReadingList(null), false);
});

test('an exported note never takes the place of a file', () => {
	const taken = new Set(['Notes/Reading list 2026-01-05.md', 'Notes/Reading list 2026-01-05 (2).md']);
	assert.equal(readingNotePath('Notes', new Date(2026, 0, 5), (p) => taken.has(p)), 'Notes/Reading list 2026-01-05 (3).md');
	assert.equal(readingNotePath('/', new Date(2026, 0, 5), () => false), 'Reading list 2026-01-05.md');
});

test('a removal is recorded once and put back through redirects', () => {
	const resolve = (id: string) => (id === 'old' ? 'new' : id);
	const removed = withRemoval(withRemoval([], 'old', resolve, 't1'), 'new', resolve, 't2');
	assert.deepEqual(removed, [{ id: 'old', recorded: 't1' }]);
	assert.deepEqual([...removedIds(removed, resolve)], ['new']);
	assert.deepEqual(putBack(removed, 'new', resolve), []);
});
