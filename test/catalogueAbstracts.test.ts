import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphIndex } from '../src/core/graphIndex';
import { WorkFile } from '../src/core/model';
import { displayedText } from '../src/core/priority';
import { Corpus } from '../src/ingest/corpus';
import { memoryCatalogueFiles } from './catalogueFakes';
import { catalogues } from '../src/sources/catalogue';
import { applyRecords } from '../src/sources/catalogueApply';
import { CatalogueService } from '../src/sources/catalogueService';
import { continueText } from '../src/sources/catalogueStatus';
import type { Fetcher } from '../src/sources/catalogueHttp';

const noSleep = (): Promise<void> => Promise.resolve();
const MISSING = 'W7';
const KNOWN = 'W5';

/** Ghosts W0 to W(n-1), as an earlier "Get the references" would have left them; W5 already shows an abstract. */
async function corpusOf(n: number): Promise<Corpus> {
	const corpus = new Corpus(new GraphIndex());
	const episode = corpus.newEpisode('references', 'openalex');
	const records = Array.from({ length: n }, (_, i) => ({ source: 'openalex' as const, openalex: `W${i}`, create: true, values: { title: `Ghost ${i}`, ...(`W${i}` === KNOWN ? { abstract: 'Already shown.' } : {}) } }));
	await applyRecords(corpus, records, episode);
	return corpus;
}

/** OpenAlex with a budget of a few list requests a day; the work MISSING has no abstract. */
function abstractServer(perDay: number, clock: { now: number }) {
	const spent = new Map<string, number>();
	const asked: string[] = [];
	const fetcher: Fetcher = (request) => {
		const url = decodeURIComponent(request.url);
		const day = new Date(clock.now).toISOString().slice(0, 10);
		const used = (spent.get(day) ?? 0) + 1;
		if (used > perDay) return Promise.resolve({ status: 429, text: 'Daily budget exceeded', json: null, headers: {} });
		spent.set(day, used);
		assert.ok(url.includes('abstract_inverted_index'), 'the abstract is selected');
		assert.ok(!url.includes('referenced_works'), 'and nothing else that is not needed');
		const ids = (url.match(/filter=openalex_id:([^&]+)/)?.[1] ?? '').split('|');
		asked.push(...ids);
		const results = ids.map((id) => ({ id: `https://openalex.org/${id}`, doi: null, abstract_inverted_index: id === MISSING ? null : { Abstract: [0], of: [1], [id]: [2] } }));
		const left = ((perDay - used) * 0.0001).toFixed(4);
		return Promise.resolve({ status: 200, text: '', json: { results }, headers: { 'x-ratelimit-cost-usd': '0.0001', 'x-ratelimit-remaining-usd': left, 'x-ratelimit-limit-usd': (perDay * 0.0001).toFixed(4) } });
	};
	return { fetcher, asked };
}

function serviceOf(corpus: Corpus, fetcher: Fetcher, clock: { now: number }, files = memoryCatalogueFiles()) {
	const { openalex, crossref, semanticScholar } = catalogues(fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, noSleep);
	return { service: new CatalogueService(corpus, openalex, crossref, semanticScholar, files, () => new Date(clock.now), noSleep), files };
}

const workOf = (corpus: Corpus, id: string): WorkFile => corpus.index.withExternalId('openalex', id)[0] as WorkFile;

test('the plan counts only the works without an abstract that were not asked yet', async () => {
	const clock = { now: Date.UTC(2026, 10, 12, 12) };
	const corpus = await corpusOf(120);
	const { service: s } = serviceOf(corpus, abstractServer(10, clock).fetcher, clock);
	const plan = s.planAbstracts();
	assert.equal(plan.works, 119, 'the work that shows an abstract is not counted');
	assert.equal(plan.requests, 3);
	assert.ok(plan.costUsd > 0);
	s.state.abstractsAt = { W1: 1, W2: 1 };
	assert.equal(s.planAbstracts().works, 117, 'a work already asked is not counted');
});

test('a run writes the abstracts and marks every work answered as asked; a second run asks nothing', async () => {
	const clock = { now: Date.UTC(2026, 10, 12, 12) };
	const corpus = await corpusOf(120);
	const server = abstractServer(10, clock);
	const { service: s, files } = serviceOf(corpus, server.fetcher, clock);
	const outcome = await s.abstracts(() => undefined);
	assert.equal(outcome.stopped, null);
	assert.equal(outcome.requests, 3);
	assert.equal(server.asked.length, 119);
	assert.equal(displayedText(workOf(corpus, 'W3').assertions, 'abstract'), 'Abstract of W3');
	assert.equal(workOf(corpus, 'W3').assertions.find((a) => a.predicate === 'abstract')?.source, 'openalex');
	assert.equal(displayedText(workOf(corpus, KNOWN).assertions, 'abstract'), 'Already shown.', 'what was shown is left alone');
	assert.equal(displayedText(workOf(corpus, MISSING).assertions, 'abstract'), '', 'OpenAlex has none for this one');
	assert.notEqual(s.state.abstractsAt?.[MISSING], undefined, 'answered without an abstract counts as asked');
	assert.equal(files.state?.abstractsAt?.[MISSING] === undefined, false, 'and the state on disk says so');
	assert.equal(s.planAbstracts().works, 0);

	const before = server.asked.length;
	const again = await s.abstracts(() => undefined);
	assert.equal(server.asked.length, before, 'nothing is asked twice');
	assert.equal(again.requests, 0);
});

test('a used-up budget keeps what came and waits for this action; after the renewal only the rest is asked', async () => {
	const clock = { now: Date.UTC(2026, 10, 12, 12) };
	const corpus = await corpusOf(120);
	const server = abstractServer(2, clock);
	const { service: s, files } = serviceOf(corpus, server.fetcher, clock);
	const first = await s.abstracts(() => undefined);
	assert.match(first.stopped ?? '', /refuses/);
	assert.equal(server.asked.length, 100, 'two lists of fifty came');
	assert.equal(displayedText(workOf(corpus, 'W0').assertions, 'abstract'), 'Abstract of W0', 'what came is kept');
	assert.equal(files.state?.waitingFor, 'abstracts');

	const used = s.status();
	assert.equal(used.usedUp, true);
	assert.equal(used.action, 'abstracts');
	assert.equal(used.waiting, 19, 'the works not answered yet');
	assert.equal(used.renewsAt, Date.UTC(2026, 10, 13, 0));

	clock.now = Date.UTC(2026, 10, 13, 1);
	const renewed = s.status();
	assert.equal(renewed.renewed, true);
	assert.equal(renewed.continueShare, 50, 'one list request of the two the day allows');
	assert.match(continueText(renewed), /^Continue \(about 50 % of today's budget\)$/);
	const before = server.asked.length;
	assert.equal(server.asked.length, before, 'nothing starts before the click');

	const second = await s.abstracts(() => undefined);
	assert.equal(second.stopped, null);
	assert.equal(server.asked.length, 119, 'only the rest was asked');
	assert.equal(new Set(server.asked).size, server.asked.length, 'no work twice');
	assert.equal(files.state?.waitingFor, undefined, 'the action ended');
	assert.equal(s.status().waiting, 0);
});
