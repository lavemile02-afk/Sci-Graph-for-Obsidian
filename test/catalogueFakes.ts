import { GraphIndex } from '../src/core/graphIndex';
import type { EpisodeFile } from '../src/core/model';
import { Corpus } from '../src/ingest/corpus';
import { catalogues, CatalogueRecord } from '../src/sources/catalogue';
import { Fetcher, HttpAnswer } from '../src/sources/catalogueHttp';
import { CatalogueService } from '../src/sources/catalogueService';
import type { CatalogueFiles, CatalogueState, Outcome } from '../src/sources/catalogueState';
import { statementsOf, undoEpisode } from '../src/sources/episodeReview';
import { noteInputs } from '../src/bench/references';

/**
 * Requests and cost of each action against the free daily budget (step 4), with the catalogues
 * answered from the cached benchmark data: the same requests as with the network, none sent.
 */

interface CachedWork {
	id: string;
	doi: string | null;
	title: string;
	year: number | null;
	authors: string[];
	venue: string | null;
	references: string[];
	citedByCount: number;
}

export interface BenchCache {
	works: Record<string, CachedWork>;
	doiToId: Record<string, string | null>;
	citing?: Record<string, { ids: string[] }>;
}

/** The files of the catalogues, in memory, as the disk would keep them; writes can be made to fail. */
export interface MemoryCatalogueFiles extends CatalogueFiles {
	parts: Map<string, CatalogueRecord[][]>;
	episodes: Map<string, EpisodeFile>;
	state: CatalogueState | null;
	/** Writes so far; from `failFrom` on, every write fails. */
	writes: number;
	failFrom: number | null;
	/** The citing works' reference lists, by episode. */
	lists: Map<string, Map<string, string[] | null>>;
}

export function memoryCatalogueFiles(): MemoryCatalogueFiles {
	const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
	const write = (): Promise<void> => {
		out.writes++;
		return out.failFrom !== null && out.writes >= out.failFrom ? Promise.reject(new Error('Could not write: the disk is full.')) : Promise.resolve();
	};
	const out: MemoryCatalogueFiles = {
		parts: new Map(),
		lists: new Map(),
		episodes: new Map(),
		state: null,
		writes: 0,
		failFrom: null,
		readState: () => Promise.resolve(out.state ? copy(out.state) : null),
		writeState: async (s) => {
			await write();
			out.state = copy(s);
		},
		writePart: async (episode, part, records) => {
			await write();
			const parts = out.parts.get(episode) ?? [];
			parts[part] = copy(records);
			out.parts.set(episode, parts);
		},
		writeEpisode: async (episode) => {
			await write();
			out.episodes.set(episode.id, copy(episode));
		},
		readRecords: (episode, _pause, from = 0) => {
			const parts = out.parts.get(episode);
			return Promise.resolve(parts ? copy(parts.slice(from).flat()) : null);
		},
		partsOf: (episode) => Promise.resolve(out.parts.get(episode)?.length ?? 0),
		dropParts: (episode) => {
			out.parts.delete(episode);
			return Promise.resolve();
		},
		listEpisodes: () => Promise.resolve([...out.episodes.values()].map(copy).sort((a, b) => a.started.localeCompare(b.started))),
		readCitingReferences: () => Promise.resolve(new Map([...out.lists.values()].flatMap((l) => [...l].map(([id, refs]): [string, string[]] => [id, refs ?? []])))),
		writeCitingReferences: async (episode, lists) => {
			await write();
			out.lists.set(episode, new Map(lists));
		},
	};
	return out;
}

const LIST_COST = '0.0001';
const FREE_DAILY_USD = 0.1;

const rawOf = (w: CachedWork) => ({
	id: `https://openalex.org/${w.id}`,
	doi: w.doi ? `https://doi.org/${w.doi}` : null,
	display_name: w.title,
	publication_year: w.year,
	authorships: w.authors.map((display_name) => ({ author: { display_name } })),
	primary_location: { source: { display_name: w.venue } },
	referenced_works: w.references.map((r) => `https://openalex.org/${r}`),
	cited_by_count: w.citedByCount,
});

