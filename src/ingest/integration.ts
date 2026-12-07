import { isRecomputed, shardOf } from '../core/ghosts';
import { authorYearKey, GraphIndex, WORK_PREFIX } from '../core/graphIndex';
import { Assertion, AssertionValue, ExternalId, WorkFile } from '../core/model';
import { norm } from '../core/ids';
import { displayed } from '../core/priority';
import { titleOverlap } from './bibliography';
import type { Corpus } from './corpus';
import { differentDois, doisOf, titlesOf } from './matching';

/**
 * A publication that had a ghost note (section 6.4 of the protocol): attaching the
 * note to the ghost's work, undoing it, and what is only proposed. No Obsidian here.
 */

/** The bibliographic keys Sci-Graph may write in a note (decision 8). */
export const WRITTEN_KEYS = ['type', 'genre', 'title', 'author', 'issued', 'container-title', 'volume', 'issue', 'page', 'publisher', 'publisher-place', 'edition', 'editor', 'DOI', 'ISBN', 'ISSN', 'URL', 'language', 'abstract', 'number-of-pages'] as const;

/** Titles similar at this share both ways are the same work: the rule of `duplicates.ts`. */
const SAME_TITLE = 0.9;

type Frozen = Pick<WorkFile, 'assertions' | 'external_ids' | 'references' | 'user_text' | 'redirect' | 'note' | 'pinned' | 'identity'>;

const freeze = (work: WorkFile): Frozen => ({ assertions: [...work.assertions], external_ids: [...work.external_ids], references: [...work.references], user_text: work.user_text, redirect: work.redirect, note: work.note, pinned: work.pinned, identity: work.identity });

export interface Attachment {
	path: string;
	work: string;
	/** What the ghost said, for the transfer to the note: its data are about to leave it. */
	values: Record<string, AssertionValue>;
	ghostBefore: Frozen;
	/** The work the note had, when one existed before. */
	noteWork: string | null;
	noteBefore: Frozen | null;
	/** Citations of the note's former work, now pointing to the ghost's. */
	moved: { from: string; assertion: string }[];
}

export function ghostValues(work: WorkFile): Record<string, AssertionValue> {
	const out: Record<string, AssertionValue> = {};
	for (const key of WRITTEN_KEYS) {
		const value = displayed(work.assertions, key);
		if (value !== undefined && value !== '') out[key] = value;
	}
	return out;
}

/** Called before a ghost's data leave it. */
export function attachmentOf(ghost: WorkFile, path: string): Attachment {
	return { path, work: ghost.id, values: ghostValues(ghost), ghostBefore: freeze(ghost), noteWork: null, noteBefore: null, moved: [] };
}

export interface GhostCandidate {
	ghost: WorkFile;
	score: number;
	reasons: string[];
}

const refused = (note: WorkFile, ghost: WorkFile): boolean => note.assertions.some((a) => a.predicate === 'same-as' && a.status === 'rejected' && a.object === `${WORK_PREFIX}${ghost.id}`);

/** Whether either work was said not to be the other. */
export const refusedEitherWay = (a: WorkFile, b: WorkFile): boolean => refused(a, b) || refused(b, a);

/**
 * Letters three by three, spaces aside: an OCR slip ("Watertable", "ofpeatland", "soil" for
 * "soils") costs a few of them, where a word compared whole is simply lost.
 */
export function letterSimilarity(a: string, b: string): number {
	const grams = (text: string): Map<string, number> => {
		const compact = norm(text).replace(/ /g, '');
		const out = new Map<string, number>();
		for (let i = 0; i + 3 <= compact.length; i++) out.set(compact.slice(i, i + 3), (out.get(compact.slice(i, i + 3)) ?? 0) + 1);
		return out;
	};
	const x = grams(a);
	const y = grams(b);
	let shared = 0;
	let total = 0;
	for (const [gram, n] of x) {
		shared += Math.min(n, y.get(gram) ?? 0);
		total += n;
	}
	for (const n of y.values()) total += n;
	return total === 0 ? 0 : (2 * shared) / total;
}

/** How alike two titles are: words both ways, or letters for a slip of the conversion. */
export function titleLikeness(a: WorkFile, b: WorkFile): number {
	let best = 0;
	for (const x of titlesOf(a)) for (const y of titlesOf(b)) best = Math.max(best, Math.min(titleOverlap(x, y), titleOverlap(y, x)), letterSimilarity(x, y));
	return best;
}

