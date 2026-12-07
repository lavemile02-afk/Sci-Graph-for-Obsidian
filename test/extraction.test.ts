import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusalFile, validateExtraction, validateExtractionText, type ExtractionContext, type ExtractionResult } from '../src/core/extraction';

const TEXT = 'Rewetting raised the water table to within 10 cm of the surface two years after rewetting at the Bois-des-Bel peatland, as observed elsewhere (Price et al., 2003). Peat “moisture” was stable.';

const ctx: ExtractionContext = {
	sections: new Map([
		['s-aaaaaaaaaaaa', { work: 'w1', text: TEXT }],
		['s-bbbbbbbbbbbb', { work: 'w1', text: 'We monitored water table and soil moisture at three stations. Our objective was to quantify recovery.' }],
		['s-cccccccccccc', { work: 'w2', text: 'Another work says something else entirely about mosses and their growth.' }],
	]),
	staleSections: new Map([['w1', new Set(['s-old000000000'])]]),
	works: new Set(['w1', 'w2']),
	references: new Map([['w1', new Set(['r-12'])]]),
	concepts: new Set(['water-table']),
	topics: new Set(['T10120']),
};

const section = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	section: 's-aaaaaaaaaaaa',
	role: 'result',
	summary: { text: 'Rewetting raised the water table.', quote: 'the water table to within 10 cm of the surface' },
	entities: [
		{ label: 'water table', facet: 'property', quote: 'the water table', link: 'concept:water-table' },
		{ label: 'Bois-des-Bel', facet: 'place', quote: 'Bois-des-Bel' },
	],
	citations: [{ marker: 'Price et al., 2003', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-12' }],
	...over,
});

const file = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	schema_version: 4,
	source: 'agent',
	kind: 'extraction',
	model: 'some-model',
	instructions: 'x',
	sections: [section()],
	works: [],
	...over,
});

const codes = (r: ExtractionResult): string[] => [...r.fileErrors, ...r.refused.flatMap((s) => s.errors)].map((e) => e.code);

test('a valid file is accepted whole', () => {
	const r = validateExtraction(file(), ctx);
	assert.deepEqual(codes(r), []);
	assert.equal(r.refusedWholeFile, false);
	assert.equal(r.accepted.sections.length, 1);
	assert.equal(r.accepted.sections[0]?.work, 'w1');
	assert.equal(r.accepted.sections[0]?.entities[0]?.link, 'concept:water-table');
});

test('quotes are compared after typography is reduced on both sides', () => {
	const r = validateExtraction(file({ sections: [section({ summary: { text: 'Moisture stable.', quote: 'Peat "moisture" was stable' } })] }), ctx);
	assert.deepEqual(codes(r), []);
});

test('file-level codes refuse the whole file', () => {
	assert.deepEqual(codes(validateExtractionText('{ not json', ctx)), ['invalid-json']);
	assert.deepEqual(codes(validateExtractionText('[]', ctx)), ['invalid-json']);
	assert.ok(codes(validateExtraction(file({ schema_version: 9 }), ctx)).includes('unsupported-version'));
	assert.ok(codes(validateExtraction(file({ source: 'user' }), ctx)).includes('bad-source'));
	assert.ok(codes(validateExtraction(file({ model: ' ' }), ctx)).includes('missing-model'));
	for (const bad of [{ kind: 'other' }, { additions: [] }, { sections: 'x' }, { sections: [], works: [] }]) {
		const r = validateExtraction(file(bad), ctx);
		assert.ok(codes(r).includes('bad-kind'), JSON.stringify(bad));
		assert.equal(r.refusedWholeFile, true);
		assert.equal(r.accepted.sections.length, 0);
	}
});

test('a file over 20 MB is not read', () => {
	const r = validateExtractionText(`"${'x'.repeat(21 * 1024 * 1024)}"`, ctx);
	assert.deepEqual(codes(r), ['invalid-json']);
});

/** One work with n valid questions: n values that count for the share of faulty values. */
const goodWork = (n: number): Record<string, unknown> => ({ work: 'w1', questions: Array.from({ length: n }, () => ({ text: 'How fast?', quote: 'Our objective was to quantify recovery' })) });
const thin = (id: string, quote: string): Record<string, unknown> => section({ section: id, entities: [], citations: [], summary: { text: 'S.', quote } });

