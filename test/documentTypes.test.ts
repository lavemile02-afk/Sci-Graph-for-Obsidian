import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphIndex } from '../src/core/graphIndex';
import { WorkFile } from '../src/core/model';
import { displayedText } from '../src/core/priority';
import { DOCUMENT_TYPE, isNonPublicationTitle } from '../src/core/vocabulary';
import { Corpus } from '../src/ingest/corpus';
import { memoryCatalogueFiles } from './catalogueFakes';
import { catalogues } from '../src/sources/catalogue';
import { applyRecords } from '../src/sources/catalogueApply';
import { CatalogueService } from '../src/sources/catalogueService';
import { typeIds } from '../src/sources/catalogueTypes';
import type { Fetcher } from '../src/sources/catalogueHttp';
import { CITING_SELECT, SELECT, summarize, TYPES_SELECT } from '../src/sources/openalexClient';
import { isPublication } from '../src/ui/mapWorks';

const noSleep = (): Promise<void> => Promise.resolve();
const KNOWN = 'W5';

/** Ghosts W0 to W(n-1), as an earlier "Get the references" would have left them; W5 already shows its type. */
async function corpusOf(n: number): Promise<Corpus> {
	const corpus = new Corpus(new GraphIndex());
	const episode = corpus.newEpisode('references', 'openalex');
	const records = Array.from({ length: n }, (_, i) => ({ source: 'openalex' as const, openalex: `W${i}`, create: true, values: { title: `Ghost ${i}`, ...(`W${i}` === KNOWN ? { [DOCUMENT_TYPE]: 'article' } : {}) } }));
	await applyRecords(corpus, records, episode);
	return corpus;
}

/** OpenAlex with a budget of a few list requests a day; W7 is a peer review, W9 has no type. */
function typeServer(perDay: number, clock: { now: number }) {
	const spent = new Map<string, number>();
	const asked: string[] = [];
	const urls: string[] = [];
	const fetcher: Fetcher = (request) => {
		const url = decodeURIComponent(request.url);
		const day = new Date(clock.now).toISOString().slice(0, 10);
		const used = (spent.get(day) ?? 0) + 1;
		if (used > perDay) return Promise.resolve({ status: 429, text: 'Daily budget exceeded', json: null, headers: {} });
		spent.set(day, used);
		urls.push(url);
		const ids = (url.match(/filter=openalex_id:([^&]+)/)?.[1] ?? '').split('|');
		asked.push(...ids);
		const results = ids.map((id) => ({
			id: `https://openalex.org/${id}`,
			...(id === 'W9' ? {} : { type: id === 'W7' ? 'peer-review' : 'article' }),
			topics: [{ id: 'https://openalex.org/T123', score: 0.9 }],
		}));
		const left = ((perDay - used) * 0.0001).toFixed(4);
		return Promise.resolve({ status: 200, text: '', json: { results }, headers: { 'x-ratelimit-cost-usd': '0.0001', 'x-ratelimit-remaining-usd': left, 'x-ratelimit-limit-usd': (perDay * 0.0001).toFixed(4) } });
	};
	return { fetcher, asked, urls };
}

function serviceOf(corpus: Corpus, fetcher: Fetcher, clock: { now: number }) {
	const files = memoryCatalogueFiles();
	const { openalex, crossref, semanticScholar } = catalogues(fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, noSleep);
	return { service: new CatalogueService(corpus, openalex, crossref, semanticScholar, files, () => new Date(clock.now), noSleep), files };
}

const worksOf = (corpus: Corpus): WorkFile[] => [...corpus.index.works.values()];
const workOf = (corpus: Corpus, id: string): WorkFile => corpus.index.withExternalId('openalex', id)[0] as WorkFile;

test('the type is selected on every list and read from an answer', () => {
	assert.match(SELECT, /(^|,)type(,|$)/);
	assert.match(CITING_SELECT, /(^|,)type(,|$)/);
	assert.equal(TYPES_SELECT, 'id,type,topics');
	assert.equal(summarize({ id: 'https://openalex.org/W1', type: 'erratum' }).type, 'erratum');
	assert.equal('type' in summarize({ id: 'https://openalex.org/W1', type: null }), false, 'no type, nothing said');
});

