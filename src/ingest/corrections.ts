import { WORK_PREFIX } from '../core/graphIndex';
import { familyOfPerson } from '../core/ids';
import { Assertion, counts, ReferenceEntry, WorkFile } from '../core/model';
import type { Corpus } from './corpus';
import { rejectLink, retarget } from './decisions';

/**
 * What the user corrects by hand of what the plugin decided alone (owner, 2026-11-10): a point
 * that is no work, a wrong citation, two works merged by mistake. Each correction is a decision
 * of the user, kept in `works/` or `ghosts/`, that no reading of the notes, import or catalogue
 * answer undoes; each one can be taken back at once (Undo). No Obsidian here.
 */

/** The user's word that a point of the graph is no work: an entry misread, a heading, a fragment. */
export const NOT_A_WORK = 'not-a-work';

export const isNotAWork = (work: WorkFile): boolean => work.assertions.some((a) => a.predicate === NOT_A_WORK && a.source === 'user' && counts(a));

/** One citation of a work, as the user sees it: which work cites it, and how. */
export interface Citation {
	from: WorkFile;
	assertion: Assertion;
	/** The entry of the reference list that says so, when it is one. */
	reference: ReferenceEntry | null;
}

export function citationsOf(corpus: Corpus, work: WorkFile): Citation[] {
	const out: Citation[] = [];
	for (const { from, assertion } of corpus.index.citersOf(work.id)) {
		const citer = corpus.index.works.get(from);
		const link = citer?.assertions.find((a) => a.id === assertion);
		if (!citer || !link) continue;
		out.push({ from: citer, assertion: link, reference: link.reference ? (citer.references.find((r) => r.id === link.reference) ?? null) : null });
	}
	return out.sort((a, b) => a.from.id.localeCompare(b.from.id));
}

/** What a correction changed, to put back exactly as it was. */
export interface Undo {
	works: { work: WorkFile; assertions: Assertion[]; references: ReferenceEntry[]; pinned: boolean | undefined; identity: WorkFile['identity'] }[];
	removed: string[];
}

const freeze = (works: WorkFile[]): Undo => ({
	works: [...new Map(works.map((w) => [w.id, w])).values()].map((work) => ({ work, assertions: work.assertions.map((a) => ({ ...a })), references: work.references.map((r) => ({ ...r, ...(r.proposals ? { proposals: [...r.proposals] } : {}) })), pinned: work.pinned, identity: work.identity })),
	removed: [],
});

export function undoCorrection(corpus: Corpus, undo: Undo): void {
	for (const { work, assertions, references, pinned, identity } of undo.works) {
		work.assertions = assertions;
		work.references = references;
		if (pinned) work.pinned = true;
		else delete work.pinned;
		if (identity) work.identity = identity;
		else delete work.identity;
		corpus.index.put(work);
		corpus.touch(work);
	}
	for (const id of undo.removed) {
		const work = corpus.index.works.get(id);
		if (!work) continue;
		corpus.index.remove(id);
		corpus.touch(work);
	}
	corpus.snapshotStale = true;
}

/** Says a citation is wrong: an entry's link is rejected (decision 19), a catalogue's statement too. */
function reject(corpus: Corpus, citation: Citation): void {
	if (citation.reference) {
		rejectLink(corpus, citation.from.id, citation.reference.id);
		return;
	}
	citation.assertion.status = 'rejected';
	corpus.index.put(citation.from);
	corpus.touch(citation.from);
}

/** Rejects these citations of a work; it stays a work, cited by what is left. */
export function rejectCitations(corpus: Corpus, citations: Citation[]): Undo {
	const undo = freeze(citations.map((c) => c.from));
	for (const citation of citations) reject(corpus, citation);
	return undo;
}

/**
 * This point is no work: every citation of it is rejected, so that no reading links an entry
 * to it again, and the user's word hides it from the graph, the suggestions and the files for agents.
 */
export function markNotAWork(corpus: Corpus, work: WorkFile): Undo {
	const citations = citationsOf(corpus, work);
	const undo = freeze([work, ...citations.map((c) => c.from)]);
	for (const citation of citations) reject(corpus, citation);
	if (!isNotAWork(work)) corpus.assert(work, 'user', { predicate: NOT_A_WORK, value: 'yes' });
	// Kept in the store under its id, so that it is known again and stays hidden.
	if (!work.note) work.pinned = true;
	corpus.index.put(work);
	corpus.touch(work);
	return undo;
}

/**
 * After a merge by hand, the entries citing the work are the user's links: a note without authors
 * ("Baird, 2009") cannot be found again by its entries at the next reading, so their links are kept
 * as decisions, in the files of the notes citing it.
 */
export function confirmCitations(corpus: Corpus, work: WorkFile): void {
	for (const citation of citationsOf(corpus, work)) {
		if (citation.reference && citation.assertion.source === 'bibliography') retarget(corpus, citation.from.id, citation.reference.id, work.id);
	}
}

/** A merge into this work that can be taken back. */
export interface MergeIn {
	copy: WorkFile;
	/** The episode of a merge of copies; null for a merge made from the sheet. */
	episode: string | null;
	label: 'copy' | 'merge';
}

/** The works merged into this one, by a merge of copies or by the user: what "Split" offers. */
export function mergesInto(corpus: Corpus, work: WorkFile): MergeIn[] {
	const out: MergeIn[] = [];
	for (const other of corpus.index.works.values()) {
		if (other.redirect !== work.id) continue;
		const sameAs = other.assertions.find((a) => a.predicate === 'same-as' && a.object === `${WORK_PREFIX}${work.id}` && a.status === 'established' && a.source === 'user');
		// An attachment of a note to its ghost leaves no copy to give back: it has its own Undo.
		if (!sameAs || sameAs.id === 'a-attached') continue;
		out.push({ copy: other, episode: sameAs.episode ?? null, label: sameAs.id.startsWith('a-sa') ? 'copy' : 'merge' });
	}
	return out.sort((a, b) => a.copy.id.localeCompare(b.copy.id));
}

/**
 * Takes an entry away from the work it was linked to, to a work of its own: the plugin merged
 * two works into one (two parts of a study read alike, a DOI shared by mistake). The new ghost
 * is kept under its id, recognized by what the entry says, and is never merged back into the first.
 */
export function separateEntry(corpus: Corpus, work: WorkFile, citation: Citation): { ghost: WorkFile; undo: Undo } | null {
	const reference = citation.reference;
	if (!reference) return null;
	const undo = freeze([work, citation.from]);
	const parsed = reference.parsed;
	const ghost = corpus.createWork('user', null, {
		author: familyOfPerson(parsed.author?.[0] ?? ''),
		year: parsed.issued ?? null,
		title: parsed.title ?? null,
		fallbackText: reference.anchor.exact,
	}, corpus.userEpisode());
	ghost.identity = { ...parsed };
	retarget(corpus, citation.from.id, reference.id, ghost.id);
	// What still cites the first work stays with it, by the user's word: both may hold the same DOI now.
	confirmCitations(corpus, work);
	// Never one work again with the first, whatever a reading or a merge of copies finds.
	corpus.assert(ghost, 'user', { predicate: 'same-as', object: `${WORK_PREFIX}${work.id}`, status: 'rejected' });
	corpus.rederive(ghost);
	if (!work.note) corpus.rederive(work);
	corpus.touch(ghost);
	undo.removed.push(ghost.id);
	return { ghost, undo };
}
