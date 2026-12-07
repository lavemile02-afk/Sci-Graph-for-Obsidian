import { openalexIdOf } from '../core/model';
import { displayedText } from '../core/priority';
import type { Corpus } from '../ingest/corpus';
import { STOPPED, stops, type CatalogueRecord } from './catalogue';
import { doiOf, type LentSession } from './catalogueState';
import { S2_BATCH, type RawPaper, type SemanticScholarClient } from './semanticScholarClient';

/**
 * The command "Get the abstracts from Semantic Scholar" (PROTOCOL 7, the second step of the cascade):
 * the abstracts OpenAlex left, asked by DOI, never started by itself. Which works wait, and how the
 * action walks through them in batches; the service lends it its session. No Obsidian here.
 */

/**
 * Works with a DOI and no abstract shown, that OpenAlex was asked about (or does not know), not asked of
 * Semantic Scholar yet: the notes first, then the ghosts in the order of the corpus. A DOI it answered
 * without an abstract was asked all the same.
 */
export function semanticScholarDois(corpus: Corpus, state: { abstractsAt?: Record<string, number>; s2AbstractsAt?: Record<string, number> }): string[] {
	const seen = new Set<string>();
	const wanted = [...corpus.index.works.values()].flatMap((work) => {
		const doi = doiOf(work);
		if (!doi || work.redirect || seen.has(doi) || state.s2AbstractsAt?.[doi] !== undefined || displayedText(work.assertions, 'abstract')) return [];
		const openalex = openalexIdOf(work);
		// OpenAlex first: the cascade only asks for what the step before left without.
		if (openalex && state.abstractsAt?.[openalex] === undefined) return [];
		seen.add(doi);
		return [{ doi, note: Boolean(work.note) }];
	});
	return [...wanted.filter((w) => w.note), ...wanted.filter((w) => !w.note)].map((w) => w.doi);
}

/** Asks the works that wait batch by batch; what came is kept before the next batch, so a stop loses nothing. */
export async function askSemanticScholar(client: SemanticScholarClient, corpus: Corpus, session: LentSession, progress: (text: string) => void): Promise<string | null> {
	const dois = semanticScholarDois(corpus, session.state);
	for (let from = 0; from < dois.length; from += S2_BATCH) {
		if (session.cancelled()) return STOPPED;
		const batch = dois.slice(from, from + S2_BATCH);
		progress(`Asking Semantic Scholar for the abstracts: ${from} of ${dois.length}…`);
		let papers: (RawPaper | null)[];
		try {
			papers = await client.papers(batch, (ms) => progress(`Semantic Scholar is busy: waiting ${Math.round(ms / 1000)} s before asking again…`), () => session.cancelled());
		} catch (error) {
			return session.cancelled() ? STOPPED : stops(error).message;
		}
		const records = batch.flatMap((doi, i): CatalogueRecord[] => {
			const abstract = papers[i]?.abstract?.trim();
			// Keyed by the DOI the work already has: nothing else of what it says is written.
			return abstract ? [{ source: 'semanticscholar', doi, values: { abstract } }] : [];
		});
		await session.keep(records);
		const at = session.now();
		for (const doi of batch.slice(0, papers.length)) (session.state.s2AbstractsAt ??= {})[doi] = at;
		await session.commit();
	}
	return null;
}
