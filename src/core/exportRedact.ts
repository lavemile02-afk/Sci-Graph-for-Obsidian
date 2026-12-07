import type { Assertion, GhostShard, SnapshotRow, StoredWork } from './model';
import { ROOT, serialize } from './store';
import { CATALOGUE_SOURCES } from './vocabulary';

/**
 * What "Export the corpus" leaves out unless asked: the text of abstracts that came from catalogues
 * (OpenAlex, Crossref, Semantic Scholar), whose publishers' terms may not allow passing it on. An
 * abstract of the note, the user, an import or an agent stays; so do the vectors and the map. Pure:
 * which files hold such abstracts, and how to take them out of their text. The reading, the writing
 * and the compression are the caller's. No Obsidian here.
 */

/** The files of `.sci-graph/` that can hold a catalogue's abstract, by how their text is laid out. */
export type Redaction =
	/** `works/<id>.json`: one work, its assertions. */
	| 'work'
	/** `ghosts/<shard>.json`: ghosts by id, each with its assertions. */
	| 'ghosts'
	/** `cache/snapshot.jsonl.gz`: a header line, then one work per line (assertions as lists). */
	| 'snapshot'
	/** `catalogues/**.jsonl.gz`: what a catalogue answered, a record per line. */
	| 'records'
	/** `catalogues/state.json`: says which works were asked for their abstract. */
	| 'state';

/** Whether the file is gzip-compressed lines: the caller decompresses it before and compresses it after. */
export const isCompressed = (kind: Redaction): boolean => kind === 'snapshot' || kind === 'records';

/** The kind of redaction a vault-relative path needs, or null when nothing in it can be one. */
export function redactionOf(path: string): Redaction | null {
	const normal = path.replace(/\\/g, '/');
	if (!normal.startsWith(`${ROOT}/`)) return null;
	const inside = normal.slice(ROOT.length + 1);
	if (/^works\/[^/]+\.json$/.test(inside)) return 'work';
	if (/^ghosts\/[^/]+\.json$/.test(inside)) return 'ghosts';
	if (inside === 'cache/snapshot.jsonl.gz') return 'snapshot';
	if (inside === 'catalogues/state.json') return 'state';
	if (/^catalogues\/.+\.jsonl\.gz$/.test(inside)) return 'records';
	return null;
}

/** The files that hold an abstract as it was answered, once: the others only lay it again, so only these are counted. */
export const holdsAnswers = (kind: Redaction): boolean => kind === 'records';

const fromCatalogue = (source: string): boolean => CATALOGUE_SOURCES.includes(source);

/** The assertions without the abstracts a catalogue gave, and how many were left out. */
function withoutAbstracts(assertions: Assertion[]): { kept: Assertion[]; removed: number } {
	const kept = assertions.filter((a) => !(a.predicate === 'abstract' && fromCatalogue(a.source)));
	return { kept, removed: assertions.length - kept.length };
}

export interface Redacted {
	text: string;
	/** Abstracts left out. */
	removed: number;
}

/** One line of the snapshot: a header (no assertions) or a work whose assertions are `[predicate, value, object, source, …]`. */
function snapshotLine(line: string): Redacted {
	const row = JSON.parse(line) as Partial<SnapshotRow>;
	if (!row.a) return { text: line, removed: 0 };
	const kept = row.a.filter(([predicate, , , source]) => !(predicate === 'abstract' && fromCatalogue(source)));
	const removed = row.a.length - kept.length;
	return removed === 0 ? { text: line, removed } : { text: JSON.stringify({ ...row, a: kept }), removed };
}

/** One record a catalogue answered: its `abstract` value goes, whatever else it said stays. */
function recordLine(line: string): Redacted {
	const record = JSON.parse(line) as { source?: string; values?: Record<string, unknown> };
	if (!record.source || !fromCatalogue(record.source) || !record.values || record.values.abstract === undefined) return { text: line, removed: 0 };
	const { abstract: _left, ...values } = record.values;
	return { text: JSON.stringify({ ...record, values }), removed: 1 };
}

function lines(text: string, each: (line: string) => Redacted): Redacted {
	let removed = 0;
	const out = text.split('\n').map((line) => {
		if (!line) return line;
		const done = each(line);
		removed += done.removed;
		return done.text;
	});
	return removed === 0 ? { text, removed } : { text: out.join('\n'), removed };
}

/** The text of a file of that kind, without the abstracts catalogues gave; the same text when it holds none. */
export function redactText(kind: Redaction, text: string): Redacted {
	switch (kind) {
		case 'work': {
			const work = JSON.parse(text) as StoredWork;
			const { kept, removed } = withoutAbstracts(work.assertions ?? []);
			return removed === 0 ? { text, removed } : { text: serialize({ ...work, assertions: kept }), removed };
		}
		case 'ghosts': {
			const shard = JSON.parse(text) as GhostShard;
			let removed = 0;
			for (const ghost of Object.values(shard.ghosts ?? {})) {
				const done = withoutAbstracts(ghost.assertions ?? []);
				ghost.assertions = done.kept;
				removed += done.removed;
			}
			return removed === 0 ? { text, removed } : { text: serialize(shard), removed };
		}
		case 'snapshot':
			return lines(text, snapshotLine);
		case 'records':
			return lines(text, recordLine);
		case 'state': {
			// Said asked, the abstracts could not be asked again in the exported vault: the colleague may want them.
			const { abstractsAt, s2AbstractsAt, ...state } = JSON.parse(text) as Record<string, unknown>;
			return abstractsAt === undefined && s2AbstractsAt === undefined ? { text, removed: 0 } : { text: JSON.stringify(state), removed: 0 };
		}
	}
}
