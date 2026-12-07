import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphIndex } from '../src/core/graphIndex';
import { shardOf, storedWork } from '../src/core/ghosts';
import { EpisodeFile, WorkFile } from '../src/core/model';
import { citedByText, displayedText } from '../src/core/priority';
import { citationLinks } from '../src/ingest/citationLinks';
import { Corpus, NoteInput } from '../src/ingest/corpus';
import { Fetcher, CatalogueLimitError, CatalogueOfflineError, retryAfterMs } from '../src/sources/catalogueHttp';
import { catalogues } from '../src/sources/catalogue';
import { applyRecords, workOfRecord } from '../src/sources/catalogueApply';
import { CatalogueService } from '../src/sources/catalogueService';
import { upToDateState } from '../src/sources/catalogueState';
import { memoryCatalogueFiles } from './catalogueFakes';
import { CrossrefClient, plainAbstract, valuesOfCrossref } from '../src/sources/crossrefClient';
import { reviewEpisode, statementsOf, tallyEpisodes, undoEpisode, restoreKept } from '../src/sources/episodeReview';
import { OpenAlexClient } from '../src/sources/openalexClient';

const DOI = '10.1000/note-1';
const noSleep = (): Promise<void> => Promise.resolve();

const note = (name: string, doi: string, entries: string[] = []): NoteInput => ({
	path: `Documents/${name}.md`,
	text: `---\nDOI: ${doi}\n---\n# ${name}\n\n# References\n\n${entries.join('\n\n')}\n`,
	frontmatter: { DOI: doi, title: `Title of ${name}`, author: ['Price, J.'], issued: 2003 },
});

function corpusOf(notes: NoteInput[], options: ConstructorParameters<typeof Corpus>[1] = {}): Corpus {
	const corpus = new Corpus(new GraphIndex(), options);
	for (const n of notes) corpus.readNote(n);
	for (const n of notes) corpus.linkNote(n);
	return corpus;
}

interface Route {
	test: RegExp;
	answer: (url: string) => { status?: number; json?: unknown; text?: string; headers?: Record<string, string> };
}

const server = (routes: Route[]) => {
	const asked: string[] = [];
	const fetcher: Fetcher = (request) => {
		asked.push(request.url);
		const route = routes.find((r) => r.test.test(decodeURIComponent(request.url)));
		if (!route) return Promise.resolve({ status: 404, text: '', json: null });
		const a = route.answer(decodeURIComponent(request.url));
		return Promise.resolve({ status: a.status ?? 200, text: a.text ?? '', json: a.json ?? null, headers: a.headers ?? {} });
	};
	return { asked, fetcher };
};

const memoryFiles = memoryCatalogueFiles;

const raw = (id: string, doi: string | null, title: string, references: string[] = []) => ({
	id: `https://openalex.org/${id}`,
	doi: doi ? `https://doi.org/${doi}` : null,
	display_name: title,
	publication_year: 2010,
	authorships: [{ author: { display_name: 'Ann Lee' } }],
	primary_location: { source: { display_name: 'Peat' } },
	referenced_works: references.map((r) => `https://openalex.org/${r}`),
	cited_by_count: 7,
});

const COST = { 'x-ratelimit-cost-usd': '0.0001', 'x-ratelimit-remaining-usd': '0.05', 'x-ratelimit-limit-usd': '0.1' };

function openAlexServer() {
	return server([
		{ test: /filter=doi:10\.1000\/note-1/, answer: () => ({ json: { results: [raw('W1', DOI, 'Title of A', ['W2', 'W404'])] }, headers: COST }) },
		{ test: /filter=openalex_id:/, answer: () => ({ json: { results: [raw('W2', '10.1000/cited', 'A cited work')] }, headers: COST }) },
		// Two hundred works on the first page, one on the second: by page number, as OpenAlex allows without a key.
		{ test: /filter=cites:W1/, answer: (url) => ({ json: url.includes('page=1') ? { meta: { count: 201 }, results: [raw('W3', null, 'A citing work'), ...Array.from({ length: 199 }, (_, i) => raw(`WP${i}`, null, `Citing work ${i}`))] } : { meta: { count: 201 }, results: [raw('W4', null, 'Another citing work')] }, headers: COST }) },
	]);
}

