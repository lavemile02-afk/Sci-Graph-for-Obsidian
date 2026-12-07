import type { AssertionValue, WorkFile } from '../core/model';
import { counts } from '../core/model';
import { displayed } from '../core/priority';

/**
 * From a work to CSL-JSON (specification 8.6), what the reference engine reads and
 * what an export gives. Takes the displayed value of each key. No Obsidian here.
 */

export interface CslName {
	family?: string;
	given?: string;
	literal?: string;
	'non-dropping-particle'?: string;
}

export interface CslItem {
	id: string;
	type: string;
	author?: CslName[];
	editor?: CslName[];
	issued?: { 'date-parts': number[][] };
	keyword?: string;
	custom?: Record<string, string>;
	[key: string]: unknown;
}

/** "J.C." → "J. C.": the engine keeps only the first of initials written without a space. */
const spacedInitials = (given: string): string => given.replace(/\.(?=\p{Lu})/gu, '. ');

/** "van der Velde, Y.": the particles written in lower case at the start of a family name. */
const PARTICLES = /^((?:\p{Ll}+['’]?\s+)+)(\S.*)$/u;

export function cslName(person: string): CslName {
	const at = person.indexOf(',');
	if (at < 0) return { literal: person.trim() };
	const family = person.slice(0, at).trim();
	const given = spacedInitials(person.slice(at + 1).trim());
	const particle = PARTICLES.exec(family);
	return {
		...(particle ? { family: particle[2] ?? '', 'non-dropping-particle': (particle[1] ?? '').trim() } : { family }),
		...(given ? { given } : {}),
	};
}

/** A CSL-JSON name made as `cslName` makes the plugin's own: initials spaced, an empty given name a single-field name. */
function tidyName(name: CslName): CslName {
	if (name.literal !== undefined || !name.given) return name.literal !== undefined ? name : { literal: name.family ?? '' };
	return { ...name, given: spacedInitials(name.given) };
}

/**
 * A CSL-JSON item from elsewhere (Zotero) made ready for the engine, as the plugin's own
 * items are: names by the rules of `cslName`, and the DOI Zotero keeps in its Extra field
 * (`note`: "DOI: 10…") for books, chapters, theses and reports, read as the DOI (the URL
 * then goes: APA gives the DOI, not a landing page).
 */
export function readyCslItem(item: CslItem): CslItem {
	const out: CslItem = { ...item };
	for (const key of ['author', 'editor'] as const) if (item[key]) out[key] = item[key].map(tidyName);
	const doi = !item.DOI && typeof item.note === 'string' ? /^DOI:\s*(\S+)/im.exec(item.note)?.[1] : undefined;
	if (doi) {
		out.DOI = doi;
		delete out.URL;
	}
	return out;
}

const TEXT_KEYS =['title', 'genre', 'container-title', 'publisher', 'publisher-place', 'volume', 'issue', 'edition', 'page', 'number-of-pages', 'DOI', 'URL', 'language', 'abstract'] as const;
const FIRST_OF_LIST = ['ISBN', 'ISSN'] as const;
const CUSTOM_KEYS = ['source-file', 'part-of'] as const;

const first = (value: AssertionValue): string => (Array.isArray(value) ? (value[0] ?? '') : String(value));
const people = (value: AssertionValue): string[] => (Array.isArray(value) ? value : [String(value)]);

function dateParts(value: AssertionValue): number[] | null {
	const match = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(first(value));
	if (!match) return null;
	return [match[1], match[2], match[3]].filter((p): p is string => p !== undefined).map(Number);
}

/** The item of a key → value list: what a note, or a work's displayed values, say. */
export function cslItem(id: string, value: (key: string) => AssertionValue | undefined, keywords: string[] = []): CslItem {
	const item: CslItem = { id, type: first(value('type') ?? 'document') };
	for (const key of ['author', 'editor'] as const) {
		const list = value(key);
		if (list !== undefined) item[key] = people(list).map(cslName);
	}
	const issued = value('issued');
	const parts = issued === undefined ? null : dateParts(issued);
	if (parts) item.issued = { 'date-parts': [parts] };
	for (const key of TEXT_KEYS) {
		const text = value(key);
		if (text !== undefined && text !== '') item[key] = first(text);
	}
	for (const key of FIRST_OF_LIST) {
		const list = value(key);
		if (list !== undefined) item[key] = first(list);
	}
	if (keywords.length > 0) item.keyword = keywords.join(', ');
	const custom = Object.fromEntries(CUSTOM_KEYS.flatMap((key) => {
		const text = value(key);
		return text === undefined ? [] : [[key, first(text)]];
	}));
	if (Object.keys(custom).length > 0) item.custom = custom;
	return item;
}

/** A work as CSL-JSON. `keywordLabel` names a keyword entity. */
export function cslOfWork(work: WorkFile, keywordLabel: (id: string) => string | undefined = () => undefined): CslItem {
	const keywords = work.assertions.flatMap((a) => {
		if (a.predicate !== 'about' || !counts(a) || !a.object?.startsWith('keyword:')) return [];
		const id = a.object.slice('keyword:'.length);
		return [keywordLabel(id) ?? id];
	});
	return cslItem(work.id, (key) => displayed(work.assertions, key), [...new Set(keywords)]);
}

/** The type a work without one most probably has, from the fields it does have. */
export function inferredType(item: CslItem): string {
	const has = (key: string): boolean => item[key] !== undefined && item[key] !== '';
	if (has('container-title')) {
		if (has('volume') || has('issue')) return 'article-journal';
		return has('publisher') || has('editor') || has('ISBN') ? 'chapter' : 'article-journal';
	}
	if (has('publisher') || has('ISBN') || has('edition') || has('number-of-pages')) return 'book';
	return has('URL') && !has('DOI') ? 'webpage' : 'document';
}

/**
 * What the reference engine reads to show a work: its CSL-JSON, plus two guesses a
 * reader needs and an export must not give (specification 8.6), written nowhere.
 */
export function cslForReference(work: WorkFile, keywordLabel: (id: string) => string | undefined = () => undefined, options: { apaInEnglish?: boolean } = {}): CslItem {
	const item = cslOfWork(work, keywordLabel);
	if (displayed(work.assertions, 'type') === undefined) item.type = inferredType(item);
	if (!item.title && work.note) item.title = work.note.replace(/^.*\//, '').replace(/\.md$/, '');
	return options.apaInEnglish ? unpublishedThesis(item) : item;
}

/**
 * APA 7 says a thesis is unpublished when nothing shows where it can be read: "[Unpublished doctoral
 * dissertation]. University." A style can place the university, not change the words of `genre`. Rendering only.
 */
export function unpublishedThesis(item: CslItem): CslItem {
	const { genre } = item;
	if (item.type !== 'thesis' || typeof genre !== 'string' || !genre || item.archive || item.DOI || item.URL || /^unpublished/i.test(genre)) return item;
	return { ...item, genre: `Unpublished ${/^\p{Lu}\p{Ll}/u.test(genre) ? genre.charAt(0).toLowerCase() + genre.slice(1) : genre}` };
}
