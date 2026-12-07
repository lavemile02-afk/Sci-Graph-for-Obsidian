import { isbn10to13, isbnsIn, usableDoi } from '../core/identifiers';
import type { AssertionValue, ImportRecord } from '../core/model';
import { sha256Hex } from '../core/sha256';
import { personOfName } from '../sources/catalogueValues';

/**
 * The entries of a bibliography file (RIS, BibTeX, CSL-JSON) as one record each, whatever
 * the format: what the readers share, and what the import compares and lays on a work.
 * No Obsidian here.
 */

export const emptyRecord = (): ImportRecord => ({ type: null, title: null, authors: [], year: null, doi: null, journal: null, volume: null, issue: null, page: null, publisher: null, abstract: null, url: null, isbn: [], language: null, keywords: [], zoteroKey: null, citationKey: null });

/** Spaces of a wrapped field made one, ends trimmed; null for nothing. */
export function clean(text: string | null | undefined): string | null {
	const out = (text ?? '').replace(/\s+/g, ' ').trim();
	return out || null;
}

/** A person as the notes write it. "Price, Jonathan S." stays; "Jonathan S. Price" turns. */
export function personOf(raw: string): string | null {
	const text = clean(raw.replace(/[{}]/g, ''));
	if (!text) return null;
	if (text.includes(',')) {
		const [family = '', ...given] = text.split(',');
		const rest = given.join(',').trim();
		return rest ? `${family.trim()}, ${rest}` : family.trim();
	}
	return personOfName(text);
}

/** The year in a date written any way: "2001", "2001-05-12", "2001/5", "May 2001". */
export function yearIn(text: string | number | null | undefined): number | null {
	const found = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(String(text ?? ''));
	return found ? Number(found[1]) : null;
}

/** ISBNs of a field that may also hold an ISSN ("SN" of RIS): only what is an ISBN. */
export function isbnsOf(text: string | null | undefined): string[] {
	const out = isbnsIn(text ?? '');
	for (const part of (text ?? '').split(/[,;\s]+/)) {
		const ten = isbn10to13(part);
		if (ten && !out.includes(ten)) out.push(ten);
	}
	return out;
}

/** A DOI from a DOI field, or from an address of doi.org. */
export const doiOf = (text: string | null | undefined): string | null => usableDoi(clean(text)?.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '') ?? null);

/** Keywords split the way Zotero writes them in one field: commas or semicolons. */
export const keywordsOf = (text: string | null | undefined): string[] => (text ?? '').split(/[,;]/).map((k) => clean(k)).filter((k): k is string => k !== null);

/** A record with only what can be said: the same text twice, the same record. */
export function finish(record: ImportRecord): ImportRecord {
	return {
		...record,
		authors: record.authors.filter(Boolean),
		isbn: [...new Set(record.isbn)],
		keywords: [...new Set(record.keywords)],
	};
}

/** What a record says, as CSL keys: the values its statements carry. */
export function valuesOf(record: ImportRecord): Record<string, AssertionValue> {
	const out: Record<string, AssertionValue> = {};
	const put = (key: string, value: AssertionValue | null) => {
		if (value !== null && value !== '' && !(Array.isArray(value) && value.length === 0)) out[key] = value;
	};
	put('type', record.type);
	put('title', record.title);
	put('author', record.authors);
	put('issued', record.year);
	put('container-title', record.journal);
	put('volume', record.volume);
	put('issue', record.issue);
	put('page', record.page);
	put('publisher', record.publisher);
	put('DOI', record.doi);
	put('ISBN', record.isbn.length === 1 ? (record.isbn[0] ?? null) : record.isbn);
	put('URL', record.url);
	put('language', record.language);
	put('abstract', record.abstract);
	return out;
}

/** What a record says, without what only names it in its file: a change of key is not a change of content. */
const content = (record: ImportRecord): string => JSON.stringify({ ...record, zoteroKey: null, citationKey: null });

/** 64 bits of SHA-256: two different records of one file never share it in practice. */
export const contentHash = (record: ImportRecord): string => sha256Hex(content(record)).slice(0, 16);

/** The key a record is known by from one reading of its file to the next: its Zotero item, its citation key, its DOI, or its content. */
export function stableKey(record: ImportRecord): string {
	if (record.zoteroKey) return `zotero:${record.zoteroKey}`;
	if (record.citationKey) return `cite:${record.citationKey}`;
	if (record.doi) return `doi:${record.doi}`;
	return `hash:${contentHash(record)}`;
}

export interface KeyedRecord {
	key: string;
	hash: string;
	record: ImportRecord;
}

/** Each record with its key; a key seen twice in one file gets "#2", "#3", in the order of the file. */
export function keyed(records: ImportRecord[]): KeyedRecord[] {
	const seen = new Map<string, number>();
	return records.map((record) => {
		const base = stableKey(record);
		const n = (seen.get(base) ?? 0) + 1;
		seen.set(base, n);
		return { key: n === 1 ? base : `${base}#${n}`, hash: contentHash(record), record };
	});
}
