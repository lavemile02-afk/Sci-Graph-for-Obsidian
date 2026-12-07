import { BibEntry, bibliographyEntries } from './bibliography';

/** Each entry of a body with where it is written, list marker left out. */
export function locateEntries(body: string): { entry: BibEntry; start: number; end: number }[] {
	const lines = body.split('\n');
	const offsets: number[] = [];
	let at = 0;
	for (const line of lines) {
		offsets.push(at);
		at += line.length + 1;
	}
	return bibliographyEntries(body).flatMap((entry) => {
		const first = lines[entry.line] ?? '';
		const lastLine = entry.endLine ?? entry.line;
		const start = (offsets[entry.line] ?? 0) + entryColumn(first);
		const end = (offsets[lastLine] ?? 0) + (lines[lastLine] ?? '').trimEnd().length;
		return end > start ? [{ entry, start, end }] : [];
	});
}

const MARKER = /^\s*(?:(?:[-*+]\s+|\d{1,4}[.)]\s+|\[\d{1,4}\]\s*|\*\*\d{1,4}\*\*\s+)|(?:<(?:span|a)\b[^<>]*>\s*<\/(?:span|a)>\s*))+/i;

/** Where the entry starts on its line: its list marker and conversion anchors belong to the context. */
function entryColumn(line: string): number {
	return MARKER.exec(line)?.[0].length ?? line.length - line.trimStart().length;
}
