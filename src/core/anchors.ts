import type { Anchor } from './model';

/**
 * Anchors in the body of a note: the text itself and what surrounds it, never a
 * line number (specification 4.5). The body is the note without its frontmatter,
 * with line endings reduced to LF. No Obsidian here.
 */

const CONTEXT = 32;

/** The last or first `CONTEXT` code points, so a character is never cut in two. */
const lastPoints = (text: string): string => Array.from(text.slice(-CONTEXT * 2)).slice(-CONTEXT).join('');
const firstPoints = (text: string): string => Array.from(text.slice(0, CONTEXT * 2)).slice(0, CONTEXT).join('');

export function makeAnchor(body: string, start: number, end: number): Anchor {
	return {
		type: 'TextQuoteSelector',
		exact: body.slice(start, end),
		prefix: lastPoints(body.slice(0, start)),
		suffix: firstPoints(body.slice(end)),
	};
}

export interface Range {
	start: number;
	end: number;
}

const commonEnd = (a: string, b: string): number => {
	let n = 0;
	while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
	return n;
};

const commonStart = (a: string, b: string): number => {
	let n = 0;
	while (n < a.length && n < b.length && a[n] === b[n]) n++;
	return n;
};

/** Of several places, the one whose surroundings agree the most with the anchor; the first on a tie. */
function closest(body: string, anchor: Anchor, places: Range[]): Range | null {
	let best: Range | null = null;
	let bestScore = -1;
	for (const place of places) {
		const score =
			commonEnd(body.slice(Math.max(0, place.start - anchor.prefix.length * 2), place.start), anchor.prefix) +
			commonStart(body.slice(place.end, place.end + anchor.suffix.length * 2), anchor.suffix);
		if (score > bestScore) {
			best = place;
			bestScore = score;
		}
	}
	return best;
}

/**
 * Finds an anchor again: the exact text, then the same with spaces reduced. Null
 * when it is gone: an entry is never tied to a text that only looks like it.
 */
export function locateAnchor(body: string, anchor: Anchor): Range | null {
	if (!anchor.exact) return null;
	const exact: Range[] = [];
	for (let at = body.indexOf(anchor.exact); at >= 0; at = body.indexOf(anchor.exact, at + 1)) {
		exact.push({ start: at, end: at + anchor.exact.length });
	}
	if (exact.length > 0) return closest(body, anchor, exact);
	const words = anchor.exact.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
	const loose = [...body.matchAll(new RegExp(words.join('\\s+'), 'g'))].map((m) => ({ start: m.index, end: m.index + m[0].length }));
	return loose.length > 0 ? closest(body, anchor, loose) : null;
}

/** A note's text without its frontmatter; an unclosed block is not one (Obsidian test E11). */
export function bodyOf(raw: string): string {
	return raw.replace(/\r\n/g, '\n').replace(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '');
}
