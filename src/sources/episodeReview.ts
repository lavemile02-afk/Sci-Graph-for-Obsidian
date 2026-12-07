import { emptyGhost, isRecomputed, readingEpisode } from '../core/ghosts';
import { Assertion, counts, EpisodeFile, ExternalId, Status, timestamp, WorkFile } from '../core/model';
import type { Corpus } from '../ingest/corpus';

/**
 * Review by episode (decision 18): accept all, reject all, a sample, or undo the whole of it.
 * What a catalogue said carries its episode in each statement, so an episode's work is found
 * there and not in a list. No Obsidian here.
 */

export interface Statement {
	work: WorkFile;
	assertion: Assertion;
}

const noPause = (): Promise<void> => Promise.resolve();

/** Every statement of an episode. */
export async function statementsOf(corpus: Corpus, episode: string, pause: () => Promise<void> = noPause): Promise<Statement[]> {
	const out: Statement[] = [];
	for (const work of corpus.index.works.values()) {
		await pause();
		for (const assertion of work.assertions) if (assertion.episode === episode) out.push({ work, assertion });
	}
	return out;
}

export interface EpisodeTally {
	suggested: number;
	established: number;
	rejected: number;
	superseded: number;
}

/** How the statements of each episode stand, in one pass. */
export async function tallyEpisodes(corpus: Corpus, pause: () => Promise<void> = noPause): Promise<Map<string, EpisodeTally>> {
	const out = new Map<string, EpisodeTally>();
	for (const work of corpus.index.works.values()) {
		await pause();
		for (const { episode, status } of work.assertions) {
			const tally = out.get(episode) ?? { suggested: 0, established: 0, rejected: 0, superseded: 0 };
			tally[status]++;
			out.set(episode, tally);
		}
	}
	return out;
}

/** One statement decided: its status is no longer what its source gives, so it is kept in the store. */
export function decide(corpus: Corpus, { work, assertion }: Statement, status: Status): void {
	assertion.status = status;
	corpus.index.put(work);
	corpus.touch(work);
}

/** Accept all, or reject all: what was already decided one by one stays as decided. */
export async function reviewEpisode(corpus: Corpus, episode: EpisodeFile, verdict: 'accepted' | 'rejected', now: Date = new Date(), pause: () => Promise<void> = noPause): Promise<number> {
	const status: Status = verdict === 'accepted' ? 'established' : 'rejected';
	const changed = new Set<WorkFile>();
	let count = 0;
	for (const { work, assertion } of await statementsOf(corpus, episode.id, pause)) {
		if (assertion.status !== 'suggested') continue;
		assertion.status = status;
		changed.add(work);
		count++;
	}
	for (const work of changed) {
		await pause();
		corpus.index.put(work);
		corpus.touch(work);
	}
	episode.review = { state: verdict, at: timestamp(now) };
	return count;
}

interface UndoneStatement {
	work: string;
	assertion?: Assertion;
	external?: ExternalId;
}

/**
 * Takes the whole of an episode back. What can be computed again is kept in its own
 * answers (`catalogues/`); only the rest goes in `undone`, so that the undoing can be undone.
 */
export async function undoEpisode(corpus: Corpus, episode: EpisodeFile, now: Date = new Date(), pause: () => Promise<void> = noPause): Promise<number> {
	const { index, trusted } = corpus;
	const undone: UndoneStatement[] = [];
	const touched = new Set<WorkFile>();
	let removed = 0;
	for (const work of index.works.values()) {
		await pause();
		const keep = (a: { episode: string }) => a.episode !== episode.id;
		if (work.assertions.every(keep) && work.external_ids.every(keep)) continue;
		for (const assertion of work.assertions) if (!keep(assertion) && !isRecomputed(assertion, work, trusted)) undone.push({ work: work.id, assertion });
		for (const external of work.external_ids) if (!keep(external) && !isRecomputed(external, work, trusted)) undone.push({ work: work.id, external });
		removed += work.assertions.filter((a) => !keep(a)).length;
		// What the same source said before and this one corrected counts again.
		const gone = new Set(work.assertions.filter((a) => !keep(a)).map((a) => `${a.source}\u0001${a.predicate}`));
		work.assertions = work.assertions.filter(keep);
		for (const a of work.assertions) if (a.status === 'superseded' && gone.has(`${a.source}\u0001${a.predicate}`)) a.status = trusted(a.source) ? 'established' : 'suggested';
		work.external_ids = work.external_ids.filter(keep);
		touched.add(work);
	}
	for (const work of touched) {
		await pause();
		index.put(work);
		corpus.touch(work);
	}
	// A ghost that only this episode said anything of leaves with it (specification 6.3). One it made is
	// also recognized by its stored identity, read back as the reference lists' statements: those go too.
	const fromIdentity = (a: Assertion) => a.source === 'bibliography' && !a.reference && a.episode === readingEpisode('bibliography');
	for (const work of touched) {
		await pause();
		const said = work.assertions.filter(counts).filter((a) => !(work.born_in === episode.id && fromIdentity(a)));
		if (!work.note && !work.redirect && !work.user_text && said.length === 0 && index.citersOf(work.id).length === 0) {
			index.remove(work.id);
			corpus.touch(work);
		}
	}
	corpus.snapshotStale = true;
	episode.undone = undone;
	episode.review = { state: 'undone', at: timestamp(now) };
	return removed;
}

/** What `undone` kept comes back; the caller lays again what the episode's answers say. */
export function restoreKept(corpus: Corpus, episode: EpisodeFile): void {
	for (const item of (episode.undone ?? []) as UndoneStatement[]) {
		// A ghost the episode made left with it: it comes back under the same id.
		const work = corpus.index.works.get(item.work) ?? (episode.additions.some((a) => a.kind === 'work' && a.work === item.work) ? emptyGhost(item.work, episode.id) : null);
		if (!work) continue;
		if (item.assertion) work.assertions.push(item.assertion);
		if (item.external) work.external_ids.push(item.external);
		corpus.index.put(work);
		corpus.touch(work);
	}
	episode.undone = null;
	episode.review = null;
}