export function answering(cache: BenchCache, sent: { crossref: number }): Fetcher {
	const list = (results: unknown[], meta: unknown = {}): HttpAnswer => ({ status: 200, text: '', json: { results, meta }, headers: { 'x-ratelimit-cost-usd': LIST_COST } });
	return (request) => {
		const url = new URL(request.url);
		if (url.hostname === 'api.crossref.org') {
			sent.crossref++;
			// Crossref's own data are not in the cache: every DOI is known, and says nothing more.
			const items = (url.searchParams.get('filter') ?? '').split(',').map((f) => ({ DOI: f.replace(/^doi:/, '') }));
			return Promise.resolve({ status: 200, text: '', json: { message: { items } } });
		}
		if (url.pathname.startsWith('/works/')) {
			const key = decodeURIComponent(url.pathname.slice('/works/'.length));
			const id = key.startsWith('doi:') ? cache.doiToId[key.slice(4)] : key;
			const work = cache.works[id ?? ''];
			return Promise.resolve(work ? { status: 200, text: '', json: rawOf(work), headers: { 'x-ratelimit-cost-usd': '0' } } : { status: 404, text: '', json: null });
		}
		const filter = url.searchParams.get('filter') ?? '';
		const [field, value = ''] = [filter.slice(0, filter.indexOf(':')), filter.slice(filter.indexOf(':') + 1)];
		if (field === 'doi') return Promise.resolve(list(value.split('|').flatMap((d) => cache.works[cache.doiToId[d] ?? ''] ?? []).map(rawOf)));
		if (field === 'openalex_id') return Promise.resolve(list(value.split('|').flatMap((id) => cache.works[id] ?? []).map(rawOf)));
		if (field === 'cites') {
			const ids = cache.citing?.[value]?.ids ?? [];
			const start = (Number(url.searchParams.get('page') ?? '1') - 1) * 200;
			const page = ids.slice(start, start + 200).flatMap((id) => cache.works[id] ?? []).map(rawOf);
			return Promise.resolve(list(page, { count: ids.length }));
		}
		return Promise.resolve({ status: 404, text: '', json: null });
	};
}

export interface Row {
	action: string;
	asked: number;
	requests: number;
	costUsd: number;
	statements: number;
	created: number;
	seconds: number;
}

export interface Measure {
	notes: number;
	worksBefore: number;
	rows: Row[];
	totalUsd: number;
	responsesMb: number;
	undo: { statementsLeft: number; extra: number; lostByUndo: number; mergedBeforeUndo: number };
}

const row = (action: string, asked: number, o: Outcome, seconds: number): Row => ({ action, asked, requests: o.requests, costUsd: o.costUsd, statements: o.episode?.counts.assertions ?? 0, created: o.episode?.counts.works_created ?? 0, seconds });

