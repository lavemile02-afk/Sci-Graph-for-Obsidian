import { normalizeDoi } from '../core/identifiers';
import type { AssertionValue } from '../core/model';
import { CatalogueAnswerError, Fetcher, HttpAnswer, readHeader, ThrottledRequests } from './catalogueHttp';

/**
 * Crossref (https://api.crossref.org), the registry of DOIs: free bibliographic metadata.
 * Lists and searches go one at a time and about one a second, as its public pool asks;
 * a `mailto`, if the user gives one, lets it reach them. No Obsidian here.
 */

const API = 'https://api.crossref.org';
/** The public pool answers "1 per second" for lists; its answers can say otherwise. */
const MIN_INTERVAL_MS = 1050;
export const CROSSREF_BATCH = 50;
const SELECT = 'DOI,title,subtitle,type,issued,author,editor,container-title,volume,issue,page,publisher,publisher-location,ISSN,ISBN,URL,abstract';

export interface RawCrossref {
	DOI?: string;
	title?: string[];
	subtitle?: string[];
	type?: string;
	issued?: { 'date-parts'?: (number | null)[][] };
	author?: RawPerson[];
	editor?: RawPerson[];
	'container-title'?: string[];
	volume?: string;
	issue?: string;
	page?: string;
	publisher?: string;
	'publisher-location'?: string;
	ISSN?: string[];
	ISBN?: string[];
	URL?: string;
	abstract?: string;
}

interface RawPerson {
	family?: string;
	given?: string;
	name?: string;
}

/** Crossref's types, as CSL names them; those without a CSL type are left out rather than guessed. */
const TYPES: Record<string, string> = {
	'journal-article': 'article-journal',
	'book-chapter': 'chapter',
	'book-section': 'chapter',
	'book-part': 'chapter',
	book: 'book',
	monograph: 'book',
	'edited-book': 'book',
	'reference-book': 'book',
	dissertation: 'thesis',
	report: 'report',
	'posted-content': 'article',
	'proceedings-article': 'paper-conference',
	dataset: 'dataset',
};

const person = (p: RawPerson): string => (p.family ? (p.given ? `${p.family}, ${p.given}` : p.family) : (p.name ?? ''));

/** Whether a DOI can go in a filter, whose list is cut at commas: the others are never asked. */
export const askableDoi = (doi: string): boolean => !/[,\s]/.test(doi);

/** An abstract without its JATS tags. */
export const plainAbstract = (text: string): string => text.replace(/<jats:title>[^<]*<\/jats:title>/g, ' ').replace(/<[^<>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** What Crossref says of a work, as CSL keys. */
export function valuesOfCrossref(raw: RawCrossref): Record<string, AssertionValue> {
	const out: Record<string, AssertionValue> = {};
	const put = (key: string, value: AssertionValue | null | undefined) => {
		if (value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)) out[key] = value;
	};
	const [title] = raw.title ?? [];
	const [subtitle] = raw.subtitle ?? [];
	put('title', title && subtitle ? `${title}: ${subtitle}` : title);
	put('type', raw.type ? TYPES[raw.type] : null);
	put('author', (raw.author ?? []).map(person).filter(Boolean));
	put('editor', (raw.editor ?? []).map(person).filter(Boolean));
	put('issued', raw.issued?.['date-parts']?.[0]?.[0] ?? null);
	put('container-title', raw['container-title']?.[0]);
	put('volume', raw.volume);
	put('issue', raw.issue);
	put('page', raw.page);
	put('publisher', raw.publisher);
	put('publisher-place', raw['publisher-location']);
	put('DOI', raw.DOI ? normalizeDoi(raw.DOI) : null);
	put('ISBN', raw.ISBN?.[0]);
	put('ISSN', raw.ISSN?.[0]);
	put('URL', raw.URL);
	put('abstract', raw.abstract ? plainAbstract(raw.abstract) : null);
	return out;
}

interface ListAnswer {
	message?: { items?: RawCrossref[] };
}

export class CrossrefClient {
	private readonly requests: ThrottledRequests;

	constructor(
		fetcher: Fetcher,
		private readonly options: () => { email: string },
		now?: () => number,
		sleep?: (ms: number) => Promise<void>,
	) {
		this.requests = new ThrottledRequests(fetcher, { name: 'Crossref', minIntervalMs: MIN_INTERVAL_MS, onAnswer: (answer) => this.tell(answer) }, now, sleep);
	}

	get isRateLimited(): boolean {
		return this.requests.isLimited;
	}

	/** Its answers say how many requests per interval it allows now. */
	private tell(answer: HttpAnswer): void {
		const limit = Number(readHeader(answer, 'x-rate-limit-limit'));
		const interval = Number.parseInt(readHeader(answer, 'x-rate-limit-interval') ?? '', 10);
		if (limit > 0 && interval > 0) this.requests.minIntervalMs = Math.max(MIN_INTERVAL_MS / 10, (interval * 1050) / limit);
	}

	private async list(params: Record<string, string>): Promise<RawCrossref[] | 'refused'> {
		const query = new URLSearchParams({ ...params, select: SELECT });
		const email = this.options().email.trim();
		if (email) query.set('mailto', email);
		const answer = await this.requests.get(`${API}/works?${query.toString()}`);
		if (answer === null) return [];
		// A filter with a malformed DOI in it is refused whole.
		if (answer.status === 400) return 'refused';
		if (answer.status >= 400) throw new CatalogueAnswerError('Crossref', answer.status, answer.text);
		return (answer.json as ListAnswer).message?.items ?? [];
	}

	/** The works of these DOIs; a batch refused for one bad DOI is asked again in halves, and that DOI found out. */
	async byDois(dois: string[]): Promise<RawCrossref[]> {
		if (dois.length === 0) return [];
		const safe = dois.filter(askableDoi);
		if (safe.length === 0) return [];
		const items = await this.list({ filter: safe.map((d) => `doi:${d}`).join(','), rows: String(safe.length) });
		if (items !== 'refused') return items;
		if (safe.length === 1) return [];
		const middle = Math.floor(safe.length / 2);
		return [...(await this.byDois(safe.slice(0, middle))), ...(await this.byDois(safe.slice(middle)))];
	}

	/** A bibliographic search: a few candidates, for the caller to accept only if they are certain. */
	async search(reference: string, rows = 3): Promise<RawCrossref[]> {
		const items = await this.list({ 'query.bibliographic': reference.slice(0, 400), rows: String(rows) });
		return items === 'refused' ? [] : items;
	}
}
