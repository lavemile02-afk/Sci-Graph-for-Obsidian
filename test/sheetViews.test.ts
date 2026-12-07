import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptProposal } from '../src/core/conceptProposals';
import type { AcceptedSection } from '../src/core/extraction';
import { decideValue, valuesOfEpisode } from '../src/core/sheetReview';
import { citedInText, groupValues, quoteInPassage, sampleOf, sectionLine, sheetPanel, type RowLookups } from '../src/core/sheetViews';
import { acceptEpisode, applyExtraction, proposedConcepts, type Sheet, type SheetContext, type WorkText } from '../src/core/sheets';
import { passagesOf } from '../src/ingest/passages';
import { sectionsOf } from '../src/ingest/sections';

const filler = (n: number, w = 'filler'): string => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
const RESULTS = `Rewetting raised the water table to within ten centimetres of the surface two years after rewetting, as observed elsewhere (Price et al., 2003). ${filler(25)}`;
const METHODS = `We monitored the water table and soil moisture every week at three stations over the growing season (Price et al., 2003). ${filler(25, 'meth')}`;
const body = `# Results\n\n${RESULTS}\n\n# Methods\n\n${METHODS}\n`;
const text: WorkText = { body, sections: sectionsOf(body), passages: passagesOf(body) };
const results = text.sections[0] as { id: string; path: string };
const methods = text.sections[1] as { id: string; path: string };

let counter = 0;
const context = (at: string): SheetContext => ({ workText: () => text, trusted: () => false, now: () => new Date(at), newId: () => `x-${(counter++).toString(36).padStart(6, '0')}` });

