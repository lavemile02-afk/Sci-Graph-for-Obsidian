import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AcceptedSection } from '../src/core/extraction';
import { acceptEpisode, applyExtraction, deriveWorkSheet, proposedConcepts, reanchor, rejectEpisode, emptySheet, type Sheet, type SheetContext, type WorkText } from '../src/core/sheets';
import { passagesOf } from '../src/ingest/passages';
import { sectionsOf } from '../src/ingest/sections';

const filler = (n: number, w = 'filler'): string => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
const RESULTS = `Rewetting raised the water table to within ten centimetres of the surface two years after rewetting, as observed elsewhere (Price et al., 2003). ${filler(25)}`;
const METHODS = `We monitored the water table and soil moisture every week at three stations over the growing season. ${filler(25, 'meth')}`;
const bodyOf = (results = RESULTS, methods = METHODS): string => `# Results\n\n${results}\n\n# Methods\n\n${methods}\n`;

const textOf = (body: string): WorkText => ({ body, sections: sectionsOf(body), passages: passagesOf(body) });

let counter = 0;
const context = (text: WorkText, trusted = false, at = '2026-11-12T15:00:00Z'): SheetContext => ({
	workText: () => text,
	trusted: () => trusted,
	now: () => new Date(at),
	newId: () => `x-${(counter++).toString(36).padStart(6, '0')}`,
});

