import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GraphIndex } from '../src/core/graphIndex';
import type { EpisodeFile, WorkFile } from '../src/core/model';
import type { Sheet } from '../src/core/sheets';
import { FileSystem, SciGraphStore } from '../src/core/store';
import type { NoteSource } from '../src/ingest/noteCuts';
import { sectionsOf } from '../src/ingest/sections';
import { ExtractionService } from '../src/sources/extractionService';
import { IndexWriter } from '../src/sources/indexWriter';

const INBOX = '.sci-graph/episodes/inbox';
const filler = (n: number, w = 'filler'): string => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
const para = (sentence: string, tag: string): string => `${sentence} ${filler(25, tag)}`;

const bodies = new Map<string, string>();
const W1 = {
	intro: 'Peatlands store a large share of the carbon held in the soils of the northern hemisphere.',
	results: 'Rewetting raised the water table to within ten centimetres of the surface two years after rewetting, as observed elsewhere (Price et al., 2003).',
	methods: 'We monitored the water table and soil moisture every week at three stations over the growing season.',
	discussion: 'The recovery of the vegetation followed the recovery of the water table with a delay of about one year.',
};
const W2 = {
	results: 'Sphagnum cover returned on the "restored" strips faster than on the bare peat left beside them.',
	methods: 'Quadrats of one square metre were laid along four transects and surveyed in July of each year.',
};
const noteOne = (results = W1.results): string =>
	`# Introduction\n\n${para(W1.intro, 'intro')}\n\n# Results\n\n${para(results, 'res')}\n\n# Methods\n\n${para(W1.methods, 'meth')}\n\n# Discussion\n\n${para(W1.discussion, 'disc')}\n`;
const noteTwo = (): string => `# Results\n\n${para(W2.results, 'sph')}\n\n# Methods\n\n${para(W2.methods, 'quad')}\n`;

const work = (id: string, note: string, over: Partial<WorkFile> = {}): WorkFile => ({
	schema_version: 4, id, born_in: 'ep-reading-note', redirect: null, note, external_ids: [], assertions: [], references: [], user_text: '', ...over,
});

function memory(): FileSystem & { files: Map<string, string> } {
	const files = new Map<string, string>();
	return {
		files,
		exists: (p) => Promise.resolve(files.has(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)) || (p.startsWith('.sci-graph') && !p.endsWith('.jsonl'))),
		read: (p) => Promise.resolve(files.get(p) ?? ''),
		readBinary: () => Promise.resolve(new ArrayBuffer(0)),
		writeBinary: () => Promise.resolve(),
		write: (p, d) => (files.set(p, d), Promise.resolve()),
		replace: (a, b) => (files.set(b, files.get(a) ?? ''), files.delete(a), Promise.resolve()),
		remove: (p) => (files.delete(p), Promise.resolve()),
		mkdir: () => Promise.resolve(),
		list: (p) => Promise.resolve([...files.keys()].filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/'))),
	};
}

function setup(trusted = false) {
	bodies.clear();
	bodies.set('Literature/one.md', noteOne());
	bodies.set('Literature/two.md', noteTwo());
	const fs = memory();
	const store = new SciGraphStore(fs, () => Promise.resolve());
	const index = new GraphIndex();
	index.put(work('w1', 'Literature/one.md', {
		references: [{ id: 'r-1', anchor: { type: 'TextQuoteSelector', exact: 'Price, J. (2003). Hydrology of a bog.', prefix: '', suffix: '' }, parsed: {}, source: 'bibliography', episode: 'ep-reading-bibliography' }],
		assertions: [{ id: 'a-1', predicate: 'cites', object: 'work:w2', source: 'bibliography', episode: 'ep-reading-bibliography', status: 'established', recorded: '2026-01-01T00:00:00Z', reference: 'r-1' }],
	}));
	index.put(work('w2', 'Literature/two.md'));
	let version = 1;
	const notes: NoteSource = {
		notes: () => [{ work: 'w1', path: 'Literature/one.md', version: `${version}:a` }, { work: 'w2', path: 'Literature/two.md', version: `${version}:b` }],
		body: (path) => Promise.resolve(bodies.get(path) ?? null),
	};
	let clock = Date.parse('2026-11-20T10:00:00Z');
	let seed = 7;
	const random = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	const start = (): ExtractionService => new ExtractionService(store, {
		index, notes, trusted: () => trusted, passageWords: () => Promise.resolve(300), now: () => new Date((clock += 1000)), random, changed: () => undefined,
	}, () => Promise.resolve());
	const service = start();
	const writer = new IndexWriter(store, notes, service.cuts, index, () => service.sheets, () => Promise.resolve(300), () => Promise.resolve());
	return { fs, store, index, service, writer, start, bump: () => version++ };
}