function service(corpus: Corpus, fetcher: Fetcher, files = memoryFiles()) {
	const { openalex, crossref, semanticScholar } = catalogues(fetcher, () => ({ email: '', apiKey: '' }), () => Date.UTC(2026, 10, 9, 12), noSleep);
	return { service: new CatalogueService(corpus, openalex, crossref, semanticScholar, files, () => new Date(Date.UTC(2026, 10, 9, 12)), noSleep), files };
}

test('a used-up budget and Retry-After stop the requests for as long as they say', async () => {
	const now = Date.UTC(2026, 10, 5, 15);
	const after = new OpenAlexClient(server([{ test: /works/, answer: () => ({ status: 429, text: 'Too many', headers: { 'Retry-After': '30' } }) }]).fetcher, () => ({ email: '', apiKey: '' }), () => now, noSleep);
	await assert.rejects(after.request('/works', {}), (error: CatalogueLimitError) => error.until === now + 30_000);
	assert.equal(retryAfterMs('Thu, 05 Nov 2026 15:01:00 GMT', now), 60_000);
	assert.equal(retryAfterMs(undefined, now), null);
});

test('the budget is counted from the answers, and an empty budget stops before a refusal', async () => {
	const now = Date.UTC(2026, 10, 5, 15);
	const { asked, fetcher } = server([{ test: /works/, answer: () => ({ json: {}, headers: { 'x-ratelimit-cost-usd': '0.0001', 'x-ratelimit-remaining-usd': '0.00005', 'x-ratelimit-limit-usd': '0.1' } }) }]);
	const client = new OpenAlexClient(fetcher, () => ({ email: '', apiKey: 'k' }), () => now, noSleep);
	await client.request('/works', {});
	assert.equal(client.today.requests, 1);
	assert.equal(client.today.spentUsd, 0.0001);
	assert.equal(client.today.remainingUsd, 0.00005);
	assert.match(asked[0] ?? '', /api_key=k/);
	await assert.rejects(client.request('/works', {}), CatalogueLimitError);
	assert.equal(asked.length, 1);
});

test('without a network, requests stop with what was received', async () => {
	const client = new OpenAlexClient(() => Promise.reject(new Error('net::ERR')), () => ({ email: '', apiKey: '' }), Date.now, noSleep);
	await assert.rejects(client.request('/works', {}), CatalogueOfflineError);
});

test('Crossref values are CSL keys, without tags', () => {
	const values = valuesOfCrossref({ DOI: '10.1/ABC', title: ['Peat'], subtitle: ['A study'], type: 'journal-article', issued: { 'date-parts': [[2011, 2]] }, author: [{ family: 'Lee', given: 'Ann' }, { name: 'A group' }], 'container-title': ['Wetlands'], page: '1-2', ISSN: ['1234-5678'], abstract: '<jats:title>Abstract</jats:title><jats:p>Some text.</jats:p>' });
	assert.deepEqual(values.author, ['Lee, Ann', 'A group']);
	assert.equal(values.title, 'Peat: A study');
	assert.equal(values.type, 'article-journal');
	assert.equal(values.issued, 2011);
	assert.equal(values.DOI, '10.1/abc');
	assert.equal(values.abstract, 'Some text.');
	assert.equal(plainAbstract('<p>a</p>  <p>b</p>'), 'a b');
});

test('a batch of DOIs refused for one bad DOI is asked again in halves', async () => {
	const { asked, fetcher } = server([{ test: /works/, answer: (url) => (url.includes('bad') && url.includes(',') ? { status: 400 } : url.includes('bad') ? { status: 400 } : { json: { message: { items: [{ DOI: '10.1/good', title: ['G'] }] } } }) }]);
	const found = await new CrossrefClient(fetcher, () => ({ email: '' }), Date.now, noSleep).byDois(['10.1/good', '10.1/bad']);
	assert.equal(found.length, 1);
	assert.equal(asked.length, 3);
});

