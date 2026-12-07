import assert from 'node:assert/strict';
import { test } from 'node:test';
import { abstractFromIndex, Fetcher, OpenAlexClient, OpenAlexLimitError, surnameOf, workCitation } from '../src/sources/openalexClient';

const answering = (status: number, text = '', json: unknown = {}) => {
	const urls: string[] = [];
	const fetcher: Fetcher = (request) => {
		urls.push(request.url);
		return Promise.resolve({ status, text, json });
	};
	return { urls, fetcher };
};
const options = () => ({ email: '', apiKey: '' });

test('asks OpenAlex for a path with its parameters, and reads a missing work as null', async () => {
	const found = answering(200, '', { results: [] });
	assert.deepEqual(await new OpenAlexClient(found.fetcher, () => ({ email: 'a@b.c', apiKey: '' })).request('/works', { filter: 'doi:x' }), { results: [] });
	assert.equal(found.urls[0], 'https://api.openalex.org/works?filter=doi%3Ax&mailto=a%40b.c');
	assert.equal(await new OpenAlexClient(answering(404).fetcher, options).request('/works/W1', {}), null);
	const failing = answering(500);
	await assert.rejects(new OpenAlexClient(failing.fetcher, options, Date.now, () => Promise.resolve()).request('/works', {}), /answered with an error \(500\)/);
	assert.equal(failing.urls.length, 3, 'an error of the server is asked again twice');
});

test('stops asking until midnight UTC once the daily budget is used up', async () => {
	const now = Date.UTC(2026, 10, 5, 15);
	const { urls, fetcher } = answering(429, 'Insufficient budget');
	const client = new OpenAlexClient(fetcher, options, () => now);
	const limits: OpenAlexLimitError[] = [];
	client.onLimit = (error) => limits.push(error);
	await assert.rejects(client.request('/works', {}), OpenAlexLimitError);
	assert.equal(limits[0]?.until, Date.UTC(2026, 10, 6));
	assert.ok(client.isRateLimited);
	await assert.rejects(client.request('/works', {}), OpenAlexLimitError);
	assert.equal(urls.length, 1);
});

test('waits a minute only when OpenAlex is overloaded', async () => {
	const now = Date.UTC(2026, 10, 5, 15);
	const client = new OpenAlexClient(answering(429, 'Too many requests').fetcher, options, () => now);
	await assert.rejects(client.request('/works', {}), (error: OpenAlexLimitError) => error.until === now + 60_000);
});

test('rebuilds an abstract from its inverted index', () => {
	assert.equal(abstractFromIndex({ water: [1], Peat: [0], table: [2] }), 'Peat water table');
	assert.equal(abstractFromIndex(null), null);
});

test('keeps name particles in surnames from OpenAlex', () => {
	assert.equal(surnameOf('Paul J. Van den Brink'), 'Van den Brink');
	assert.equal(surnameOf('Cajo J. F. ter Braak'), 'ter Braak');
	assert.equal(surnameOf('Miquel De Cáceres'), 'De Cáceres');
	assert.equal(surnameOf('Benoît Bourgeois'), 'Bourgeois');
	assert.equal(surnameOf('Line Rochefort'), 'Rochefort');
	assert.equal(surnameOf('Van Morrison'), 'Morrison');
});

test('writes citations of works outside the vault', () => {
	const base = { id: 'W1', doi: null, title: 'T', venue: null, references: [], citedByCount: 0 };
	assert.equal(
		workCitation({ ...base, year: 1999, authors: ['Paul J. Van den Brink', 'Cajo J. F. ter Braak'] }, 'fr'),
		'Van den Brink et ter Braak, 1999',
	);
	assert.equal(workCitation({ ...base, year: null, authors: ['A B', 'C D', 'E F'] }, 'en'), 'B et al., n.d.');
});