const idOf = (body: string, path: string): string => (sectionsOf(body).find((s) => s.path === path) as { id: string }).id;
const summary = (quote: string): { text: string; quote: string } => ({ text: 'A short summary of the section.', quote });

const goodFile = (): Record<string, unknown> => ({
	schema_version: 4,
	source: 'agent',
	kind: 'extraction',
	model: 'test-model',
	instructions: 'Extract the sections.',
	sections: [
		{
			section: idOf(noteOne(), 'Results'), role: 'result', summary: summary('the water table to within ten centimetres of the surface'),
			entities: [{ label: 'water table', facet: 'property', quote: 'raised the water table to within' }],
			citations: [{ marker: 'Price et al., 2003', quote: 'as observed elsewhere (Price et al., 2003)', reference: 'r-1' }],
		},
		{ section: idOf(noteOne(), 'Methods'), role: 'method', summary: summary('monitored the water table and soil moisture every week') },
		{ section: idOf(noteOne(), 'Discussion'), role: 'interpretation', summary: summary('followed the recovery of the water table with a delay') },
		// Curly quotes where the note has straight ones: they match after typography is reduced.
		{ section: idOf(noteTwo(), 'Results'), role: 'result', summary: summary('on the “restored” strips faster than on the bare peat') },
		// A quote the note does not hold.
		{ section: idOf(noteTwo(), 'Methods'), role: 'method', summary: summary('Quadrats of two hectares were laid along nine transects') },
	],
});

const put = (fs: { files: Map<string, string> }, name: string, json: unknown): void => void fs.files.set(`${INBOX}/${name}`, typeof json === 'string' ? json : JSON.stringify(json));
const json = <T>(fs: { files: Map<string, string> }, path: string): T => JSON.parse(fs.files.get(path) ?? 'null') as T;
const episodes = (fs: { files: Map<string, string> }): EpisodeFile[] => [...fs.files.entries()].filter(([k]) => /^\.sci-graph\/episodes\/ep-[^/]*\.json$/.test(k)).map(([, v]) => JSON.parse(v) as EpisodeFile);

test('a file with one bad section in five is stored, and the bad section is listed in a refusal next to it', async () => {
	const { fs, service } = setup();
	put(fs, 'batch.json', goodFile());
	assert.equal(await service.pollInbox(), 1);

	const [episode] = episodes(fs);
	assert.equal(episodes(fs).length, 1);
	assert.equal(episode?.kind, 'extraction');
	assert.equal(episode?.source, 'agent');
	assert.equal(episode?.model, 'test-model');
	assert.equal(episode?.instructions, 'Extract the sections.');
	assert.ok((episode?.additions.length ?? 0) > 0 && episode?.additions.every((a) => a.kind === 'sheet-value'));
	assert.equal(episode?.counts.assertions, episode?.additions.length);

	const sheet = json<Sheet>(fs, '.sci-graph/sheets/w1.json');
	const results = sheet.sections[idOf(noteOne(), 'Results')];
	assert.deepEqual(results?.values.map((v) => v.slot), ['role', 'summary', 'entity', 'citation']);
	const summaryValue = results?.values[1];
	assert.equal(summaryValue?.anchor?.exact, 'the water table to within ten centimetres of the surface');
	assert.ok(noteOne().includes(`${summaryValue?.anchor?.prefix}${summaryValue?.anchor?.exact}`));
	assert.equal(summaryValue?.status, 'suggested');
	assert.equal(summaryValue?.episode, episode?.id);

	const second = json<Sheet>(fs, '.sci-graph/sheets/w2.json');
	const curly = second.sections[idOf(noteTwo(), 'Results')]?.values.find((v) => v.slot === 'summary');
	assert.equal(curly?.anchor?.exact, 'on the "restored" strips faster than on the bare peat', 'the anchor is the text of the note, not the typography of the quote');
	assert.equal(second.sections[idOf(noteTwo(), 'Methods')], undefined);

	assert.equal(fs.files.has(`${INBOX}/batch.json`), false, 'a stored file leaves the inbox');
	const refusal = json<{ whole_file: boolean; errors: { code: string }[]; refused: { section?: string }[] }>(fs, `${INBOX}/batch.refused.json`);
	assert.equal(refusal.whole_file, false);
	assert.deepEqual(refusal.errors.map((e) => e.code), ['quote-not-found', 'missing-quote'], 'the summary, and the role it justifies');
	assert.deepEqual(refusal.refused.map((r) => r.section), [idOf(noteTwo(), 'Methods')]);
	assert.equal(service.proposals().length, 0);
});

