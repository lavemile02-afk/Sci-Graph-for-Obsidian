import { openalexIdOf } from '../core/model';
import { displayedText } from '../core/priority';
import type { Corpus } from '../ingest/corpus';
import { STOPPED, type CatalogueRecord, type OpenAlexCatalogue } from './catalogue';
import type { LentSession } from './catalogueState';

/**
 * The command "Get the abstracts" (decision 73): the abstracts of the works already listed,
 * asked of OpenAlex by id, never started by itself. Which works wait, and how an action walks
 * through them by parts; the service lends it its session. No Obsidian here.
 */

/** Ids asked between two looks at Stop, and kept as one part: five list requests. */
const PART = 250;

/**
 * Works with an OpenAlex id and no abstract shown, not asked for it yet: the notes first, then the
 * ghosts in the order of the corpus. A work OpenAlex answered without an abstract was asked all the same.
 */
export function abstractIds(corpus: Corpus, asked: Record<string, number> = {}): string[] {
	const wanted = [...corpus.index.works.values()].flatMap((work) => {
		const id = openalexIdOf(work);
		return id && !work.redirect && asked[id] === undefined && !displayedText(work.assertions, 'abstract') ? [{ id, note: Boolean(work.note) }] : [];
	});
	return [...wanted.filter((w) => w.note), ...wanted.filter((w) => !w.note)].map((w) => w.id);
}

/** Asks the ids part by part; what came is kept before the next part, so a stop loses nothing. */
export async function askByParts(
	ids: string[],
	ask: (part: string[], onProgress: (done: number) => void) => Promise<{ records: CatalogueRecord[]; asked: string[]; stopped?: Error }>,
	askedAt: 'abstractsAt' | 'typesAt',
	label: string,
	session: LentSession,
	progress: (text: string) => void,
): Promise<string | null> {
	for (let from = 0; from < ids.length; from += PART) {
		if (session.cancelled()) return STOPPED;
		const answer = await ask(ids.slice(from, from + PART), (done) => progress(`${label}: ${from + done} of ${ids.length}…`));
		await session.keep(answer.records);
		const at = session.now();
		for (const id of answer.asked) (session.state[askedAt] ??= {})[id] = at;
		await session.commit();
		if (answer.stopped) return answer.stopped.message;
	}
	return null;
}

export const askAbstracts = (openalex: OpenAlexCatalogue, corpus: Corpus, session: LentSession, progress: (text: string) => void): Promise<string | null> =>
	askByParts(abstractIds(corpus, session.state.abstractsAt), (part, onProgress) => openalex.abstracts(part, onProgress), 'abstractsAt', 'Asking for the abstracts', session, progress);
