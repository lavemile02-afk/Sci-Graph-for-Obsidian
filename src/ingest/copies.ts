import { assertionKey, isRecomputed, storedPart } from '../core/ghosts';
import { authorYearKey, GraphIndex, WORK_PREFIX } from '../core/graphIndex';
import { familyOfPerson, nameKey, norm, titleWord } from '../core/ids';
import { undoMerge } from '../core/merge';
import { Assertion, counts, EpisodeFile, timestamp, WorkFile } from '../core/model';
import { displayedList, displayedText } from '../core/priority';
import { titleOverlap } from './bibliography';
import type { Corpus } from './corpus';
import { refusedEitherWay, titleLikeness } from './integration';
import { differentDois, doisOf, titlesOf } from './matching';

/**
 * Ghosts that are copies of one work: merged in one undoable episode when it is certain
 * (a shared DOI or ISBN, or the same first author, year and title), proposed otherwise.
 * Only ghosts: a note and a ghost are the attachment of section 6.4. No Obsidian here.
 */

export const COPIES_EPISODE = 'merge-copies';

export type CopyReason = 'doi' | 'isbn' | 'identity';

export interface CopyGroup {
	keep: WorkFile;
	copies: WorkFile[];
	reasons: CopyReason[];
}

export interface ProbableCopy {
	a: WorkFile;
	b: WorkFile;
	score: number;
}

const SAME_TITLE = 0.9;
/** A shared DOI says nothing against a title this far: a DOI cut short can look whole. */
const TITLE_OF_SAME_DOI = 0.6;
/** Under this, a "title" is a fragment the parser kept: "In", "Peat". Too little to be sure. */
const MIN_TITLE_LENGTH = 12;

const SUFFIXED = /-[0-9a-f]{4}-(\d+)$/;

/** An id that says something of its work: neither anonymous, nor undated, nor the second of its name. */
const informativeId = (id: string): boolean => !id.startsWith('anon-') && !id.includes('-nd-') && !SUFFIXED.test(id);

/** Birth order among works of one name: nothing dates a ghost, and the time of a reading must choose nothing. */
const birthRank = (id: string): number => Number(SUFFIXED.exec(id)?.[1] ?? 1);

/** The word of the title these works are most often cited by: what an id should say of them. */
export function mostReadWord(index: GraphIndex, works: WorkFile[]): string | undefined {
	const read = new Map<string, number>();
	for (const work of works) {
		for (const { from, assertion } of index.citersOf(work.id)) {
			const citer = index.works.get(from);
			const link = citer?.assertions.find((a) => a.id === assertion);
			const title = citer?.references.find((r) => r.id === link?.reference)?.parsed.title;
			if (title) read.set(norm(title), (read.get(norm(title)) ?? 0) + 1);
		}
	}
	const [top] = [...read].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
	return top ? titleWord(top[0]) : undefined;
}

/**
 * Which of two works is kept when they are merged: the one with a note, then the one with an
 * informative id, that of the title most read first, then the oldest. What the user wrote moves to it.
 */
export function keepFirst(a: WorkFile, b: WorkFile, word?: string): number {
	const rank = (w: WorkFile): number => (w.note ? 0 : informativeId(w.id) ? 1 : 2);
	const says = (w: WorkFile): number => (word && informativeId(w.id) && w.id.includes(`-${word}-`) ? 0 : 1);
	return rank(a) - rank(b) || says(a) - says(b) || birthRank(a.id) - birthRank(b.id) || a.id.localeCompare(b.id);
}

const ghostsOf = (index: GraphIndex): WorkFile[] => [...index.works.values()].filter((w) => !w.note && !w.redirect).sort((a, b) => a.id.localeCompare(b.id));

const titlesAgree = (a: WorkFile, b: WorkFile): boolean => titlesOf(a).some((x) => titlesOf(b).some((y) => Math.max(titleOverlap(x, y), titleOverlap(y, x)) >= TITLE_OF_SAME_DOI));

const firstAuthor = (w: WorkFile): string => nameKey(familyOfPerson(displayedList(w.assertions, 'author')[0] ?? ''));

/** Different authors and unrelated titles: a DOI shared by accident. */
function sameDoiAgrees(a: WorkFile, b: WorkFile): boolean {
	const x = firstAuthor(a);
	const y = firstAuthor(b);
	return !x || !y || x === y || titlesAgree(a, b);
}

