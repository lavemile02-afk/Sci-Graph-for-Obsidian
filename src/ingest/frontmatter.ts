import type { AssertionValue } from '../core/model';
import { isbnsOfProperty, normalizeDoi, usableDoi } from '../core/identifiers';
import { isReferenceHeading } from './bibliography';
import { propertyValue } from './properties';

/**
 * Reading a note's properties: strict names on write, tolerant on read
 * (specification 8.3). Old keys are recognized through aliases, never written,
 * and a value that cannot be converted is flagged, never guessed. No Obsidian here.
 */

export type Frontmatter = Record<string, unknown>;

export interface NoteMetadata {
	/** CSL keys, simple values. */
	values: Record<string, AssertionValue>;
	/** Keywords as names, without their links. */
	keywords: string[];
	externalIds: { scheme: string; value: string }[];
	/** Titles of a translation, from `aliases`. */
	otherTitles: string[];
	/** The note's own reference, which is not an entry of its list. */
	citation: string | null;
	/** What could not be converted, as the key it came from. */
	flags: string[];
}

const CSL_TYPES = new Set(
	'article article-journal article-magazine article-newspaper bill book broadcast chapter classic collection dataset document entry entry-dictionary entry-encyclopedia event figure graphic hearing interview legal_case legislation manuscript map motion_picture musical_score pamphlet paper-conference patent performance periodical personal_communication post post-weblog regulation report review review-book software song speech standard thesis treaty webpage'.split(' '),
);

const OLD_TYPES: Record<string, string> = {
	article: 'article-journal',
	livre: 'book',
	chapitre: 'chapter',
	'thèse': 'thesis',
	thesis: 'thesis',
	rapport: 'report',
	'prépublication': 'article',
	loi: 'legislation',
	'règlement': 'regulation',
};

/** Empty as the specification says (8.1). */
export const isEmptyValue = (value: unknown): boolean => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

const asText = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

/** The first non-empty property under these exact names: `Pages` and `pages` are two keys, for two tools. */
function exact(fm: Frontmatter, ...keys: string[]): unknown {
	for (const key of keys) if (!isEmptyValue(fm[key])) return fm[key];
	return undefined;
}

/**
 * The first non-empty property among these names, whatever their case. A template
 * leaves empty keys behind: `type:` must not hide `Type: Article`, in either direction.
 */
function firstOf(fm: Frontmatter, ...keys: string[]): unknown {
	for (const key of keys) {
		const lower = key.toLowerCase();
		const names = [key, ...Object.keys(fm).filter((k) => k !== key && k.toLowerCase() === lower)];
		for (const name of names) if (!isEmptyValue(fm[name])) return fm[name];
	}
	return undefined;
}

const INITIALS = /^(?:\p{Lu}\p{Ll}?\.?[\s.‐-]*)+$/u;

/**
 * The persons of an old string ("Ahmad, S., Liu, H."), where the comma separates
 * both the name from its initials and the persons. Split only when it surely
 * forms "Name, Initials" pairs; a semicolon always separates persons.
 */
export function splitPersons(text: string): { persons: string[]; sure: boolean } {
	const trimmed = text.trim();
	if (!trimmed) return { persons: [], sure: true };
	if (trimmed.includes(';')) return { persons: trimmed.split(/\s*;\s*/).filter(Boolean), sure: true };
	const tokens = trimmed.split(/,\s*/).filter(Boolean);
	if (tokens.length === 1) return { persons: tokens, sure: true };
	const pairs = tokens.length % 2 === 0 && tokens.every((t, i) => i % 2 === 0 || INITIALS.test(t));
	if (!pairs) return { persons: [trimmed], sure: false };
	const persons: string[] = [];
	for (let i = 0; i < tokens.length; i += 2) persons.push(`${tokens[i]}, ${tokens[i + 1]}`);
	return { persons, sure: true };
}

function personsOf(value: unknown, flag: () => void): string[] {
	if (Array.isArray(value)) return value.map(asText).filter(Boolean);
	const { persons, sure } = splitPersons(asText(value));
	if (!sure) flag();
	return persons;
}

/** The names in a `keywords` value: quoted links, text, or the unquoted form `[[X]]`, which YAML reads as nested lists. */
export function keywordNames(value: unknown): string[] {
	const out: string[] = [];
	const visit = (v: unknown, nested: boolean) => {
		if (Array.isArray(v)) {
			for (const item of v) visit(item, true);
			return;
		}
		const text = asText(v);
		if (!text) return;
		const link = /^\[\[([^\]|]*)(?:\|([^\]]*))?\]\]$/.exec(text);
		if (link) out.push((link[2] ?? link[1] ?? '').trim());
		else if (nested) out.push(text);
		else out.push(...text.split(/\s*[,;]\s*/));
	};
	visit(value, false);
	return [...new Set(out.filter(Boolean))];
}