const section = (id: string, over: Partial<AcceptedSection>): AcceptedSection => ({
	section: id,
	work: 'w1',
	role: 'result',
	summary: { text: 'Rewetting raised the water table.', quote: 'the water table to within ten centimetres of the surface' },
	entities: [{ label: 'water table', facet: 'property', quote: 'the water table' }],
	citations: [{ marker: 'Price et al., 2003', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-12' }],
	...over,
});

/** A sheet with a section of Results and one of Methods, laid by one episode. */
function laid(episode = 'ep-1'): Map<string, Sheet> {
	const sheets = new Map<string, Sheet>();
	const methods2 = section(methods.id, {
		role: 'method',
		summary: { text: 'Weekly monitoring.', quote: 'every week at three stations' },
		entities: [{ label: 'Water Table', facet: 'property', quote: 'the water table' }, { label: 'Bois-des-Bel', facet: 'place', quote: 'three stations' }],
		citations: [{ marker: 'Price et al., 2003', quote: 'growing season (Price et al., 2003)', reference: 'r-12' }],
	});
	// The note order is Results then Methods; the agent gave Methods first.
	applyExtraction(sheets, { sections: [methods2, section(results.id, {})], works: [{ work: 'w1', study_type: { value: 'monitoring', quote: 'every week at three stations' }, questions: [{ text: 'How fast?', quote: 'two years after rewetting' }], limits: [] }] }, episode, context('2026-11-12T15:00:00Z'));
	return sheets;
}

const lookups: RowLookups = {
	workLabel: (work) => `Label of ${work}`,
	sectionPath: (_work, id) => (id === results.id ? 'Results' : 'Methods'),
	referenceText: (_work, reference) => (reference === 'r-12' ? 'Price, J. (2003). Hydrology.' : null),
	passageText: (_work, passage) => text.passages.find((p) => p.id === passage)?.text ?? null,
};

test('a quote is shown inside its passage, found through typography', () => {
	const context = quoteInPassage('Before the “water table” after the quote, and more words follow.', '"water table"');
	assert.equal(context.hit, '“water table”');
	assert.equal(context.before, 'Before the ');
	assert.ok(context.after.startsWith(' after'));
	assert.deepEqual(quoteInPassage('Something else.', 'not here at all'), { before: '', hit: 'not here at all', after: '' });
	const long = `${'a '.repeat(200)}the quote here ${'b '.repeat(200)}`;
	const cut = quoteInPassage(long, 'the quote here');
	assert.ok(cut.before.startsWith('…') && cut.after.endsWith('…'));
});

test('the values of an episode are grouped by work then section, in the order of the slots, with the reference text', () => {
	const sheets = laid();
	const groups = groupValues(valuesOfEpisode(sheets.values(), 'ep-1'), lookups);
	assert.equal(groups.length, 1);
	assert.equal(groups[0]?.label, 'Label of w1');
	assert.deepEqual(groups[0]?.sections.map((s) => s.path), ['Methods', 'Results', 'The work as a whole']);
	const methodsRows = groups[0]?.sections[0]?.rows ?? [];
	assert.deepEqual(methodsRows.map((r) => r.slot), ['Role', 'Summary', 'Entity', 'Entity', 'Citation']);
	assert.equal(methodsRows[0]?.text, 'method');
	assert.equal(methodsRows[3]?.text, 'Bois-des-Bel (place)');
	assert.equal(methodsRows[4]?.text, 'Price et al., 2003 → Price, J. (2003). Hydrology.');
	const summary = methodsRows[1];
	assert.equal(summary?.context?.hit, 'every week at three stations');
	assert.ok(summary?.context?.before.length);
	assert.equal(methodsRows[0]?.quote, null, 'a role has no quote');
	assert.equal(methodsRows[0]?.context, null);
	assert.deepEqual(groups[0]?.sections[2]?.rows.map((r) => r.slot), ['Study type', 'Question']);
});

test('a sample takes whole sections of suggested values, and nothing already decided', () => {
	const sheets = laid();
	const placed = valuesOfEpisode(sheets.values(), 'ep-1');
	const one = sampleOf(placed, 1, () => 0);
	assert.equal(new Set(one.map((p) => p.section)).size, 1);
	const section0 = one[0]?.section;
	assert.equal(one.length, placed.filter((p) => p.section === section0).length, 'the section comes whole');
	assert.equal(sampleOf(placed, 10, () => 0.5).length, placed.length);
	acceptEpisode(sheets.values(), 'ep-1');
	assert.deepEqual(sampleOf(valuesOfEpisode(sheets.values(), 'ep-1'), 10, () => 0), []);
});

test('one value is decided on its own, and a superseded one is not decided again', () => {
	const sheets = laid();
	const [first, second] = valuesOfEpisode(sheets.values(), 'ep-1');
	assert.equal(decideValue(sheets.values(), (first as { value: { id: string } }).value.id, 'established'), 'w1');
	assert.equal(decideValue(sheets.values(), (second as { value: { id: string } }).value.id, 'rejected'), 'w1');
	assert.deepEqual([first?.value.status, second?.value.status], ['established', 'rejected']);
	const others = valuesOfEpisode(sheets.values(), 'ep-1').filter((p) => p.value.status === 'suggested');
	assert.equal(others.length, valuesOfEpisode(sheets.values(), 'ep-1').length - 2, 'the rest waits');
	(first as { value: { status: string } }).value.status = 'superseded';
	assert.equal(decideValue(sheets.values(), (first as { value: { id: string } }).value.id, 'rejected'), null);
	assert.equal(decideValue(sheets.values(), 'x-nothing', 'rejected'), null);
});

test('the panel reads the sections in the order of the note and marks what is established', () => {
	const sheets = laid();
	const sheet = sheets.get('w1') as Sheet;
	const panel = sheetPanel(sheet, text.sections.map((s) => s.id));
	assert.deepEqual(panel?.summaries.map((s) => [s.role, s.items[0]?.path]), [['method', 'Methods'], ['result', 'Results']]);
	assert.equal(panel?.studyType?.text, 'monitoring');
	assert.deepEqual(panel?.questions.map((q) => q.text), ['How fast?']);
	assert.equal(panel?.studyType?.established, false);
	// Entities by facet; "water table" and "Water Table" are one line.
	assert.deepEqual(panel?.entities.map((e) => [e.facet, e.items.map((i) => i.text)]), [['place', ['Bois-des-Bel']], ['property', ['water table']]]);
	acceptEpisode(sheets.values(), 'ep-1');
	assert.equal(sheetPanel(sheet, [])?.studyType?.established, true);
	assert.ok(sheetPanel(sheet, [])?.entities.every((e) => e.items.every((i) => i.established)));
});

test('an entity of a label is established only when all its values are', () => {
	const sheet = laid().get('w1') as Sheet;
	const waterTables = Object.values(sheet.sections).flatMap((s) => s.values).filter((v) => v.slot === 'entity' && v.label?.toLowerCase() === 'water table');
	assert.equal(waterTables.length, 2);
	(waterTables[0] as { status: string }).status = 'established';
	const line = sheetPanel(sheet, [])?.entities.find((e) => e.facet === 'property')?.items[0];
	assert.equal(line?.established, false);
});

test('the panel leaves out what is stale or rejected, and is null for a work with nothing', () => {
	const sheet = laid().get('w1') as Sheet;
	for (const s of Object.values(sheet.sections)) for (const v of s.values) v.status = 'rejected';
	for (const v of sheet.work_values) v.stale = true;
	assert.equal(sheetPanel(sheet, []), null);
});

test('where a reference is cited in the text: by section, with counts, suggested values counting', () => {
	const sheet = laid().get('w1') as Sheet;
	const panel = sheetPanel(sheet, text.sections.map((s) => s.id));
	assert.deepEqual(panel?.citedIn.get('r-12'), [{ path: 'Results', count: 1 }, { path: 'Methods', count: 1 }]);
	assert.equal(panel?.citedIn.get('r-1'), undefined);
	assert.equal(citedInText([{ path: 'Results > Water table', count: 3 }, { path: 'Methods', count: 1 }]), 'cited in Results > Water table (3 times), Methods (1 time)');
});

test('the line under a search result: the role and summary of a section that counts', () => {
	const sheet = laid().get('w1') as Sheet;
	assert.deepEqual(sectionLine(sheet, methods.id), { role: 'method', summary: 'Weekly monitoring.' });
	assert.equal(sectionLine(sheet, 's-unknown'), null);
	for (const v of sheet.sections[methods.id]?.values ?? []) v.status = 'rejected';
	assert.equal(sectionLine(sheet, methods.id), null);
});

// --- Proposed concepts -----------------------------------------------------------------------------------------

const free = (work: string, label: string): Sheet => ({
	schema_version: 4,
	work,
	sections: { 's-1': { path: 'Results', part: null, values: [{ id: `x-${work}`, slot: 'entity', label, facet: 'object', quote: 'peat bog', episode: 'ep-1', status: 'suggested', recorded: '2026-11-12T15:00:00Z' }] } },
	work_values: [],
});

test('accepting a proposal makes the concept and links the entities that carried the label', () => {
	const sheets = new Map([free('a', 'peat bog'), free('b', 'Peat Bogs'), free('c', 'peat bog')].map((s) => [s.work, s]));
	const [proposal] = proposedConcepts(sheets.values());
	assert.ok(proposal);
	const accepted = acceptProposal(sheets, proposal);
	assert.equal(accepted.id, 'peat-bog');
	assert.equal(accepted.entity.label, 'peat bog', 'the spelling seen most often');
	assert.deepEqual(accepted.entity.external_ids, []);
	assert.deepEqual(accepted.works.sort(), ['a', 'b', 'c']);
	for (const sheet of sheets.values()) assert.equal(sheet.sections['s-1']?.values[0]?.link, 'concept:peat-bog');
	assert.deepEqual(proposedConcepts(sheets.values()), [], 'linked entities are no longer free labels');
});

test('a proposal does not overwrite a link the entity has since got', () => {
	const sheets = new Map([free('a', 'peat bog'), free('b', 'peat bog'), free('c', 'peat bog')].map((s) => [s.work, s]));
	const [proposal] = proposedConcepts(sheets.values());
	const value = sheets.get('b')?.sections['s-1']?.values[0];
	if (value) value.link = 'concept:bog';
	const accepted = acceptProposal(sheets, proposal as NonNullable<typeof proposal>);
	assert.deepEqual(accepted.works.sort(), ['a', 'c']);
	assert.equal(value?.link, 'concept:bog');
});

test('a refused proposal does not come back', () => {
	const sheets = [free('a', 'peat bog'), free('b', 'peat bog'), free('c', 'peat bog')];
	const [proposal] = proposedConcepts(sheets);
	assert.deepEqual(proposedConcepts(sheets, [], [(proposal as NonNullable<typeof proposal>).key]), []);
	assert.equal(proposedConcepts(sheets, [], ['another key']).length, 1);
});
