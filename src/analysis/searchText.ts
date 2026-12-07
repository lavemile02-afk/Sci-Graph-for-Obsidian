/**
 * The words of the corpus search (`PROTOCOL.md` 6, "Search"): one tokenization for the texts indexed and for the
 * question typed, so that both meet. It must work for English and French alike without a stemming library: lower
 * case, accents folded ("été" and "ete" meet), letters and digits only, a final plural "s" or "x" dropped. No Obsidian here.
 */

/**
 * Function words of English and French only: they occur in nearly every passage and BM25 would weigh them close to
 * nothing anyway, but they would fill the index. Words of science ("data", "results", "study") stay searchable.
 */
const STOP_WORDS = new Set(
	(
		'a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its ' +
		'me more most my no nor not of on or our out over she should so such than that the their them then there these they ' +
		'this those through to too under up very was we were what when where which while who whom why will with would you your ' +
		'au aux avec ce ces cet cette dans de des du elle elles en est et etaient etait ete etre eu il ils je la le les leur ' +
		'leurs lui ma mais me meme mes moi mon ne nos notre nous on ont ou par pas peu plus pour qu que qui sa sans se ses ' +
		'si son sont sous sur ta te tes toi ton tu un une vos votre vous y'
	).split(' '),
);

/** Lower case, accents and other marks removed: what typed text and indexed text are compared as. */
export const fold = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

const WORD = /[\p{L}\p{N}]+/gu;

/**
 * The form a folded word is indexed under: a plural "s" (English, French) or "x" (French "eaux", "niveaux") dropped
 * from words of more than three letters, never from "ss" ("loss", "mass"). Crude, but the same on both sides.
 */
export function termOf(word: string): string {
	if (word.length > 3 && (word.endsWith('s') || word.endsWith('x')) && !word.endsWith('ss')) return word.slice(0, -1);
	return word;
}

/** The indexed terms of a text, in order, repeats kept (their count is the term's frequency). */
export function terms(text: string): string[] {
	const out: string[] = [];
	for (const match of fold(text).matchAll(WORD)) {
		const word = match[0];
		// One letter says nothing ("l'eau" gives "l" and "eau"); one digit neither.
		if (word.length < 2 || STOP_WORDS.has(word)) continue;
		out.push(termOf(word));
	}
	return out;
}

/** A piece of a text to show, and whether it is one of the words searched for. */
export interface Highlighted {
	text: string;
	hit: boolean;
}

/**
 * A text cut into pieces, the words whose term is one of `wanted` marked: what a snippet shows highlighted.
 * Every character of the text is in exactly one piece.
 */
export function highlight(text: string, wanted: ReadonlySet<string>): Highlighted[] {
	const out: Highlighted[] = [];
	let at = 0;
	for (const match of text.matchAll(WORD)) {
		const word = fold(match[0]);
		if (word.length < 2 || !wanted.has(termOf(word))) continue;
		const start = match.index;
		if (start > at) out.push({ text: text.slice(at, start), hit: false });
		out.push({ text: match[0], hit: true });
		at = start + match[0].length;
	}
	if (at < text.length) out.push({ text: text.slice(at), hit: false });
	return out;
}

/**
 * About `words` words of a text around its first word searched for (the start without any), with "…" where it was
 * cut: a 300-word passage is too long for a list of results.
 */
export function excerpt(text: string, wanted: ReadonlySet<string>, words = 40): string {
	const tokens = text.split(/\s+/).filter((t) => t);
	if (tokens.length <= words) return tokens.join(' ');
	const first = tokens.findIndex((t) => terms(t).some((x) => wanted.has(x)));
	const from = Math.max(0, Math.min(tokens.length - words, (first < 0 ? 0 : first) - Math.floor(words / 4)));
	const to = from + words;
	return `${from > 0 ? '… ' : ''}${tokens.slice(from, to).join(' ')}${to < tokens.length ? ' …' : ''}`;
}