/** Keys of a ghost's exact identity: first author, year, and each title it is known by. */
function identityKeys(w: WorkFile): string[] {
	const author = firstAuthor(w);
	const year = displayedText(w.assertions, 'issued').slice(0, 4);
	if (!author || !/^\d{4}$/.test(year)) return [];
	return titlesOf(w).map(norm).filter((t) => t.length >= MIN_TITLE_LENGTH && t.includes(' ')).map((t) => `${author}|${year}|${t}`);
}

/** The certain copies, in sets that never hold two different DOIs: those stay proposals. */
export function findCopies(index: GraphIndex): CopyGroup[] {
	const steps = copySteps(index);
	let step = steps.next();
	while (!step.done) step = steps.next();
	return step.value;
}

/** The same, giving the hand back: a corpus has tens of thousands of ghosts. */
export async function findCopiesSoftly(index: GraphIndex, pause: () => Promise<void>): Promise<CopyGroup[]> {
	const steps = copySteps(index);
	let step = steps.next();
	while (!step.done) {
		await pause();
		step = steps.next();
	}
	return step.value;
}

function* copySteps(index: GraphIndex): Generator<void, CopyGroup[]> {
	const ghosts = ghostsOf(index);
	const parent = new Map(ghosts.map((g) => [g.id, g.id]));
	const members = new Map(ghosts.map((g) => [g.id, [g]]));
	const reasons = new Map<string, Set<CopyReason>>(ghosts.map((g) => [g.id, new Set()]));
	const root = (id: string): string => {
		let at = id;
		while (parent.get(at) !== at) at = parent.get(at) ?? at;
		return at;
	};
	const join = (a: WorkFile, b: WorkFile, reason: CopyReason) => {
		const ra = root(a.id);
		const rb = root(b.id);
		if (ra === rb) {
			reasons.get(ra)?.add(reason);
			return;
		}
		const left = members.get(ra) ?? [];
		const right = members.get(rb) ?? [];
		if (differentDois(left.flatMap(doisOf), right.flatMap(doisOf))) return;
		if (left.some((x) => right.some((y) => refusedEitherWay(x, y)))) return;
		parent.set(rb, ra);
		members.set(ra, [...left, ...right]);
		members.delete(rb);
		reasons.set(ra, new Set([...(reasons.get(ra) ?? []), ...(reasons.get(rb) ?? []), reason]));
	};
	function* joinOn(keysOf: (w: WorkFile) => string[], reason: CopyReason, fits: (a: WorkFile, b: WorkFile) => boolean): Generator<void> {
		const first = new Map<string, WorkFile[]>();
		for (const ghost of ghosts) {
			for (const key of new Set(keysOf(ghost))) {
				const list = first.get(key);
				if (list) list.push(ghost);
				else first.set(key, [ghost]);
			}
			yield;
		}
		for (const list of first.values()) {
			const [head, ...others] = list;
			if (head) for (const other of others) if (fits(head, other)) join(head, other, reason);
			yield;
		}
	}
	const external = (scheme: string) => (w: WorkFile) => w.external_ids.filter((e) => e.scheme === scheme && counts(e)).map((e) => e.value);
	yield* joinOn(external('doi'), 'doi', sameDoiAgrees);
	// Chapters share the ISBN of their book: the same ISBN is one work only if the titles agree too.
	yield* joinOn(external('isbn'), 'isbn', titlesAgree);
	yield* joinOn(identityKeys, 'identity', () => true);
	const groups: CopyGroup[] = [];
	for (const [id, set] of members) {
		if (set.length < 2) continue;
		const word = mostReadWord(index, set);
		const [keep, ...copies] = [...set].sort((a, b) => keepFirst(a, b, word));
		if (keep) groups.push({ keep, copies, reasons: [...(reasons.get(id) ?? [])] });
	}
	return groups.sort((a, b) => a.keep.id.localeCompare(b.keep.id));
}

/** Ghosts alike without being certain copies: for the user. */
export function findProbableCopies(index: GraphIndex): ProbableCopy[] {
	const byKey = new Map<string, WorkFile[]>();
	for (const ghost of ghostsOf(index)) {
		const key = authorYearKey(ghost);
		if (key) byKey.set(key, [...(byKey.get(key) ?? []), ghost]);
	}
	const out: ProbableCopy[] = [];
	for (const list of byKey.values()) {
		for (const [i, a] of list.entries()) {
			for (const b of list.slice(i + 1)) {
				if (refusedEitherWay(a, b)) continue;
				const best = titleLikeness(a, b);
				if (best >= SAME_TITLE) out.push({ a, b, score: Number(best.toFixed(2)) });
			}
		}
	}
	return out.sort((x, y) => y.score - x.score || x.a.id.localeCompare(y.a.id));
}

