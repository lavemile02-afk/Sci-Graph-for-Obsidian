import type { ParsedReference } from '../core/model';
import { usableDoi } from '../core/identifiers';
import { parseAuthors } from './authors';
import { BibEntry, unescapeDoiText, withoutLinks, yearsIn } from './bibliography';
import { parseNumberedReference } from './numberedReference';

/**
 * Splits a reference of an author-year style into authors, year, title,
 * container, volume, issue, pages and DOI. A field it cannot tell is left out:
 * no field is ever guessed. Numbered styles come later. No Obsidian here.
 */

/** Words whose final period does not end a sentence of a title. */
const ABBREVIATIONS = /(?:^|[\s(])(?:spp|ssp|subsp|sp|var|cf|vs|e\.g|i\.e|etc|st|mt|dr|prof|no|vol|pp|fig|ca|approx|n\.a|al|u\.s|u\.k|inc|ltd|jr|sr|chap)$/i;

/** Text without what the conversion adds: links, tags, escapes. Emphasis is kept: it tells a container. */
function clean(text: string): string {
	return withoutLinks(unescapeDoiText(text))
		.replace(/<[^<>]*>/g, '')
		.replace(/\\([*_.[\]()&-])/g, '$1')
		.replace(/\s+/g, ' ')
		.trim();
}

const withoutEmphasis = (text: string): string => text.replace(/\*+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '');

/** Where the sentence that opens this text ends: the end of a title. */
function sentenceEnd(text: string): number {
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c !== '.' && c !== '?' && c !== '!') continue;
		const next = text[i + 1];
		if (next !== undefined && next !== ' ' && next !== '*' && next !== '_') continue;
		if (c === '.') {
			const before = text.slice(0, i);
			if (ABBREVIATIONS.test(before)) continue;
			// A lone capital is an initial or a section ("Part A."), not the end of a title, unless a long one came before.
			if (/(?:^|\s)\p{Lu}$/u.test(before) && before.length < 15) continue;
			if (/\d$/.test(before) && /^ ?\d/.test(text.slice(i + 1))) continue;
		}
		if (c !== '.') {
			// A subtitle after the question: words, then what follows them has numbers. Otherwise it is the journal.
			const rest = text.slice(i + 1);
			const stop = rest.search(/\.\s/);
			const next2 = stop > 0 ? rest.slice(0, stop) : '';
			if (next2.trim().split(/\s+/).length >= 2 && next2.length < 180 && !/\d/.test(next2) && /^\s*\p{Lu}[\p{L}-]*\s+\p{L}{3,}|^\s*A\s/u.test(next2) && /\d/.test(rest.slice(stop)) && /\p{Ll}{3,}$/u.test(next2) && !/\b(?:Journal|Ecology|Science|Research|Letters|Reviews?|Proceedings|Annals|Bulletin|Applications|Management|Environment|Biology|Hydrology)\b/.test(next2)) {
				return i + 1 + stop;
			}
		}
		return c === '.' ? i : i + 1;
	}
	return text.length;
}

const LOCATOR = [
	// 10(2), 33-44 ; 10(2):33-44 ; 10 (2): 33–44
	/(?<volume>\d+[A-Za-z]?)\s*\((?<issue>[^()]{1,12})\)\s*[:,.]?\s*(?:pp?\.?\s*)?(?<page>[A-Za-z]?\d+(?:\s*[-–—]+\s*[A-Za-z]?\d+)?)?/,
	// 10: 33-44 ; 10, 33-44 ; 10, e14015
	/(?<volume>\d+[A-Za-z]?)\s*[:,]\s*(?:pp?\.?\s*)?(?<page>[A-Za-z]?\d+(?:\s*[-–—]+\s*[A-Za-z]?\d+)?)/,
];

