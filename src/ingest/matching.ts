import type { GraphIndex } from '../core/graphIndex';
import { familyOfPerson, nameKey, norm } from '../core/ids';
import { isbnsIn, usableDoi } from '../core/identifiers';
import { counts, ParsedReference, WorkFile } from '../core/model';
import { displayedList, displayedText } from '../core/priority';
import { BibEntry, entryMatches, titleOverlap, VaultWork } from './bibliography';

/**
 * Which work a reference-list entry designates: DOI, then author + year + title.
 * Never an uncertain match: several candidates, or a title too far, make
 * proposals, which count nowhere until the user accepts one. No Obsidian here.
 */

/** Titles similar at this share both ways are one work among ghosts: the rule of `duplicates.ts`. */
const SAME_TITLE = 0.9;
/** Under this share of a title's words, a work of the same author and year is not worth proposing. */
const WORTH_PROPOSING = 0.3;

export type Match =
	| { kind: 'link'; target: WorkFile; reason: 'doi' | 'isbn' | 'author-year-title' | 'same-ghost' }
	| { kind: 'proposals'; proposals: { target: WorkFile; score: number; reasons: string[] }[] }
	| { kind: 'self' }
	| { kind: 'none' };

/** What the matching rule reads of a work, as the reference list reader knows it. */
export function vaultWorkOf(work: WorkFile): VaultWork {
	const doi = work.external_ids.find((e) => e.scheme === 'doi' && counts(e))?.value ?? null;
	return {
		authors: displayedList(work.assertions, 'author').map((p) => nameKey(familyOfPerson(p))).filter(Boolean),
		year: displayedText(work.assertions, 'issued').slice(0, 4),
		title: displayedText(work.assertions, 'title'),
		doi,
		otherTitles: displayedList(work.assertions, 'aliases'),
	};
}

/** Whether a work could be what an entry describes, as far as both say. */
function agrees(entry: BibEntry, work: WorkFile): boolean {
	const first = entry.authors[0];
	const other = vaultWorkOf(work).authors[0];
	if (!first || !other || first === other) return true;
	return titleOverlap(displayedText(work.assertions, 'title'), entry.text) >= 0.6;
}

const hasDoi = (work: WorkFile): boolean => work.external_ids.some((e) => e.scheme === 'doi' && counts(e));

/** Two lists of DOIs that say two works: neither the same, nor one the beginning of the other (a DOI cut by the conversion). */
export function differentDois(a: string[], b: string[]): boolean {
	return a.length > 0 && b.length > 0 && !a.some((x) => b.some((y) => x.startsWith(y) || y.startsWith(x)));
}

export const doisOf = (work: WorkFile): string[] => work.external_ids.filter((e) => e.scheme === 'doi' && counts(e)).map((e) => e.value);

/** The titles a work is known by. Any of them: a title the user corrected must not make a ghost lose the entries that cite it. */
export const titlesOf = (work: WorkFile): string[] => work.assertions.filter((a) => a.predicate === 'title' && counts(a) && typeof a.value === 'string').map((a) => a.value as string);

export interface GhostLookup {
	/** "author|year", as each reader of a reference saw them. */
	keys: (string | null)[];
	title: string;
	dois: string[];
	self?: string;
}

/**
 * The ghost this is, so that a work is not born twice: one with the very title, or
 * the only one with a title alike. `several` when titles are alike and nothing tells them apart.
 */
export function sameGhost(index: GraphIndex, { keys, title, dois, self }: GhostLookup): { one: WorkFile | null; several: WorkFile[] } {
	if (!title) return { one: null, several: [] };
	const pool = new Map<string, WorkFile>();
	// A copy merged into the work (by the user, or as a copy) is known by its own titles too:
	// after a reading, the work kept no longer has them, and the entry would make a new ghost.
	const known = new Map<string, string[]>();
	for (const key of keys) {
		if (!key) continue;
		for (const own of index.withAuthorYearOwn(key)) {
			const work = index.resolve(own.id);
			if (!work || work.note || work.id === self || differentDois(dois, doisOf(work))) continue;
			pool.set(work.id, work);
			known.set(work.id, [...(known.get(work.id) ?? titlesOf(work)), ...(own.id === work.id ? [] : titlesOf(own))]);
		}
	}
	const titles = (w: WorkFile): string[] => known.get(w.id) ?? titlesOf(w);
	const wanted = norm(title);
	const exact = [...pool.values()].filter((w) => titles(w).some((t) => norm(t) === wanted)).sort((a, b) => a.id.localeCompare(b.id));
	if (exact[0]) return { one: exact[0], several: [] };
	const alike = [...pool.values()].filter((w) => titles(w).some((t) => titleOverlap(title, t) >= SAME_TITLE && titleOverlap(t, title) >= SAME_TITLE));
	return alike.length === 1 ? { one: alike[0] ?? null, several: [] } : { one: null, several: alike };
}