/**
 * Two ghosts can meet only once both are filled in: one born of a DOI alone, another of an entry
 * without one. After a reading, those holding nothing to keep are one ghost: no episode, as it is
 * all recomputed, and the next reading ends the same way. Copies holding something wait for the merge.
 */
export async function consolidateGhosts(corpus: Corpus, pause: () => Promise<void> = () => Promise.resolve()): Promise<number> {
	const { index, trusted } = corpus;
	const replaced = new Map<string, string>();
	for (const { keep, copies } of await findCopiesSoftly(index, pause)) {
		for (const copy of copies) {
			if (storedPart(copy, trusted)) continue;
			for (const { from, assertion } of index.citersOf(copy.id)) {
				const citer = index.works.get(from);
				const link = citer?.assertions.find((a) => a.id === assertion);
				if (!citer || !link) continue;
				link.object = `${WORK_PREFIX}${keep.id}`;
				index.put(citer);
			}
			carryValues(corpus, copy, keep, null);
			index.remove(copy.id);
			replaced.set(copy.id, keep.id);
		}
		index.put(keep);
		await pause();
	}
	if (replaced.size === 0) return 0;
	for (const work of index.works.values()) {
		for (const reference of work.references) {
			if (!reference.proposals?.some((p) => replaced.has(p.target))) continue;
			const seen = new Set<string>();
			reference.proposals = reference.proposals.map((p) => ({ ...p, target: replaced.get(p.target) ?? p.target })).filter((p) => !seen.has(p.target) && Boolean(seen.add(p.target)));
		}
	}
	corpus.snapshotStale = true;
	return replaced.size;
}

/** What cannot be recomputed goes over, as a marked copy; what can joins it in memory, and comes back from the citations carried over. */
function carryValues(corpus: Corpus, copy: WorkFile, keep: WorkFile, episode: EpisodeFile | null): void {
	const known = new Set(keep.assertions.map(assertionKey));
	const ids = new Set(keep.assertions.map((a) => a.id));
	for (const a of copy.assertions) {
		if (a.predicate === 'cites') continue;
		const recomputed = isRecomputed(a, copy, corpus.trusted);
		if (recomputed && known.has(assertionKey(a))) continue;
		const clone: Assertion = { ...a, ...(recomputed ? {} : { merged_from: copy.id }) };
		for (let n = ids.size; ids.has(clone.id); n++) clone.id = `a-m${n.toString(36)}`;
		ids.add(clone.id);
		keep.assertions.push(clone);
		known.add(assertionKey(a));
		if (!recomputed && episode) episode.counts.assertions++;
	}
	for (const e of copy.external_ids) {
		const recomputed = isRecomputed(e, copy, corpus.trusted);
		if (recomputed && keep.external_ids.some((k) => k.scheme === e.scheme && k.value === e.value && k.source === e.source)) continue;
		keep.external_ids.push({ ...e, ...(recomputed ? {} : { merged_from: copy.id }) });
	}
	if (copy.pinned) keep.pinned = true;
}

/** What the user wrote on a copy, as it stands in the kept work when several members wrote something. */
const namedText = (copy: WorkFile): string => `— ${copy.id} —\n\n${copy.user_text}`;

/** The redirection keeps its text too, hidden: nothing is deleted, and Undo needs it. */
function moveText(copy: WorkFile, keep: WorkFile, several: boolean, episode: EpisodeFile): void {
	if (!copy.user_text || copy.user_text === keep.user_text) return;
	const piece = several ? namedText(copy) : copy.user_text;
	keep.user_text = keep.user_text ? `${keep.user_text}\n\n${piece}` : piece;
	episode.additions.push({ work: keep.id, kind: 'assertion', id: `text@${copy.id}` });
}

function takeTextBack(copy: WorkFile, keep: WorkFile): void {
	for (const piece of [namedText(copy), copy.user_text]) {
		if (keep.user_text === piece) keep.user_text = '';
		else if (keep.user_text.includes(`\n\n${piece}`)) keep.user_text = keep.user_text.replace(`\n\n${piece}`, '');
		else if (keep.user_text.startsWith(`${piece}\n\n`)) keep.user_text = keep.user_text.slice(piece.length + 2);
		else continue;
		return;
	}
}