test('the references of a note: works and citations as statements of OpenAlex, once each', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	const open = openAlexServer();
	const { service: s } = service(corpus, open.fetcher);
	const outcome = await s.references(() => undefined);
	assert.equal(outcome.stopped, null);
	const a = corpus.index.workOfNote('Documents/A.md') as WorkFile;
	const cited = corpus.index.withExternalId('openalex', 'W2')[0] as WorkFile;
	assert.equal(displayedText(cited.assertions, 'title'), 'A cited work');
	const cites = a.assertions.filter((x) => x.predicate === 'cites');
	assert.equal(cites.length, 1);
	assert.equal(cites[0]?.source, 'openalex');
	assert.equal(cites[0]?.status, 'suggested', 'nothing is established without trust');
	assert.equal(corpus.index.withExternalId('openalex', 'W404').length, 0, 'a work OpenAlex no longer has is left out');
	assert.equal(s.state.missing.W404, true);
	assert.ok(outcome.episode);
	assert.equal(outcome.episode.additions.length, 0, 'what can be computed again is not listed');
	assert.equal(outcome.requests, 2);
	const before = open.asked.length;
	const again = await s.references(() => undefined);
	assert.equal(open.asked.length, before, 'what was asked is not asked again');
	assert.equal(again.episode, null);
});

test('a source only adds: what the note says is displayed and untouched', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	const a = corpus.index.workOfNote('Documents/A.md') as WorkFile;
	const before = a.assertions.filter((x) => x.source === 'note').map((x) => ({ ...x }));
	await service(corpus, openAlexServer().fetcher).service.references(() => undefined);
	assert.deepEqual(a.assertions.filter((x) => x.source === 'note'), before);
	assert.equal(displayedText(a.assertions, 'title'), 'Title of A');
	assert.ok(a.assertions.some((x) => x.source === 'openalex' && x.predicate === 'title'));
});

test('undoing an episode removes all it added, and only that', async () => {
	const corpus = corpusOf([note('A', DOI, ['Lee, A. (2001). A work a note cites. Peat, 1, 1-2.'])]);
	const a = corpus.index.workOfNote('Documents/A.md') as WorkFile;
	const statements = a.assertions.length;
	const works = corpus.index.works.size;
	const { service: s, files } = service(corpus, openAlexServer().fetcher);
	const { episode } = await s.references(() => undefined);
	assert.ok(episode);
	assert.ok(corpus.index.works.size > works);
	assert.ok((await statementsOf(corpus, episode.id)).length > 0);
	await undoEpisode(corpus, episode);
	assert.equal((await statementsOf(corpus, episode.id)).length, 0);
	assert.equal(corpus.index.works.size, works, 'the works it brought are gone');
	assert.equal(a.assertions.length, statements);
	assert.equal(a.external_ids.filter((e) => e.source === 'openalex').length, 0);
	assert.equal(episode.review?.state, 'undone');
	await files.writeEpisode(episode);
	assert.equal(Object.keys(await s.replay()).length, 0);
	assert.equal(corpus.index.works.size, works, 'an undone episode is not laid again');
});

test('an undone episode can be restored', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	const { service: s } = service(corpus, openAlexServer().fetcher);
	const { episode } = await s.references(() => undefined);
	assert.ok(episode);
	const added = (await statementsOf(corpus, episode.id)).length;
	await undoEpisode(corpus, episode);
	const counts = { ...episode.counts };
	restoreKept(corpus, episode);
	await s.restore(episode);
	assert.equal(episode.review, null);
	assert.deepEqual(episode.counts, counts, 'what the session added is counted once');
	assert.equal((await statementsOf(corpus, episode.id)).length, added);
});

test('accept all and reject all change the statuses; a refused statement is not added again', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	const open = openAlexServer();
	const { service: s, files } = service(corpus, open.fetcher);
	const { episode } = await s.references(() => undefined);
	assert.ok(episode);
	assert.ok(await reviewEpisode(corpus, episode, 'rejected') > 0);
	const tally = (await tallyEpisodes(corpus)).get(episode.id);
	assert.equal(tally?.suggested, 0);
	assert.ok((tally?.rejected ?? 0) > 0);
	assert.equal(episode.review?.state, 'rejected');
	const repeat = corpus.newEpisode('references', 'openalex');
	await applyRecords(corpus, (await files.readRecords(episode.id, noSleep)) ?? [], repeat);
	assert.equal(repeat.counts.assertions, 0);
	assert.ok(repeat.counts.skipped_duplicates + repeat.counts.skipped_rejected > 0);
});

test('trusted sources arrive established', async () => {
	const corpus = corpusOf([note('A', DOI)], { trusted: (source) => source === 'openalex' || source === 'note' || source === 'user' });
	await service(corpus, openAlexServer().fetcher).service.references(() => undefined);
	const a = corpus.index.workOfNote('Documents/A.md') as WorkFile;
	assert.ok(a.assertions.filter((x) => x.source === 'openalex').every((x) => x.status === 'established'));
});