test('the type is laid as a statement of OpenAlex, apart from the CSL type', async () => {
	const corpus = await corpusOf(8);
	const statement = workOf(corpus, 'W3').assertions.find((a) => a.predicate === DOCUMENT_TYPE);
	assert.equal(statement, undefined);
	const known = workOf(corpus, KNOWN).assertions.find((a) => a.predicate === DOCUMENT_TYPE);
	assert.equal(known?.value, 'article');
	assert.equal(known?.source, 'openalex');
	assert.equal(workOf(corpus, KNOWN).assertions.some((a) => a.predicate === 'type'), false, 'the CSL type is not touched');
});

test('the plan counts only the works with an id and no type that were not asked yet', async () => {
	const clock = { now: Date.UTC(2026, 10, 12, 12) };
	const corpus = await corpusOf(120);
	const { service } = serviceOf(corpus, typeServer(10, clock).fetcher, clock);
	const plan = service.planTypes(worksOf(corpus));
	assert.equal(plan.works, 119, 'the work that shows a type is not counted');
	assert.equal(plan.requests, 3, 'fifty works to a request');
	assert.ok(plan.costUsd > 0);
	service.state.typesAt = { W1: 1, W2: 1 };
	assert.equal(service.planTypes(worksOf(corpus)).works, 117, 'a work already asked is not counted');
	assert.deepEqual(typeIds(worksOf(corpus).slice(0, 3), {}), ['W0', 'W1', 'W2']);
});

test('a run asks fifty works at a time for the two fields, keeps type and topics, and asks nothing twice', async () => {
	const clock = { now: Date.UTC(2026, 10, 12, 12) };
	const corpus = await corpusOf(120);
	const server = typeServer(10, clock);
	const { service, files } = serviceOf(corpus, server.fetcher, clock);
	const outcome = await service.types(worksOf(corpus), () => undefined);
	assert.equal(outcome.stopped, null);
	assert.equal(outcome.requests, 3);
	assert.equal(server.asked.length, 119);
	for (const url of server.urls) {
		assert.match(url, /per-page=50/);
		assert.match(url, /select=id,type,topics/);
		assert.ok((url.match(/filter=openalex_id:([^&]+)/)?.[1] ?? '').split('|').length <= 50);
	}
	assert.equal(displayedText(workOf(corpus, 'W7').assertions, DOCUMENT_TYPE), 'peer-review');
	assert.equal(displayedText(workOf(corpus, 'W3').assertions, DOCUMENT_TYPE), 'article');
	assert.equal(displayedText(workOf(corpus, 'W9').assertions, DOCUMENT_TYPE), '', 'OpenAlex gave no type');
	assert.notEqual(files.state?.typesAt?.W9, undefined, 'answered without a type counts as asked');
	const kept = [...files.parts.values()].flat(2);
	assert.deepEqual(kept.find((r) => r.openalex === 'W7')?.values, { [DOCUMENT_TYPE]: 'peer-review' }, 'the type is in the kept answers');
	assert.deepEqual(kept.find((r) => r.openalex === 'W7')?.topics, [['T123', 0.9]], 'and the topics');

	const before = server.asked.length;
	const again = await service.types(worksOf(corpus), () => undefined);
	assert.equal(server.asked.length, before);
	assert.equal(again.requests, 0);
});