export function matchEntry(entry: BibEntry, parsed: ParsedReference, index: GraphIndex, self: string): Match {
	const doi = usableDoi(entry.doi);
	/** A ghost with the entry's DOI: a note that fits by author, year and title comes first, or the ghost would stand in for it. */
	let ghostWithDoi: WorkFile | null = null;
	if (doi) {
		const all = index.withExternalId('doi', doi);
		if (all.some((w) => w.id === self)) return { kind: 'self' };
		// A DOI cut short can still look whole: among ghosts, which only have what lists say, it
		// says nothing against another author and title. A note's own DOI is whole.
		const holders = all.filter((w) => w.note || agrees(entry, w));
		const notes = holders.filter((w) => w.note);
		const [noteHolder] = notes;
		if (notes.length === 1 && noteHolder) return { kind: 'link', target: noteHolder, reason: 'doi' };
		const [holder] = holders;
		if (holders.length === 1 && holder) ghostWithDoi = holder;
		else if (holders.length > 1) return { kind: 'proposals', proposals: holders.map((target) => ({ target, score: 1, reasons: ['same DOI'] })) };
		// Chapter DOIs often hold the book's ISBN: only a note without a DOI of its own stands for its parts.
		const owners = new Map<string, WorkFile>();
		for (const isbn of isbnsIn(doi)) {
			for (const work of index.withExternalId('isbn', isbn)) {
				if (work.note && !hasDoi(work) && work.id !== self) owners.set(work.id, work);
			}
		}
		const [owner] = owners.values();
		if (owners.size === 1 && owner) return { kind: 'link', target: owner, reason: 'isbn' };
	}

	// The reader looks at the start of an entry, the parser at all of it: what one misses, or reads wrong, the other may have.
	const parsedFirst = parsed.author?.[0];
	const parsedKey = parsedFirst && parsed.issued ? `${nameKey(familyOfPerson(parsedFirst))}|${parsed.issued}` : null;
	const seen = entry.authors[0] && entry.year ? entry : parsedKey ? { ...entry, year: String(parsed.issued), authors: (parsed.author ?? []).map((p) => nameKey(familyOfPerson(p))) } : null;
	if (!seen) return ghostWithDoi ? { kind: 'link', target: ghostWithDoi, reason: 'doi' } : { kind: 'none' };
	const seenKey = `${seen.authors[0] ?? ''}|${seen.year ?? ''}`;
	const candidates = index.withAuthorYear(seenKey).filter((w) => w.id !== self);
	const matching = candidates.filter((w) => entryMatches(seen, vaultWorkOf(w)));
	const notes = matching.filter((w) => w.note);
	const [note] = notes;
	if (notes.length === 1 && note) return { kind: 'link', target: note, reason: 'author-year-title' };
	if (notes.length > 1) {
		return { kind: 'proposals', proposals: notes.map((target) => ({ target, score: titleOverlap(displayedText(target.assertions, 'title'), entry.text), reasons: ['same author and year', 'several notes fit'] })) };
	}

	if (ghostWithDoi) return { kind: 'link', target: ghostWithDoi, reason: 'doi' };

	// Among ghosts, one entry often repeats another's: only the same title makes them one work.
	const ghosts = sameGhost(index, { keys: [seenKey, parsedKey], title: parsed.title ?? '', dois: doi ? [doi] : [], self });
	if (ghosts.one) return { kind: 'link', target: ghosts.one, reason: 'same-ghost' };
	// Several fit, none exactly: a choice for the user. A new ghost would only be one more to choose from.
	if (ghosts.several.length > 0) return { kind: 'proposals', proposals: ghosts.several.map((target) => ({ target, score: titleOverlap(displayedText(target.assertions, 'title'), parsed.title ?? ''), reasons: ['same author and year', 'several ghost notes fit'] })) };

	const near = candidates
		.filter((w) => w.note)
		.map((target) => ({ target, score: titleOverlap(displayedText(target.assertions, 'title'), entry.text) }))
		.filter((c) => c.score >= WORTH_PROPOSING);
	if (near.length > 0) return { kind: 'proposals', proposals: near.map((c) => ({ ...c, reasons: ['same author and year', `title ${c.score.toFixed(2)}`] })) };
	return { kind: 'none' };
}

/** Whether an entry says enough to be a ghost note: a DOI, or an author, a year and a title. */
export function canBeGhost(entry: BibEntry, parsed: ParsedReference): boolean {
	if (parsed.DOI) return true;
	return Boolean(parsed.author?.length && parsed.issued && parsed.title);
}
