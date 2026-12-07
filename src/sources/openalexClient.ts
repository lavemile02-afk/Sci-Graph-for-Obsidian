import { normalizeDoi } from '../core/identifiers';
import { BudgetDay, CatalogueAnswerError, CatalogueLimitError, emptyDay, Fetcher, HttpAnswer, nextUtcDay, readHeader, ThrottledRequests, utcDay } from './catalogueHttp';

/**
 * The network side of OpenAlex (https://openalex.org), a free and open index
 * of scholarly works: what a request asks for, how fast, what its answer
 * means. What is kept of the answers lives elsewhere. No Obsidian here: the
 * plugin hands over `requestUrl`.
 */

const API = 'https://api.openalex.org';
/** OpenAlex allows 10 requests per second; stay below. */
const MIN_INTERVAL_MS = 110;
/** Ids or DOIs per request (OpenAlex accepts up to 50 values in a filter). */
export const BATCH_SIZE = 50;
export const SELECT = 'id,doi,display_name,publication_year,authorships,primary_location,referenced_works,cited_by_count,type,topics,keywords';
/** The same without the references: for the many works citing the vault, whose own references are not needed. */
export const CITING_SELECT = 'id,doi,display_name,publication_year,authorships,primary_location,referenced_works,cited_by_count,type,topics,keywords';
/** Only what "Get the abstracts" needs: the id to lay the abstract on, and the abstract. */
export const ABSTRACT_SELECT = 'id,doi,abstract_inverted_index';
/** Only what "Get the document types and topics" needs. */
export const TYPES_SELECT = 'id,type,topics';
/** Works per page when listing the works citing a work (the most OpenAlex allows). */
export const PAGE_SIZE = 200;
export const DETAILS_SELECT =
	'id,doi,display_name,publication_year,authorships,type,biblio,primary_location,best_oa_location,open_access,language,abstract_inverted_index';

/** The topics of a work: OpenAlex topic id ("T12091") and score (0 to 1). */
export type WorkTopics = [string, number][];

/** What the plugin reads of a work. */
export interface WorkSummary {
	/** OpenAlex id, such as "W2741809807". */
	id: string;
	doi: string | null;
	title: string;
	year: number | null;
	/** Author names as OpenAlex displays them ("Benoît Bourgeois"). */
	authors: string[];
	venue: string | null;
	/** OpenAlex ids of the works it cites. */
	references: string[];
	citedByCount: number;
	/** OpenAlex's own type ("article", "peer-review", "erratum"...); missing if not asked for. */
	type?: string;
	/** Its topics , most relevant first; missing if not asked for. */
	topics?: WorkTopics;
	/** Its keywords on OpenAlex (name, score), most relevant first; missing if not asked for. */
	keywords?: [string, number][];
	/** Only when asked for (ABSTRACT_SELECT) and OpenAlex has one. */
	abstract?: string;
}

/** The full record of one work: what a literature note's properties need. */
export interface WorkDetails {
	id: string;
	doi: string | null;
	title: string;
	year: number | null;
	/** Author names as OpenAlex writes them ("Benoît Bourgeois"). */
	authors: string[];
	/** OpenAlex's type: "article", "book", "book-chapter", "dissertation", "report", "preprint"... */
	type: string | null;
	/** Journal or book series. */
	journal: string | null;
	volume: string | null;
	issue: string | null;
	firstPage: string | null;
	lastPage: string | null;
	publisher: string | null;
	issn: string | null;
	/** ISO 639-1 code ("en"). */
	language: string | null;
	/** A link to a free, legal PDF, when OpenAlex knows one. */
	pdfUrl: string | null;
	/** A page where the work can be read for free (when there is no direct PDF). */
	openAccessUrl: string | null;
	abstract: string | null;
}

export interface RawWork {
	id?: string;
	doi?: string | null;
	display_name?: string | null;
	publication_year?: number | null;
	authorships?: { author?: { display_name?: string | null } }[];
	primary_location?: { source?: { display_name?: string | null } | null } | null;
	referenced_works?: string[];
	cited_by_count?: number;
	type?: string | null;
	topics?: RawTopic[];
	keywords?: RawKeyword[];
	abstract_inverted_index?: Record<string, number[]> | null;
}

export interface RawKeyword {
	display_name?: string;
	score?: number;
}

export interface RawTopic {
	id?: string;
	display_name?: string;
	score?: number;
	subfield?: { id?: string; display_name?: string };
	field?: { id?: string; display_name?: string };
}

