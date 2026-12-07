import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEntry } from '../src/ingest/bibliography';
import { parseNumberedReference } from '../src/ingest/numberedReference';
import { parseReference } from '../src/ingest/referenceParser';

const EXPECTED = {
	author: ['Keller, J. K.', 'Bridgham, S. D.'],
	issued: 2007,
	title: 'Pathways of anaerobic carbon cycling',
	'container-title': 'Limnol. Oceanogr.',
	volume: '52',
	page: '96-107',
};

const parsed = (line: string) => {
	const entry = parseEntry(line, 0);
	assert.ok(entry);
	return parseReference(entry);
};

test('Vancouver', () => {
	const text = 'Keller JK, Bridgham SD. Pathways of anaerobic carbon cycling. Limnol Oceanogr. 2007;52(1):96-107.';
	assert.deepEqual(parseNumberedReference(text), { ...EXPECTED, 'container-title': 'Limnol Oceanogr', issue: '1' });
	assert.equal(parsed(`12. ${text}`).issued, 2007);
});

test('IEEE', () => {
	const text = 'J. K. Keller and S. D. Bridgham, "Pathways of anaerobic carbon cycling," Limnol. Oceanogr., vol. 52, no. 1, pp. 96-107, 2007.';
	assert.deepEqual(parseNumberedReference(text), { ...EXPECTED, issue: '1' });
	assert.equal(parsed(`[3] ${text}`).title, EXPECTED.title);
});

test('Nature', () => {
	const text = 'Keller, J. K. & Bridgham, S. D. Pathways of anaerobic carbon cycling. Limnol. Oceanogr. 52, 96-107 (2007).';
	assert.deepEqual(parseNumberedReference(text), EXPECTED);
	assert.deepEqual(parsed(`4. ${text}`).author, EXPECTED.author);
});

test('MDPI and ACS', () => {
	const text = 'Keller, J.K.; Bridgham, S.D. Pathways of anaerobic carbon cycling. Limnol. Oceanogr. **2007**, 52, 96-107.';
	assert.deepEqual(parseNumberedReference(text), EXPECTED);
	assert.equal(parsed(`5. ${text}`)['container-title'], EXPECTED['container-title']);
});

test('an author-year entry is not taken for a numbered one', () => {
	const text = 'Keller, J. K., & Bridgham, S. D. (2007). Pathways of anaerobic carbon cycling. Limnology and Oceanography, 52(1), 96-107.';
	assert.equal(parseNumberedReference(text), null);
	assert.deepEqual(parsed(text), {
		author: ['Keller, J. K.', 'Bridgham, S. D.'],
		issued: 2007,
		title: 'Pathways of anaerobic carbon cycling',
		'container-title': 'Limnology and Oceanography',
		volume: '52',
		issue: '1',
		page: '96-107',
	});
});

test('a text with no recognisable shape gives no invented field', () => {
	assert.equal(parseNumberedReference('Anaerobic carbon cycling in peat, notes from the field, 2007'), null);
	const result = parsed('7. Some report on carbon, see the website for details 2007; not a journal');
	assert.equal(result.title, undefined);
	assert.equal(result.author, undefined);
	assert.equal(result['container-title'], undefined);
});
