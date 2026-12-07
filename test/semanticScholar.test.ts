import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryCatalogueFiles } from './catalogueFakes';
import { GraphIndex } from '../src/core/graphIndex';
import { WorkFile } from '../src/core/model';
import { displayedText } from '../src/core/priority';
import { Corpus } from '../src/ingest/corpus';
import { catalogues } from '../src/sources/catalogue';
import { applyRecords } from '../src/sources/catalogueApply';
import { semanticScholarDois } from '../src/sources/catalogueSemanticScholar';
import type { Fetcher, HttpAnswer } from '../src/sources/catalogueHttp';
import { CatalogueService } from '../src/sources/catalogueService';

/** A clock that only moves when something sleeps: the waits cost nothing, and are told. */
function clockOf() {
	const clock = { now: Date.UTC(2026, 10, 21, 12), slept: [] as number[] };
	return { clock, sleep: (ms: number): Promise<void> => { clock.slept.push(ms); clock.now += ms; return Promise.resolve(); } };
}

interface Sent { at: number; url: string; method: string | undefined; ids: string[] }

/** Semantic Scholar as a fake: answers each id with `Abstract of <doi>`, except those listed as unknown or without an abstract. */
function server(clock: { now: number }, behave: () => number | 'ok' = () => 'ok', options: { none?: Set<string>; unknown?: Set<string> } = {}) {
	const sent: Sent[] = [];
	const fetcher: Fetcher = (request) => {
		const ids = (JSON.parse(request.body ?? '{"ids":[]}') as { ids: string[] }).ids;
		sent.push({ at: clock.now, url: request.url, method: request.method, ids });
		const verdict = behave();
		if (verdict !== 'ok') return Promise.resolve<HttpAnswer>({ status: verdict, text: 'Too Many Requests', json: null, headers: {} });
		const json = ids.map((id) => {
			const doi = id.replace(/^DOI:/, '');
			if (options.unknown?.has(doi)) return null;
			return { paperId: `p-${doi}`, externalIds: { DOI: doi }, abstract: options.none?.has(doi) ? null : `Abstract of ${doi}` };
		});
		return Promise.resolve<HttpAnswer>({ status: 200, text: '', json, headers: {} });
	};
	return { fetcher, sent };
}

/** Works with a DOI. `asked` are the OpenAlex ids OpenAlex was already asked an abstract for. */
async function corpusOf(specs: { doi: string; openalex?: string; abstract?: string; note?: boolean }[]): Promise<Corpus> {
	const corpus = new Corpus(new GraphIndex());
	const episode = corpus.newEpisode('references', 'openalex');
	await applyRecords(corpus, specs.map((s) => ({ source: 'crossref' as const, doi: s.doi, ...(s.openalex ? { openalex: s.openalex } : {}), create: true, values: { title: `Title ${s.doi}`, ...(s.abstract ? { abstract: s.abstract } : {}) } })), episode);
	for (const spec of specs) if (spec.note) (corpus.index.withExternalId('doi', spec.doi)[0] as WorkFile).note = `Notes/${spec.doi.replace('/', '-')}.md`;
	return corpus;
}

function serviceOf(corpus: Corpus, fetcher: Fetcher, files = memoryCatalogueFiles()) {
	const { clock, sleep } = clockOf();
	const made = catalogues(fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, sleep);
	return { service: new CatalogueService(corpus, made.openalex, made.crossref, made.semanticScholar, files, () => new Date(clock.now), () => Promise.resolve()), files, clock };
}

const doisOfWorks = (n: number): { doi: string }[] => Array.from({ length: n }, (_, i) => ({ doi: `10.1000/w${i}` }));
const workOf = (corpus: Corpus, doi: string): WorkFile => corpus.index.withExternalId('doi', doi)[0] as WorkFile;