test('unknown-section refuses that section only; a stale one is a warning, not a refusal', () => {
	const r = validateExtraction(file({ sections: [section(), thin('s-nothing00000', 'x'), section({ section: 's-old000000000' }), thin('s-bbbbbbbbbbbb', 'We monitored water table and soil')], works: [goodWork(5)] }), ctx);
	assert.deepEqual(codes(r), ['unknown-section']);
	assert.equal(r.refused[0]?.section, 's-nothing00000');
	assert.equal(r.refused[0]?.whole, true);
	assert.deepEqual(r.warnings.map((w) => [w.code, w.section]), [['stale-section', 's-old000000000']]);
	assert.equal(r.accepted.sections.length, 2);
	// 2 faulty values of 14 (the stale section is left out of the count): the rest is stored.
	assert.deepEqual([r.values, r.faultyValues, r.refusedWholeFile], [14, 2, false]);
});

test('duplicate-section refuses the later one whole', () => {
	const sections = [section(), thin('s-aaaaaaaaaaaa', 'the water table to within 10 cm'), thin('s-bbbbbbbbbbbb', 'We monitored water table and soil'), thin('s-bbbbbbbbbbbb', 'We monitored water table and soil')];
	const r = validateExtraction(file({ sections, works: [goodWork(10)] }), ctx);
	assert.deepEqual(codes(r), ['duplicate-section', 'duplicate-section']);
	assert.equal(r.accepted.sections.length, 2);
	assert.equal(r.refusedWholeFile, false);
});

test('bad-role, bad-facet, missing-quote, quote-not-found, quote-too-short: each refuses its value alone', () => {
	const r = validateExtraction(
		file({
			sections: [
				section({
					role: 'finding',
					summary: { text: 'ok', quote: '' },
					entities: [
						{ label: 'water table', facet: 'thing', quote: 'the water table' },
						{ label: 'x', facet: 'object', quote: 'moss grows quickly everywhere' },
						{ label: 'moisture', facet: 'object', quote: 'water table' },
					],
				}),
			],
		}),
		ctx,
	);
	assert.deepEqual(codes(r), ['missing-quote', 'bad-role', 'bad-facet', 'quote-not-found', 'quote-too-short']);
	assert.deepEqual(r.refused[0]?.values, ['sections[0].summary', 'sections[0].role', 'sections[0].entities[0]', 'sections[0].entities[1]', 'sections[0].entities[2]']);
});

test('a faulty value is refused alone and the rest of its section is stored', () => {
	const r = validateExtraction(file({ sections: [section({ entities: [{ label: 'water table', facet: 'property', quote: 'the water table' }, { label: 'x', facet: 'object', quote: 'moss grows quickly everywhere' }] })], works: [goodWork(5)] }), ctx);
	assert.deepEqual(codes(r), ['quote-not-found']);
	assert.equal(r.refused[0]?.whole, false);
	assert.deepEqual(r.refused[0]?.values, ['sections[0].entities[1]']);
	const kept = r.accepted.sections[0];
	assert.deepEqual([kept?.role, kept?.summary?.text, kept?.entities.length, kept?.citations.length], ['result', 'Rewetting raised the water table.', 1, 1]);
});

test('a role is refused with its summary, whose quote justifies it', () => {
	const r = validateExtraction(file({ sections: [section({ summary: { text: 'S.', quote: 'nowhere in this text at all' } })], works: [goodWork(10)] }), ctx);
	assert.deepEqual(codes(r), ['quote-not-found', 'missing-quote']);
	const kept = r.accepted.sections[0];
	assert.deepEqual([kept?.role, kept?.summary, kept?.entities.length], [undefined, undefined, 2]);
});

