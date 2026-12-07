/**
 * Identifiers (specification, section 2). A work's id is computed once, at its
 * birth, then frozen: nothing here is called again when a title is corrected.
 */

/** Frozen for this version: a change would make new ids differ from the rule, not old ones change. */
const STOP_WORDS = new Set(
	(
		'a an and are as at be but by for from has have how in into is it its of on or that the ' +
		'their this to using was were what when where which who why with within without ' +
		'de des du la le les un une et en au aux dans par pour sur avec sans ou est sont ce cette ' +
		'ces qui que quel quelle der die das und von mit fur ein eine el los las del y'
	).split(' '),
);

/** Accents a PDF conversion leaves as characters of their own, and the mark of a character it lost. */
const LOOSE_ACCENTS = '\\u00a8\\u00b4`\\u02c6\\u02c7\\u02d8\\u02d9\\u02da\\u02db\\u02dc\\u02dd\\u00b8\\ufffd';
const LOOSE_THEN_SPACE = new RegExp(`(\\p{L})[${LOOSE_ACCENTS}]\\s+(?=\\p{Ll})`, 'gu');
const LOOSE = new RegExp(`[${LOOSE_ACCENTS}]`, 'gu');

/**
 * A name as it is under what the conversion did to its accents: "Schw¨arzel", "B´erub´e", "Gu¨ nther".
 * Which letter a loose accent belonged to cannot be told, but without it the name reads the same.
 */
export const withoutLooseAccents = (text: string): string => text.replace(LOOSE_THEN_SPACE, '$1').replace(LOOSE, '');

const NOT_PLAIN = /[^\t\n\r -~]|`/;

/** Reduces a text for comparison and hashing: no accents, no case, words separated by one space. */
export function norm(text: string): string {
	// Most statements are plain ASCII, and opening a corpus reduces hundreds of thousands of them: the Unicode steps
	// below would change nothing but the case and the punctuation. The backtick is one of the loose accents.
	if (!NOT_PLAIN.test(text)) return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
	return withoutLooseAccents(text)
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/ß/g, 'ss')
		.replace(/æ/g, 'ae')
		.replace(/œ/g, 'oe')
		.replace(/ø/g, 'o')
		.replace(/ł/g, 'l')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

/** A family name reduced for comparison: no accents, case, spaces or punctuation. */
export function nameKey(name: string): string {
	return withoutLooseAccents(name)
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/ß/g, 'ss')
		.replace(/æ/g, 'ae')
		.replace(/œ/g, 'oe')
		.replace(/ø/g, 'o')
		.replace(/ł/g, 'l')
		.replace(/[^\p{L}]/gu, '');
}

const slug = (text: string, max: number): string =>
	norm(text)
		.replace(/[^a-z0-9 ]/g, '')
		.trim()
		.replace(/ +/g, '-')
		.slice(0, max)
		.replace(/-+$/, '');

const UTF8 = new TextEncoder();

/** FNV-1a on 32 bits, folded on 16: there is nothing secret here, and it must stay synchronous. */
export function shortHash(text: string): string {
	let hash = 0x811c9dc5;
	for (const byte of UTF8.encode(text)) {
		hash ^= byte;
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return ((hash ^ (hash >>> 16)) & 0xffff).toString(16).padStart(4, '0');
}

/** The whole 32 bits, in hexadecimal: for ids within a file, and fingerprints. */
export function wideHash(text: string): string {
	let hash = 0x811c9dc5;
	for (const byte of UTF8.encode(text)) {
		hash ^= byte;
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, '0');
}

export interface WorkIdInput {
	/** Family name of the first author, or the organization. */
	author?: string | null;
	year?: number | string | null;
	title?: string | null;
	/** Without a title: the reference-list entry, or the name of the note. */
	fallbackText?: string | null;
}

/** The word of an id: the first of a title that says something. */
export function titleWord(title: string): string | undefined {
	return norm(title)
		.split(' ')
		.map((w) => w.replace(/[^a-z0-9]/g, ''))
		.find((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP_WORDS.has(w))
		?.slice(0, 24);
}

/** The id of a new work, the first form free: `<author>-<year>-<word>-<hash>[-<n>]`. */
export function workId(input: WorkIdInput, taken: (id: string) => boolean = () => false): string {
	const title = norm(input.title ?? '');
	const author = slug(input.author ?? '', 24) || 'anon';
	const year = /^\d{4}$/.test(String(input.year ?? '')) ? String(input.year) : 'nd';
	const word = titleWord(title);
	const hashed = title || norm(input.fallbackText ?? '');
	const id = `${author}-${year}-${word ?? 'untitled'}-${shortHash(hashed)}`;
	if (!taken(id)) return id;
	for (let n = 2; ; n++) {
		const next = `${id}-${n}`;
		if (!taken(next)) return next;
	}
}

const TOKEN_LETTERS = 'abcdefghijklmnopqrstuvwxyz234567';

/** A few random characters: uniqueness within a file is checked by the caller. */
export function randomToken(length: number, random: () => number = Math.random): string {
	let out = '';
	for (let i = 0; i < length; i++) out += TOKEN_LETTERS[Math.floor(random() * TOKEN_LETTERS.length)] ?? 'a';
	return out;
}

export const episodeId = (date: Date, task: string, random: () => number = Math.random): string =>
	`ep-${date.toISOString().slice(0, 10)}-${slug(task, 24) || 'session'}-${randomToken(4, random)}`;

/** "Price, J. S." → "price-j-s"; an organization → its name. */
export function personId(person: string): string {
	return slug(person, 60) || 'unnamed';
}

/** A venue, a keyword or a concept: its reduced name. */
export const nameId = (name: string): string => slug(name, 80) || `x-${shortHash(norm(name))}`;

/** The family name in a person written "Family, Given"; an organization has no comma. */
export function familyOfPerson(person: string): string {
	return (person.split(',')[0] ?? '').trim();
}