export interface RawDetails {
	id?: string;
	doi?: string | null;
	display_name?: string | null;
	publication_year?: number | null;
	authorships?: { author?: { display_name?: string | null } }[];
	type?: string | null;
	biblio?: { volume?: string | null; issue?: string | null; first_page?: string | null; last_page?: string | null };
	primary_location?: {
		source?: { display_name?: string | null; host_organization_name?: string | null; issn_l?: string | null } | null;
	} | null;
	best_oa_location?: { pdf_url?: string | null; landing_page_url?: string | null } | null;
	open_access?: { oa_url?: string | null } | null;
	language?: string | null;
	abstract_inverted_index?: Record<string, number[]> | null;
}

/** A work's keywords, as kept: (name, score), most relevant first. */
export const keywordsOf = (raw: RawKeyword[] | undefined): [string, number][] =>
	(raw ?? []).filter((k) => k.display_name).map((k): [string, number] => [k.display_name ?? '', k.score ?? 0]);

/** "https://openalex.org/subfields/2303" → "subfields/2303". */
export const topicId = (id: string | undefined): string => (id ?? '').replace(/^https:\/\/openalex\.org\//, '');

const shortId = (id: string): string => id.replace(/^https:\/\/openalex\.org\//, '');

/** An abstract from OpenAlex's inverted index (word → its positions). */
export function abstractFromIndex(index: Record<string, number[]> | null | undefined): string | null {
	if (!index) return null;
	const words: string[] = [];
	for (const [word, positions] of Object.entries(index)) for (const p of positions) words[p] = word;
	const text = words.filter((w) => w !== undefined).join(' ').trim();
	return text || null;
}

export function details(raw: RawDetails): WorkDetails {
	const source = raw.primary_location?.source ?? null;
	const pdf = raw.best_oa_location?.pdf_url ?? null;
	return {
		id: shortId(raw.id ?? ''),
		doi: raw.doi ? normalizeDoi(raw.doi) : null,
		title: raw.display_name ?? '',
		year: raw.publication_year ?? null,
		authors: (raw.authorships ?? []).map((a) => a.author?.display_name ?? '').filter(Boolean),
		type: raw.type ?? null,
		journal: source?.display_name ?? null,
		volume: raw.biblio?.volume ?? null,
		issue: raw.biblio?.issue ?? null,
		firstPage: raw.biblio?.first_page ?? null,
		lastPage: raw.biblio?.last_page ?? null,
		publisher: source?.host_organization_name ?? null,
		issn: source?.issn_l ?? null,
		language: raw.language ?? null,
		pdfUrl: pdf,
		openAccessUrl: pdf ? null : (raw.open_access?.oa_url ?? raw.best_oa_location?.landing_page_url ?? null),
		abstract: abstractFromIndex(raw.abstract_inverted_index),
	};
}

export function summarize(raw: RawWork): WorkSummary {
	const abstract = abstractFromIndex(raw.abstract_inverted_index);
	return {
		...(abstract ? { abstract } : {}),
		id: shortId(raw.id ?? ''),
		doi: raw.doi ? normalizeDoi(raw.doi) : null,
		title: raw.display_name ?? '',
		year: raw.publication_year ?? null,
		authors: (raw.authorships ?? []).map((a) => a.author?.display_name ?? '').filter(Boolean),
		venue: raw.primary_location?.source?.display_name ?? null,
		references: (raw.referenced_works ?? []).map(shortId),
		citedByCount: raw.cited_by_count ?? 0,
		...(raw.type ? { type: raw.type } : {}),
		...(raw.topics ? { topics: raw.topics.filter((t) => t.id).map((t): [string, number] => [topicId(t.id), t.score ?? 0]) } : {}),
		...(raw.keywords ? { keywords: keywordsOf(raw.keywords) } : {}),
	};
}

/** OpenAlex refuses requests for now: its free daily budget is used up, or it is overloaded. */
export { CatalogueLimitError as OpenAlexLimitError } from './catalogueHttp';
export type { Fetcher } from './catalogueHttp';

/** What one list request costs, in US dollars, when the answer does not say (a lookup by id or DOI is free). */
export const LIST_COST_USD = 0.0001;
/** Below this, another list request would be refused: better not to send it. */
const LEFT_TOO_LITTLE_USD = LIST_COST_USD;
const HINT = 'Without an API key, OpenAlex allows a small free daily budget per network; a free key has its own budget.';

export class OpenAlexClient {
	private readonly requests: ThrottledRequests;
	private budget: BudgetDay;

	/** Called once each time OpenAlex starts refusing requests. */
	set onLimit(listener: ((error: CatalogueLimitError) => void) | null) {
		this.requests.onLimit = listener;
	}

	constructor(
		fetcher: Fetcher,
		private readonly options: () => { email: string; apiKey: string },
		private readonly now: () => number = () => Date.now(),
		sleep?: (ms: number) => Promise<void>,
	) {
		this.budget = emptyDay(utcDay(now()));
		this.requests = new ThrottledRequests(
			fetcher,
			{
				name: 'OpenAlex',
				minIntervalMs: MIN_INTERVAL_MS,
				hint: HINT,
				// A used-up daily budget comes back at midnight UTC; an overload soon.
				refusedUntil: (answer, at) => {
					if (!answer.text.toLowerCase().includes('budget')) return null;
					this.current().usedUp = true;
					return nextUtcDay(at);
				},
				onAnswer: (answer) => this.tell(answer),
			},
			now,
			sleep,
		);
	}

	/** Whether OpenAlex is refusing requests for now (daily budget or overload). */
	get isRateLimited(): boolean {
		return this.requests.isLimited;
	}

	/** Today's spending, as the answers told it. */
	get today(): BudgetDay {
		return this.current();
	}

	/** What an earlier session spent today. */
	restore(day: BudgetDay | undefined): void {
		if (day?.day !== utcDay(this.now())) return;
		this.budget = { ...day };
		// Not one request more today: it would be refused.
		if (day.usedUp) this.requests.limitUntil(nextUtcDay(this.now()));
	}

	private current(): BudgetDay {
		const day = utcDay(this.now());
		if (this.budget.day !== day) this.budget = emptyDay(day);
		return this.budget;
	}

	private tell(answer: HttpAnswer): void {
		const today = this.current();
		today.requests++;
		const cost = Number(readHeader(answer, 'x-ratelimit-cost-usd'));
		if (Number.isFinite(cost)) today.spentUsd += cost;
		const left = readHeader(answer, 'x-ratelimit-remaining-usd');
		if (left !== undefined && Number.isFinite(Number(left))) today.remainingUsd = Number(left);
		const limit = readHeader(answer, 'x-ratelimit-limit-usd');
		if (limit !== undefined && Number.isFinite(Number(limit))) today.limitUsd = Number(limit);
		if (today.remainingUsd !== null && today.remainingUsd < LEFT_TOO_LITTLE_USD) {
			today.usedUp = true;
			this.requests.limitUntil(nextUtcDay(this.now()));
		}
	}

	/** GET a path of the API, one request at a time, below the rate limit; null when it is not found. */
	async request(path: string, params: Record<string, string>): Promise<unknown> {
		const { email, apiKey } = this.options();
		const query = new URLSearchParams(params);
		if (email.trim()) query.set('mailto', email.trim());
		if (apiKey) query.set('api_key', apiKey);
		const response = await this.requests.get(`${API}${path}?${query.toString()}`);
		if (response === null) return null;
		if (response.status >= 400) throw new CatalogueAnswerError('OpenAlex', response.status, response.text);
		return response.json;
	}
}

/** Words that belong to a surname when they come before it: "Van den Brink", "De Cáceres", "ter Braak". */
const PARTICLES = new Set([
	'van', 'von', 'der', 'den', 'de', 'del', 'della', 'di', 'da', 'du', 'des', 'dos', 'das', 'le', 'la', 'ter', 'ten', 'st.', 'saint', 'al', 'el', 'bin', 'ibn',
]);

/** The surname in a full name as OpenAlex writes it ("Paul J. Van den Brink" → "Van den Brink"). */
export function surnameOf(fullName: string): string {
	const tokens = fullName.trim().split(/\s+/).filter(Boolean);
	let start = tokens.length - 1;
	while (start > 1 && PARTICLES.has((tokens[start - 1] ?? '').toLowerCase())) start--;
	return tokens.slice(Math.max(0, start)).join(' ') || fullName;
}

/** "Bourgeois et al., 2016" from OpenAlex author names and year. */
export function workCitation(work: WorkSummary, language: 'en' | 'fr'): string {
	const names = work.authors.map(surnameOf);
	const year = work.year ?? (language === 'fr' ? 's.d.' : 'n.d.');
	if (names.length === 0) return `${work.title.slice(0, 40)}, ${year}`;
	if (names.length === 1) return `${names[0]}, ${year}`;
	if (names.length === 2) return `${names[0]} ${language === 'fr' ? 'et' : '&'} ${names[1]}, ${year}`;
	return `${names[0]} et al., ${year}`;
}
