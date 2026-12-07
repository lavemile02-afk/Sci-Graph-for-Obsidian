/**
 * The command "Get the reference lists of the citing works" (spec 10): for the works already listed as citing the
 * notes, what they cite, asked of OpenAlex by id and never started by itself. Drawn on the map, never counted.
 * The kept files are the memory of what was asked. No Obsidian here.
 */
import { openalexIdOf } from '../core/model';
import type { Corpus } from '../ingest/corpus';
import { STOPPED, type OpenAlexCatalogue } from './catalogue';
import type { LentSession } from './catalogueState';

/** Ids asked between two looks at Stop, and kept at once: five list requests. */
const PART = 250;

/** The OpenAlex ids of the works without a note that cite a note. */
export function citingIds(corpus: Corpus): string[] {
	const ids = new Set<string>();
	for (const note of corpus.index.works.values()) {
		if (!note.note || note.redirect) continue;
		for (const { from } of corpus.index.citersOf(note.id)) {
			const citing = corpus.index.works.get(from);
			const id = citing && !citing.note && !citing.redirect ? openalexIdOf(citing) : null;
			if (id) ids.add(id);
		}
	}
	return [...ids];
}

export async function askCitingReferences(openalex: OpenAlexCatalogue, ids: string[], session: LentSession, progress: (text: string) => void): Promise<string | null> {
	for (let from = 0; from < ids.length; from += PART) {
		if (session.cancelled()) return STOPPED;
		const answer = await openalex.referenceLists(ids.slice(from, from + PART), (done) => progress(`Asking for the reference lists of the citing works: ${from + done} of ${ids.length}…`));
		await session.keepReferences(answer.lists);
		await session.commit();
		if (answer.stopped) return answer.stopped.message;
	}
	return null;
}
