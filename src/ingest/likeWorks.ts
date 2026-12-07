import type { GraphIndex } from '../core/graphIndex';
import { titleWord } from '../core/ids';
import { displayedList, displayedText } from '../core/priority';
import type { WorkFile } from '../core/model';
import { isNotAWork } from './corrections';
import { refusedEitherWay, titleLikeness } from './integration';
import { differentDois, doisOf, titlesOf } from './matching';

/**
 * Works alike that no rule could compare: one of them has no author (a note whose authors were
 * not read, an entry whose names the parser missed). The same year and a title alike at 90 %
 * make a proposal for "Find duplicate works", notes and ghosts alike; never a merge by itself.
 * The case of the owner's corpus: the note "Baird, 2009", without authors, shown by its title,
 * and the ghost its citers made, "Baird, 2009". No Obsidian here.
 */

export interface LikeWorks {
	a: WorkFile;
	b: WorkFile;
	score: number;
}

const SAME_TITLE = 0.9;

const hasAuthor = (w: WorkFile): boolean => displayedList(w.assertions, 'author').length > 0;

/** Pairs of the same year and title where one has no author, the likeliest first. */
export function findAuthorlessLikes(index: GraphIndex): LikeWorks[] {
	const byKey = new Map<string, WorkFile[]>();
	const yearOf = (work: WorkFile): string | null => {
		if (work.redirect) return null;
		const year = displayedText(work.assertions, 'issued').slice(0, 4);
		return /^\d{4}$/.test(year) && !isNotAWork(work) ? year : null;
	};
	// Titles very alike begin with the same word: only those are compared, not every pair of a year.
	const keysOf = (work: WorkFile, year: string): string[] => [...new Set(titlesOf(work).map(titleWord).filter((w): w is string => Boolean(w)))].map((w) => `${year}|${w}`);
	// The works without an author first: the others are looked at only where one of those waits.
	const wanted = new Set<string>();
	for (const work of index.works.values()) {
		const year = hasAuthor(work) ? null : yearOf(work);
		if (year) for (const key of keysOf(work, year)) wanted.add(key);
	}
	const years = new Set([...wanted].map((k) => k.slice(0, 4)));
	for (const work of index.works.values()) {
		const year = yearOf(work);
		if (!year || !years.has(year)) continue;
		for (const key of keysOf(work, year)) if (wanted.has(key)) byKey.set(key, [...(byKey.get(key) ?? []), work]);
	}
	const seen = new Set<string>();
	const out: LikeWorks[] = [];
	for (const list of byKey.values()) {
		for (const [i, a] of list.entries()) {
			for (const b of list.slice(i + 1)) {
				if (hasAuthor(a) && hasAuthor(b)) continue;
				const pair = a.id < b.id ? `${a.id} ${b.id}` : `${b.id} ${a.id}`;
				if (seen.has(pair) || refusedEitherWay(a, b) ||differentDois(doisOf(a), doisOf(b))) continue;
				seen.add(pair);
				const score = titleLikeness(a, b);
				if (score >= SAME_TITLE) out.push(a.note || !b.note ? { a, b, score: Number(score.toFixed(2)) } : { a: b, b: a, score: Number(score.toFixed(2)) });
			}
		}
	}
	return out.sort((x, y) => y.score - x.score || x.a.id.localeCompare(y.a.id));
}
