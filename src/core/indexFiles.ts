import type { Passage } from '../ingest/passages';
import { sectionOfPassage, type Section } from '../ingest/sections';
import { numberedText } from './sentences';

/**
 * The lines of `index/sections.jsonl`, `references.jsonl` and `passages.jsonl` (extraction spec 2): what an agent
 * outside Obsidian reads to extract, derived from the notes and never read back. Pure; the caller cuts the notes
 * and writes the files.
 */

export const SECTIONS_FILE = 'sections.jsonl';
export const REFERENCES_FILE = 'references.jsonl';
export const PASSAGES_FILE = 'passages.jsonl';

export interface IndexReference {
	/** `r-12`. */
	id: string;
	/** The entry as written in the note. */
	text: string;
	/** The work the entry is recognized as, or null. */
	target: string | null;
}

export interface IndexNote {
	work: string;
	path: string;
	sections: readonly Section[];
	passages: readonly Passage[];
	references: readonly IndexReference[];
}

export interface IndexLines {
	sections: string[];
	references: string[];
	passages: string[];
}

/**
 * The lines of one note. `extracted` gives the episode that filled a section (from the sheets, live values only:
 * a section whose values are out of date comes back as to fill), or null.
 */
export function noteLines(note: IndexNote, extracted: (section: string) => string | null): IndexLines {
	const sectionOf = new Map<Passage, Section | null>(note.passages.map((p) => [p, sectionOfPassage(note.sections, p)]));
	const passagesIn = new Map<string, string[]>();
	for (const [passage, section] of sectionOf) if (section) passagesIn.set(section.id, [...(passagesIn.get(section.id) ?? []), passage.id]);
	return {
		sections: note.sections.map((s) =>
			JSON.stringify({ id: s.id, work: note.work, note: note.path, path: s.path, part: s.part, words: s.words, text: s.text, numbered: numberedText(s.text, s.sentences), sentences: s.sentences.length, passages: passagesIn.get(s.id) ?? [], extracted: extracted(s.id) }),
		),
		references: note.references.map((r) => JSON.stringify({ work: note.work, reference: r.id, text: r.text, target: r.target })),
		passages: note.passages.map((p) =>
			JSON.stringify({ id: p.id, work: note.work, section: sectionOf.get(p)?.id ?? null, kind: p.kind, words: p.words, exact: p.exact, prefix: p.prefix }),
		),
	};
}

/** A line per row, a final line end; an empty file when there is no row. */
export const jsonl = (lines: readonly string[]): string => (lines.length > 0 ? `${lines.join('\n')}\n` : '');

/** 53 bits of cyrb53: enough to tell two writings of a file apart, and quick on megabytes. */
export function hashText(text: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}
