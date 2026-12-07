import type { ImportRecord } from '../core/model';
import { clean, doiOf, emptyRecord, finish, isbnsOf, keywordsOf, personOf, yearIn } from './importRecord';

/**
 * CSL-JSON, as Zotero, Better BibTeX and citation managers export it: an array of items (or
 * `{"items": [...]}`), names as `{family, given}` or `{literal}`, dates as `date-parts`, `raw`
 * or `literal`. A Zotero item's id ends with its 8-character key. No Obsidian here.
 */

type Item = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === 'string' || typeof value === 'number' ? clean(String(value)) : Array.isArray(value) ? text(value[0]) : null);

function nameOf(value: unknown): string | null {
	if (typeof value === 'string') return personOf(value);
	if (!value || typeof value !== 'object') return null;
	const name = value as { family?: unknown; given?: unknown; literal?: unknown; 'non-dropping-particle'?: unknown };
	const literal = text(name.literal);
	if (literal) return literal;
	const family = [text(name['non-dropping-particle']), text(name.family)].filter(Boolean).join(' ');
	const given = text(name.given);
	return family ? (given ? `${family}, ${given}` : family) : given;
}

function yearOf(value: unknown): number | null {
	if (!value || typeof value !== 'object') return yearIn(text(value));
	const date = value as { 'date-parts'?: unknown; raw?: unknown; literal?: unknown };
	const firstOf = (list: unknown): unknown => (Array.isArray(list) ? (list as unknown[])[0] : null);
	const first = firstOf(firstOf(date['date-parts']));
	return yearIn(text(first)) ?? yearIn(text(date.raw)) ?? yearIn(text(date.literal));
}

/** "http://zotero.org/users/123/items/ABCD2345", "123/ABCD2345", "ABCD2345": the key of a Zotero item. */
const ZOTERO_ID = /(?:^|\/)([A-Z0-9]{8})$/;

function recordOf(item: Item): ImportRecord {
	const id = text(item.id);
	const zotero = id ? ZOTERO_ID.exec(id)?.[1] ?? null : null;
	const keyword = item.keyword ?? item.keywords;
	return finish({
		...emptyRecord(),
		type: text(item.type),
		title: text(item.title),
		authors: (Array.isArray(item.author) ? item.author : []).map(nameOf).filter((p): p is string => p !== null),
		year: yearOf(item.issued),
		doi: doiOf(text(item.DOI)) ?? doiOf(text(item.URL)),
		journal: text(item['container-title']),
		volume: text(item.volume),
		issue: text(item.issue),
		page: text(item.page)?.replace(/[–—]/g, '-') ?? null,
		publisher: text(item.publisher),
		abstract: text(item.abstract),
		url: text(item.URL),
		isbn: isbnsOf(text(item.ISBN)),
		language: text(item.language),
		keywords: Array.isArray(keyword) ? keyword.map(text).filter((k): k is string => k !== null) : keywordsOf(text(keyword)),
		zoteroKey: zotero,
		citationKey: zotero ? null : (text(item['citation-key']) ?? id),
	});
}

/** The items of the file; a file that is not CSL-JSON gives none, and the caller says so. */
export function readCslJson(source: string): ImportRecord[] {
	let data: unknown;
	try {
		data = JSON.parse(source.replace(/^\s+/, ''));
	} catch {
		return [];
	}
	const items = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items) ? (data as { items: unknown[] }).items : [];
	return items.filter((i): i is Item => Boolean(i) && typeof i === 'object').map(recordOf).filter((r) => r.title || r.doi);
}
