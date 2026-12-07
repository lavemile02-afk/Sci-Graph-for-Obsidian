import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexTerms, matchNames, nameRegions, termWords, workDocument } from '../src/analysis/regionTerms';

test('words kept for names: letters only, three or more, no filler, no markup', () => {
	assert.deepEqual(termWords('The peat <sup>2</sup> of CO2 in 2020, et les marais; ab Dissolved'), ['peat', 'marais', 'dissolved']);
	// Function words of German, Swedish and Finnish, with or without their accents.
	assert.deepEqual(termWords('Moore und über die Torf; torv och för myrar; suo että jälkeen soiden'), ['moore', 'torf', 'torv', 'myrar', 'suo', 'soiden']);
	assert.deepEqual(termWords('Dos foraminíferos; uma turfeira que não foram'), ['foraminíferos', 'turfeira']);
	assert.equal(workDocument('Title', null,'one two three').trim(), 'Title  one two three');
	assert.equal(workDocument('T', 'A', Array.from({ length: 400 }, () => 'w').join(' ')).split(' ').length, 2 + 300);
});

/** Two regions of five works: peat bog on one side, salt marsh on the other, both with the common word "wetland". */
function corpus() {
	const docs: string[] = [];
	const labels: number[] = [];
	for (let i = 0; i < 5; i++) {
		docs.push(`peat bog hydrology wetland site${'x'.repeat(i)} water table`);
		labels.push(0);
	}
	for (let i = 0; i < 5; i++) {
		docs.push(`salt marsh tidal wetland creek${'y'.repeat(i)} salinity gradient`);
		labels.push(1);
	}
	return { docs, labels: Int32Array.from(labels) };
}

test('a name does not repeat a word in the plural', () => {
	const index = indexTerms(['mires mire fen', 'mire mires fen']);
	const words = nameRegions(index, Int32Array.from([0, 0]), 1, 3)[0]?.terms.flatMap((t) => t.split(' ')) ?? [];
	assert.equal(words.filter((w) => w.startsWith('mire')).length, 1);
});

test('c-TF-IDF names a region by its distinctive terms, a bigram leading', () => {
	const { docs, labels } = corpus();
	const names = nameRegions(indexTerms(docs), labels, 2, 3);
	assert.equal(names.length, 2);
	assert.ok(names[0]?.terms[0]?.includes(' '), 'a bigram leads');
	assert.ok(names[0]?.name.includes('peat') || names[0]?.name.includes('bog'), names[0]?.name);
	assert.ok(names[1]?.name.includes('salt') || names[1]?.name.includes('marsh') || names[1]?.name.includes('tidal'), names[1]?.name);
	// The word both regions share says nothing about either.
	for (const name of names) assert.ok(!name.name.includes('wetland'), name.name);
	// No word twice in one name.
	for (const name of names) {
		const words = name.terms.flatMap((t) => t.split(' '));
		assert.equal(new Set(words).size, words.length);
	}
});

test('a term needs two works; works outside any region do not count', () => {
	const index = indexTerms(['alpha beta', 'alpha gamma', 'delta epsilon']);
	assert.ok(index.terms.includes('alpha'));
	assert.ok(!index.terms.includes('delta'));
	const names = nameRegions(index, Int32Array.from([0, 0, -1]), 1, 2);
	assert.equal(names[0]?.name, 'alpha');
});

const region = (n: number, works: string[], name?: string) => ({ n, works, name });

test('names go to the new region that shares the most works, one to one', () => {
	const before = [region(0, ['a', 'b', 'c', 'd'], 'Peat'), region(1, ['e', 'f', 'g', 'h'], 'Marsh'), region(2, ['i', 'j'])];
	const after = [region(0, ['e', 'f', 'g', 'h', 'x']), region(1, ['a', 'b', 'c', 'y']), region(2, ['i', 'j', 'z'])];
	const { names, lost } = matchNames(before, after);
	assert.equal(names.get(1), 'Peat');
	assert.equal(names.get(0), 'Marsh');
	// A region without a name before gives none.
	assert.equal(names.has(2), false);
	assert.deepEqual(lost, []);
});

test('a name whose region is gone is kept apart; two names never share a region', () => {
	const before = [region(0, ['a', 'b', 'c', 'd'], 'Peat'), region(1, ['a', 'b', 'c', 'e'], 'Bog'), region(2, ['p', 'q'], 'Gone')];
	const after = [region(0, ['a', 'b', 'c', 'd']), region(1, ['m', 'n'])];
	const { names, lost } = matchNames(before, after);
	assert.equal(names.get(0), 'Peat');
	assert.equal(names.size, 1);
	assert.deepEqual(lost.map((l) => l.name).sort(), ['Bog', 'Gone']);
});
