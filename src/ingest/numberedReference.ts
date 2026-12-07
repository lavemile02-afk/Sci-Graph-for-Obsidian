import type { ParsedReference } from '../core/model';
import { parseAuthors } from './authors';

/**
 * Numbered reference styles (decisions 24 and 36): Vancouver, IEEE, Nature, and MDPI/ACS. Their year
 * comes after the journal, so the author-year reader cannot take them. Each style is a strict shape:
 * a text that does not fit one gives null, and a field the shape does not state plainly is left out.
 * Crossref completes the rest at step 4. No Obsidian here.
 */

type Fields = Partial<ParsedReference>;

const YEAR = '(?:1[5-9]\\d{2}|20\\d{2})';
const PAGES = '[A-Za-z]?\\d+(?:\\s*[-–—]+\\s*[A-Za-z]?\\d+)?';
/** One name of a styled list: "Keller, J. K." or "van der Heijden, M.G.A.". */
const NAME = "\\p{Lu}[\\p{L}'’-]*(?:\\s+\\p{L}[\\p{L}'’-]*)*,\\s*(?:\\p{Lu}\\.[\\s-]*)+";

const withoutEmphasis = (text: string): string => text.replace(/\*+/g, '').replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '');
const dashed = (pages: string): string => pages.replace(/\s*[-–—]+\s*/, '-');

/** "Keller, JK" and "Keller, J.K." as "Keller, J. K."; other given names are left as they are. */
function spaced(author: string): string {
	const comma = author.indexOf(',');
	if (comma < 0) return author;
	const given = author.slice(comma + 1).trim();
	if (/^(?:\p{Lu}\.?\s*)+$/u.test(given)) return `${author.slice(0, comma)}, ${(given.match(/\p{Lu}/gu) ?? []).join('. ')}.`;
	return author;
}

/** The authors, or nothing: a name without a family and initials is not one. */
function authorsOf(raw: string): string[] | null {
	const { authors } = parseAuthors(raw);
	if (authors.length === 0 || !authors.every((a) => /^\p{Lu}[^,]*, \S/u.test(a))) return null;
	return authors.map(spaced);
}

/**
 * What follows the authors, "Title. Journal": the first sentence is the title, and the sentences
 * after it are the journal as long as each is short (an abbreviation: "Proc. Natl Acad. Sci. USA").
 * A longer sentence belongs to the title.
 */
function titleAndJournal(text: string): { title?: string; journal?: string } {
	const pieces = text.trim().replace(/\.$/, '').split(/\.\s+/).filter(Boolean);
	if (pieces.length === 0) return {};
	let last = 0;
	pieces.forEach((p, i) => {
		if (i > 0 && p.split(/\s+/).length > 3) last = i;
	});
	const title = pieces.slice(0, last + 1).join('. ');
	const journal = pieces.slice(last + 1).join('. ');
	return { title: title.length >= 3 ? title : undefined, journal: journal ? (pieces.length - last > 2 ? `${journal}.` : journal) : undefined };
}

function fill(out: Fields, parts: { authors: string[] | null; year: string; title?: string; journal?: string; volume?: string; issue?: string; page?: string }): Fields {
	if (parts.authors) out.author = parts.authors;
	out.issued = Number(parts.year);
	if (parts.title) out.title = parts.title;
	if (parts.journal) out['container-title'] = parts.journal;
	if (parts.volume) out.volume = parts.volume;
	if (parts.issue) out.issue = parts.issue;
	if (parts.page) out.page = dashed(parts.page);
	return out;
}

/** Keller, J.K.; Bridgham, S.D. Title. Journal **2007**, 52, 96-107. */
function mdpi(text: string): Fields | null {
	const found = new RegExp(`^((?:${NAME};\\s*)*${NAME})\\s+(.+?)\\s*\\*\\*(${YEAR})\\*\\*,\\s*\\*?(\\w+)\\*?(?:\\s*\\((\\w+)\\))?,\\s*(${PAGES})\\.?$`, 'u').exec(text);
	if (!found?.[1] || !found[2] || !found[3]) return null;
	const { title, journal } = titleAndJournal(withoutEmphasis(found[2]));
	return fill({}, { authors: authorsOf(found[1]), year: found[3], title, journal, volume: found[4], issue: found[5], page: found[6] });
}