test('works citing the notes are listed, once for several notes, and stay when nothing cites them', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	const open = openAlexServer();
	const { service: s } = service(corpus, open.fetcher);
	await s.references(() => undefined);
	const { episode } = await s.citing(false, () => undefined);
	assert.ok(episode);
	const citing = corpus.index.withExternalId('openalex', 'W3')[0] as WorkFile;
	assert.ok(citing.assertions.some((x) => x.predicate === 'cites'));
	await corpus.pruneGhosts();
	assert.ok(corpus.index.works.has(citing.id));
	assert.equal(open.asked.filter((u) => u.includes('cites')).length, 2, 'until the pages end');
	assert.ok(s.citingListedAt());
	const before = open.asked.length;
	await s.citing(false, () => undefined);
	assert.equal(open.asked.length, before);
	await s.citing(true, () => undefined);
	assert.ok(open.asked.length > before, '"List again" asks again');
});

test('the reference lists of the citing works are kept apart, asked once, and add nothing to the graph', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	const { fetcher, asked } = server([
		{ test: /filter=doi:/, answer: () => ({ json: { results: [raw('W1', DOI, 'Title of A', ['W2'])] } }) },
		{ test: /filter=openalex_id:W2/, answer: () => ({ json: { results: [raw('W2', '10.1000/cited', 'A cited work')] } }) },
		{ test: /filter=cites:W1/, answer: () => ({ json: { meta: { count: 2 }, results: [raw('W3', null, 'A citing work', ['W1', 'W2']), raw('W4', null, 'Another', ['W1'])] } }) },
		// Asked again for the lists alone: OpenAlex answers for W3 only.
		{ test: /filter=openalex_id:/, answer: () => ({ json: { results: [raw('W3', null, 'A citing work', ['W2'])] } }) },
	]);
	const { service: s, files } = service(corpus, fetcher);
	await s.references(() => undefined);
	const listed = await s.citing(false, () => undefined);
	assert.equal(listed.referenceLists, 2, 'the listing keeps them as it goes');
	const w3 = corpus.index.withExternalId('openalex', 'W3')[0] as WorkFile;
	assert.equal(w3.assertions.filter((a) => a.predicate === 'cites').length, 1, 'only the note it cites counts');
	assert.equal((await s.planCitingReferences()).works, 0);

	// A corpus listed before the lists were asked for.
	files.lists.clear();
	assert.equal((await s.planCitingReferences()).works, 2);
	const edges = (): number => [...corpus.index.works.keys()].reduce((n, id) => n + corpus.index.citersOf(id).length, 0);
	const before = edges();
	const outcome = await s.citingReferences(() => undefined);
	assert.equal(outcome.referenceLists, 2);
	assert.ok(outcome.episode, 'the request leaves its episode');
	assert.deepEqual([...(files.lists.get(outcome.episode.id) ?? [])].sort(), [['W3', ['W2']], ['W4', null]]);
	assert.equal(edges(), before);
	const count = asked.length;
	assert.equal((await s.citingReferences(() => undefined)).referenceLists, undefined);
	assert.equal(asked.length, count, 'nothing is asked twice');
});

test('a refusal keeps what came before, and the same action goes on later', async () => {
	const corpus = corpusOf([note('A', DOI), note('B', '10.1000/note-2')]);
	let refuse = true;
	const { fetcher } = server([
		{ test: /filter=openalex_id:/, answer: () => (refuse ? { status: 429, text: 'Too many requests', headers: { 'Retry-After': '0' } } : { json: { results: [raw('W2', '10.1000/cited', 'A cited work')] } }) },
		{ test: /filter=doi:/, answer: () => ({ json: { results: [raw('W1', DOI, 'Title of A', ['W2']), raw('W9', '10.1000/note-2', 'Title of B')] } }) },
	]);
	const { service: s } = service(corpus, fetcher);
	const first = await s.references(() => undefined);
	assert.match(first.stopped ?? '', /refuses/);
	assert.ok(corpus.index.withExternalId('openalex', 'W1')[0], 'what came before stays');
	assert.equal(corpus.index.withExternalId('openalex', 'W2').length, 0);
	refuse = false;
	assert.equal(s.planReferences().works, 0, 'the notes were asked');
	assert.equal(s.planReferences().pending, 1, 'the work they cite was not');
	await s.references(() => undefined);
	const a = corpus.index.workOfNote('Documents/A.md') as WorkFile;
	assert.equal(a.assertions.filter((x) => x.predicate === 'cites' && x.source === 'openalex').length, 1, 'taken up again, the citation is laid');
});