function carryOver(corpus: Corpus, copy: WorkFile, keep: WorkFile, episode: EpisodeFile, recorded: string): void {
	carryValues(corpus, copy, keep, episode);
	copy.redirect = keep.id;
	const sameAs = `a-sa${copy.id.length.toString(36)}${copy.assertions.length.toString(36)}`;
	copy.assertions.push({ id: sameAs, predicate: 'same-as', object: `${WORK_PREFIX}${keep.id}`, source: 'user', episode: episode.id, status: 'established', recorded });
}

/** Merges these copies, in one episode: citations follow, the copies become redirections. */
export async function mergeCopies(corpus: Corpus, groups: CopyGroup[], now: Date = new Date(), pause: () => Promise<void> = () => Promise.resolve()): Promise<EpisodeFile> {
	const episode = corpus.newEpisode(COPIES_EPISODE);
	episode.source = 'user';
	const recorded = timestamp(now);
	const { index } = corpus;
	for (const { keep, copies } of groups) {
		const several = [keep, ...copies].filter((w) => w.user_text).length > 1;
		for (const copy of copies) {
			for (const { from, assertion } of index.citersOf(copy.id)) {
				const citer = index.works.get(from);
				const link = citer?.assertions.find((a) => a.id === assertion);
				if (!citer || !link) continue;
				link.object = `${WORK_PREFIX}${keep.id}`;
				episode.additions.push({ work: citer.id, kind: 'reference', id: `${link.reference ?? link.id}@${copy.id}` });
				index.put(citer);
				corpus.touch(citer);
			}
			moveText(copy, keep, several, episode);
			carryOver(corpus, copy, keep, episode, recorded);
			episode.additions.push({ work: copy.id, kind: 'work', id: keep.id });
			index.put(copy);
			corpus.touch(copy);
		}
		index.put(keep);
		corpus.touch(keep);
		await pause();
	}
	episode.ended = recorded;
	const copies = groups.reduce((sum, g) => sum + g.copies.length, 0);
	episode.instructions = `${copies} copies of ${groups.length} works merged.`;
	return episode;
}

/**
 * Takes a merge back, from its episode: it may be undone after a restart. With `only`, that copy
 * alone leaves the merge ("Split"); the rest of the episode stays.
 */
export async function undoCopies(corpus: Corpus, episode: EpisodeFile, now: Date = new Date(), pause: () => Promise<void> = () => Promise.resolve(), only?: string): Promise<void> {
	const { index } = corpus;
	const touched = new Set<string>();
	for (const addition of episode.additions) {
		if (addition.kind !== 'reference') continue;
		const at = addition.id.lastIndexOf('@');
		const reference = addition.id.slice(0, at);
		const copy = addition.id.slice(at + 1);
		if (only && copy !== only) continue;
		const citer = index.works.get(addition.work);
		const link = citer?.assertions.find((a) => a.predicate === 'cites' && counts(a) && (a.reference ?? a.id) === reference);
		if (!citer || !link) continue;
		link.object = `${WORK_PREFIX}${copy}`;
		index.put(citer);
		corpus.touch(citer);
	}
	for (const addition of episode.additions) {
		if (addition.kind !== 'work' || (only && addition.work !== only)) continue;
		const copy = index.works.get(addition.work);
		const keep = index.works.get(addition.id);
		if (!copy || !keep) continue;
		undoMerge(copy, keep);
		// Undone, not refused: running the merge again is the user's to ask. A split is refused: never merged again.
		copy.assertions = copy.assertions.filter((a) => !(a.predicate === 'same-as' && a.episode === episode.id) || (only !== undefined && a.status === 'rejected'));
		if (episode.additions.some((a) => a.kind === 'assertion' && a.id === `text@${copy.id}`)) takeTextBack(copy, keep);
		index.put(copy);
		corpus.touch(copy);
		touched.add(copy.id).add(keep.id);
	}
	for (const id of touched) {
		const work = index.works.get(id);
		if (!work) continue;
		corpus.rederive(work);
		corpus.touch(work);
		await pause();
	}
	if (only) {
		// What is left of the episode is still a merge; undoing it later must not touch this copy.
		episode.additions = episode.additions.filter((a) => (a.kind === 'work' ? a.work !== only : a.kind === 'reference' ? !a.id.endsWith(`@${only}`) : a.id !== `text@${only}`));
		return;
	}
	episode.review = { state: 'undone', at: timestamp(now) };
}