export async function measure(files: { path: string; text: string }[], cache: BenchCache): Promise<Measure> {
	const inputs = noteInputs(files);
	const corpus = new Corpus(new GraphIndex());
	for (const input of inputs) corpus.readNote(input);
	for (const input of inputs) corpus.linkNote(input);
	const worksBefore = corpus.index.works.size;
	const idsBefore = new Set(corpus.index.works.keys());
	const store = memoryCatalogueFiles();
	const sent = { crossref: 0 };
	const { openalex, crossref, semanticScholar } = catalogues(answering(cache, sent), () => ({ email: '', apiKey: '' }), Date.now, () => Promise.resolve());
	const service = new CatalogueService(corpus, openalex, crossref, semanticScholar, store, () => new Date(), () => Promise.resolve());
	await service.load();
	const silent = (): void => undefined;
	const episodes: EpisodeFile[] = [];
	const timed = async (action: string, asked: number, run: () => Promise<Outcome>): Promise<Row> => {
		const start = performance.now();
		const before = sent.crossref;
		const outcome = await run();
		if (outcome.episode) episodes.push(outcome.episode);
		return { ...row(action, asked, outcome, (performance.now() - start) / 1000), requests: outcome.requests + sent.crossref - before };
	};
	const rows: Row[] = [];
	rows.push(await timed('References of the notes, and the works they cite', service.planReferences().works, () => service.references(silent)));
	rows.push(await timed('Works citing the notes', service.planCiting(false).works, () => service.citing(false, silent)));
	const first = [...corpus.index.works.values()].find((w) => w.note && w.external_ids.some((e) => e.scheme === 'openalex'));
	if (first) rows.push(await timed('Details of one work (a lookup)', 1, () => service.completeWork(first)));
	rows.push(await timed('Metadata from Crossref (free)', service.planCrossref().works, () => service.completeFromCrossref(silent)));
	const bytes = [...store.parts.values()].flat(2).reduce((n, r) => n + JSON.stringify(r).length, 0);
	// Copies a catalogue's identifiers showed to be one work were merged before anything is undone.
	const mergedBeforeUndo = [...idsBefore].filter((id) => !corpus.index.works.has(id)).length;
	for (const episode of episodes.reverse()) await undoEpisode(corpus, episode);
	let statementsLeft = 0;
	for (const episode of episodes) statementsLeft += (await statementsOf(corpus, episode.id)).length;
	const lostByUndo = [...idsBefore].filter((id) => !corpus.index.works.has(id)).length - mergedBeforeUndo;
	const extra = [...corpus.index.works.keys()].filter((id) => !idsBefore.has(id)).length;
	return { notes: inputs.length, worksBefore, rows, totalUsd: rows.reduce((s, r) => s + r.costUsd, 0), responsesMb: bytes / 1048576, undo: { statementsLeft, extra, lostByUndo, mergedBeforeUndo } };
}

export function reportSection(m: Measure): string {
	const lines = [
		'## Catalogues: requests, cost, undo',
		'',
		`Command: \`node --max-old-space-size=4000 scripts/bench-catalogues.mjs\`. ${m.notes} notes of \`vault-copy/\`, ${m.worksBefore} works from their reference lists. OpenAlex is answered from \`data/openalex-cache-benchmark.json\`, at its real price per request; Crossref's data are not cached, so it answers empty records, which count requests only.`,
		'',
		'| Action | Asked about | Requests | Cost (USD) | Share of the free daily budget (0.10) | Statements added | Works created | Time here (s) |',
		'|---|---:|---:|---:|---:|---:|---:|---:|',
		...m.rows.map((r) => `| ${r.action} | ${r.asked} | ${r.requests} | ${r.costUsd.toFixed(4)} | ${((100 * r.costUsd) / FREE_DAILY_USD).toFixed(0)} % | ${r.statements} | ${r.created} | ${r.seconds.toFixed(1)} |`),
		`| **All of it** | | | **${m.totalUsd.toFixed(4)}** | **${((100 * m.totalUsd) / FREE_DAILY_USD).toFixed(0)} %** | | | |`,
		'',
		`Criterion (section 8): within the free daily budget without a key: **${m.totalUsd <= FREE_DAILY_USD ? 'met' : 'missed'}**. At the rate kept (9 requests a second), and Crossref's public pool at one a second, these requests take about ${Math.ceil(m.rows.reduce((s, r) => s + r.requests * (r.action.includes('Crossref') ? 1.05 : 0.11), 0))} s of waiting. What the catalogues answered weighs ${m.responsesMb.toFixed(1)} MB before compression.`,
		'',
		`Undoing every episode: ${m.undo.statementsLeft} statements left, ${m.undo.extra} works added left, ${m.undo.lostByUndo} works of the notes lost: **${m.undo.statementsLeft === 0 && m.undo.extra === 0 && m.undo.lostByUndo === 0 ? 'everything added is gone, and nothing else' : 'NOT AS IT WAS'}**. Tests: \`test/catalogues.test.ts\`. Before the undoing, the catalogues' identifiers had shown ${m.undo.mergedBeforeUndo} copies of a work among the ghosts, merged (decision 49); the plugin reads the notes again after an undoing, which brings those back.`,
		'',
		'Limits: the cache dates from an earlier listing, so the citing lists are those of that time; live, a work added since costs one list request more. Requests a real run repeats after a refusal are not counted.',
		'',
	];
	return lines.join('\n');
}