// ----- A batch the size of a corpus: kept as it comes, stopped, taken up again -----

/** OpenAlex for notes citing many works: every id asked is known, except those ending in 9. */
function bigServer(notes: number, citedPerNote: number) {
	const cited = (n: number) => Array.from({ length: citedPerNote }, (_, i) => `WC${n}x${i}`);
	const control = { offline: false, failing: 0, requests: 0, asked: [] as string[] };
	const fetcher: Fetcher = (request) => {
		const url = decodeURIComponent(request.url);
		control.requests++;
		if (control.offline) return Promise.reject(new Error('net::ERR_INTERNET_DISCONNECTED'));
		control.asked.push(url);
		if (control.failing > 0) {
			control.failing--;
			return Promise.resolve({ status: 503, text: 'Service unavailable', json: null, headers: {} });
		}
		if (url.includes('api.crossref.org')) return Promise.resolve({ status: 200, text: '', json: { message: { items: [] } }, headers: {} });
		const values = (url.match(/filter=[a-z_]+:([^&]+)/)?.[1] ?? '').split('|');
		const results = url.includes('filter=doi:')
			? values.flatMap((doi) => {
				const n = Number(doi.replace('10.1000/note-', ''));
				return Number.isFinite(n) && n < notes ? [raw(`WN${n}`, doi, `Title of N${n}`, cited(n))] : [];
			})
			: values.filter((id) => !id.endsWith('9')).map((id) => raw(id, null, `Cited work ${id}`));
		return Promise.resolve({ status: 200, text: '', json: { results }, headers: COST });
	};
	return { fetcher, control };
}

const manyNotes = (n: number) => Array.from({ length: n }, (_, i) => note(`N${i}`, `10.1000/note-${i}`));
const citesOf = (corpus: Corpus) => [...corpus.index.works.values()].reduce((sum, w) => sum + w.assertions.filter((a) => a.predicate === 'cites' && a.source === 'openalex').length, 0);
const keptIds = (files: ReturnType<typeof memoryFiles>) => new Set([...files.parts.values()].flat(2).flatMap((r) => (r.openalex ? [r.openalex] : [])));

test('a large batch is written part after part, and the state never says asked what is not on disk', async () => {
	const corpus = corpusOf(manyNotes(4));
	const big = bigServer(4, 300);
	const files = memoryFiles();
	const order: string[] = [];
	const writePart = files.writePart.bind(files);
	const writeState = files.writeState.bind(files);
	files.writePart = async (e, p, r, pause) => {
		order.push('part');
		await writePart(e, p, r, pause);
	};
	files.writeState = async (state) => {
		// Every work the state no longer waits for is in a part already written.
		const kept = keptIds(files);
		const asked = Object.keys(files.state?.pendingCited ?? {}).filter((id) => !(id in state.pendingCited));
		for (const id of asked) assert.ok(kept.has(id) || state.missing[id], `${id} said asked before it was kept`);
		order.push('state');
		await writeState(state);
	};
	const { service: s } = service(corpus, big.fetcher, files);
	const outcome = await s.references(() => undefined);
	assert.equal(outcome.stopped, null);
	assert.equal(outcome.failed, null);
	const parts = files.parts.get(outcome.episode?.id ?? '') ?? [];
	assert.ok(parts.length >= 6, `1,200 cited works in parts of 250, after the notes: ${parts.length} parts`);
	assert.ok(order.indexOf('part') < order.indexOf('state'), 'a part before the state');
	assert.equal(files.episodes.size, 1, 'the episode is on disk');
	assert.equal(Object.keys(files.state?.pendingCited ?? {}).length, 0);
	assert.equal(citesOf(corpus), 4 * 270, 'every citation of a known work, and none of a missing one');
});

