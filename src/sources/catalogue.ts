import { usableDoi } from '../core/identifiers';
import type { AssertionValue } from '../core/model';
import { DOCUMENT_TYPE } from '../core/vocabulary';
import { CatalogueAnswerError, CatalogueLimitError, CatalogueOfflineError, Fetcher } from './catalogueHttp';
import { askableDoi, CROSSREF_BATCH, CrossrefClient,RawCrossref, valuesOfCrossref } from './crossrefClient';
import { valuesOfWork } from './catalogueValues';
import { SemanticScholarClient } from './semanticScholarClient';
import { ABSTRACT_SELECT, BATCH_SIZE, CITING_SELECT, details, DETAILS_SELECT, LIST_COST_USD, OpenAlexClient, PAGE_SIZE, RawDetails, RawWork, SELECT, summarize, TYPES_SELECT, WorkSummary } from './openalexClient';

/**
 * One port for the catalogues: whatever asks them gets records of the same shape, kept
 * as they came in `catalogues/` and laid over the works as statements. No Obsidian here.
 */

/** What an action says when the user stopped it. */
export const STOPPED = 'Stopped.';

export type CatalogueSource = 'openalex' | 'crossref' | 'semanticscholar';

export interface CatalogueRecord {
	source: CatalogueSource;
	openalex?: string;
	doi?: string;
	values: Record<string, AssertionValue>;
	/** OpenAlex ids of the works it cites. */
	references?: string[];
	citedByCount?: number;
	/** The classification: laid as `about topic:…` statements with their score. */
	topics?: [string, number][];
	keywords?: [string, number][];
	pdf?: string | null;
	openAccess?: string | null;
	/** Whether a work no one has yet may be born from this record. */
	create?: boolean;
	/** The work it was found for, by a search: nothing in its identifiers says so yet. */
	target?: string;
}

/** What a catalogue answered for some DOIs. */
export interface Lookup {
	records: CatalogueRecord[];
	/** The DOIs asked about that it does not know. */
	unknown: string[];
	/** Every DOI it answered for, known or not (OpenAlex only). */
	asked?: string[];
	/** Why it stopped before the end, if it did: what came before is kept. */
	stopped?: Error;
}

/** Refused, the network gone, or an error answered: what was received stays, and nothing else is asked. */
export const stops = (error: unknown): Error => {
	if (error instanceof CatalogueLimitError || error instanceof CatalogueOfflineError || error instanceof CatalogueAnswerError) return error;
	throw error;
};

export interface Catalogue {
	readonly source: CatalogueSource;
	readonly limited: boolean;
	byDois(dois: string[], onProgress?: (done: number, total: number) => void): Promise<Lookup>;
}

function summaryRecord(work: WorkSummary, create: boolean, withReferences: boolean): CatalogueRecord {
	const doi = work.doi ? (usableDoi(work.doi) ?? undefined) : undefined;
	return {
		source: 'openalex',
		openalex: work.id,
		...(doi ? { doi } : {}),
		values: { ...valuesOfWork({ id: work.id, doi: doi ?? null, title: work.title, year: work.year, authors: work.authors, venue: work.venue }, undefined, undefined), ...(work.type ? { [DOCUMENT_TYPE]: work.type } : {}) },
		...(withReferences ? { references: work.references } : {}),
		citedByCount: work.citedByCount,
		...(work.topics ? { topics: work.topics } : {}),
		...(work.keywords ? { keywords: work.keywords } : {}),
		create,
	};
}

interface ListAnswer<T> {
	meta?: { count?: number };
	results?: T[];
}

/** How far OpenAlex goes by page number. */
const PAGED_AT_MOST = 10_000;

/** What a DOI may hold to be listed with others: `|`, `,`, `+`, quotes and the like mean something in a filter. */
const LISTABLE_DOI = /^10\.\d{4,9}\/[a-z0-9._\-/()<>:;]+$/;

