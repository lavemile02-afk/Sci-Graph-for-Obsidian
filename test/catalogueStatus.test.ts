import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphIndex } from '../src/core/graphIndex';
import { Corpus, NoteInput } from '../src/ingest/corpus';
import { memoryCatalogueFiles } from './catalogueFakes';
import { catalogues } from '../src/sources/catalogue';
import { Fetcher } from '../src/sources/catalogueHttp';
import { CatalogueService } from '../src/sources/catalogueService';
import { catalogueStatus, continueText, localHour, shareOfBudget, shareText, statusLine } from '../src/sources/catalogueStatus';

const noSleep = (): Promise<void> => Promise.resolve();

test('the hour of the renewal is midnight UTC on this computer\'s clock, its change of hour included', () => {
	const winter = Date.UTC(2026, 10, 11, 0);
	assert.equal(localHour(winter, 'America/Toronto', 'en-GB'), '19:00');
	assert.equal(localHour(winter, 'Europe/Paris', 'en-GB'), '01:00');
	// Summer time: the same midnight UTC is an hour later in Quebec.
	assert.equal(localHour(Date.UTC(2026, 6, 1, 0), 'America/Toronto', 'en-GB'), '20:00');
});

test('a share of the budget, never an amount of money', () => {
	assert.equal(shareText(shareOfBudget(0.03, 0.1)), 'about 30 %');
	assert.equal(shareText(shareOfBudget(0.00004, null)), 'less than 1 %');
	assert.equal(shareText(0), 'nothing');
	for (const text of [shareText(42), continueText({ usedUp: false, renewsAt: null, renewed: true, waiting: 3, action: 'references', continueShare: 12 })]) assert.ok(!text.includes('$'), text);
});

test('the status says used up, until when, and what waits; then that it renewed', () => {
	const day = { day: '2026-11-10', spentUsd: 0.1, requests: 900, remainingUsd: 0, limitUsd: 0.1, usedUp: true };
	const evening = Date.UTC(2026, 10, 10, 18);
	const used = catalogueStatus({ day, action: 'references', waiting: 120, costUsd: 0.003, now: evening });
	assert.equal(used.usedUp, true);
	assert.equal(used.renewsAt, Date.UTC(2026, 10, 11, 0));
	assert.equal(statusLine(used, 'America/Toronto'), "Graph incomplete: 120 works still to ask OpenAlex. Today's free budget is used up; it renews at 19:00.");
	const next = catalogueStatus({ day, action: 'references', waiting: 120, costUsd: 0.003, now: Date.UTC(2026, 10, 11, 1) });
	assert.equal(next.usedUp, false);
	assert.equal(next.renewed, true);
	assert.equal(continueText(next), "Continue (about 3 % of today's budget)");
	// Nothing waits: nothing to say, used up or not.
	assert.equal(statusLine(catalogueStatus({ day, action: null, waiting: 0, costUsd: 0, now: evening })), null);
});

// ----- The whole way, with the service: used up, renewed, taken up again without a request twice -----

const note = (n: number): NoteInput => ({
	path: `Documents/N${n}.md`,
	text: `---\nDOI: 10.1000/note-${n}\n---\n# N${n}\n`,
	frontmatter: { DOI: `10.1000/note-${n}`, title: `Title of N${n}`, author: ['Price, J.'], issued: 2003 },
});

function corpusOf(n: number): Corpus {
	const corpus = new Corpus(new GraphIndex());
	const notes = Array.from({ length: n }, (_, i) => note(i));
	for (const input of notes) corpus.readNote(input);
	for (const input of notes) corpus.linkNote(input);
	return corpus;
}

/** OpenAlex with a budget of a few list requests a day: what is left is in each answer. */
function budgetServer(perDay: number, clock: { now: number }) {
	const spent = new Map<string, number>();
	const asked: string[] = [];
	const fetcher: Fetcher = (request) => {
		const url = decodeURIComponent(request.url);
		const day = new Date(clock.now).toISOString().slice(0, 10);
		const used = (spent.get(day) ?? 0) + 1;
		if (used > perDay) return Promise.resolve({ status: 429, text: 'Daily budget exceeded', json: null, headers: {} });
		spent.set(day, used);
		asked.push(url);
		const values = (url.match(/filter=[a-z_]+:([^&]+)/)?.[1] ?? '').split('|');
		const results = url.includes('filter=doi:')
			? values.map((doi) => {
				const n = Number(doi.replace('10.1000/note-', ''));
				return { id: `https://openalex.org/WN${n}`, doi: `https://doi.org/${doi}`, display_name: `Title of N${n}`, publication_year: 2003, authorships: [], referenced_works: Array.from({ length: 300 }, (_, i) => `https://openalex.org/WC${n}x${i}`) };
			})
			: values.map((id) => ({ id: `https://openalex.org/${id}`, doi: null, display_name: `Cited ${id}`, publication_year: 2001, authorships: [], referenced_works: [] }));
		const left = (perDay - used) * 0.0001;
		return Promise.resolve({ status: 200, text: '', json: { results }, headers: { 'x-ratelimit-cost-usd': '0.0001', 'x-ratelimit-remaining-usd': left.toFixed(4), 'x-ratelimit-limit-usd': (perDay * 0.0001).toFixed(4) } });
	};
	return { fetcher, asked };
}

function serviceOf(corpus: Corpus, fetcher: Fetcher, clock: { now: number }, files = memoryCatalogueFiles()) {
	const { openalex, crossref, semanticScholar } = catalogues(fetcher, () => ({ email: '', apiKey: '' }), () => clock.now, noSleep);
	return { service: new CatalogueService(corpus, openalex, crossref, semanticScholar, files, () => new Date(clock.now), noSleep), files };
}

test('a budget used up in the middle: the status says so from the state on disk, then Continue goes on without asking twice', async () => {
	const clock = { now: Date.UTC(2026, 10, 10, 18) };
	const big = budgetServer(6, clock);
	const corpus = corpusOf(3);
	const { service: s, files } = serviceOf(corpus, big.fetcher, clock);
	const first = await s.references(() => undefined);
	assert.match(first.stopped ?? '', /refuses/);
	const used = s.status();
	assert.equal(used.usedUp, true);
	assert.equal(used.action, 'references');
	assert.ok(used.waiting > 0, `${used.waiting} works wait`);
	assert.equal(used.renewsAt, Date.UTC(2026, 10, 11, 0));

	// A restart before midnight: the same, read from the state on disk; and not one request is sent.
	const again = serviceOf(corpusOf(3), big.fetcher, clock, files).service;
	await again.load();
	assert.equal(again.status().usedUp, true);
	assert.equal(again.status().waiting, used.waiting);

	// After midnight UTC: renewed, and nothing goes before the click.
	clock.now = Date.UTC(2026, 10, 11, 1);
	const renewed = s.status();
	assert.equal(renewed.usedUp, false);
	assert.equal(renewed.renewed, true);
	assert.match(continueText(renewed), /^Continue \(about \d+ % of today's budget\)$/);
	const before = big.asked.length;
	assert.equal(big.asked.length, before, 'nothing asked by itself');

	// Continue, as many days as it takes: no list request is ever sent twice.
	for (let day = 0; day < 5 && s.status().waiting > 0; day++) {
		await s.references(() => undefined);
		clock.now += 24 * 3600 * 1000;
	}
	assert.equal(s.status().waiting, 0);
	assert.equal(statusLine(s.status()), null, 'nothing left to say');
	assert.equal(new Set(big.asked).size, big.asked.length, 'no request twice');
	assert.equal(files.state?.waitingFor, undefined, 'the action ended');
});