test('a write that fails stops the batch and says so; what was written stays, and nothing more is said asked', async () => {
	const big = bigServer(4, 300);
	const files = memoryFiles();
	files.failFrom = 6;
	const { service: s } = service(corpusOf(manyNotes(4)), big.fetcher, files);
	const outcome = await s.references(() => undefined);
	assert.match(outcome.failed ?? '', /disk is full/);
	const asked = big.control.asked.length;
	files.failFrom = null;
	assert.ok(keptIds(files).size > 0);
	// Taken up again from what is on disk alone: a new start of the plugin.
	const again = corpusOf(manyNotes(4));
	const { service: t } = service(again, big.fetcher, files);
	await t.load();
	await t.replay();
	const second = await t.references(() => undefined);
	assert.equal(second.failed, null);
	assert.equal(citesOf(again), 4 * 270, 'nothing lost');
	assert.equal(big.control.asked.slice(asked).filter((u) => u.includes('filter=doi:')).length, 0, 'the notes, said asked, are not asked again');
});

test('Stop, then the network gone: each keeps what came, and taking it up again asks nothing twice', async () => {
	const corpus = corpusOf(manyNotes(4));
	const big = bigServer(4, 300);
	const { service: s, files } = service(corpus, big.fetcher);
	let lines = 0;
	const stopped = await s.references((line) => {
		if (line.includes('works they cite') && ++lines === 2) s.cancel();
	});
	assert.equal(stopped.stopped, 'Stopped.');
	assert.ok(stopped.episode, 'what came is an episode');
	big.control.offline = true;
	const cut = await s.references(() => undefined);
	assert.match(cut.stopped ?? '', /could not be reached/);
	big.control.offline = false;
	const done = await s.references(() => undefined);
	assert.equal(done.stopped, null);
	const lists = big.control.asked.filter((u) => u.includes('filter='));
	assert.equal(new Set(lists).size, lists.length, 'no list asked twice');
	assert.equal(citesOf(corpus), 4 * 270);
	assert.equal(files.episodes.size, 2, 'the session cut before anything came left no episode');
});

test('an error of the server is asked again, then stops the batch with what came', async () => {
	const corpus = corpusOf(manyNotes(2));
	const big = bigServer(2, 100);
	big.control.failing = 2;
	const once = await service(corpus, big.fetcher).service.references(() => undefined);
	assert.equal(once.stopped, null, 'two errors, then an answer: it goes on');
	assert.equal(citesOf(corpus), 2 * 90);
	const other = bigServer(2, 100);
	other.control.failing = 1000;
	const failed = await service(corpusOf(manyNotes(2)), other.fetcher).service.references(() => undefined);
	assert.match(failed.stopped ?? '', /answered with an error \(503\)/);
	assert.equal(failed.failed, null);
});

test('at opening, only the parts the snapshot does not hold are laid again', async () => {
	const corpus = corpusOf(manyNotes(2));
	const { service: s, files } = service(corpus, bigServer(2, 300).fetcher);
	await s.references(() => undefined);
	const all = { ...s.applied };
	const fresh = corpusOf(manyNotes(2));
	const { service: t } = service(fresh, bigServer(2, 300).fetcher, files);
	await t.replay({});
	assert.equal(citesOf(fresh), citesOf(corpus), 'from nothing: everything');
	await t.replay(all);
	assert.equal(citesOf(fresh), citesOf(corpus));
	// A snapshot saved before the last part was kept.
	const partial = corpusOf(manyNotes(2));
	const [episode = ''] = Object.keys(all);
	const parts = files.parts.get(episode) ?? [];
	await applyRecords(partial, parts.slice(0, -1).flat(), files.episodes.get(episode) as EpisodeFile);
	const held = citesOf(partial);
	const { service: u } = service(partial, bigServer(2, 300).fetcher, files);
	await u.replay('all');
	assert.equal(citesOf(partial), held, 'a snapshot older than the parts held them all');
	await u.replay({ [episode]: parts.length - 1 });
	assert.ok(held < citesOf(corpus));
	assert.equal(citesOf(partial), citesOf(corpus), 'the last part is laid');
});

