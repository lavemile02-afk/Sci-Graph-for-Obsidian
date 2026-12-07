import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapState, pendingWorks } from '../src/analysis/mapUpdates';
import { changedWorks, PassageIds } from '../src/analysis/passageList';
import type { VectorWork } from '../src/analysis/vectorService';
import { workText } from '../src/analysis/workVectors';
import { GraphIndex } from '../src/core/graphIndex';
import type { Assertion, WorkFile } from '../src/core/model';
import { passagesOf } from '../src/ingest/passages';
import { mapWorks } from '../src/ui/mapWorks';
import { defaultFilters } from '../src/views/graph/graphModel';

const paragraph = (seed: string): string => Array.from({ length: 25 }, (_, i) => `${seed}${i}`).join(' ');
const idsOf = (body: string): string[] => passagesOf(body).map((p) => p.id);

test('changed works are those whose passage ids differ between two lists, a work with none left included', () => {
	const before: PassageIds = new Map([['a', ['1', '2']], ['b', ['3']], ['c', ['4']]]);
	const after: PassageIds = new Map([['a', ['1', '2']], ['b', ['3', '5']], ['d', ['6']]]);
	assert.deepEqual(changedWorks(before, after).sort(), ['b', 'c', 'd']);
	assert.deepEqual(changedWorks(before, before), []);
});

const w = (id: string, note: string | null, title = id): VectorWork => ({ id, title, abstract: '', note });
const old = `# Intro\n\n${paragraph('alpha')}\n`;

function state(works: VectorWork[], notes: Record<string, string>, more: Omit<Partial<MapState>, 'placed'> = {}):MapState & { read: string[]; placed: Set<string> } {
	const read: string[] = [];
	return {
		read,
		works,
		placed: new Set(works.filter((x) => x.id !== 'new').map((x) => x.id)),
		placedTexts: null,
		textKey: (x) => workText(x.title, x.abstract),
		passageWords: 300,
		listedAt: 100,
		listed: async () => new Map([['a', idsOf(old)], ['b', idsOf(old)]]),
		modified: () => 200,
		body: async (note) => {
			read.push(note);
			return notes[note] ?? null;
		},
		pause: async () => undefined,
		...more,
	};
}

test('the works to bring to the map are the ones without a place and the ones whose passages changed', async () => {
	const s = state([w('a', 'A.md'), w('b', 'B.md'), w('new', 'N.md')], { 'A.md': `${old}\n# Results\n\n${paragraph('beta')}\n`, 'B.md': old });
	assert.deepEqual(await pendingWorks(s), ['a', 'new']);
});

test('a note modified only in its properties, or before the passage list, is not a change and is not read again when old', async () => {
	const s = state([w('a', 'A.md'), w('b', 'B.md')], { 'A.md': old, 'B.md': old }, { modified: (note) => (note === 'A.md' ? 200 : 50) });
	assert.deepEqual(await pendingWorks(s), []);
	assert.deepEqual(s.read, ['A.md'], 'the note older than the list was not read');
});

test('without a passage list nothing is said to have changed, and a work with nothing to read is never pending', async () => {
	const s = state([w('a', 'A.md'), { id: 'x', title: '', abstract: '', note: null }], { 'A.md': 'other' }, { listedAt: null });
	s.placed.clear();
	assert.deepEqual(await pendingWorks(s), ['a']);
});

test('a work placed on its title is pending once it has an abstract; a map without the file says nothing', async () => {
	const ghost: VectorWork = { id: 'g', title: 'Title', abstract: 'Found later.', note: null };
	assert.deepEqual(await pendingWorks(state([ghost], {}, { placedTexts: new Map([['g', 'Title']]) })), ['g']);
	assert.deepEqual(await pendingWorks(state([ghost], {}, { placedTexts: new Map([['g', 'Title. Found later.']]) })), []);
	assert.deepEqual(await pendingWorks(state([ghost], {})), []);
});

test('more works than the map can place are still all counted, for the button to say so', async () => {
	const many = Array.from({ length: 2001 }, (_, i) => w(`n${i}`, null));
	const s = state(many, {});
	s.placed.clear();
	assert.equal((await pendingWorks(s)).length, 2001);
});

test('the map holds the works the graph shows, with the graph title or the note name', async () => {
	let n = 0;
	const value = (predicate: string, v: string | number): Assertion => ({ id: `a${++n}`, predicate, value: v, source: 'bibliography', episode: 'ep', status: 'suggested', recorded: 'r' });
	const cite = (to: string): Assertion => ({ id: `a${++n}`, predicate: 'cites', object: `work:${to}`, source: 'bibliography', episode: 'ep', status: 'suggested', recorded: 'r', reference: `r${n}` });
	const work = (id: string, note: string | null, assertions: Assertion[]): WorkFile => ({ schema_version: 3, id, born_in: 'ep', redirect: null, note, external_ids: [], references: [], user_text: '', assertions });
	const index = new GraphIndex();
	index.put(work('a', 'Notes/Alpha paper.md', [cite('g1')]));
	index.put(work('b', 'Notes/B.md', [value('title', 'Bee'), value('abstract', 'About bees.')]));
	index.put(work('g1', null, [value('title', 'Cited')]));
	index.put(work('g2', null, [value('title', 'Cited by nobody')]));
	const works = await mapWorks(index, 'en', defaultFilters(), async () => undefined);
	assert.deepEqual(works.map((x) => x.id).sort(), ['a', 'b', 'g1'], 'the ghost nobody cites is not in the graph, so not on the map');
	assert.equal(works.find((x) => x.id === 'a')?.title, 'Alpha paper');
	assert.equal(works.find((x) => x.id === 'b')?.title, 'Bee');
	assert.equal(works.find((x) => x.id === 'b')?.abstract, 'About bees.');
	// The Map hides the citing works itself: it holds them even when the graph's filter leaves them out (the default).
	index.put(work('c', null, [value('title', 'Citing a note'), cite('b')]));
	assert.ok((await mapWorks(index, 'en', defaultFilters(), async () => undefined)).some((x) => x.id === 'c'));
});