export function readFrontmatter(fm: Frontmatter | null | undefined): NoteMetadata {
	const out: NoteMetadata = { values: {}, keywords: [], externalIds: [], otherTitles: [], citation: null, flags: [] };
	if (!fm) return out;
	const put = (key: string, value: unknown) => {
		const text = asText(value);
		if (text) out.values[key] = text;
	};

	const type = asText(firstOf(fm, 'type'));
	if (CSL_TYPES.has(type)) out.values.type = type;
	else if (type) {
		const mapped = OLD_TYPES[type.toLowerCase()];
		if (mapped) out.values.type = mapped;
		else out.flags.push('type');
	}

	put('title', firstOf(fm, 'title', 'Titre'));

	const author = firstOf(fm, 'author', 'Auteurs');
	if (author !== undefined) {
		const persons = personsOf(author, () => out.flags.push('author'));
		if (persons.length > 0) out.values.author = persons;
	}
	const editor = firstOf(fm, 'editor', 'Directeurs');
	if (editor !== undefined) {
		const persons = personsOf(editor, () => out.flags.push('editor'));
		if (persons.length > 0) out.values.editor = persons;
	}

	const issued = asText(firstOf(fm, 'issued', 'Annee'));
	if (/^\d{4}$/.test(issued)) out.values.issued = Number(issued);
	else if (/^\d{4}-\d{2}(?:-\d{2})?$/.test(issued)) out.values.issued = issued;
	else if (issued) out.flags.push('issued');

	const journal = asText(firstOf(fm, 'container-title', 'Journal'));
	const book = asText(firstOf(fm, 'Titre_ouvrage'));
	if (journal && book) out.flags.push('container-title');
	put('container-title', journal || book);

	const publisher = asText(firstOf(fm, 'publisher', 'Editeur'));
	const institution = asText(firstOf(fm, 'Institution'));
	if (publisher && institution) out.flags.push('publisher');
	put('publisher', publisher || institution);

	put('genre', firstOf(fm, 'genre'));
	put('publisher-place', firstOf(fm, 'publisher-place', 'Lieu'));
	put('edition', firstOf(fm, 'edition', 'Edition'));
	put('volume', firstOf(fm, 'volume'));
	put('issue', firstOf(fm, 'issue', 'Numero'));
	put('URL', firstOf(fm, 'URL'));
	put('language', firstOf(fm, 'language', 'Langue'));
	put('abstract', firstOf(fm, 'abstract'));

	const page = asText(exact(fm, 'page', 'Pages'));
	if (page) out.values.page = page.replace(/[–—‐‑]/g, '-');
	const pages = asText(exact(fm, 'number-of-pages', 'pages'));
	if (/^\d+$/.test(pages)) out.values['number-of-pages'] = pages;

	put('source-file', exact(fm, 'source-file', 'source'));
	put('part-of', exact(fm, 'part-of'));

	const doi = asText(firstOf(fm, 'DOI'));
	if (doi) {
		out.values.DOI = normalizeDoi(doi);
		const usable = usableDoi(doi);
		if (usable) out.externalIds.push({ scheme: 'doi', value: usable });
	}
	const isbn = firstOf(fm, 'ISBN');
	if (isbn !== undefined) {
		const text = Array.isArray(isbn) ? isbn.map(asText).join(', ') : asText(isbn);
		out.values.ISBN = Array.isArray(isbn) ? isbn.map(asText) : text;
		for (const value of isbnsOfProperty(text)) out.externalIds.push({ scheme: 'isbn', value });
	}
	const issn = firstOf(fm, 'ISSN');
	if (issn !== undefined) {
		const list = (Array.isArray(issn) ? issn.map(asText) : asText(issn).split(/\s*,\s*/)).filter(Boolean);
		if (list.length > 0) out.values.ISSN = list.length === 1 ? (list[0] ?? '') : list;
		for (const value of list) if (/^\d{4}-\d{3}[\dXx]$/.test(value)) out.externalIds.push({ scheme: 'issn', value: value.toUpperCase() });
	}
	for (const [key, scheme] of [['PMID', 'pmid'], ['PMCID', 'pmcid']] as const) {
		const value = asText(firstOf(fm, key));
		if (value) {
			put(key, value);
			out.externalIds.push({ scheme, value });
		}
	}

	out.keywords = keywordNames(firstOf(fm, 'keywords', 'keyword'));

	const aliases = propertyValue(fm, 'aliases');
	out.otherTitles = (Array.isArray(aliases) ? aliases.map(asText) : [asText(aliases)]).filter(Boolean);
	if (out.otherTitles.length > 0) out.values.aliases = out.otherTitles;

	out.citation = asText(firstOf(fm, 'Citation')) || null;
	return out;
}

const DOI_IN_TEXT = /doi\.org\/(10\.\d{4,9}\/[^\s)\]>"']+)/i;
/** How far from the start of a note its own DOI is looked for, without a DOI property. */
const DOI_SEARCH_LENGTH = 5000;

/** The text of a note before its first reference-list heading: the DOIs after it are other works'. */
export function beforeReferences(body: string): string {
	const heading = /^#{1,6}\s+(.*)$/gm;
	let match: RegExpExecArray | null;
	while ((match = heading.exec(body)) !== null) {
		if (isReferenceHeading(match[1] ?? '')) return body.slice(0, match.index);
	}
	return body;
}

/** A note's own DOI in its text, near its start and before any reference list. */
export function doiInText(body: string): string | null {
	const found = DOI_IN_TEXT.exec(beforeReferences(body).slice(0, DOI_SEARCH_LENGTH));
	return found?.[1] ? usableDoi(found[1]) : null;
}
