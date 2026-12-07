import { WORK_PREFIX } from '../core/graphIndex';
import { familyOfPerson } from '../core/ids';
import { counts, EpisodeFile, WorkFile } from '../core/model';
import { displayedList, displayedText } from '../core/priority';
import type { Corpus } from './corpus';

/** What the user decides about links and moved notes: kept, whatever is read again. No Obsidian here. */

/**
 * After a startup: works whose note is still missing, against notes just created.
 * Same author and year, or same file name, makes a proposal; the works were kept as they are.
 */
export function proposeMoves(corpus: Corpus, newWorks: WorkFile[]): void {
	corpus.moveProposals = [];
	for (const [id, oldPath] of corpus.missing) {
		const lost = corpus.index.works.get(id);
		if (!lost) continue;
		const oldName = oldPath.replace(/^.*\//, '');
		const lostFirst = familyOfPerson(displayedList(lost.assertions, 'author')[0] ?? '');
		const lostYear = displayedText(lost.assertions, 'issued').slice(0, 4);
		for (const work of newWorks) {
			if (!work.note || work.id === id || corpus.refused.has(`${work.note}\u0000${id}`)) continue;
			const sameName = work.note.replace(/^.*\//, '') === oldName;
			const sameWork = Boolean(lostFirst && lostYear) && familyOfPerson(displayedList(work.assertions, 'author')[0] ?? '') === lostFirst && displayedText(work.assertions, 'issued').slice(0, 4) === lostYear;
			if (sameName || sameWork) corpus.moveProposals.push({ path: work.note, work: id });
		}
	}
}

/** Chooses a work for an entry: the former link is rejected, and stays so it does not come back. */
export function retarget(corpus: Corpus, workId: string, referenceId: string, targetId: string): EpisodeFile[] {
	const work = corpus.index.works.get(workId);
	const target = corpus.index.resolve(targetId);
	const reference = work?.references.find((r) => r.id === referenceId);
	if (!work || !target || !reference) return [];
	for (const a of work.assertions) {
		if (a.predicate === 'cites' && a.reference === referenceId && counts(a) && a.object !== `${WORK_PREFIX}${target.id}`) a.status = 'rejected';
	}
	delete reference.proposals;
	corpus.assert(work, 'user', { predicate: 'cites', object: `${WORK_PREFIX}${target.id}`, reference: referenceId });
	if (!target.note && !target.pinned) {
		// This link is kept by id: its ghost must keep that id, whatever is recomputed.
		target.pinned = true;
		corpus.touch(target);
	}
	corpus.index.put(work);
	corpus.touch(work);
	return corpus.finishEpisodes();
}

/** Says an entry is not this work (or, with `null`, not any of what was proposed). */
export function rejectLink(corpus: Corpus, workId: string, referenceId: string): EpisodeFile[] {
	const work = corpus.index.works.get(workId);
	const reference = work?.references.find((r) => r.id === referenceId);
	if (!work || !reference) return [];
	for (const a of work.assertions) {
		if (a.predicate === 'cites' && a.reference === referenceId && counts(a)) a.status = 'rejected';
	}
	for (const p of reference.proposals ?? []) {
		corpus.assert(work, 'user', { predicate: 'cites', object: `${WORK_PREFIX}${p.target}`, reference: referenceId, status: 'rejected' });
	}
	delete reference.proposals;
	corpus.index.put(work);
	corpus.touch(work);
	return corpus.finishEpisodes();
}

/** The note is the moved note of this work: the work takes it back, and what was made for the note redirects. */
export function attachMoved(corpus: Corpus, path: string, workId: string): void {
	const lost = corpus.index.works.get(workId);
	const current = corpus.index.workOfNote(path);
	if (!lost) return;
	if (current && current.id !== workId) corpus.becomeGhost(current);
	corpus.attach(lost, path);
	corpus.moveProposals = corpus.moveProposals.filter((m) => m.path !== path && m.work !== workId);
}

export function refuseMove(corpus: Corpus, path: string, workId: string): void {
	corpus.refused.add(`${path}\u0000${workId}`);
	corpus.moveProposals = corpus.moveProposals.filter((m) => !(m.path === path && m.work === workId));
}