test('a file stays in the inbox while a sheet it filled cannot be written, and the sheet is written at the next saving', async () => {
	const { fs, service } = setup();
	const replace = fs.replace.bind(fs);
	fs.replace = (a, b) => (b.endsWith('sheets/w2.json') ? Promise.reject(new Error('locked')) : replace(a, b));
	put(fs, 'batch.json', goodFile());
	const error = console.error;
	console.error = () => undefined;
	try {
		await service.pollInbox();
	} finally {
		console.error = error;
	}
	assert.ok(fs.files.has(`${INBOX}/batch.json`));
	assert.equal(fs.files.has('.sci-graph/sheets/w2.json'), false);
	fs.replace = replace;
	assert.equal(await service.saveSheets(), true);
	assert.ok(fs.files.has('.sci-graph/sheets/w2.json'));
});

test('a file kept for a sheet that could not be written is laid once, even after a restart', async () => {
	const { fs, service, start } = setup();
	const replace = fs.replace.bind(fs);
	fs.replace = (a, b) => (b.endsWith('sheets/w2.json') ? Promise.reject(new Error('locked')) : replace(a, b));
	put(fs, 'batch.json', goodFile());
	const error = console.error;
	console.error = () => undefined;
	const restart = async (): Promise<ExtractionService> => {
		const next = start();
		await next.load();
		await next.pollInbox();
		return next;
	};
	try {
		await service.pollInbox();
		// Still locked after a restart: the file stays and its refusal names the sheet.
		await restart();
		assert.ok(fs.files.has(`${INBOX}/batch.json`));
		assert.ok(json<{ errors: { code: string; path: string }[] }>(fs, `${INBOX}/batch.refused.json`).errors.some((e) => e.code === 'unwritable-sheet' && e.path === 'sheets/w2.json'));
	} finally {
		console.error = error;
	}
	const ids = (path: string): string[] => Object.values(json<Sheet>(fs, path).sections).flatMap((s) => s.values.map((v) => v.id));
	const once = ids('.sci-graph/sheets/w1.json');
	fs.replace = replace;
	await restart();
	assert.deepEqual(ids('.sci-graph/sheets/w1.json'), once, 'the sheet already written gets nothing twice');
	assert.equal(ids('.sci-graph/sheets/w2.json').length, 2, 'the role and the summary of its one good section');
	assert.equal(episodes(fs).length, 1);
	assert.equal(episodes(fs)[0]?.additions.length, once.length + 2);
	assert.equal(fs.files.has(`${INBOX}/batch.json`), false);
});

test('a file with more than a fifth of bad sections is refused whole and kept, and is not read again until it changes', async () => {
	const { fs, service } = setup();
	const file = goodFile();
	file.sections = (file.sections as Record<string, unknown>[]).map((s, i) => (i < 2 ? s : { ...s, summary: summary('a sentence that is nowhere in the notes') }));
	put(fs, 'bad.json', file);
	assert.equal(await service.pollInbox(), 1);
	assert.equal(episodes(fs).length, 0);
	assert.equal([...fs.files.keys()].some((k) => k.startsWith('.sci-graph/sheets/')), false);
	assert.ok(fs.files.has(`${INBOX}/bad.json`));
	assert.equal(json<{ whole_file: boolean }>(fs, `${INBOX}/bad.refused.json`).whole_file, true);
	assert.equal(await service.pollInbox(), 0);

	// A corrected file under the same name replaces the refusal.
	put(fs, 'bad.json', goodFile());
	assert.equal(await service.pollInbox(), 1);
	assert.equal(episodes(fs).length, 1);
});