/** What follows a title: its container and where in it. */
function readContainer(text: string, out: ParsedReference): void {
	let rest = text.replace(/^[\s.,:;]+/, '');
	const chapter = /^(?:\*|_)?(?:In|Dans|Pages?\s+[\d–-]+\s+in|In:)\s+/i.exec(rest);
	if (chapter) {
		const pages = /\b(?:pp?\.?|pages?)\s*([A-Za-z]?\d+\s*[-–—]+\s*[A-Za-z]?\d+)/i.exec(rest);
		if (pages?.[1]) out.page = pages[1].replace(/\s*[-–—]+\s*/, '-');
		rest = rest.slice(chapter[0].length);
		// "In J. Editor & K. Other (Eds.), Book title (pp. 1-2). Publisher."
		const afterEditors = /\((?:eds?|dir|hrsg)\.?\)[.,:]?\s*/i.exec(rest);
		if (afterEditors) rest = rest.slice(afterEditors.index + afterEditors[0].length);
		const end = rest.search(/\s*\(|[.?!](?:\s|$)/);
		const title = withoutEmphasis(end > 0 ? rest.slice(0, end) : rest).trim();
		if (title) out['container-title'] = title;
		return;
	}
	const plain = withoutEmphasis(rest);
	let best: RegExpExecArray | null = null;
	for (const pattern of LOCATOR) {
		const found = pattern.exec(plain);
		if (found && (!best || found.index < best.index)) best = found;
	}
	if (best && best.index > 0) {
		const groups = best.groups ?? {};
		if (groups.volume) out.volume = groups.volume;
		if (groups.issue) out.issue = groups.issue.trim();
		if (groups.page) out.page = groups.page.replace(/\s*[-–—]+\s*/, '-');
		const container = plain.slice(0, best.index).replace(/[\s,.:;]+$/, '').trim();
		if (container && !/\d{4}/.test(container)) out['container-title'] = container;
		return;
	}
	// A container in emphasis, without a volume: a journal, or a book's title.
	const emphasis = /^(?:\*+|_+)([^*_]+?)(?:\*+|_+)/.exec(rest);
	if (emphasis?.[1]) out['container-title'] = emphasis[1].replace(/[\s,.:;]+$/, '').trim();
}

/** "Title, Journal, 51, 5353-5365": the journal is what stands right before its volume. */
function readCommaStyle(text: string, out: ParsedReference): boolean {
	const found = /^(.+?),\s+([^,]{3,80}),\s+(\d+[A-Za-z]?)(?:\s*\(([^)]{1,12})\))?,\s+([A-Za-z]?\d+(?:\s*[-–—]+\s*[A-Za-z]?\d+)?)/s.exec(text);
	if (!found?.[1] || !found[2]) return false;
	out.title = found[1].trim();
	out['container-title'] = found[2].trim();
	if (found[3]) out.volume = found[3];
	if (found[4]) out.issue = found[4].trim();
	if (found[5]) out.page = found[5].replace(/\s*[-–—]+\s*/, '-');
	return true;
}

/**
 * Whether what stands before the year holds a sentence, or starts with a number: the year
 * then comes after the journal, as in numbered styles, outside the scope of this parser.
 */
function holdsATitle(text: string): boolean {
	return /^\W*\d/.test(text) || /\p{Ll}{2,}\s+\p{Ll}{2,}\s+\p{Ll}{2,}/u.test(text) || /\p{Ll}{3,}\.\s/u.test(text);
}

