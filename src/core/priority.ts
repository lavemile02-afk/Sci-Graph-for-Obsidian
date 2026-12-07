import { isReading } from './ghosts';
import { Assertion, AssertionValue, counts, Status } from './model';

/**
 * Which value is displayed when sources disagree (decision 16, specification
 * 3.4). Every value stays visible with its source: this only picks one.
 */

/** Predicates where a catalogue is OpenAlex first: citations and classification, not bibliographic metadata. */
const OPENALEX_FIRST = new Set(['cites', 'about', 'mentions']);

export function sourceRank(source: string, predicate: string): number {
	switch (source) {
		case 'user':
			return 0;
		case 'note':
			return 1;
		case 'crossref':
			return OPENALEX_FIRST.has(predicate) ? 3 : 2;
		case 'openalex':
			return OPENALEX_FIRST.has(predicate) ? 2 : 3;
		// It only brings abstracts, and only where OpenAlex had none: after the catalogues that bring metadata.
		case 'semanticscholar':
			return 3;
		// A bibliography file stands where reference lists stand: a list of works, not a catalogue.
		case 'bibliography':
		case 'import':
			return 4;
		case 'local-estimate':
			return 5;
		case 'agent':
			return 6;
		default:
			return 7; // A source of a personal vocabulary.
	}
}

const statusRank = (status: Status): number => (status === 'established' ? 0 : 1);

/** Under zero when `a` is displayed rather than `b`, two statements of one predicate. */
const compare = (a: Assertion, b: Assertion): number =>
	sourceRank(a.source, a.predicate) - sourceRank(b.source, b.predicate) ||
	statusRank(a.status) - statusRank(b.status) ||
	// What is read again has no date of its own: the time of a reading must not choose a value.
	(isReading(a.source) ? 0 : b.recorded.localeCompare(a.recorded)) ||
	a.id.localeCompare(b.id);

/** The assertions of a predicate that count, the displayed one first. */
export function ranked(assertions: readonly Assertion[], predicate: string): Assertion[] {
	return assertions.filter((a) => a.predicate === predicate && counts(a)).sort(compare);
}

/** The first of `ranked`, without building or sorting a list: asked several times of every work of the corpus. */
function first(assertions: readonly Assertion[], predicate: string): Assertion | undefined {
	let best: Assertion | undefined;
	for (const a of assertions) if (a.predicate === predicate && counts(a) && (!best || compare(a, best) < 0)) best = a;
	return best;
}

export interface ValueLine {
	value: AssertionValue | undefined;
	/** Who says it, the source that counts first. */
	statements: Assertion[];
}

/** The values of a key, each once, the displayed one first: two sources saying the same thing are one line. */
export function valueLines(assertions: readonly Assertion[], predicate: string): ValueLine[] {
	const lines = new Map<string, ValueLine>();
	for (const a of ranked(assertions, predicate)) {
		const key = Array.isArray(a.value) ? a.value.join('\u0000') : String(a.value ?? '');
		const line = lines.get(key);
		if (line) line.statements.push(a);
		else lines.set(key, { value: a.value, statements: [a] });
	}
	return [...lines.values()];
}

/** How many works cite a work in all, as a catalogue said it and when: "Cited by 42 (OpenAlex, 2026-11)". */
export function citedByText(assertions: readonly Assertion[], label: (source: string) => string): string | null {
	const told = first(assertions, 'cited-by-count');
	if (!told || (typeof told.value !== 'number' && typeof told.value !== 'string')) return null;
	return `Cited by ${String(told.value)} (${label(told.source)}, ${told.recorded.slice(0, 7)})`;
}

/** The displayed value of a key, if any source gives one. */
export function displayed(assertions: readonly Assertion[], predicate: string): AssertionValue | undefined {
	return first(assertions, predicate)?.value;
}

export const displayedText = (assertions: readonly Assertion[], predicate: string): string => {
	const value = displayed(assertions, predicate);
	if (Array.isArray(value)) return value.join(', ');
	return value === undefined ? '' : String(value);
};

export const displayedList = (assertions: readonly Assertion[], predicate: string): string[] => {
	const value = displayed(assertions, predicate);
	if (Array.isArray(value)) return value;
	return value === undefined || value === '' ? [] : [String(value)];
};
