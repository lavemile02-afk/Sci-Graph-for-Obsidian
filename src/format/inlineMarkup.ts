/** A run of text with the inline marks that apply to it. */
export interface Segment {
	text: string;
	sub?: true;
	sup?: true;
	bold?: true;
	italic?: true;
}

type Mark = 'sub' | 'sup' | 'bold' | 'italic';

type Token =
	| { kind: 'text'; text: string }
	| { kind: 'html'; mark: Mark; open: boolean }
	| { kind: 'delim'; ch: '*' | '_'; len: number; canOpen: boolean; canClose: boolean; role?: 'open' | 'close' };

const TAG = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9]*)(?:\s[^<>]*)?\/?>/g;
const HTML_MARKS: Record<string, Mark> = { sub: 'sub', sup: 'sup', b: 'bold', strong: 'bold', i: 'italic', em: 'italic' };
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };

/** One pass, so that `&amp;lt;` gives `&lt;` and not `<`. */
const decode = (text: string): string => text.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, name: string) => (name === '#39' ? "'" : ENTITIES[name] ?? ''));

const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c);
const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const isDigit = (c: string | undefined): boolean => c !== undefined && /\p{N}/u.test(c);

/** Splits a text into plain pieces and runs of `*` or `_`, each run telling whether it may open or close an emphasis. */
function scanDelimiters(text: string, out: Token[]): void {
	const re = /\*+|_+/g;
	let last = 0;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
		last = m.index + m[0].length;
		const ch = m[0][0] as '*' | '_';
		const before = text[m.index - 1];
		const after = text[last];
		// An opening delimiter is followed by a non-space, a closing one preceded by one. Inside a word an underscore is
		// never emphasis (snake_case), nor a star between two digits (2*3*4).
		const inside = ch === '_' ? isWord(before) && isWord(after) : isDigit(before) && isDigit(after);
		out.push({
			kind: 'delim',
			ch,
			len: m[0].length,
			canOpen: !inside && !isSpace(after) && (ch === '*' || !isWord(before)),
			canClose: !inside && !isSpace(before) && (ch === '*' || !isWord(after)),
		});
	}
	if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
}

function tokenize(input: string): Token[] {
	const tokens: Token[] = [];
	let last = 0;
	for (const m of input.matchAll(TAG)) {
		if (m.index > last) scanDelimiters(decode(input.slice(last, m.index)), tokens);
		last = m.index + m[0].length;
		const mark = m[1] ? HTML_MARKS[m[1].toLowerCase()] : undefined;
		if (mark) tokens.push({ kind: 'html', mark, open: !m[0].startsWith('</') });
	}
	if (last < input.length) scanDelimiters(decode(input.slice(last)), tokens);
	return tokens;
}

/** Splits runs into units of one or two characters, so that `***x***` opens italic then bold and closes bold then italic. */
function splitRuns(tokens: Token[]): Token[] {
	const out: Token[] = [];
	for (const t of tokens) {
		if (t.kind !== 'delim' || t.len <= 2) {
			out.push(t);
			continue;
		}
		const sizes: number[] = [];
		for (let left = t.len; left > 0; left -= Math.min(2, left)) sizes.push(Math.min(2, left));
		if (t.canOpen && !t.canClose) sizes.sort((a, b) => a - b);
		for (const len of sizes) out.push({ ...t, len });
	}
	return out;
}

/** Pairs each closing delimiter with the nearest opening one of the same kind; the others stay plain text. */
function pairDelimiters(tokens: Token[]): void {
	const open: Extract<Token, { kind: 'delim' }>[] = [];
	for (const t of tokens) {
		if (t.kind !== 'delim') continue;
		if (t.canClose) {
			const i = open.findLastIndex((o) => o.ch === t.ch && o.len === t.len);
			const opener = open[i];
			if (opener) {
				opener.role = 'open';
				t.role = 'close';
				open.length = i;
				continue;
			}
		}
		if (t.canOpen) open.push(t);
	}
}

/**
 * The text of a note's field (a section name, a summary, a reference) as marked runs. Recognised: `<sub>`, `<sup>`,
 * `<b>`/`<strong>`, `<i>`/`<em>`, and the Markdown `**`, `__`, `*`, `_`. Any other tag is dropped and its text kept;
 * the common entities are decoded. A delimiter that closes nothing is plain text.
 */
export function inlineMarkup(text: string): Segment[] {
	const tokens = splitRuns(tokenize(text));
	pairDelimiters(tokens);
	const depth: Record<Mark, number> = { sub: 0, sup: 0, bold: 0, italic: 0 };
	const out: Segment[] = [];
	const push = (piece: string): void => {
		if (!piece) return;
		const seg: Segment = { text: piece };
		if (depth.sub > 0) seg.sub = true;
		if (depth.sup > 0) seg.sup = true;
		if (depth.bold > 0) seg.bold = true;
		if (depth.italic > 0) seg.italic = true;
		const prev = out[out.length - 1];
		if (prev && prev.sub === seg.sub && prev.sup === seg.sup && prev.bold === seg.bold && prev.italic === seg.italic) prev.text += piece;
		else out.push(seg);
	};
	for (const t of tokens) {
		if (t.kind === 'text') push(t.text);
		else if (t.kind === 'html') depth[t.mark] = Math.max(0, depth[t.mark] + (t.open ? 1 : -1));
		else if (!t.role) push(t.ch.repeat(t.len));
		else depth[t.len === 2 ? 'bold' : 'italic'] += t.role === 'open' ? 1 : -1;
	}
	return out;
}

/** The text without its marks, for a title attribute or a label. */
export function plainMarkup(text: string): string {
	return inlineMarkup(text).map((s) => s.text).join('');
}