/** J. K. Keller and S. D. Bridgham, "Title," Journal, vol. 52, no. 1, pp. 96-107, 2007. */
function ieee(text: string): Fields | null {
	const found = /^(.+?),?\s+["“]([^"”]{3,}?)[,.]?["”],?\s+(.*)$/su.exec(text);
	if (!found?.[1] || !found[2] || !found[3]) return null;
	const year = new RegExp(`(?:,|\\s)(?:\\p{Lu}\\p{Ll}{2,8}\\.?\\s+)?(${YEAR})\\.?$`, 'u').exec(found[3])?.[1];
	const volume = /\bvol\.\s*(\w+)/.exec(found[3])?.[1];
	const pages = new RegExp(`\\bpp?\\.\\s*(${PAGES})`).exec(found[3])?.[1];
	// Without a volume or pages it may be a conference or a book: not this style, as far as one can tell.
	if (!year || (!volume && !pages)) return null;
	const container = /^(.+?),\s*(?:vol|no|pp?)\./.exec(found[3])?.[1];
	return fill({}, {
		authors: authorsOf(found[1].replace(/,?\s+and\s+/g, ', ')),
		year,
		title: found[2].trim(),
		journal: container?.trim(),
		volume,
		issue: /\bno\.\s*(\w+)/.exec(found[3])?.[1],
		page: pages,
	});
}

/** Keller JK, Bridgham SD. Title. Journal. 2007;52(1):96-107. */
function vancouver(text: string): Fields | null {
	const found = new RegExp(`^([^.]+?)\\.\\s+(.+?)\\.\\s+(\\p{Lu}[^.;:]*?)\\.?\\s+(${YEAR})(?:\\s+\\p{Lu}\\p{Ll}{2}(?:\\s+\\d{1,2})?)?;\\s*(\\w+)(?:\\((\\w+)\\))?(?::\\s*(${PAGES}))?\\.?$`, 'u').exec(text);
	if (!found?.[1] || !found[2] || !found[4]) return null;
	// Each author is a family name and capital initials, "Keller JK", or "et al".
	const names = found[1].replace(/,?\s*et al\.?$/i, '').split(/,\s*/);
	if (!names.every((n) => /^\p{Lu}[\p{L}'’ -]*\s\p{Lu}{1,3}$/u.test(n))) return null;
	const authors = authorsOf(names.map((n) => n.replace(/\s(\p{Lu}{1,3})$/u, ', $1')).join('; '));
	return fill({}, { authors, year: found[4], title: found[2], journal: found[3], volume: found[5], issue: found[6], page: found[7] });
}

/** Keller, J. K. & Bridgham, S. D. Title. Journal 52, 96-107 (2007). */
function nature(text: string): Fields | null {
	const found = new RegExp(`^((?:${NAME}(?:,|\\s&|,\\s*&)\\s*)*${NAME})\\s*(.+?)\\s+(\\d+),\\s*(${PAGES})\\s*\\((${YEAR})\\)\\.?$`, 'u').exec(text);
	if (!found?.[1] || !found[2] || !found[5]) return null;
	const { title, journal } = titleAndJournal(found[2]);
	return fill({}, { authors: authorsOf(found[1].replace(/\s*&\s*/g, ', ')), year: found[5], title, journal, volume: found[3], page: found[4] });
}

/** The fields a numbered entry states plainly, from its text without number, link and DOI; null if it is in no such style. */
export function parseNumberedReference(text: string): Fields | null {
	// Its number, as a conversion leaves it: "**25.** ", "[25] ", "25. ".
	const plain = text.replace(/\s+/g, ' ').trim().replace(/^\*{0,2}\[?\d{1,4}[.)\]]*\*{0,2}\s+/, '');
	if (!plain) return null;
	return mdpi(plain) ?? ieee(withoutEmphasis(plain)) ?? vancouver(withoutEmphasis(plain)) ?? nature(withoutEmphasis(plain));
}