test('a file that is not an extraction is refused with its own code', async () => {
	const { fs, service } = setup();
	put(fs, 'adds.json', { schema_version: 4, source: 'agent', model: 'm', additions: [] });
	put(fs, 'broken.json', '{ not json');
	await service.pollInbox();
	assert.equal(json<{ errors: { code: string }[] }>(fs, `${INBOX}/adds.refused.json`).errors[0]?.code, 'unsupported-kind');
	assert.equal(json<{ errors: { code: string }[] }>(fs, `${INBOX}/broken.refused.json`).errors[0]?.code, 'invalid-json');
	assert.ok(fs.files.has(`${INBOX}/adds.json`));
});

test('accepting, rejecting, undoing and restoring an episode go to the values of the sheets', async () => {
	const { fs, service } = setup();
	put(fs, 'batch.json', goodFile());
	await service.pollInbox();
	const [stored] = episodes(fs) as [EpisodeFile];
	const statuses = (): string[] => [...new Set([...service.sheets.values()].flatMap((s) => Object.values(s.sections).flatMap((e) => e.values.map((v) => v.status))))];
	const tally = (): number => service.tallies(new Map()).get(stored.id)?.suggested ?? 0;
	assert.equal(tally(), stored.additions.length);
	assert.match(service.summary(stored), /^test-model: 2 works, 4 sections, \d+ values\.$/);

	await service.review(stored, 'accepted');
	assert.deepEqual(statuses(), ['established']);
	assert.equal(json<EpisodeFile>(fs, `.sci-graph/episodes/${stored.id}.json`).review?.state, 'accepted');
	assert.equal(json<Sheet>(fs, '.sci-graph/sheets/w1.json').sections[idOf(noteOne(), 'Results')]?.values[0]?.status, 'established');

	await service.undo(stored);
	assert.equal(service.sheets.size, 0);
	assert.equal([...fs.files.keys()].some((k) => k.startsWith('.sci-graph/sheets/')), false, 'a sheet left empty leaves no file');
	const undone = json<EpisodeFile>(fs, `.sci-graph/episodes/${stored.id}.json`);
	assert.equal(undone.review?.state, 'undone');
	assert.equal(undone.undone?.length, stored.additions.length);

	await service.restore(undone);
	assert.equal(service.sheets.size, 2);
	assert.deepEqual(statuses(), ['established']);
	assert.equal(undone.undone, null);
	assert.ok(fs.files.has('.sci-graph/sheets/w2.json'));

	// What was accepted stays accepted: rejecting an episode only judges what is still suggested.
	await service.review(undone, 'rejected');
	assert.deepEqual(statuses(), ['established']);
});

test('rejecting an episode rejects its suggested values, and the file of the episode says so', async () => {
	const { fs, service } = setup();
	put(fs, 'batch.json', goodFile());
	await service.pollInbox();
	const [stored] = episodes(fs) as [EpisodeFile];
	await service.review(stored, 'rejected');
	const values = [...service.sheets.values()].flatMap((s) => Object.values(s.sections).flatMap((e) => e.values));
	assert.ok(values.length > 0 && values.every((v) => v.status === 'rejected'));
	assert.equal(json<EpisodeFile>(fs, `.sci-graph/episodes/${stored.id}.json`).review?.state, 'rejected');
	assert.equal(service.tallies(new Map()).get(stored.id)?.rejected, values.length);
});

test('Trust for agents makes the values arrive established', async () => {
	const { fs, service } = setup(true);
	put(fs, 'batch.json', goodFile());
	await service.pollInbox();
	assert.ok([...service.sheets.values()].every((s) => Object.values(s.sections).every((e) => e.values.every((v) => v.status === 'established'))));
});

test('a note that changed re-anchors its sheet: a moved quote follows its section, a lost one is marked stale', async () => {
	const { fs, service, bump } = setup();
	put(fs, 'batch.json', goodFile());
	await service.pollInbox();
	const before = idOf(noteOne(), 'Results');

	// The section grows by a sentence: its id changes, its quotes are still there.
	const grown = noteOne(`${W1.results} A further sentence was added to the section.`);
	bodies.set('Literature/one.md', grown);
	bump();
	await service.noteRead('w1', grown);
	const after = idOf(grown, 'Results');
	assert.notEqual(after, before);
	const sheet = json<Sheet>(fs, '.sci-graph/sheets/w1.json');
	assert.equal(sheet.sections[before], undefined);
	assert.deepEqual(sheet.sections[after]?.values.map((v) => v.slot), ['role', 'summary', 'entity', 'citation']);
	assert.equal(sheet.sections[after]?.values.some((v) => v.stale), false);

	// The quoted sentences go: the values are kept and marked stale.
	const rewritten = noteOne('Nothing of the earlier sentences is left in this section any more, as the authors rewrote it.');
	bodies.set('Literature/one.md', rewritten);
	bump();
	await service.noteRead('w1', rewritten);
	const stale = json<Sheet>(fs, '.sci-graph/sheets/w1.json').sections[after];
	assert.ok(stale && stale.values.every((v) => v.stale === true));
});