const accepted = (text: WorkText, over: Partial<AcceptedSection> = {}): AcceptedSection => ({
	section: (text.sections[0] as { id: string }).id,
	work: 'w1',
	role: 'result',
	summary: { text: 'Rewetting raised the water table.', quote: 'the water table to within ten centimetres of the surface' },
	entities: [{ label: 'water table', facet: 'property', quote: 'the water table' }],
	citations: [{ marker: 'Price et al., 2003', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-12' }],
	...over,
});

const lay = (text: WorkText, episode: string, at: string, over: Partial<AcceptedSection> = {}, work: Map<string, Sheet> = new Map()): Map<string, Sheet> => {
	applyExtraction(work, { sections: [accepted(text, over)], works: [] }, episode, context(text, false, at));
	return work;
};

test('values get ids, suggested status, the episode, the time, and an anchor with the passage of the quote', () => {
	const text = textOf(bodyOf());
	const sheets = lay(text, 'ep-1', '2026-11-12T15:00:00Z');
	const entry = sheets.get('w1')?.sections[(text.sections[0] as { id: string }).id];
	assert.deepEqual(entry?.values.map((v) => v.slot), ['role', 'summary', 'entity', 'citation']);
	for (const v of entry?.values ?? []) {
		assert.match(v.id, /^x-/);
		assert.equal(v.status, 'suggested');
		assert.equal(v.episode, 'ep-1');
		assert.equal(v.recorded, '2026-11-12T15:00:00Z');
	}
	const summary = entry?.values[1];
	assert.equal(summary?.anchor?.exact, 'the water table to within ten centimetres of the surface');
	assert.ok(text.body.includes(`${summary?.anchor?.prefix}${summary?.anchor?.exact}`));
	assert.equal(summary?.anchor?.passage, (text.passages[0] as { id: string }).id);
	assert.equal(entry?.values[0]?.quote, undefined, 'a role has no quote of its own');
	assert.equal(entry?.part, null);
});

test('the anchor of a quote in the second section names the passage of that section', () => {
	const text = textOf(bodyOf());
	const second = text.sections[1] as { id: string };
	const sheets = new Map<string, Sheet>();
	applyExtraction(sheets, { sections: [accepted(text, { section: second.id, entities: [], citations: [], summary: { text: 'Monitoring.', quote: 'every week at three stations' } })], works: [] }, 'ep-1', context(text));
	const anchor = sheets.get('w1')?.sections[second.id]?.values[1]?.anchor;
	assert.equal(anchor?.passage, (text.passages[1] as { id: string }).id);
});

test('with Trust for agents, values arrive established', () => {
	const text = textOf(bodyOf());
	const sheets = new Map<string, Sheet>();
	applyExtraction(sheets, { sections: [accepted(text)], works: [] }, 'ep-1', context(text, true));
	const values = Object.values(sheets.get('w1')?.sections ?? {}).flatMap((s) => s.values);
	assert.ok(values.every((v) => v.status === 'established'));
});

test('work values are stored with their anchors', () => {
	const text = textOf(bodyOf());
	const sheets = new Map<string, Sheet>();
	applyExtraction(sheets, { sections: [], works: [{ work: 'w1', study_type: { value: 'monitoring', quote: 'every week at three stations' }, questions: [{ text: 'Q?', quote: 'two years after rewetting' }], limits: [] }] }, 'ep-1', context(text));
	const values = sheets.get('w1')?.work_values ?? [];
	assert.deepEqual(values.map((v) => [v.slot, v.value]), [['study_type', 'monitoring'], ['question', 'Q?']]);
	assert.equal(values[0]?.anchor?.passage, (text.passages[1] as { id: string }).id);
});

test('review: accept establishes; a newer extraction of the section supersedes the older once accepted', () => {
	const text = textOf(bodyOf());
	const sheets = lay(text, 'ep-old', '2026-11-12T15:00:00Z');
	acceptEpisode(sheets.values(), 'ep-old');
	lay(text, 'ep-new', '2026-11-13T09:00:00Z', { summary: { text: 'A new summary.', quote: 'two years after rewetting' } }, sheets);
	const id = (text.sections[0] as { id: string }).id;
	const status = (episode: string): string[] => (sheets.get('w1')?.sections[id]?.values ?? []).filter((v) => v.episode === episode).map((v) => v.status);
	// Side by side until accepted.
	assert.ok(status('ep-old').every((s) => s === 'established'));
	assert.ok(status('ep-new').every((s) => s === 'suggested'));
	assert.equal(acceptEpisode(sheets.values(), 'ep-new'), 4);
	assert.ok(status('ep-new').every((s) => s === 'established'));
	assert.ok(status('ep-old').every((s) => s === 'superseded'));
});

test('accepting an older episode does not supersede a newer one', () => {
	const text = textOf(bodyOf());
	const sheets = lay(text, 'ep-new', '2026-11-13T09:00:00Z');
	lay(text, 'ep-old', '2026-11-12T15:00:00Z', {}, sheets);
	acceptEpisode(sheets.values(), 'ep-old');
	const values = Object.values(sheets.get('w1')?.sections ?? {}).flatMap((s) => s.values);
	assert.ok(values.filter((v) => v.episode === 'ep-new').every((v) => v.status === 'suggested'));
});

test('review: reject marks the suggested values of the episode rejected, and only those', () => {
	const text = textOf(bodyOf());
	const sheets = lay(text, 'ep-1', '2026-11-12T15:00:00Z');
	lay(text, 'ep-2', '2026-11-13T09:00:00Z', {}, sheets);
	acceptEpisode(sheets.values(), 'ep-2');
	assert.equal(rejectEpisode(sheets.values(), 'ep-1'), 0, 'superseded values are not suggested any more');
	const sheets2 = lay(text, 'ep-3', '2026-11-14T09:00:00Z');
	assert.equal(rejectEpisode(sheets2.values(), 'ep-3'), 4);
});

test('reanchor: a quote found again in a changed section moves there; the others are stale; the section is to fill', () => {
	const text = textOf(bodyOf());
	const sheets = lay(text, 'ep-1', '2026-11-12T15:00:00Z', { entities: [{ label: 'moisture', facet: 'property', quote: 'filler3 filler4 filler5' }] });
	acceptEpisode(sheets.values(), 'ep-1');
	const oldId = (text.sections[0] as { id: string }).id;
	// The results change: the summary sentence stays (and moves with its section id), the filler is rewritten.
	const changed = textOf(bodyOf(`Rewetting raised the water table to within ten centimetres of the surface two years after rewetting, as observed elsewhere (Price et al., 2003). ${filler(25, 'new')}`));
	const { sheet, toFill } = reanchor(sheets.get('w1') as Sheet, changed);
	const newId = (changed.sections[0] as { id: string }).id;
	assert.notEqual(newId, oldId);
	const moved = sheet.sections[newId]?.values ?? [];
	assert.deepEqual(moved.map((v) => v.slot).sort(), ['citation', 'role', 'summary']);
	assert.ok(moved.every((v) => !v.stale && v.status === 'established'));
	assert.ok(changed.body.includes(moved.find((v) => v.slot === 'summary')?.anchor?.exact ?? '#'));
	const left = sheet.sections[oldId]?.values ?? [];
	assert.deepEqual(left.map((v) => [v.slot, v.stale]), [['entity', true]]);
	assert.equal(sheet.sections[oldId]?.path, 'Results');
	// The changed one lost a value: it is to fill again (owner, 2026-11-22), with the methods section, never extracted.
	assert.equal(sheet.sections[newId]?.refill, true);
	assert.deepEqual(toFill, [newId, (changed.sections[1] as { id: string }).id]);
	// An extraction of it clears the mark.
	const again = new Map([['w1', sheet]]);
	applyExtraction(again, { sections: [accepted(changed)], works: [] }, 'ep-2', context(changed));
	assert.equal(again.get('w1')?.sections[newId]?.refill, undefined);
});

test('reanchor: a typo fixed outside every quote keeps the sheet whole and asks no extraction', () => {
	const text = textOf(bodyOf());
	const sheets = lay(text, 'ep-1', '2026-11-12T15:00:00Z');
	const fixed = textOf(bodyOf(RESULTS.replace('filler20', 'filler2O')));
	const { sheet, toFill } = reanchor(sheets.get('w1') as Sheet, fixed);
	const newId = (fixed.sections[0] as { id: string }).id;
	assert.notEqual(newId, (text.sections[0] as { id: string }).id, 'the section changed id');
	assert.equal(sheet.sections[newId]?.values.length, 4);
	assert.equal(sheet.sections[newId]?.refill, undefined);
	assert.ok(!toFill.includes(newId), 'not to fill: nothing is extracted again');
	// A typo inside a quote loses that value: the section is to fill.
	const inQuote = textOf(bodyOf(RESULTS.replace('ten centimetres', 'ten centimeters')));
	const second = reanchor(sheets.get('w1') as Sheet, inQuote);
	assert.ok(second.toFill.includes((inQuote.sections[0] as { id: string }).id));
});

test('reanchor: a section whose text did not change keeps its values and gets fresh anchors', () => {
	const text = textOf(bodyOf());
	const sheets = lay(text, 'ep-1', '2026-11-12T15:00:00Z');
	const { sheet, toFill } = reanchor(sheets.get('w1') as Sheet, text);
	const id = (text.sections[0] as { id: string }).id;
	assert.equal(sheet.sections[id]?.values.length, 4);
	assert.deepEqual(toFill, [(text.sections[1] as { id: string }).id]);
});

test('reanchor: work values follow their quote in any section, else are stale; stale ones come back when found again', () => {
	const text = textOf(bodyOf());
	const sheets = new Map<string, Sheet>();
	applyExtraction(sheets, { sections: [], works: [{ work: 'w1', study_type: { value: 'monitoring', quote: 'every week at three stations' }, questions: [{ text: 'Q?', quote: 'two years after rewetting' }], limits: [] }] }, 'ep-1', context(text));
	const gone = textOf(bodyOf(RESULTS, `We monitored the water table and soil moisture at many places. ${filler(25, 'meth')}`));
	const first = reanchor(sheets.get('w1') as Sheet, gone);
	assert.deepEqual(first.sheet.work_values.map((v) => [v.slot, v.stale]), [['study_type', true], ['question', undefined]]);
	const back = reanchor(first.sheet, text);
	assert.ok(back.sheet.work_values.every((v) => !v.stale));
});

test('the derived sheet groups summaries by role in note order, entities by facet and label, citations by reference', () => {
	const text = textOf(bodyOf());
	const results = text.sections[0] as { id: string };
	const methods = text.sections[1] as { id: string };
	const sheets = lay(text, 'ep-1', '2026-11-12T15:00:00Z', {
		entities: [{ label: 'Water table', facet: 'property', quote: 'the water table' }, { label: 'Bois', facet: 'place', quote: 'two years' }],
	});
	applyExtraction(sheets, { sections: [accepted(text, { section: methods.id, role: 'method', summary: { text: 'Weekly monitoring.', quote: 'every week at three stations' }, entities: [{ label: 'water table', facet: 'property', quote: 'the water table' }], citations: [{ marker: 'Price et al., 2003', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-12' }] })], works: [] }, 'ep-1', context(text, false, '2026-11-12T15:00:01Z'));
	applyExtraction(sheets, { sections: [], works: [{ work: 'w1', study_type: { value: 'monitoring', quote: 'every week at three stations' }, questions: [], limits: [{ text: 'One site.', quote: 'three stations' }] }] }, 'ep-1', context(text));
	acceptEpisode(sheets.values(), 'ep-1');
	// Methods before Results in the order given: the derived sheet follows the order it is given.
	const derived = deriveWorkSheet(sheets.get('w1') as Sheet, [methods.id, results.id]);
	assert.deepEqual(derived.summaries.map((s) => [s.role, s.items.map((i) => i.text)]), [['method', ['Weekly monitoring.']], ['result', ['Rewetting raised the water table.']]]);
	assert.deepEqual(derived.entities.map((e) => [e.facet, e.items.map((i) => [i.label, i.sections.length])]), [['place', [['Bois', 1]]], ['property', [['water table', 2]]]]);
	assert.deepEqual(derived.citations.map((c) => [c.reference, c.count, c.places.map((p) => p.path)]), [['r-12', 2, ['Methods', 'Results']]]);
	assert.equal(derived.study_type, 'monitoring');
	assert.deepEqual(derived.limits, ['One site.']);
});

test('the derived sheet leaves out rejected, superseded and stale values', () => {
	const text = textOf(bodyOf());
	const sheets = lay(text, 'ep-1', '2026-11-12T15:00:00Z');
	rejectEpisode(sheets.values(), 'ep-1');
	assert.deepEqual(deriveWorkSheet(sheets.get('w1') as Sheet).summaries, []);
});

const freeEntity = (work: string, label: string, over: Record<string, unknown> = {}): Sheet => {
	const sheet = emptySheet(work);
	sheet.sections['s-1'] = { path: 'R', part: null, values: [{ id: `x-${work}`, slot: 'entity', label, facet: 'object', quote: 'a b c', episode: 'e', status: 'suggested', recorded: 't', ...over }] };
	return sheet;
};

test('a free label in three works is proposed as a concept, in two it is not', () => {
	const two = [freeEntity('a', 'Peat bog'), freeEntity('b', 'peat bogs')];
	assert.deepEqual(proposedConcepts(two), []);
	const three = [...two, freeEntity('c', 'Peat-bog')];
	const proposals = proposedConcepts(three);
	assert.equal(proposals.length, 1);
	assert.deepEqual(proposals[0]?.works, ['a', 'b', 'c']);
	assert.deepEqual(proposals[0]?.entities.map((e) => e.id), ['x-a', 'x-b', 'x-c']);
	assert.equal(proposals[0]?.key, 'peat bog');
});

test('concept proposals skip linked entities, known concepts, and values that no longer count', () => {
	const base = [freeEntity('a', 'peat bog'), freeEntity('b', 'peat bog')];
	assert.deepEqual(proposedConcepts([...base, freeEntity('c', 'peat bog', { link: 'concept:peat-bog' })]), []);
	assert.deepEqual(proposedConcepts([...base, freeEntity('c', 'peat bog', { status: 'rejected' })]), []);
	assert.deepEqual(proposedConcepts([...base, freeEntity('c', 'peat bog', { stale: true })]), []);
	assert.deepEqual(proposedConcepts([...base, freeEntity('c', 'peat bog')], ['Peat Bogs']), [], 'already a concept');
	assert.equal(proposedConcepts([...base, freeEntity('c', 'peat bog')]).length, 1);
});