test('OpenAlex: a list refused as a bad request is asked again in halves, and a DOI with a sign of the filters alone', async () => {
	const { asked, fetcher } = server([
		{ test: /\/works\/doi:/, answer: (url) => ({ json: raw('WX', url.includes('a,b') ? '10.1000/a,b' : '10.1000/bad1', 'Alone'), headers: { 'x-ratelimit-cost-usd': '0' } }) },
		{ test: /filter=doi:.*bad1/, answer: () => ({ status: 400, text: '{"error": "Invalid query"}' }) },
		{ test: /filter=doi:/, answer: (url) => ({ json: { results: (url.match(/10\.1000\/ok\d/g) ?? []).map((doi) => raw(`W${doi.slice(-1)}`, doi, 'Fine')) }, headers: COST }) },
	]);
	const { openalex } = catalogues(fetcher, () => ({ email: '', apiKey: '' }), Date.now, noSleep);
	const dois = ['10.1000/ok1', '10.1000/ok2', '10.1000/bad1', '10.1000/ok3', '10.1000/a,b'];
	const looked = await openalex.byDois(dois);
	assert.equal(looked.stopped, undefined);
	assert.deepEqual([...(looked.asked ?? [])].sort(), [...dois].sort(), 'every DOI is answered for');
	assert.equal(looked.records.length, 5);
	assert.ok(asked.some((u) => decodeURIComponent(u).includes('/works/doi:10.1000/a,b')), 'the comma goes alone');
	assert.ok(!asked.some((u) => decodeURIComponent(u).includes('filter=doi:') && decodeURIComponent(u).includes('a,b')));
});

test('a note is said asked by the DOI asked, whatever DOI OpenAlex writes for it', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	const { fetcher } = server([{ test: /filter=doi:/, answer: () => ({ json: { results: [raw('W1', '10.1000/NOTE-1.', 'Title of A')] }, headers: COST }) }]);
	const { service: s } = service(corpus, fetcher);
	await s.references(() => undefined);
	assert.equal(s.planReferences().works, 0);
});

test('how many works cite a work is shown with its source and its date', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	await service(corpus, openAlexServer().fetcher).service.references(() => undefined);
	const cited = corpus.index.withExternalId('openalex', 'W2')[0] as WorkFile;
	assert.equal(citedByText(cited.assertions, (s) => (s === 'openalex' ? 'OpenAlex' : s)), 'Cited by 7 (OpenAlex, 2026-11)');
	assert.equal(citedByText([], String), null);
});

test('what the user accepts lives in the files of works and ghosts, not only in the cache', async () => {
	const corpus = corpusOf([note('A', DOI)]);
	const { service: s } = service(corpus, openAlexServer().fetcher);
	const { episode } = await s.references(() => undefined);
	assert.ok(episode);
	const cited = corpus.index.withExternalId('openalex', 'W2')[0] as WorkFile;
	const a = corpus.index.workOfNote('Documents/A.md') as WorkFile;
	const kept = () => [...storedWork(a, corpus.trusted).assertions, ...(corpus.shardContent(shardOf(cited.id))[cited.id]?.assertions ?? [])].filter((x) => x.episode === episode.id);
	assert.equal(kept().length, 0, 'suggested: recomputed from the cache');
	await reviewEpisode(corpus, episode, 'accepted');
	assert.ok(kept().some((x) => x.predicate === 'cites'), 'the accepted citation is in the work file');
	assert.ok(kept().some((x) => x.predicate === 'title'), 'the accepted title of the cited ghost is in the ghost store');
});

test('a state written before the parts says asked only what it cannot be wrong about', () => {
	const old = { dois: { '10.1/a': 'W1' }, referencesAt: { '10.1/a': 1 }, citingAt: { W1: 1 }, crossrefAt: {}, missing: { W9: true as const }, refuted: ['10.1/bad'] };
	const state = upToDateState(old);
	assert.deepEqual(state?.referencesAt, {});
	assert.deepEqual(state?.citingAt, {});
	assert.deepEqual(state?.dois, {});
	assert.deepEqual(state?.missing, { W9: true });
	assert.deepEqual(state?.refuted, ['10.1/bad']);
	assert.deepEqual(upToDateState({ ...old, pendingCited: {} })?.referencesAt, { '10.1/a': 1 });
});