test('only works with a DOI and no abstract, that OpenAlex was asked about, are asked: notes first, then ghosts', async () => {
	const corpus = await corpusOf([
		{ doi: '10.1000/ghost-a' },
		{ doi: '10.1000/waits', openalex: 'W1' },
		{ doi: '10.1000/asked', openalex: 'W2' },
		{ doi: '10.1000/shown', abstract: 'Already shown.' },
		{ doi: '10.1000/the-note', note: true },
		{ doi: '10.1000/other-ghost' },
	]);
	const state = { abstractsAt: { W2: 1 } };
	assert.deepEqual(semanticScholarDois(corpus, state), ['10.1000/the-note', '10.1000/ghost-a', '10.1000/asked', '10.1000/other-ghost'], 'W1 still waits for OpenAlex; the abstract shown is left alone');
	assert.deepEqual(semanticScholarDois(corpus, { ...state, s2AbstractsAt: { '10.1000/ghost-a': 1 } }), ['10.1000/the-note', '10.1000/asked', '10.1000/other-ghost'], 'a DOI asked once is not asked again');
});

test('DOIs go 500 at a time, by POST, with no key, two seconds apart; abstracts are written under their own source, by the DOI the work has', async () => {
	const corpus = await corpusOf(doisOfWorks(1200));
	const { clock, sleep } = clockOf();
	const fake = server(clock, () => 'ok', { none: new Set(['10.1000/w3']), unknown: new Set(['10.1000/w4']) });
	const made = catalogues(fake.fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, sleep);
	const files = memoryCatalogueFiles();
	const service = new CatalogueService(corpus, made.openalex, made.crossref, made.semanticScholar, files, () => new Date(clock.now), () => Promise.resolve());
	assert.deepEqual(service.planSemanticScholar(), { works: 1200, pending: 0, requests: 3, costUsd: 0, remainingUsd: null, limitUsd: null });

	const outcome = await service.semanticScholarAbstracts(() => undefined);
	assert.equal(outcome.stopped, null);
	assert.equal(outcome.failed, null);
	assert.deepEqual(fake.sent.map((s) => s.ids.length), [500, 500, 200]);
	assert.ok(fake.sent.every((s) => s.method === 'POST' && s.url === 'https://api.semanticscholar.org/graph/v1/paper/batch?fields=externalIds,abstract'));
	assert.ok(fake.sent[0]?.ids.every((id) => id.startsWith('DOI:10.1000/')));
	for (let i = 1; i < fake.sent.length; i++) assert.ok((fake.sent[i]?.at ?? 0) - (fake.sent[i - 1]?.at ?? 0) >= 2000, 'at least two seconds between requests');
	assert.equal(outcome.semanticScholarRequests, 3);

	const work = workOf(corpus, '10.1000/w0');
	assert.equal(displayedText(work.assertions, 'abstract'), 'Abstract of 10.1000/w0');
	const written = work.assertions.filter((a) => a.source === 'semanticscholar');
	assert.deepEqual(written.map((a) => a.predicate), ['abstract'], 'only the abstract is written');
	assert.equal(work.external_ids.filter((e) => e.scheme === 'doi').length, 1, 'no identifier is invented');
	assert.equal(displayedText(workOf(corpus, '10.1000/w3').assertions, 'abstract'), '', 'no abstract, nothing written');
	assert.equal(service.state.s2AbstractsAt?.['10.1000/w3'] !== undefined, true, 'but asked all the same');
	assert.equal(service.state.s2AbstractsAt?.['10.1000/w4'] !== undefined, true, 'an unknown DOI too');
	assert.equal(Object.keys(files.state?.s2AbstractsAt ?? {}).length, 1200, 'the state on disk says so');
	assert.equal(outcome.episode?.source, 'semanticscholar');
	assert.equal(outcome.records, 1198);
	assert.equal(service.planSemanticScholar().works, 0);
});

