import { makeAnchor, type Range } from './anchors';

/**
 * Comparing a quote with a text (extraction spec 4). A language model copies a sentence but not its typography
 * nor its markup: curly quotes become straight, a ligature is spelled out, `*Betula*` becomes `Betula`,
 * `CO<sub>2</sub>` or `$CO_2$` becomes `CO2`, `[[Québec]]` becomes `Québec`, a sentence's first letter changes
 * case. Both sides are brought to one form before they are compared (one comparison everywhere, owner,
 * 2026-11-22), and a match is given back as a place in the original text, so that an anchor is always made on
 * the note's own text. No Obsidian here.
 */

const QUOTES: Record<string, string> = {
	'\u201c': '"', '\u201d': '"', '\u00ab': '"', '\u00bb': '"', '\u201e': '"',
	'\u2018': "'", '\u2019': "'", '\u201a': "'", '\u2039': "'", '\u203a': "'",
};
// Hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar, minus sign.
const DASHES = new Set(['\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2015', '\u2212']);
// fi, fl, ff, ffi, ffl, long s t, st.
const LIGATURES: Record<string, string> = {
	'\ufb01': 'fi', '\ufb02': 'fl', '\ufb00': 'ff', '\ufb03': 'ffi', '\ufb04': 'ffl', '\ufb05': 'st', '\ufb06': 'st',
};
// HTML tags (`<sub>`, `</sup>`, …) are dropped whole; their text stays.
const TAG = /<\/?[A-Za-z][A-Za-z0-9]*(?:\s[^<>]*)?\/?>/g;
// An Obsidian link reads as the text it shows: `[[target]]` as `target`, `[[target|shown]]` as `shown`.
const LINK = /\[\[(?:[^\]|]*\|)?[^\]]*\]\]/g;
// A Markdown link reads as its text: `[Joosten et al.,](#page-8-0)` as `Joosten et al.,` (converters of PDFs cut a
// citation into links). Its text holds no bracket: a link inside another is read first, then the outer one.
const MD_LINK = /\[([^[\]]*)\]\([^()\s]*\)/g;
// A backslash that escapes a mark (`\(`, `\*`): the mark stays, the backslash goes. `\pm` of math is no escape.
const ESCAPE = /\\(?=[\\`*_{}[\]()#+\-.!|<>])/g;
// Emphasis and inline math marks; braces of math (`$R_{SOIL}$`) go with them.
const MARKS = new Set(['*', '_', '$', '{', '}']);
/** Nested Markdown links read at most this deep. */
const LINK_DEPTH = 3;

/** Per character of the original text: true when it is markup that the comparison does not see. */
function markup(text: string): boolean[] {
	const drop: boolean[] = new Array<boolean>(text.length).fill(false);
	const range = (from: number, to: number): void => {
		drop.fill(true, from, to);
	};
	for (const m of text.matchAll(TAG)) range(m.index, m.index + m[0].length);
	for (const m of text.matchAll(LINK)) {
		const inner = m[0].slice(2, -2);
		const bar = inner.indexOf('|');
		range(m.index, m.index + 2 + (bar >= 0 ? bar + 1 : 0));
		range(m.index + m[0].length - 2, m.index + m[0].length);
	}
	// Each pass hides the links it read (same length, no bracket), so that the link around them can be read next.
	let masked = text;
	for (let pass = 0; pass < LINK_DEPTH; pass++) {
		let found = false;
		masked = masked.replace(MD_LINK, (whole: string, shown: string, at: number) => {
			found = true;
			range(at, at + 1);
			range(at + 1 + shown.length, at + whole.length);
			return ' '.repeat(whole.length);
		});
		if (!found) break;
	}
	for (const m of text.matchAll(ESCAPE)) range(m.index, m.index + 1);
	for (let i = 0; i < text.length; i++) if (MARKS.has(text[i] as string)) drop[i] = true;
	return drop;
}

/** One character after folding, and the stretch of the original text that made it. */
interface Folded {
	text: string;
	/** Per folded character: where its source starts and ends (end exclusive) in the original text. */
	starts: number[];
	ends: number[];
}

/**
 * NFC, markup left out, lower case, typographic characters reduced to one form, whitespace runs to one space.
 * A combining mark stays with its base letter, since NFC may compose them into one character: the pair is
 * folded as a unit.
 */
function fold(text: string): Folded {
	const drop = markup(text);
	const out: Folded = { text: '', starts: [], ends: [] };
	// Kept apart: reading the end of a string while it is being built copies it, which made long notes quadratic.
	let last = '';
	const push = (s: string, from: number, to: number): void => {
		for (const ch of s) {
			// A space after a space is part of the run already written: the run's end moves on.
			if (ch === ' ' && last === ' ') {
				out.ends[out.ends.length - 1] = to;
				continue;
			}
			last = ch;
			out.text += ch;
			// Characters outside the BMP count 2 in a string's index: one entry per UTF-16 unit keeps indexOf's offsets valid.
			for (let k = 0; k < ch.length; k++) {
				out.starts.push(from);
				out.ends.push(to);
			}
		}
	};
	const cluster = /\P{M}\p{M}*|\p{M}+/gu;
	for (const m of text.matchAll(cluster)) {
		const from = m.index;
		const to = from + m[0].length;
		if (drop[from]) continue;
		for (const ch of m[0].normalize('NFC').toLowerCase()) {
			// \s covers the no-break, figure, narrow no-break and thin spaces (U+00A0, U+2007, U+202F, U+2009).
			if (/\s/u.test(ch)) push(' ', from, to);
			else if (QUOTES[ch]) push(QUOTES[ch], from, to);
			else if (DASHES.has(ch)) push('-', from, to);
			else if (LIGATURES[ch]) push(LIGATURES[ch], from, to);
			else push(ch, from, to);
		}
	}
	return out;
}

/** A text as quotes, names and markers are compared: see `fold`; leading and trailing space dropped. */
export const foldTypography = (text: string): string => fold(text).text.trim();

/**
 * Where a quote is in a text, as offsets in the original text; null when it is not there. The comparison is
 * exact after folding both sides: a quote whose words differ from the text is never found.
 */
export const findQuote = (text: string, quote: string): Range | null => quoteFinder()(text, quote);

/** `findQuote` that folds each text once, for as long as it is kept: a sheet looks for thousands of quotes in the same note. */
export function quoteFinder(): (text: string, quote: string) => Range | null {
	const folds = new Map<string, Folded>();
	return (text, quote) => {
		const wanted = foldTypography(quote);
		if (!wanted) return null;
		let folded = folds.get(text);
		if (!folded) folds.set(text, (folded = fold(text)));
		const at = folded.text.indexOf(wanted);
		if (at < 0) return null;
		return { start: folded.starts[at] as number, end: folded.ends[at + wanted.length - 1] as number };
	};
}

/** The selector of a quote found at [start, end) in a body: the text and the 32 points before it (format spec 4.5). */
export function anchorOf(body: string, start: number, end: number): { exact: string; prefix: string } {
	const { exact, prefix } = makeAnchor(body, start, end);
	return { exact, prefix };
}