test('a citation quoted by its marker alone is anchored to the whole sentence, when the marker is once in the section', () => {
	const r = validateExtraction(file({ sections: [section({ citations: [{ marker: 'Price et al., 2003', quote: '(Price et al., 2003)', reference: 'r-12' }] })] }), ctx);
	assert.deepEqual(codes(r), []);
	assert.equal(r.accepted.sections[0]?.citations[0]?.quote, 'Rewetting raised the water table to within 10 cm of the surface two years after rewetting at the Bois-des-Bel peatland, as observed elsewhere (Price et al., 2003).');
	const twice = { ...ctx, sections: new Map([...ctx.sections, ['s-aaaaaaaaaaaa', { work: 'w1', text: `${TEXT} Others agree (Price et al., 2003).` }]]) };
	const t = validateExtraction(file({ sections: [section({ citations: [{ marker: 'Price et al., 2003', quote: 'Price et al., 2003', reference: 'r-12' }] })], works: [goodWork(5)] }), twice);
	assert.deepEqual(codes(t), ['ambiguous-marker']);
	assert.deepEqual(t.refused[0]?.values, ['sections[0].citations[0]']);
	const absent = validateExtraction(file({ sections: [section({ citations: [{ marker: 'Smith, 1999', quote: '(Smith, 1999)', reference: 'r-12' }] })], works: [goodWork(5)] }), ctx);
	assert.deepEqual(codes(absent), ['quote-not-found']);
});
test('a short quote is allowed when it is the label of its entity (a place name)', () => {
	const r = validateExtraction(file({ sections: [section({ entities: [{ label: 'Bois-des-Bel', facet: 'place', quote: 'Bois-des-Bel' }] })] }), ctx);
	assert.deepEqual(codes(r), []);
});