test('a refusal is waited out for 30 s, then doubled, and the run goes on', async () => {
	const corpus = await corpusOf(doisOfWorks(3));
	const { clock, sleep } = clockOf();
	let refusals = 2;
	const fake = server(clock, () => (refusals-- > 0 ? 429 : 'ok'));
	const made = catalogues(fake.fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, sleep);
	const service = new CatalogueService(corpus, made.openalex, made.crossref, made.semanticScholar, memoryCatalogueFiles(), () => new Date(clock.now), () => Promise.resolve());
	const waits: string[] = [];
	const outcome = await service.semanticScholarAbstracts((text) => waits.push(text));
	assert.equal(outcome.stopped, null);
	assert.equal(fake.sent.length, 3, 'twice refused, then answered');
	assert.deepEqual(clock.slept.filter((ms) => ms >= 30_000), [30_000, 60_000]);
	assert.ok(waits.some((text) => /busy: waiting 30 s/.test(text)));
	assert.equal(displayedText(workOf(corpus, '10.1000/w2').assertions, 'abstract'), 'Abstract of 10.1000/w2');
});

test('six refusals in a row stop the run cleanly; what came is kept and the next run goes on from the state', async () => {
	const corpus = await corpusOf(doisOfWorks(700));
	const { clock, sleep } = clockOf();
	let call = 0;
	// The first batch is answered; the second is refused, whatever the number of tries.
	const fake = server(clock, () => (call++ === 0 ? 'ok' : 503));
	const made = catalogues(fake.fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, sleep);
	const files = memoryCatalogueFiles();
	const service = new CatalogueService(corpus, made.openalex, made.crossref, made.semanticScholar, files, () => new Date(clock.now), () => Promise.resolve());

	const first = await service.semanticScholarAbstracts(() => undefined);
	assert.match(first.stopped ?? '', /Semantic Scholar answered with an error \(503\)/);
	assert.equal(first.failed, null, 'stopped, not failed');
	assert.equal(fake.sent.length, 1 + 6, 'one answered batch, then six tries');
	assert.deepEqual(clock.slept.filter((ms) => ms >= 30_000), [30_000, 60_000, 120_000, 240_000, 300_000], 'doubled up to five minutes, never more');
	assert.equal(first.records, 500, 'the first batch is kept');
	assert.equal(Object.keys(files.state?.s2AbstractsAt ?? {}).length, 500, 'and only it is said asked');
	assert.equal(service.planSemanticScholar().works, 200);

	// Another session of the plugin: the state is read from the disk, and a working server answers.
	const second = server(clockOf().clock);
	const again = serviceOf(corpus, second.fetcher, files);
	await again.service.load();
	const outcome = await again.service.semanticScholarAbstracts(() => undefined);
	assert.equal(outcome.stopped, null);
	assert.equal(second.sent.length, 1);
	assert.equal(second.sent[0]?.ids.length, 200, 'only what was not asked');
	assert.equal(displayedText(workOf(corpus, '10.1000/w699').assertions, 'abstract'), 'Abstract of 10.1000/w699');
});

test('an answer other than a refusal (a bad request) stops at once, without waiting', async () => {
	const corpus = await corpusOf(doisOfWorks(2));
	const { clock, sleep } = clockOf();
	const fake = server(clock, () => 400);
	const made = catalogues(fake.fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, sleep);
	const service = new CatalogueService(corpus, made.openalex, made.crossref, made.semanticScholar, memoryCatalogueFiles(), () => new Date(clock.now), () => Promise.resolve());
	const outcome = await service.semanticScholarAbstracts(() => undefined);
	assert.match(outcome.stopped ?? '', /\(400\)/);
	assert.equal(fake.sent.length, 1);
	assert.equal(clock.slept.some((ms) => ms >= 30_000), false);
});

test('Stop is looked at between batches', async () => {
	const corpus = await corpusOf(doisOfWorks(600));
	const { clock, sleep } = clockOf();
	const fake = server(clock);
	const made = catalogues(fake.fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, sleep);
	const service = new CatalogueService(corpus, made.openalex, made.crossref, made.semanticScholar, memoryCatalogueFiles(), () => new Date(clock.now), () => Promise.resolve());
	const outcome = await service.semanticScholarAbstracts((text) => {
		if (text.includes(': 0 of 600')) service.cancel();
	});
	assert.equal(outcome.stopped, 'Stopped.');
	assert.equal(fake.sent.length, 1, 'the batch under way ended, the next was not asked');
});
