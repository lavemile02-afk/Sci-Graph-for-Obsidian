import type { GraphIndex } from '../core/graphIndex';
import { familyOfPerson, nameKey, norm } from '../core/ids';
import type { ImportRecord, ParsedReference, WorkFile } from '../core/model';
import { displayedList, displayedText } from '../core/priority';
import type { BibEntry } from '../ingest/bibliography';
import { isNotAWork } from '../ingest/corrections';
import { differentDois, doisOf, matchEntry, titlesOf } from '../ingest/matching';

/**
 * Which work an entry of a bibliography file is. The rules are those of a note's reference
 * list (`matchEntry`: DOI, then first author, year and title, with its thresholds), then the
 * very title for what has no author or no year. Never an uncertain match: several candidates,
 * or a title alone without the same year, make a proposal for the user. No Obsidian here.
 */

export interface Candidate {
	target: WorkFile;
	reasons: string[];
}

export type RecordMatch =
	| { kind: 'certain'; target: WorkFile; reason: 'doi' | 'isbn' | 'author-year-title' | 'same-ghost' | 'title-year' }
	| { kind: 'uncertain'; candidates: Candidate[] }
	| { kind: 'none' };

/** Works by the normalized form of each of their titles: built once per import, not per entry. */
export type TitleIndex = Map<string, WorkFile[]>;

export function titleIndexOf(index: GraphIndex): TitleIndex {
	const out: TitleIndex = new Map();
	for (const work of index.works.values()) {
		if (work.redirect) continue;
		for (const title of new Set(titlesOf(work).map(norm))) {
			if (!title) continue;
			const list = out.get(title) ?? [];
			list.push(work);
			out.set(title, list);
		}
	}
	return out;
}

/** The entry as a reference list's reader would have seen it: what `matchEntry` takes. */
function asEntry(record: ImportRecord): { entry: BibEntry; parsed: ParsedReference } {
	const authors = record.authors.map((p) => nameKey(familyOfPerson(p))).filter(Boolean);
	const year = record.year === null ? null : String(record.year);
	const entry: BibEntry = { line: 0, text: record.title ?? '', firstAuthor: record.authors[0] ? familyOfPerson(record.authors[0]) : null, year, doi: record.doi, authors, etAl: false };
	const parsed: ParsedReference = {
		...(record.authors.length > 0 ? { author: record.authors } : {}),
		...(record.year !== null ? { issued: record.year } : {}),
		...(record.title ? { title: record.title } : {}),
		...(record.doi ? { DOI: record.doi } : {}),
	};
	return { entry, parsed };
}

const usable = (work: WorkFile): boolean => !work.redirect && !isNotAWork(work);

/** The very title, for an entry or a work that has no author or no year: certain only with the same year and no other first author. */
function byTitle(record: ImportRecord, titles: TitleIndex, index: GraphIndex): RecordMatch {
	const wanted = norm(record.title ?? '');
	if (!wanted) return { kind: 'none' };
	const found = new Map<string, WorkFile>();
	for (const work of titles.get(wanted) ?? []) {
		const live = index.resolve(work.id);
		if (live && usable(live) && !differentDois(record.doi ? [record.doi] : [], doisOf(live))) found.set(live.id, live);
	}
	const works = [...found.values()];
	if (works.length === 0) return { kind: 'none' };
	const first = record.authors[0] ? nameKey(familyOfPerson(record.authors[0])) : '';
	const compared = (work: WorkFile): { sure: boolean; reasons: string[] } => {
		const year = displayedText(work.assertions, 'issued').slice(0, 4);
		const other = nameKey(familyOfPerson(displayedList(work.assertions, 'author')[0] ?? ''));
		const sameYear = record.year !== null && year === String(record.year);
		const otherAuthor = Boolean(first && other && first !== other);
		const reasons = ['same title', record.year === null || !year ? 'no year to compare' : sameYear ? 'same year' : `year ${year}, not ${record.year}`];
		if (otherAuthor) reasons.push('another first author');
		return { sure: sameYear && !otherAuthor, reasons };
	};
	const [only] = works;
	if (works.length === 1 && only && compared(only).sure) return { kind: 'certain', target: only, reason: 'title-year' };
	return { kind: 'uncertain', candidates: works.map((target) => ({ target, reasons: [...compared(target).reasons, ...(works.length > 1 ? ['several works with this title'] : [])] })) };
}

export function matchRecord(record: ImportRecord, index: GraphIndex, titles: TitleIndex): RecordMatch {
	const { entry, parsed } = asEntry(record);
	const match = matchEntry(entry, parsed, index, '');
	if (match.kind === 'link') {
		const target = index.resolve(match.target.id);
		if (target && usable(target)) return { kind: 'certain', target, reason: match.reason };
	}
	if (match.kind === 'proposals') {
		const candidates = match.proposals.flatMap(({ target, reasons }) => {
			const live = index.resolve(target.id);
			return live && usable(live) ? [{ target: live, reasons }] : [];
		});
		if (candidates.length > 0) return { kind: 'uncertain', candidates };
	}
	return byTitle(record, titles, index);
}