test('a stop or a used-up budget keeps what came; running again asks only the rest', async () => {
	const clock = { now: Date.UTC(2026, 10, 12, 12) };
	const corpus = await corpusOf(120);
	const server = typeServer(2, clock);
	const { service } = serviceOf(corpus, server.fetcher, clock);
	const first = await service.types(worksOf(corpus), () => undefined);
	assert.match(first.stopped ?? '', /refuses/);
	assert.equal(server.asked.length, 100);
	assert.equal(displayedText(workOf(corpus, 'W0').assertions, DOCUMENT_TYPE), 'article');
	assert.equal(service.planTypes(worksOf(corpus)).works, 19);

	clock.now = Date.UTC(2026, 10, 13, 1);
	const second = await service.types(worksOf(corpus), () => undefined);
	assert.equal(second.stopped, null);
	assert.equal(server.asked.length, 119);
	assert.equal(new Set(server.asked).size, server.asked.length, 'no work twice');

	// Stop between parts: cancelled before the first part, nothing is asked.
	const other = await corpusOf(300);
	const stop = typeServer(10, clock);
	const { service: s2 } = serviceOf(other, stop.fetcher, clock);
	const run = s2.types(worksOf(other), () => s2.cancel());
	const outcome = await run;
	assert.equal(outcome.stopped, 'Stopped.');
	assert.equal(stop.asked.length, 250, 'the part under way ended, the next was not asked');
	assert.equal(s2.planTypes(worksOf(other)).works, 49);
});

test('the map leaves out types that are not publications, and keeps works without a type', async () => {
	const clock = { now: Date.UTC(2026, 10, 12, 12) };
	const corpus = await corpusOf(12);
	const { service } = serviceOf(corpus, typeServer(10, clock).fetcher, clock);
	await service.types(worksOf(corpus), () => undefined);
	assert.equal(isPublication(workOf(corpus, 'W7')), false, 'a peer review');
	assert.equal(isPublication(workOf(corpus, 'W3')), true, 'an article');
	assert.equal(isPublication(workOf(corpus, 'W9')), true, 'no type: it stays');
});

test('titles of review exchanges and of parts of a volume name no publication; real titles stay', () => {
	for (const title of ['Reply on RC1', 'reply to CC2', 'Reply on RC1 & RC2', 'Comment on egusphere-2024-98', 'Review of egusphere-2022-65', 'Referee comment', 'Invited referee report', 'Preface', ' REFERENCES ', 'Index', 'Table of Contents', 'Acknowledgments', 'Acknowledgement', 'Editorial Board', 'Erratum', 'Errata']) {
		assert.equal(isNonPublicationTitle(title), true, title);
	}
	for (const title of ['Response to disturbance in a highly managed alluvial river', 'Reply to comment by Gracz on "Wetland drying"', 'Comment on "Micro-, meso-, and macroporosity of soil"', 'References to peat in early maps', 'Index of biotic integrity', 'A preface to restoration', '']) {
		assert.equal(isNonPublicationTitle(title), false, title);
	}
});

test('without a type, the title decides for the map; a type OpenAlex gave overrides it', async () => {
	const corpus = new Corpus(new GraphIndex());
	const titled = (openalex: string, title: string, type?: string) => ({ source: 'openalex' as const, openalex, create: true, values: { title, ...(type ? { [DOCUMENT_TYPE]: type } : {}) } });
	await applyRecords(corpus, [titled('W1', 'Preface'), titled('W2', 'Preface', 'article')], corpus.newEpisode('references', 'openalex'));
	assert.equal(isPublication(workOf(corpus, 'W1')), false);
	assert.equal(isPublication(workOf(corpus, 'W2')), true);
});

test('the topics a catalogue answered become `about topic:` statements with their score, once', async () => {
	const corpus = new Corpus(new GraphIndex());
	const record = { source: 'openalex' as const, openalex: 'W1', create: true, values: { title: 'Peat' }, topics: [['T12091', 0.99], ['T10716', 0.002]] as [string, number][] };
	await applyRecords(corpus, [record], corpus.newEpisode('references', 'openalex'));
	await applyRecords(corpus, [record], corpus.newEpisode('references', 'openalex'));
	const about = workOf(corpus, 'W1').assertions.filter((a) => a.predicate === 'about');
	assert.deepEqual(about.map((a) => [a.object, a.score]), [['topic:T12091', 0.99], ['topic:T10716', 0.002]]);
});
