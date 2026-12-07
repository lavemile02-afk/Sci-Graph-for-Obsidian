import { WORK_PREFIX } from '../core/graphIndex';
import { usableDoi } from '../core/identifiers';
import { counts, WorkFile } from '../core/model';
import type { Corpus } from './corpus';

/**
 * The citation links of Better Citations in a note's text (`obsidian://cite?note=…&doi=…`),
 * read as `mentions` (decision 31). Only what they point to matters here. No Obsidian here.
 */

export interface CitationLink {
	note?: string;
	doi?: string;
}

const PREFIX = 'obsidian://cite?';
/** A passage may hold "&": a value runs up to the next known parameter. */
const PARAMETER = /(?:^|&)(note|q|qe|occ|doi)=/g;

function decoded(text: string): string {
	try {
		return decodeURIComponent(text.replace(/%(?![0-9A-Fa-f]{2})/g, '%25'));
	} catch {
		return text;
	}
}

function readQuery(query: string): CitationLink {
	const marks = [...query.matchAll(PARAMETER)].map((m) => ({ key: m[1] ?? '', at: m.index, value: m.index + m[0].length }));
	const out: CitationLink = {};
	marks.forEach((mark, i) => {
		if (mark.key !== 'note' && mark.key !== 'doi') return;
		const text = decoded(query.slice(mark.value, marks[i + 1]?.at ?? query.length)).trim();
		if (text && !out[mark.key]) out[mark.key] = text;
	});
	return out;
}

/** Where a link ends: its closing parenthesis, those inside a passage counted, or else the end of the line. */
function linkEnd(text: string, from: number): number {
	let depth = 0;
	for (let i = from; i < text.length; i++) {
		const c = text[i];
		if (c === '\n') return i;
		if (c === '(') depth++;
		else if (c === ')') {
			if (depth === 0) return i;
			depth--;
		}
	}
	return text.length;
}

/** A note by its path, or by its name as a wikilink says it. */
function noteNamed(corpus: Corpus, name: string): WorkFile | null {
	const wanted = name.replace(/\.md$/, '');
	const paths = corpus.index.notePaths();
	const path = paths.find((p) => p.replace(/\.md$/, '') === wanted) ?? paths.find((p) => p.replace(/^.*\//, '').replace(/\.md$/, '') === wanted);
	return path ? corpus.index.workOfNote(path) : null;
}

/** A note's citation links, as `mentions` (decision 31). What the note no longer links goes. */
export function linkMentions(corpus: Corpus, work: WorkFile, body: string, enabled: boolean): void {
	const targets = new Set<string>();
	if (enabled) {
		for (const link of citationLinks(body)) {
			const doi = link.doi ? usableDoi(link.doi) : null;
			const target = (doi ? corpus.index.withExternalId('doi', doi)[0] : undefined) ?? (link.note ? noteNamed(corpus, link.note) : null);
			if (target && target.id !== work.id) targets.add(`${WORK_PREFIX}${target.id}`);
		}
	}
	const before = work.assertions.length;
	work.assertions = work.assertions.filter((a) => a.predicate !== 'mentions' || a.source !== 'note' || !counts(a) || targets.has(a.object ?? ''));
	if (work.assertions.length !== before) corpus.touch(work);
	for (const object of targets) corpus.assert(work, 'note', { predicate: 'mentions', object });
}

/** Every citation link of a text, in order. */
export function citationLinks(text: string): CitationLink[] {
	const out: CitationLink[] = [];
	for (let at = text.indexOf(PREFIX); at >= 0; at = text.indexOf(PREFIX, at + PREFIX.length)) {
		const start = at + PREFIX.length;
		const link = readQuery(text.slice(start, text[at - 1] === '(' ? linkEnd(text, start) : (/[\s)]/.exec(text.slice(start))?.index ?? text.length - start) + start));
		if (link.note || link.doi) out.push(link);
	}
	return out;
}