export const inBatches = <T,>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export class OpenAlexCatalogue implements Catalogue {
	readonly source = 'openalex';

	constructor(readonly client: OpenAlexClient) {}

	get limited(): boolean {
		return this.client.isRateLimited;
	}

	private async listBy(field: 'doi' | 'openalex_id', values: string[], onProgress?: (done: number, total: number) => void, select = SELECT): Promise<{ works: WorkSummary[]; asked: string[]; stopped?: Error }> {
		const works: WorkSummary[] = [];
		const asked: string[] = [];
		// A DOI that would read as a filter's own signs is asked alone, by a lookup, which is free.
		const alone = field === 'doi' ? values.filter((v) => !LISTABLE_DOI.test(v)) : [];
		const listed = alone.length > 0 ? values.filter((v) => LISTABLE_DOI.test(v)) : values;
		try {
			for (const [i, batch] of inBatches(listed, BATCH_SIZE).entries()) {
				onProgress?.(i * BATCH_SIZE, values.length);
				await this.askList(field, batch, works, asked, select);
			}
			for (const doi of alone) await this.askAlone(doi, works, asked);
		} catch (error) {
			return { works, asked, stopped: stops(error) };
		}
		onProgress?.(values.length, values.length);
		return { works, asked };
	}

	/** One list; refused as a bad request (400), asked again in halves, down to a value alone. */
	private async askList(field: 'doi' | 'openalex_id', batch: string[], works: WorkSummary[], asked: string[], select: string): Promise<void> {
		try {
			const data = (await this.client.request('/works', { filter: `${field}:${batch.join('|')}`, 'per-page': String(BATCH_SIZE), select })) as ListAnswer<RawWork> | null;
			for (const raw of data?.results ?? []) works.push(summarize(raw));
			asked.push(...batch);
		} catch (error) {
			if (!(error instanceof CatalogueAnswerError) || error.status !== 400) throw error;
			const [only] = batch;
			if (batch.length === 1 && only !== undefined) {
				// A DOI refused in a list may still be found by a lookup; an id refused is one OpenAlex does not have.
				if (field === 'doi') await this.askAlone(only, works, asked);
				else asked.push(only);
				return;
			}
			const half = Math.ceil(batch.length / 2);
			await this.askList(field, batch.slice(0, half), works, asked, select);
			await this.askList(field, batch.slice(half), works, asked, select);
		}
	}

	private async askAlone(doi: string, works: WorkSummary[], asked: string[]): Promise<void> {
		try {
			const raw = (await this.client.request(`/works/doi:${encodeURIComponent(doi).replace(/%2F/gi, '/')}`, { select: SELECT })) as RawWork | null;
			if (raw?.id) works.push(summarize(raw));
		} catch (error) {
			// Refused even alone: no catalogue can be asked about it as it is written.
			if (!(error instanceof CatalogueAnswerError) || error.status !== 400) throw error;
		}
		asked.push(doi);
	}

	/** Works of the corpus, with what they cite. */
	async byDois(dois: string[], onProgress?: (done: number, total: number) => void): Promise<Lookup> {
		const { works, asked, stopped } = await this.listBy('doi', dois, onProgress);
		const known = new Set(works.flatMap((w) => (w.doi ? [w.doi] : [])));
		return { records: works.map((w) => summaryRecord(w, false, true)), asked, unknown: asked.filter((d) => !known.has(d)), ...(stopped ? { stopped } : {}) };
	}

	/** The works these ids name, born if need be; those OpenAlex no longer has are said apart (merged, or removed). */
	async byIds(ids: string[], onProgress?: (done: number, total: number) => void): Promise<{ records: CatalogueRecord[]; missing: string[]; stopped?: Error }> {
		const { works, asked, stopped } = await this.listBy('openalex_id', ids, onProgress);
		const known = new Set(works.map((w) => w.id));
		return { records: works.map((w) => summaryRecord(w, true, false)), missing: asked.filter((id) => !known.has(id)), ...(stopped ? { stopped } : {}) };
	}

	/** The abstracts of works by their ids; `asked` holds every id answered, with an abstract or without. */
	async abstracts(ids: string[], onProgress?: (done: number, total: number) => void): Promise<{ records: CatalogueRecord[]; asked: string[]; stopped?: Error }> {
		const { works, asked, stopped } = await this.listBy('openalex_id', ids, onProgress, ABSTRACT_SELECT);
		const records = works.flatMap((w): CatalogueRecord[] => (w.abstract ? [{ source: 'openalex', openalex: w.id, values: { abstract: w.abstract } }] : []));
		return { records, asked, ...(stopped ? { stopped } : {}) };
	}

	/** The type and the topics of works by their ids; `asked` holds every id answered, with or without them. */
	async types(ids: string[], onProgress?: (done: number, total: number) => void): Promise<{ records: CatalogueRecord[]; asked: string[]; stopped?: Error }> {
		const { works, asked, stopped } = await this.listBy('openalex_id', ids, onProgress, TYPES_SELECT);
		const records = works.flatMap((w): CatalogueRecord[] => (w.type || w.topics?.length ? [{ source: 'openalex', openalex: w.id, values: w.type ? { [DOCUMENT_TYPE]: w.type } : {}, ...(w.topics ? { topics: w.topics } : {}) }] : []));
		return { records, asked, ...(stopped ? { stopped } : {}) };
	}

	/**
	 * Every work citing this one, page after page. Their own references are given apart (`references`): drawn on the map,
	 * never laid as citations (spec 10).
	 * By page number, not cursor: without an API key, OpenAlex refuses a cursor past the first
	 * page (401, seen 2026-11-10). Page numbers reach its first 10,000 works.
	 */
	async citing(id: string): Promise<{ records: CatalogueRecord[]; references: Map<string, string[]>; stopped?: Error }> {
		const records: CatalogueRecord[] = [];
		const references = new Map<string, string[]>();
		try {
			for (let page = 1; ; page++) {
				const data = (await this.client.request('/works', { filter: `cites:${id}`, 'per-page': String(PAGE_SIZE), page: String(page), select: CITING_SELECT })) as ListAnswer<RawWork> | null;
				const results: RawWork[] = data?.results ?? [];
				for (const raw of results) {
					const work = summarize(raw);
					records.push({ ...summaryRecord(work, true, false), references: [id] });
					references.set(work.id, work.references);
				}
				const total = Math.min(data?.meta?.count ?? Infinity, PAGED_AT_MOST);
				if (results.length < PAGE_SIZE || page * PAGE_SIZE >= total) break;
			}
		} catch (error) {
			return { records, references, stopped: stops(error) };
		}
		return { records, references };
	}

	/** The reference lists of works by their ids, nothing else; `null` for a work asked and not answered. */
	async referenceLists(ids: string[], onProgress?: (done: number, total: number) => void): Promise<{ lists: Map<string, string[] | null>; stopped?: Error }> {
		const { works, asked, stopped } = await this.listBy('openalex_id', ids, onProgress, 'id,referenced_works');
		const found = new Map(works.map((w) => [w.id, w.references]));
		return { lists: new Map(asked.map((id) => [id, found.get(id) ?? null])), ...(stopped ? { stopped } : {}) };
	}

	/** The full record of one work. A lookup by id or DOI costs nothing. */
	async details(ref: { openalex?: string; doi?: string }): Promise<CatalogueRecord | null> {
		const path = ref.openalex ? `/works/${ref.openalex}` : ref.doi ? `/works/doi:${ref.doi}` : null;
		if (!path) return null;
		const raw = (await this.client.request(path, { select: DETAILS_SELECT })) as RawDetails | null;
		if (!raw?.id) return null;
		const d = details(raw);
		const doi = d.doi ? (usableDoi(d.doi) ?? undefined) : undefined;
		return {
			source: 'openalex',
			openalex: d.id,
			...(doi ? { doi } : {}),
			values: { ...valuesOfWork({ id: d.id, doi: doi ?? null, title: d.title, year: d.year, authors: d.authors, venue: d.journal }, { ...d }, d.abstract ?? undefined), ...(d.type ? { [DOCUMENT_TYPE]: d.type } : {}) },
			pdf: d.pdfUrl,
			openAccess: d.openAccessUrl,
		};
	}
}

