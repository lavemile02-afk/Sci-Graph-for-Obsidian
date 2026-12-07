/**
 * Level-2 sections of a note body (extraction spec 1): the text under a heading without its subsections,
 * cut at the same headings and with the same exclusions as the passages, so that every passage lies in one
 * section. The cut depends on the text alone, never on the map's model: sheets are durable and changing the
 * model must not make them stale. No Obsidian here.
 */
import { passageId } from '../core/sha256';
import { sentenceRanges, type SentenceRange } from '../core/sentences';
import { clean, SKIP, type Passage } from './passages';

/** A section thinner than this is joined to the next one of the same parent: a title and a sentence is no sheet. */
export const SECTION_MIN_WORDS = 20;
/** A longer section is cut between two paragraphs. */
export const SECTION_MAX_WORDS = 1500;

export interface Section {
	/** "s-" and 12 hex digits of the SHA-256 of `text`: a section whose text changes changes its id. */
	id: string;
	/** Heading path as the passages write it ("Methods > Study site"), with " (2/3)" for a part of a long section. */
	path: string;
	/** [i, n] for a part of a section cut in n, else null. */
	part: [number, number] | null;
	words: number;
	/** Readable text: the Markdown of the note, whitespace collapsed to one space, NFC. Quotes are checked against it. */
	text: string;
	/** Heading paths (without part suffix) of the text it holds: several when short sections were joined into it. */
	members: string[];
	/** Offsets in the body of the first character and of the end of the text, to anchor quotes without searching the note. */
	start: number;
	end: number;
	/**
	 * The sentences of `text`, as offsets in it, numbered from 1 by their order (extraction spec 9): a sentence
	 * never crosses a paragraph, and a table gives one per row.
	 */
	sentences: SentenceRange[];
}

interface Paragraph {
	text: string;
	start: number;
	end: number;
	/** The rows of a table, each collapsed: a table is cut by row, not by sentence. */
	rows?: string[];
}

interface Raw {
	path: string;
	members: string[];
	paragraphs: Paragraph[];
}