test('a DOI no catalogue knows was damaged: the entry is one without a DOI, and the note is read so from then on', async () => {
	const entry = 'Lee, A. (2001). A work a note cites. Peat, 1, 1-2. https://doi.org/10.1000/damag7';
	const corpus = corpusOf([note('A', DOI, [entry])]);
	const [ghost] = corpus.index.withExternalId('doi', '10.1000/damag7');
	assert.ok(ghost);
	const { fetcher } = server([
		{ test: /api\.openalex\.org.*filter=doi:/, answer: () => ({ json: { results: [raw('W1', DOI, 'Title of A')] } }) },
		{ test: /api\.crossref\.org/, answer: () => ({ json: { message: { items: [] } } }) },
	]);
	const { service: s } = service(corpus, fetcher);
	await s.references(() => undefined);
	assert.deepEqual(s.state.refuted, ['10.1000/damag7']);
	assert.equal(corpus.index.withExternalId('doi', '10.1000/damag7').length, 0);
	assert.equal(displayedText(ghost.assertions, 'title'), 'A work a note cites');
	const again = new Corpus(new GraphIndex());
	again.refutedDois.add('10.1000/damag7');
	const n = note('A', DOI, [entry]);
	again.readNote(n);
	again.linkNote(n);
	assert.equal(again.index.withExternalId('doi', '10.1000/damag7').length, 0);
});

test('a work is recognized by certain signs only', () => {
	const corpus = corpusOf([note('A', DOI, ['Lee, A. (2001). A work a note cites. Peat, 1, 1-2.'])]);
	const values = { title: 'A work a note cites', author: ['Lee, Ann'], issued: 2001 };
	assert.ok(workOfRecord(corpus, { source: 'openalex', values }), 'same first author, year and title');
	assert.equal(workOfRecord(corpus, { source: 'openalex', values: { ...values, title: 'A work a note cites, again' } }), null);
	assert.equal(workOfRecord(corpus, { source: 'openalex', values: { ...values, issued: 2002 } }), null);
});

test('a bibliographic search only takes a certain answer', async () => {
	const corpus = corpusOf([note('A', DOI, ['Lee, A. (2001). A work a note cites. Peat, 1, 1-2.', 'Roy, B. (1999). Something quite different. Peat, 2, 3-4.'])]);
	const ghosts = [...corpus.index.works.values()].filter((w) => !w.note);
	assert.equal(ghosts.length, 2);
	const { fetcher } = server([{ test: /query\.bibliographic/, answer: () => ({ json: { message: { items: [{ DOI: '10.1000/found1', title: ['A work a note cites'], author: [{ family: 'Lee', given: 'Ann' }], issued: { 'date-parts': [[2001]] } }] } } }) }]);
	const { service: s } = service(corpus, fetcher);
	await s.searchCrossref(ghosts, () => undefined);
	assert.equal(corpus.index.withExternalId('doi', '10.1000/found1').length, 1);
	assert.match(corpus.index.withExternalId('doi', '10.1000/found1')[0]?.id ?? '', /^lee-2001/);
});

test('citation links are read, whichever way they are written', () => {
	assert.deepEqual(citationLinks('See ([Lee, 2001](obsidian://cite?note=Documents/A&q=water%20table&occ=2)) and ([x](obsidian://cite?doi=10.1/ABC&q=a (b) c)).'), [{ note: 'Documents/A' }, { doi: '10.1/ABC' }]);
	assert.deepEqual(citationLinks('[a](obsidian://cite?q=no%20target) nothing else'), []);
});

test('citation links are mentions, and what a note no longer links goes', () => {
	const target = note('B', '10.1000/note-2');
	const text = (body: string): NoteInput => ({ ...note('A', DOI), text: `---\nDOI: ${DOI}\n---\n${body}\n` });
	const corpus = new Corpus(new GraphIndex());
	corpus.readNote(target);
	const first = text('See [Price](obsidian://cite?note=B&q=x).');
	corpus.readNote(first);
	corpus.linkNote(first);
	const a = corpus.index.workOfNote('Documents/A.md') as WorkFile;
	assert.equal(a.assertions.filter((x) => x.predicate === 'mentions').length, 1);
	const second = text('No more links.');
	corpus.readNote(second);
	corpus.linkNote(second);
	assert.equal(a.assertions.filter((x) => x.predicate === 'mentions').length, 0);
	const off = new Corpus(new GraphIndex(), { readsCitationLinks: () => false });
	off.readNote(target);
	off.readNote(first);
	off.linkNote(first);
	assert.equal((off.index.workOfNote('Documents/A.md') as WorkFile).assertions.filter((x) => x.predicate === 'mentions').length, 0);
});