function crossrefRecord(raw: RawCrossref, create: boolean): CatalogueRecord {
	const values = valuesOfCrossref(raw);
	const doi = typeof values.DOI === 'string' ? (usableDoi(values.DOI) ?? undefined) : undefined;
	return { source: 'crossref', ...(doi ? { doi } : {}), values, create };
}

export class CrossrefCatalogue implements Catalogue {
	readonly source = 'crossref';

	constructor(readonly client: CrossrefClient) {}

	get limited(): boolean {
		return this.client.isRateLimited;
	}

	async byDois(dois: string[], onProgress?: (done: number, total: number) => void): Promise<Lookup> {
		const records: CatalogueRecord[] = [];
		const asked: string[] = [];
		let stopped: Error | undefined;
		for (const [i, batch] of inBatches(dois, CROSSREF_BATCH).entries()) {
			onProgress?.(i * CROSSREF_BATCH, dois.length);
			try {
				for (const raw of await this.client.byDois(batch)) records.push(crossrefRecord(raw, false));
				// One that could not be sent is not one Crossref does not know.
				asked.push(...batch.filter(askableDoi));
			} catch (error) {
				stopped = stops(error);
				break;
			}
		}
		if (!stopped) onProgress?.(dois.length, dois.length);
		const known = new Set(records.flatMap((r) => (r.doi ? [r.doi] : [])));
		return { records, unknown: asked.filter((d) => !known.has(d)), ...(stopped ? { stopped } : {}) };
	}

	/** Candidates for a reference without a DOI, for the caller to accept only if certain. */
	async search(reference: string): Promise<CatalogueRecord[]> {
		return (await this.client.search(reference)).map((raw) => crossrefRecord(raw, false));
	}
}

/** The catalogues, from one way of asking. */
export function catalogues(fetcher: Fetcher, options: () => { email: string; apiKey: string }, now?: () => number, sleep?: (ms: number) => Promise<void>): { openalex: OpenAlexCatalogue; crossref: CrossrefCatalogue; semanticScholar: SemanticScholarClient } {
	return { openalex: new OpenAlexCatalogue(new OpenAlexClient(fetcher, options, now, sleep)), crossref: new CrossrefCatalogue(new CrossrefClient(fetcher, options, now, sleep)), semanticScholar: new SemanticScholarClient(fetcher, now, sleep) };
}

/** How many list requests a batched action will send, and what they cost at most. */
export const listCost = (items: number, perRequest = BATCH_SIZE): { requests: number; costUsd: number } => {
	const requests = Math.ceil(items / perRequest);
	return { requests, costUsd: requests * LIST_COST_USD };
};
