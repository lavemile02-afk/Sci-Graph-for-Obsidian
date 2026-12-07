/**
 * Level-1 passages of a note body (format spec 5, W8): paragraphs of one section joined up to a few
 * hundred words, long ones cut, tables and figure captions apart, sections that describe other works
 * or the paper's making left out. A port of `blocks()` and `passages()` of `bench/prototype/export.py`,
 * the splitting Émile chose in phase 0, so the two stay comparable. No Obsidian here.
 */
import { passageId } from '../core/sha256';

export const PASSAGE_WORDS = 300;
/** A passage shorter than this is too thin to say anything about the work. */
export const PASSAGE_MIN_WORDS = 20;
const EXACT_MAX = 80;
const PREFIX_MAX = 32;

export interface Passage {
	/** 12 hex digits of the SHA-256 of `text`. */
	id: string;
	/** Section path, "Methods > Study site". */
	section: string;
	kind: 'text' | 'table' | 'caption';
	words: number;
	/** The cleaned text (embeds removed, links reduced to their label). */
	text: string;
	/** First raw line of the passage's first block as written in the body, at most 80 characters: a substring of the body. */
	exact: string;
	/** Up to 32 characters of the body just before `exact`, to find it again if the same line occurs twice. */
	prefix: string;
}

// Sections left out of passages: they describe other works or the paper's making, not its content.
export const SKIP = new RegExp(
	'^(references?|bibliograph|literature cited|works cited|acknowledg|funding|conflicts? of interest|' +
		'declaration of (competing|interest)|competing interests?|author contributions?|credit authorship|' +
		'data availability|supplementary|appendix|abbreviations|références|remerciements)',
	'i',
);
// [\s\S] and not `.`: a line may end with "\r", which `.` does not match.
const HEADING = /^(#{1,6})\s+([\s\S]*)$/;
const EMBED = /!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g;
const LINK = /\[([^\]]*)\]\([^)]*\)/g;
const CAPTION = /^(fig\.?|figure|table)\s*\d/i;

/** Shared with `sections.ts`, which cuts sections at the same headings and leaves out the same ones. */
export const clean = (line: string): string => line.replace(EMBED, '').replace(LINK, '$1').trim();

interface Block {
	section: string;
	kind: Passage['kind'];
	text: string;
	/** Offset in the body of the block's first raw line (leading blanks excluded). */
	start: number;
}

function* blocks(body: string): Generator<Block> {
	let path: string[] = [];
	let skipping = false;
	let para: string[] = [];
	let kind: Passage['kind'] = 'text';
	let start = 0;
	let startSet = false;

	const flush = (): { text: string; start: number } => {
		const out = { text: para.filter((x) => x).join(' ').trim(), start };
		para = [];
		kind = 'text';
		startSet = false;
		return out;
	};

	let offset = 0;
	for (const raw of body.split('\n')) {
		const lineStart = offset + (raw.length - raw.trimStart().length);
		offset += raw.length + 1;
		const m = HEADING.exec(raw);
		if (m) {
			const done = flush();
			if (done.text && !skipping) yield { section: path.join(' > '), kind: 'text', text: done.text, start: done.start };
			const level = (m[1] as string).length;
			const title = clean(m[2] as string).replace(/^[*_ ]+|[*_ ]+$/g, '');
			path = [...path.slice(0, level - 1), title];
			skipping = path.some((p) => SKIP.test(p));
			continue;
		}
		let line = clean(raw);
		const isTable = raw.trimStart().startsWith('|');
		if (!line || isTable !== (kind === 'table')) {
			const was = kind;
			const done = flush();
			if (done.text && !skipping) yield { section: path.join(' > '), kind: was, text: done.text, start: done.start };
			if (!line) continue;
		}
		if (isTable) {
			kind = 'table';
			line = line.replace(/[|:-]{3,}/g, ' ').replace(/\|/g, ' ');
		} else if (CAPTION.test(line) && para.length === 0) {
			kind = 'caption';
		}
		para.push(line);
		if (!startSet && line.trim()) {
			start = lineStart;
			startSet = true;
		}
	}
	// The kind is read before flush() resets it: export.py reads it after and calls a caption that ends the note 'text'.
	const last = kind;
	const done = flush();
	if (done.text && !skipping) yield { section: path.join(' > '), kind: last, text: done.text, start: done.start };
}

/** The anchor of a block: its first raw line (at most 80 characters) and the 32 characters before it. */
function anchor(body: string, start: number): { exact: string; prefix: string } {
	const end = body.indexOf('\n', start);
	const exact = body.slice(start, end < 0 ? body.length : end).trim().slice(0, EXACT_MAX);
	return { exact, prefix: body.slice(Math.max(0, start - PREFIX_MAX), start) };
}

/** The passages of a note body (without its properties): sections joined up to `maxWords` words, long paragraphs cut. */
export function passagesOf(body: string, maxWords = PASSAGE_WORDS): Passage[] {
	return [...passageStream(body, maxWords)];
}

/**
 * The same passages one by one, each cut only when it is asked for: a textbook converted to Markdown (6 MB) takes
 * a few hundred milliseconds to cut whole, which a caller in Obsidian's window spreads between pauses this way.
 */
export function* passageStream(body: string, maxWords = PASSAGE_WORDS): Generator<Passage> {
	let current: { section: string; kind: Passage['kind']; text: string; words: number; start: number } | null = null;

	const close = (): Passage | null => {
		const done = current;
		current = null;
		if (!done || done.words < PASSAGE_MIN_WORDS) return null;
		const { exact, prefix } = anchor(body, done.start);
		return { id: passageId(done.text), section: done.section, kind: done.kind, words: done.words, text: done.text, exact, prefix };
	};

	for (const block of blocks(body)) {
		const tokens = block.text.split(/\s+/).filter((t) => t);
		if (block.kind !== 'text' || current === null || current.section !== block.section || current.words + tokens.length > maxWords) {
			const p = close();
			if (p) yield p;
		}
		for (let from = 0; from < tokens.length; from += maxWords) {
			const chunk = tokens.slice(from, from + maxWords);
			// A passage cut out of a long paragraph keeps the paragraph's first line as its anchor.
			current ??= { section: block.section, kind: block.kind, text: '', words: 0, start: block.start };
			current.text = (current.text + ' ' + chunk.join(' ')).trim();
			current.words += chunk.length;
			if (block.kind !== 'text' || current.words >= maxWords) {
				const p = close();
				if (p) yield p;
			}
		}
	}
	const p = close();
	if (p) yield p;
}
