import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topicsOf } from '../src/core/classification';
import type { Assertion, Status } from '../src/core/model';
import { mainField, parseTopicTree } from '../src/analysis/topicTree';
import { fieldColors } from '../src/views/graph/mapColors';

// Two domains, three fields, two subfields, three topics (the file's form: [number, name, parent index]).
const tree = parseTopicTree(JSON.stringify({
	domains: [[1, 'Life Sciences'], [3, 'Physical Sciences']],
	fields: [[11, 'Agricultural', 0], [13, 'Biochemistry', 0], [31, 'Chemistry', 1]],
	subfields: [[1110, 'Soil Science', 0], [3105, 'Spectroscopy', 2]],
	topics: [[10001, 'Soil carbon', 0], [10002, 'Raman', 1], [10003, 'Orphan', 7]],
}));

const about = (object: string, score: number | undefined, status: Status = 'suggested', source = 'openalex'): Assertion => ({ id: object + score, predicate: 'about', object, source, episode: 'ep', status, recorded: 'x', ...(score === undefined ? {} : { score }) });

test('lookup gives the topic with the levels above it', () => {
	const path = tree.lookup('T10002');
	assert.equal(path?.topic.name, 'Raman');
	assert.equal(path?.subfield.name, 'Spectroscopy');
	assert.equal(path?.field.id, '31');
	assert.equal(path?.domain.name, 'Physical Sciences');
	assert.equal(tree.lookup('topic:T10001')?.field.name, 'Agricultural');
});

test('lookup answers null for an unknown topic or a broken parent', () => {
	assert.equal(tree.lookup('T99999'), null);
	assert.equal(tree.lookup('T10003'), null);
});

test('topicsOf keeps the counting topics, best score first, at most three', () => {
	const assertions = [about('topic:T1', 0.2), about('topic:T2', 0.9), about('topic:T3', 0.5), about('topic:T4', 0.7), about('topic:T5', 0.99, 'rejected'), about('keyword:k', 1), about('topic:T6', undefined, 'established', 'user')];
	assert.deepEqual(topicsOf(assertions).map((t) => t.id), ['T2', 'T4', 'T3']);
	assert.equal(topicsOf(assertions)[0]?.source, 'openalex');
	assert.deepEqual(topicsOf([about('topic:T6', undefined)]), [{ id: 'T6', source: 'openalex', score: null }]);
});

test('mainField is the field of the best topic the tree knows, else null', () => {
	assert.equal(mainField(tree, [about('topic:T10001', 0.3), about('topic:T10002', 0.8)])?.name, 'Chemistry');
	assert.equal(mainField(tree, [about('topic:T99999', 0.9), about('topic:T10001', 0.1)])?.name, 'Agricultural');
	assert.equal(mainField(tree, []), null);
});

test('fieldColors: every field has a colour, the fields of a domain differ, the domains differ', () => {
	const colors = fieldColors(tree, true);
	assert.equal(colors.size, 3);
	assert.equal(new Set(colors.values()).size, 3);
	assert.notEqual(colors.get('11'), colors.get('13'));
	assert.deepEqual(fieldColors(tree, true), colors);
	assert.notDeepEqual(fieldColors(tree, true, [0xff0000, 0x00ff00]), colors);
});