/** Ghosts this note may be, for the user to decide: never attached from here. */
export function ghostCandidates(index: GraphIndex, note: WorkFile): GhostCandidate[] {
	const found = new Map<string, GhostCandidate>();
	const usable = (ghost: WorkFile): boolean => !ghost.note && !ghost.redirect && !refused(note, ghost);
	for (const doi of doisOf(note)) {
		for (const ghost of index.withExternalId('doi', doi)) if (usable(ghost)) found.set(ghost.id, { ghost, score: 1, reasons: ['same DOI'] });
	}
	const key = authorYearKey(note);
	if (key) {
		for (const ghost of index.withAuthorYear(key)) {
			if (!usable(ghost) || found.has(ghost.id)) continue;
			// Two DOIs that differ are two works (two parts of a study), however alike the titles.
			if (differentDois(doisOf(note), doisOf(ghost))) continue;
			const best = titleLikeness(note, ghost);
			if (best >= SAME_TITLE) found.set(ghost.id, { ghost, score: Number(best.toFixed(2)), reasons: ['same author and year', `title ${best.toFixed(2)}`] });
		}
	}
	return [...found.values()].sort((a, b) => b.score - a.score);
}

const copyAssertions = (list: Assertion[]): Assertion[] => list.map((a) => ({ ...a }));
const copyIds = (list: ExternalId[]): ExternalId[] => list.map((e) => ({ ...e }));

/**
 * The user says this note is this ghost. The ghost's id stays, with what points to it; the
 * note's former work redirects to it, so nothing that named it is lost (decision 13).
 */
export function attachGhostTo(corpus: Corpus, note: WorkFile, ghost: WorkFile): Attachment | null {
	const path = note.note;
	if (!path || ghost.note || note.id === ghost.id) return null;
	const attachment = attachmentOf(ghost, path);
	attachment.noteWork = note.id;
	attachment.noteBefore = freeze(note);
	const index = corpus.index;
	const decided = note.assertions.filter((a) => !isRecomputed(a, note, corpus.trusted));
	const read = note.assertions.filter((a) => isRecomputed(a, note, corpus.trusted));
	const readIds = copyIds(note.external_ids);
	const references = note.references;
	const citers = index.citersOf(note.id);
	// The note gives up its data first: the index must not find two works for one path.
	note.note = null;
	note.redirect = ghost.id;
	note.assertions = [{ id: 'a-attached', predicate: 'same-as', object: `${WORK_PREFIX}${ghost.id}`, source: 'user', episode: note.born_in, status: 'established', recorded: read[0]?.recorded ?? '' }];
	note.external_ids = [];
	note.references = [];
	index.put(note);
	corpus.removedWorks.add(note.id);
	corpus.touch(note);

	corpus.attach(ghost, path);
	ghost.assertions = [...read, ...ghost.assertions, ...decided];
	ghost.external_ids = [...readIds, ...ghost.external_ids];
	ghost.references = references;
	index.put(ghost);
	corpus.touch(ghost);

	for (const { from, assertion } of citers) {
		const citer = index.works.get(from);
		const link = citer?.assertions.find((a) => a.id === assertion);
		if (!citer || !link) continue;
		link.object = `${WORK_PREFIX}${ghost.id}`;
		attachment.moved.push({ from, assertion });
		index.put(citer);
		corpus.touch(citer);
	}
	return attachment;
}

/** Takes an attachment back, as if it had not been made; the note is told never to take this ghost again. */
export function undoAttachment(corpus: Corpus, attachment: Attachment): void {
	const index = corpus.index;
	const ghost = index.works.get(attachment.work);
	if (!ghost) return;
	for (const { from, assertion } of attachment.moved) {
		const citer = index.works.get(from);
		const link = citer?.assertions.find((a) => a.id === assertion);
		if (!citer || !link || !attachment.noteWork) continue;
		link.object = `${WORK_PREFIX}${attachment.noteWork}`;
		index.put(citer);
		corpus.touch(citer);
	}
	Object.assign(ghost, attachment.ghostBefore, { assertions: copyAssertions(attachment.ghostBefore.assertions), external_ids: copyIds(attachment.ghostBefore.external_ids) });
	index.put(ghost);
	corpus.dirtyWorks.delete(ghost.id);
	corpus.removedWorks.add(ghost.id);
	corpus.dirtyShards.add(shardOf(ghost.id));
	corpus.snapshotStale = true;

	const former = attachment.noteWork ? index.works.get(attachment.noteWork) : null;
	if (former && attachment.noteBefore) {
		Object.assign(former, attachment.noteBefore);
		index.put(former);
		corpus.removedWorks.delete(former.id);
		corpus.touch(former);
		corpus.dirtyShards.add(shardOf(former.id));
		corpus.paths[attachment.path] = former.id;
	} else delete corpus.paths[attachment.path];
	corpus.pathsChanged = true;
	corpus.refuseGhost(attachment.path, ghost.id);
}
