import { usableDoi } from '../core/identifiers';
import type { AssertionValue } from '../core/model';
import { surnameOf } from './openalexClient';

/** What a catalogue says of a work, written as the keys and names a note uses. No Obsidian here. */

export interface CatalogueWork {
	id: string;
	doi: string | null;
	title: string;
	year: number | null;
	authors: string[];
	venue: string | null;
}

export interface CatalogueDetails {
	type: string | null;
	volume: string | null;
	issue: string | null;
	firstPage: string | null;
	lastPage: string | null;
	publisher: string | null;
	issn: string | null;
	language: string | null;
	abstract: string | null;
}

const CSL_TYPES: Record<string, string> = { article: 'article-journal', review: 'article-journal', letter: 'article-journal', book: 'book', 'book-chapter': 'chapter', dissertation: 'thesis', report: 'report', preprint: 'article' };

/** "Élisabeth Claire Robert" → "Robert, Élisabeth Claire", the form a note writes. */
export function personOfName(name: string): string {
	const family = surnameOf(name);
	const given = name.trim().slice(0, Math.max(0, name.trim().length - family.length)).trim();
	return given ? `${family}, ${given}` : family;
}

/** What OpenAlex says of a work, as CSL keys. */
export function valuesOfWork(work: CatalogueWork, details: CatalogueDetails | undefined, abstract: string | undefined): Record<string, AssertionValue> {
	const out: Record<string, AssertionValue> = {};
	const put = (key: string, value: AssertionValue | null | undefined) => {
		if (value !== null && value !== undefined && value !== '') out[key] = value;
	};
	put('title', work.title);
	if (work.authors.length > 0) put('author', work.authors.map(personOfName));
	put('issued', work.year);
	put('container-title', work.venue);
	put('DOI', work.doi ? usableDoi(work.doi) : null);
	if (details) {
		put('type', details.type ? CSL_TYPES[details.type] : null);
		put('volume', details.volume);
		put('issue', details.issue);
		put('page', details.firstPage && details.lastPage && details.lastPage !== details.firstPage ? `${details.firstPage}-${details.lastPage}` : details.firstPage);
		put('publisher', details.publisher);
		put('ISSN', details.issn);
		put('language', details.language);
	}
	put('abstract', abstract || details?.abstract);
	return out;
}