test('too-long: summary over 40 words, list items past their limits', () => {
	const long = Array.from({ length: 41 }, () => 'w').join(' ');
	const entities = Array.from({ length: 31 }, () => ({ label: 'water table', facet: 'property', quote: 'the water table' }));
	const citations = Array.from({ length: 101 }, () => ({ marker: 'Price et al., 2003', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-12' }));
	const r = validateExtraction(file({ sections: [section({ summary: { text: long, quote: 'the water table to within 10 cm' }, entities, citations })] }), ctx);
	assert.deepEqual(codes(r), ['too-long', 'missing-quote', 'too-long', 'too-long']);
	assert.deepEqual(r.refused[0]?.errors.map((e) => e.path), ['sections[0].summary.text', 'sections[0].role', 'sections[0].entities[30]', 'sections[0].citations[100]']);
	assert.deepEqual([r.accepted.sections[0]?.entities.length, r.accepted.sections[0]?.citations.length], [30, 100]);
});
test('marker-not-in-quote, unknown-reference (of this note), unknown-link', () => {
	const r = validateExtraction(
		file({
			sections: [
				section({
					entities: [{ label: 'water table', facet: 'property', quote: 'the water table', link: 'concept:nope' }, { label: 'water table', facet: 'property', quote: 'the water table', link: 'topic:T10120' }],
					citations: [
						{ marker: 'Smith 1999', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-12' },
						{ marker: 'Price et al., 2003', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-99' },
					],
				}),
			],
		}),
		ctx,
	);
	assert.deepEqual(codes(r), ['unknown-link', 'marker-not-in-quote', 'unknown-reference']);
});

test('forbidden-field: an agent does not write ids, status, episode, recorded or source', () => {
	const r = validateExtraction(file({ sections: [section({ status: 'established' })] }), ctx);
	assert.deepEqual(codes(r), ['forbidden-field']);
});

test('works: unknown-work, bad-study-type, quotes searched in all sections of the work, text limits', () => {
	const w = (over: Record<string, unknown>): ExtractionResult => validateExtraction(file({ sections: [], works: [{ work: 'w1', ...over }] }), ctx);
	assert.deepEqual(codes(w({ study_type: { value: 'field-study', quote: 'We monitored water table and soil moisture' }, questions: [{ text: 'How fast?', quote: 'Our objective was to quantify recovery' }], limits: [{ text: 'One site.', quote: 'the water table to within 10 cm' }] })), []);
	assert.deepEqual(codes(validateExtraction(file({ sections: [], works: [{ work: 'nope' }] }), ctx)), ['unknown-work']);
	assert.deepEqual(codes(w({ study_type: { value: 'guess', quote: 'We monitored water table and soil moisture' } })), ['bad-study-type']);
	assert.deepEqual(codes(w({ study_type: { value: 'review', quote: 'mosses and their growth' } })), ['quote-not-found'], 'a section of another work does not count');
	assert.deepEqual(codes(w({ questions: [{ text: Array.from({ length: 61 }, () => 'w').join(' '), quote: 'Our objective was to quantify' }] })), ['too-long']);
	assert.deepEqual(codes(w({ questions: Array.from({ length: 11 }, () => ({ text: 'q', quote: 'Our objective was to quantify' })) })), ['too-long']);
	assert.deepEqual(codes(w({ limits: Array.from({ length: 21 }, () => ({ text: 'q', quote: 'Our objective was to quantify' })) })), ['too-long']);
});

test('the file is refused when more than 20 % of its values are faulty', () => {
	const bad = (n: number): Record<string, unknown> => ({ work: 'w1', questions: Array.from({ length: n }, () => ({ text: 'q', quote: 'not in any section of the work' })) });
	// 2 faulty of 10 = 20 %: not more than 20 %, the rest is stored.
	const fifth = validateExtraction(file({ sections: [], works: [goodWork(8), bad(2)] }), ctx);
	assert.deepEqual([fifth.values, fifth.faultyValues, fifth.refusedWholeFile], [10, 2, false]);
	assert.equal(fifth.accepted.works.length, 1);
	// 3 of 10.
	const three = validateExtraction(file({ sections: [], works: [goodWork(7), bad(3)] }), ctx);
	assert.equal(three.refusedWholeFile, true);
	assert.equal(three.accepted.sections.length + three.accepted.works.length, 0);
});
test('the refusal file lists the errors with their paths, the sections to give again and the date', () => {
	const r = validateExtraction(file({ sections: [thin('s-nothing00000', 'x'), section({ citations: [{ marker: 'Price et al., 2003', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-99' }] }), section({ section: 's-old000000000' })], works: [goodWork(10)] }), ctx);
	const refusal = refusalFile('my-episode.json', r, new Date('2026-11-12T15:04:09.000Z'));
	assert.equal(refusal.schema_version, 4);
	assert.equal(refusal.file, 'my-episode.json');
	assert.equal(refusal.refused_at, '2026-11-12T15:04:09Z');
	assert.equal(refusal.whole_file, false);
	assert.deepEqual(refusal.errors.map((e) => [e.code, e.path]), [['unknown-section', 'sections[0].section'], ['unknown-reference', 'sections[1].citations[0].reference']]);
	assert.deepEqual(refusal.refused, [{ index: 0, section: 's-nothing00000' }, { index: 1, section: 's-aaaaaaaaaaaa', values: ['sections[1].citations[0]'] }]);
	assert.equal(refusal.warnings.length, 1);
});

test('a value may cite by sentence number: at gives the exact sentences, an entity its name in it', () => {
	const r = validateExtraction(
		file({
			sections: [
				section({
					summary: { text: 'Rewetting raised the water table.', at: 'P1' },
					entities: [{ label: 'Water table', facet: 'property', at: 'P1' }, { label: 'moss', facet: 'object', at: 'P2' }],
					citations: [{ marker: 'Price et al., 2003', reference: 'r-12', at: 'P1' }, { marker: 'Price et al., 2003', reference: 'r-12', at: 'P2' }],
				}),
			],
			works: [{ work: 'w1', study_type: { value: 'monitoring', at: 's-bbbbbbbbbbbb#P1' }, questions: [{ text: 'q', at: 'P1' }], limits: [{ text: 'l', at: 's-cccccccccccc#P1' }, { text: 'l', at: 's-aaaaaaaaaaaa#P1-P3' }] }, goodWork(10), goodWork(10)],
		}),
		ctx,
	);
	assert.deepEqual(codes(r), ['label-not-in-sentence', 'marker-not-in-quote', 'unknown-sentence', 'unknown-sentence', 'unknown-sentence']);
	const kept = r.accepted.sections[0];
	assert.equal(kept?.summary?.quote, TEXT.slice(0, TEXT.indexOf('2003).') + 6));
	assert.deepEqual(kept?.entities.map((e) => e.quote), ['water table']);
	assert.equal(kept?.citations.length, 1);
	assert.equal(r.accepted.works[0]?.study_type?.quote, 'We monitored water table and soil moisture at three stations.');
	const both = validateExtraction(file({ sections: [section({ summary: { text: 'S.', at: 'P1', quote: 'the water table' } })], works: [goodWork(10)] }), ctx);
	assert.deepEqual(codes(both).slice(0, 1), ['invalid-value']);
});

test('one comparison everywhere: an entity quoted with its link marks is its label', () => {
	const linked = { ...ctx, sections: new Map([...ctx.sections, ['s-aaaaaaaaaaaa', { work: 'w1', text: `${TEXT} It lies in [[Québec]].` }]]) };
	const r = validateExtraction(file({ sections: [section({ entities: [{ label: 'Québec', facet: 'place', quote: '[[Québec]]' }] })] }), linked);
	assert.deepEqual(codes(r), []);
});
