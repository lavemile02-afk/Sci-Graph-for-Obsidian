/**
 * Sentences of a section's text (extraction spec 4): a citation quoted by its marker alone is anchored to the
 * whole sentence that holds it. The cut is plain and predictable rather than linguistic: a sentence ends at
 * `.`, `!` or `?` (closing quotes and brackets kept with it), followed by a space and a capital letter or an
 * opening quote or bracket; the usual abbreviations and initials of scientific writing do not end one.
 * No Obsidian here.
 */

export interface SentenceRange {
	start: number;
	end: number;
}

// Lower-cased, without their final period; "al" covers "et al.", which is followed by a year or a capital name.
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'fig', 'figs', 'eq', 'eqs', 'al', 'cf', 'vs', 'ca', 'approx', 'no', 'nos', 'dr', 'mr', 'mrs', 'st', 'sp', 'spp', 'var', 'resp', 'vol', 'pp', 'p', 'ed', 'eds', 'tab', 'sect', 'ref', 'refs', 'etc', 'env', 'coll']);
const END = /[.!?]["'”’)\]]*(?=\s+["'“‘([]?\p{Lu})/gu;

/** The sentences of a text, as offsets; together they cover the text but its spaces between sentences. */
export function sentenceRanges(text: string): SentenceRange[] {
	const out: SentenceRange[] = [];
	let start = text.length - text.trimStart().length;
	for (const m of text.matchAll(END)) {
		const end = m.index + m[0].length;
		if (m[0][0] === '.' && notAnEnd(text, m.index)) continue;
		if (end > start) out.push({ start, end });
		start = end;
		while (start < text.length && /\s/.test(text[start] as string)) start++;
	}
	const last = text.trimEnd().length;
	if (last > start) out.push({ start, end: last });
	return out;
}

/** A period after an abbreviation or an initial ("J. M. Waddington") does not end a sentence. */
function notAnEnd(text: string, dot: number): boolean {
	const before = /(\S+)$/.exec(text.slice(Math.max(0, dot - 20), dot))?.[1] ?? '';
	const word = before.replace(/^[("'“‘[]+/, '').toLowerCase();
	if (ABBREVIATIONS.has(word)) return true;
	return /^\p{Lu}$/u.test(before.replace(/^[("'“‘[]+/, ''));
}

/** The sentence that holds the stretch [start, end) of a text; several joined when the stretch crosses a boundary. */
export function sentenceAround(text: string, start: number, end: number): SentenceRange {
	const ranges = sentenceRanges(text);
	const first = ranges.find((r) => r.end > start) ?? { start, end };
	const last = [...ranges].reverse().find((r) => r.start < end) ?? first;
	return { start: Math.min(first.start, start), end: Math.max(last.end, end) };
}

/** A section's text with each sentence preceded by its number: "[P1] … [P2] …" (extraction spec 9.1). */
export function numberedText(text: string, sentences: readonly SentenceRange[]): string {
	return sentences.map((s, i) => `[P${i + 1}] ${text.slice(s.start, s.end)}`).join(' ');
}

/** The text and the sentences back from a numbered text, as an agent outside Obsidian reads `index/sections.jsonl`. */
export function readNumbered(numbered: string): { text: string; sentences: SentenceRange[] } {
	const parts = numbered.split(/(?:^| )\[P\d+\] /).slice(1);
	const sentences: SentenceRange[] = [];
	let at = 0;
	for (const part of parts) {
		sentences.push({ start: at, end: at + part.length });
		at += part.length + 1;
	}
	return { text: parts.join(' '), sentences };
}