/** The parts of a reference, from an entry already read by `parseEntry`. */
export function parseReference(entry: BibEntry): ParsedReference {
	const out: ParsedReference = {};
	const doi = usableDoi(entry.doi);
	if (doi) out.DOI = doi;
	const text = clean(entry.text).replace(/https?:\/\/[^\s[\]]+/g, '').replace(/\bdoi:?\s*10\.[^\s,\]]+/gi, '').replace(/\b10\.\d{4,9}\/[^\s,\]]+/g, '').trim();
	// Authors, a colon, the title and the year at the end (Copernicus).
	const colon = /^([^:]{2,1500}?):\s+(.*)$/su.exec(withoutEmphasis(text));
	const years = yearsIn(text);
	const lastYear = years[years.length - 1];
	if (colon && lastYear && lastYear.index > (colon[1]?.length ?? 0)) {
		const names = colon[1] ?? '';
		// With semicolons, a capitalized word after the last initials is a title, not a name: MDPI's style.
		const mdpi = names.includes(';') && /\p{Lu}\.\s+\p{Lu}\p{Ll}{3,}$/u.test(names);
		if (/\p{Lu}\./u.test(names) && !/\b(?:1[5-9]|20)\d{2}\b/.test(names) && !holdsATitle(names) && !mdpi) {
			out.issued = Number(lastYear.year);
			const { authors } = parseAuthors(colon[1] ?? '');
			if (authors.length > 0) out.author = authors;
			if (!readCommaStyle(colon[2] ?? '', out)) {
				const body = colon[2] ?? '';
				const title = body.slice(0, sentenceEnd(body)).split(/,\s+in:?\s/i)[0]?.replace(/[\s.,;:]+$/, '').trim() ?? '';
				if (title.length >= 3) out.title = title;
			}
			return out;
		}
	}
	// The first year: a later one in parentheses may be an issue, as in "363 (1837)". The
	// reader looks only at the start, which a long list of authors can fill.
	const first = years[0];
	if (!first) return out;
	const { year } = first;
	const at = yearPosition(text, year, first.index);
	const names = withoutEmphasis(text.slice(0, at)).replace(/[\s(,]+$/, '');
	if (holdsATitle(names) || /;\s*\p{Lu}[^;]*\p{Lu}\.\s+\p{Lu}\p{Ll}{3,}/u.test(names)) {
		// A numbered style in a shape known (Vancouver, IEEE, Nature, MDPI/ACS): what it states plainly is read.
		const numbered = parseNumberedReference(text);
		if (numbered) return { ...out, ...numbered };
		// Any other: nothing is guessed, but its year is plain, after the journal or at the end.
		const stated = /\((1[5-9]\d{2}|20\d{2})\)\s*\.?\s*$/.exec(text)?.[1] ?? /\b(1[5-9]\d{2}|20\d{2})\s*;/.exec(text)?.[1] ?? /\*\*(1[5-9]\d{2}|20\d{2})\*\*/.exec(text)?.[1];
		if (stated) out.issued = Number(stated);
		return out;
	}
	out.issued = Number(year);

	const { authors } = parseAuthors(names);
	if (authors.length > 0) out.author = authors;

	const rawAfter = text.slice(at + year.length);
	const after = rawAfter.replace(/^\*?[a-z]?\*?(?:\s*,\s*[^)]{0,20})?\s*\)?\s*[.,:;]?\s*/, '');
	// AGU and others: "(2015), Title, Journal, 51, 5353-5365".
	if (/^[a-z]?\)?\s*,/.test(rawAfter) && readCommaStyle(withoutEmphasis(after), out)) return out;
	const quote = /^["“«]/.test(after) ? after.slice(1).search(/["”»]/) : -1;
	if (quote > 0) {
		const title = after.slice(1, quote + 1).replace(/[\s.,;:]+$/, '').trim();
		if (title.length >= 3) out.title = withoutEmphasis(title);
		readContainer(after.slice(quote + 2), out);
		return out;
	}
	// A journal's numbers, or a note left after the year: not a title.
	if (/^(?:[;:,(]|\d+\s*[(:]|pmid\b)/i.test(withoutEmphasis(after))) return out;
	const opening = /^(\*+|_+)/.exec(after);
	let end: number;
	if (opening?.[1] && after.indexOf(opening[1], opening[1].length) > 0) {
		// A book's title in emphasis.
		end = after.indexOf(opening[1], opening[1].length) + opening[1].length;
	} else end = sentenceEnd(after);
	const title = withoutEmphasis(after.slice(0, end)).replace(/\s+\[[^\]]*\]\s*$/, '').replace(/[\s.,;:]+$/, (m) => (m.includes('?') ? m : '')).trim();
	if (title.length >= 3) out.title = title;
	readContainer(after.slice(end), out);
	return out;
}

/** The year as a reference gives it: in parentheses if it can, or the first alone. */
function yearPosition(text: string, year: string, first: number): number {
	const inParens = new RegExp(`\\(${year}[a-z]?[),]`).exec(text);
	return inParens ? inParens.index + 1 : first;
}
