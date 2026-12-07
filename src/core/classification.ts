import { Assertion, counts } from './model';

/** One of a work's OpenAlex topics, as an assertion `about topic:T…` said it. */
export interface WorkTopic {
	/** OpenAlex's id without the `topic:` prefix ("T12091"). */
	id: string;
	source: string;
	score: number | null;
}

/** The topics that count for a work, best score first (an unscored one last), at most `limit`. */
export function topicsOf(assertions: readonly Assertion[], limit = 3): WorkTopic[] {
	const topics: WorkTopic[] = [];
	for (const a of assertions) {
		if (a.predicate === 'about' && counts(a) && a.object?.startsWith('topic:')) topics.push({ id: a.object.slice(6), source: a.source, score: a.score ?? null });
	}
	return topics.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)).slice(0, limit);
}
