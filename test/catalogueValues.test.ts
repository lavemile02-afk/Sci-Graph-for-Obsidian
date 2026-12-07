import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personOfName, valuesOfWork } from '../src/sources/catalogueValues';

test('names and values of a catalogue are written as a note writes them', () => {
	assert.equal(personOfName('Ronald S. Clymo'), 'Clymo, Ronald S.');
	assert.equal(personOfName('Jan van der Velde'), 'van der Velde, Jan');
	const values = valuesOfWork(
		{ id: 'W1', doi: '10.1000/clymo1', title: 'The Growth Of Sphagnum', year: 1970, authors: ['Ronald S. Clymo', 'Jan van der Velde'], venue: 'Journal of Ecology' },
		{ type: 'article', volume: '58', issue: '1', firstPage: '13', lastPage: '49', publisher: 'Wiley', issn: '0022-0477', language: 'en', abstract: null },
		'An abstract.',
	);
	assert.deepEqual(values, { title: 'The Growth Of Sphagnum', author: ['Clymo, Ronald S.', 'van der Velde, Jan'], issued: 1970, 'container-title': 'Journal of Ecology', DOI: '10.1000/clymo1', type: 'article-journal', volume: '58', issue: '1', page: '13-49', publisher: 'Wiley', ISSN: '0022-0477', language: 'en', abstract: 'An abstract.' });
});