test('the index files carry the section ids, the episode that filled each section, and are written again only when their content changes', async () => {
	const { fs, service, writer } = setup();
	const written = await writer.write();
	assert.deepEqual(written, ['sections.jsonl', 'references.jsonl', 'passages.jsonl']);
	const rows = (name: string): Record<string, unknown>[] => (fs.files.get(`.sci-graph/index/${name}`) ?? '').split('\n').filter((l) => l).map((l) => JSON.parse(l) as Record<string, unknown>);
	assert.equal(rows('sections.jsonl').length, 6);
	assert.ok(rows('sections.jsonl').every((s) => s.extracted === null));
	assert.deepEqual(rows('references.jsonl'), [{ work: 'w1', reference: 'r-1', text: 'Price, J. (2003). Hydrology of a bog.', target: 'w2' }]);
	const passageRows = rows('passages.jsonl');
	assert.equal(passageRows.length, 6);
	const sectionIds = new Set(rows('sections.jsonl').map((s) => s.id));
	assert.ok(passageRows.every((p) => sectionIds.has(p.section as string)));
	const resultsRow = rows('sections.jsonl').find((s) => s.id === idOf(noteOne(), 'Results'));
	assert.equal((resultsRow?.passages as string[]).length, 1);
	assert.equal(resultsRow?.part, null);
	assert.equal(typeof resultsRow?.text, 'string');

	assert.deepEqual(await writer.write(), [], 'nothing changed: nothing is written');
	fs.files.delete('.sci-graph/index/passages.jsonl');
	assert.deepEqual(await writer.write(), ['passages.jsonl'], 'a file removed is made again');

	put(fs, 'batch.json', goodFile());
	await service.pollInbox();
	const [stored] = episodes(fs) as [EpisodeFile];
	assert.deepEqual(await writer.write(), ['sections.jsonl']);
	const extracted = Object.fromEntries(rows('sections.jsonl').map((s) => [s.id as string, s.extracted]));
	assert.equal(extracted[idOf(noteOne(), 'Results')], stored.id);
	assert.equal(extracted[idOf(noteOne(), 'Introduction')], null);
	assert.equal(extracted[idOf(noteTwo(), 'Methods')], null, 'a refused section is still to fill');

	// A rejected episode no longer counts: its sections are to fill again.
	await service.review(stored, 'rejected');
	await writer.write();
	assert.ok(rows('sections.jsonl').every((s) => s.extracted === null));
});

test('a typo fixed in an extracted section, outside its quotes, asks no extraction again in the index', async () => {
	const { fs, service, writer, bump } = setup();
	put(fs, 'batch.json', goodFile());
	await service.pollInbox();
	const [stored] = episodes(fs) as [EpisodeFile];
	await writer.write();
	const rows = (): Record<string, unknown>[] => (fs.files.get('.sci-graph/index/sections.jsonl') ?? '').split('\n').filter((l) => l).map((l) => JSON.parse(l) as Record<string, unknown>);
	const toFill = (): string[] => rows().filter((s) => s.extracted === null).map((s) => s.path as string).sort();
	const before = toFill();
	// The filler after the quoted sentence of Results gets a typo, then its fix: the quotes are untouched.
	const typo = noteOne().replace('res3 ', 'res3x ');
	bodies.set('Literature/one.md', typo);
	bump();
	await service.noteRead('w1', typo);
	await writer.write();
	const results = rows().find((s) => s.path === 'Results' && s.work === 'w1');
	assert.notEqual(results?.id, idOf(noteOne(), 'Results'), 'the section changed id');
	assert.equal(results?.extracted, stored.id, 'its sheet followed it');
	assert.deepEqual(toFill(), before, 'no section more to fill: the night run extracts nothing again');
});