const HEADING = /^(#{1,6})\s+([\s\S]*)$/;
// A page number (two digits or more: "1 INTRODUCTION" is a numbered heading) at the start of a heading.
const PAGE_NUMBER = /^\d{2,4}\s+/;

/** A heading's words as written, without emphasis marks around it. */
const titleOf = (raw: string): string => clean(raw).replace(/^[*_ ]+|[*_ ]+$/g, '');

/**
 * Running heads of the pages, which a PDF converter takes for headings ("280 CANADIAN JOURNAL OF SOIL SCIENCE"):
 * a page number then capitals only, or a page number then a text that comes back under another page number.
 * Such a heading opens no section (owner, 2026-11-22). A heading repeated without a page number is kept: in
 * books of several chapters "Introduction" or "Vegetation" come back as real headings.
 */
function runningHeads(body: string): Set<string> {
	const titles = body.split('\n').flatMap((line) => {
		const m = HEADING.exec(line);
		return m ? [titleOf(m[2] as string)] : [];
	});
	const numbered = titles.filter((t) => PAGE_NUMBER.test(t));
	const seen = new Map<string, number>();
	for (const t of numbered) {
		const key = t.replace(PAGE_NUMBER, '').toLowerCase();
		seen.set(key, (seen.get(key) ?? 0) + 1);
	}
	return new Set(numbered.filter((t) => !/\p{Ll}/u.test(t) || (seen.get(t.replace(PAGE_NUMBER, '').toLowerCase()) ?? 0) > 1));
}

const collapse = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ').trim();
const wordCount = (text: string): number => (text ? text.split(' ').length : 0);
const parentOf = (path: string): string => path.split(' > ').slice(0, -1).join(' > ');

/** The paragraphs of each heading's own text, in order. Blank lines and table/prose changes end a paragraph, as in the passages. */
function rawSections(body: string): Raw[] {
	const out: Raw[] = [];
	let path: string[] = [];
	let skipping = false;
	let current: Raw = { path: '', members: [''], paragraphs: [] };
	let lines: { text: string; start: number; end: number }[] = [];
	let table = false;
	const heads = runningHeads(body);

	const endParagraph = (): void => {
		if (lines.length === 0) return;
		const text = collapse(lines.map((l) => l.text).join(' '));
		const first = lines[0] as { start: number };
		const last = lines[lines.length - 1] as { end: number };
		const rows = table ? lines.map((l) => collapse(l.text)).filter((r) => r) : null;
		if (text) current.paragraphs.push({ text, start: first.start, end: last.end, ...(rows ? { rows } : {}) });
		lines = [];
	};
	const endSection = (): void => {
		endParagraph();
		if (!skipping && current.paragraphs.length > 0) out.push(current);
	};

	let offset = 0;
	for (const raw of body.split('\n')) {
		const start = offset + (raw.length - raw.trimStart().length);
		const end = offset + raw.trimEnd().length;
		offset += raw.length + 1;
		const heading = HEADING.exec(raw);
		if (heading) {
			const level = (heading[1] as string).length;
			const title = titleOf(heading[2] as string);
			if (heads.has(title)) {
				// The passages still cut there: their heading path names this section, so that they belong to it.
				current.members.push([...path.slice(0, level - 1), title].join(' > '));
				continue;
			}
			endSection();
			path = [...path.slice(0, level - 1), title];
			skipping = path.some((p) => SKIP.test(p));
			const joined = path.join(' > ');
			current = { path: joined, members: [joined], paragraphs: [] };
			continue;
		}
		if (!raw.trim()) {
			endParagraph();
			continue;
		}
		const isTable = raw.trimStart().startsWith('|');
		if (lines.length > 0 && isTable !== table) endParagraph();
		table = isTable;
		lines.push({ text: raw, start, end });
	}
	endSection();
	return out;
}

const sizeOf = (paragraphs: Paragraph[]): number => paragraphs.reduce((n, p) => n + wordCount(p.text), 0);

/**
 * Cuts paragraphs into the fewest groups of at most SECTION_MAX_WORDS (a longer paragraph stays whole and sets
 * the limit), then the smallest cap that still gives that many groups, so the parts are of near-equal size.
 */
function partition(paragraphs: Paragraph[]): Paragraph[][] {
	const sizes = paragraphs.map((p) => wordCount(p.text));
	const groupsWith = (cap: number): Paragraph[][] => {
		const groups: Paragraph[][] = [];
		let size = 0;
		paragraphs.forEach((p, i) => {
			const n = sizes[i] as number;
			if (groups.length === 0 || (size + n > cap && size > 0)) {
				groups.push([]);
				size = 0;
			}
			(groups[groups.length - 1] as Paragraph[]).push(p);
			size += n;
		});
		return groups;
	};
	const longest = Math.max(...sizes);
	const limit = Math.max(SECTION_MAX_WORDS, longest);
	const count = groupsWith(limit).length;
	let lo = longest;
	let hi = limit;
	while (lo < hi) {
		const mid = Math.floor((lo + hi) / 2);
		if (groupsWith(mid).length <= count) hi = mid;
		else lo = mid + 1;
	}
	return groupsWith(lo);
}

/** The sentences of paragraphs joined by one space, as offsets in the joined text. */
function sentencesOf(paragraphs: Paragraph[]): SentenceRange[] {
	const out: SentenceRange[] = [];
	let offset = 0;
	for (const p of paragraphs) {
		if (p.rows) {
			// Collapsing the joined lines gives the collapsed rows joined by one space: their offsets follow.
			let at = offset;
			for (const row of p.rows) {
				out.push({ start: at, end: at + row.length });
				at += row.length + 1;
			}
		} else for (const s of sentenceRanges(p.text)) out.push({ start: offset + s.start, end: offset + s.end });
		offset += p.text.length + 1;
	}
	return out;
}

function build(raw: Raw, paragraphs: Paragraph[], part: [number, number] | null): Section {
	const text = paragraphs.map((p) => p.text).join(' ');
	const path = part ? (raw.path ? `${raw.path} (${part[0]}/${part[1]})` : `(${part[0]}/${part[1]})`) : raw.path;
	return {
		id: `s-${passageId(text)}`,
		path,
		part,
		words: wordCount(text),
		text,
		members: raw.members,
		start: (paragraphs[0] as Paragraph).start,
		end: (paragraphs[paragraphs.length - 1] as Paragraph).end,
		sentences: sentencesOf(paragraphs),
	};
}

/** The sections of a note body (without its properties), in the order of the note. */
export function sectionsOf(body: string): Section[] {
	const raws = rawSections(body);
	const out: Section[] = [];
	for (let i = 0; i < raws.length; i++) {
		let raw = raws[i] as Raw;
		// A thin section goes into the next one when it is a sibling (same parent); a child or a parent stays alone.
		for (;;) {
			const next = raws[i + 1];
			if (sizeOf(raw.paragraphs) >= SECTION_MIN_WORDS || !next || parentOf(next.path) !== parentOf(raw.path)) break;
			raw = { path: next.path, members: [...raw.members, ...next.members], paragraphs: [...raw.paragraphs, ...next.paragraphs] };
			i++;
		}
		if (sizeOf(raw.paragraphs) <= SECTION_MAX_WORDS) {
			out.push(build(raw, raw.paragraphs, null));
			continue;
		}
		const parts = partition(raw.paragraphs);
		parts.forEach((paragraphs, j) => out.push(build(raw, paragraphs, parts.length > 1 ? [j + 1, parts.length] : null)));
	}
	return out;
}

/**
 * The section (a part, when the section was cut) in which a passage starts (spec 1.2). Passages respect headings,
 * so the passage's heading path names the candidates; when several share it (parts, or a heading written twice),
 * the first line of the passage, with the characters before it when they help, tells which one holds it.
 */
export function sectionOfPassage(sections: readonly Section[], passage: Pick<Passage, 'section' | 'exact' | 'prefix'>): Section | null {
	const candidates = sections.filter((s) => s.members.includes(passage.section));
	if (candidates.length <= 1) return candidates[0] ?? null;
	const exact = collapse(passage.exact);
	const withPrefix = collapse(passage.prefix + passage.exact).trimStart();
	return (
		candidates.find((s) => s.text.includes(withPrefix)) ?? candidates.find((s) => s.text.includes(exact)) ?? (candidates[0] as Section)
	);
}
