/**
 * The works the map is behind on: those the graph shows that have no place on it, those whose note's passages
 * are no longer the ones listed when the works were last placed, and those placed on a title and abstract that have
 * changed since. No Obsidian here.
 */
import { passagesOf } from '../ingest/passages';
import { passagesDiffer, PassageIds } from './passageList';
import type { VectorWork } from './vectorService';

export interface MapState {
	/** The works of the graph. */
	works: readonly VectorWork[];
	/** The works that have a place on the map. */
	placed: ReadonlySet<string>;
	/** `map/texts.tsv` (spec 3.7); null when the map has none: no text can then be said to have changed. */
	placedTexts: ReadonlyMap<string, string> | null;
	/** The key of a work's "title. abstract" by the map's model, as its vector's would be. */
	textKey(work: VectorWork): string;
	/** Words of a passage at most, for the map's model: the list holds passages of that size. */
	passageWords: number;
	/** When the passage list of the map's model was last written; null when there is none: nothing can then be said to have changed. */
	listedAt: number | null;
	/** That list; read only when a note was modified after it, as it is large. */
	listed(): Promise<PassageIds | null>;
	/** The modification time of a note; null when it cannot be found. */
	modified(note: string): number | null;
	/** The body of a note without its properties; null when it cannot be read. */
	body(note: string): Promise<string | null>;
	pause(): Promise<void>;
}

/**
 * The ids of the works to bring to the map. Cheap: only a note modified after the list was written is read again, and an
 * edit of its properties alone leaves its passages as they were.
 */
export async function pendingWorks(state: MapState): Promise<string[]> {
	const out: string[] = [];
	let listed: PassageIds | null | undefined;
	for (const work of state.works) {
		if (!state.placed.has(work.id)) {
			// A work with nothing to read has no vector, so it will never have a place.
			if (work.note || work.title || work.abstract) out.push(work.id);
			continue;
		}
		const key = state.placedTexts?.get(work.id);
		if (key !== undefined) {
			const changed = state.textKey(work) !== key;
			// Thousands of hashes in one go would block the window (the plugin keeps the keys after the first count).
			await state.pause();
			if (changed) {
				out.push(work.id);
				continue;
			}
		}
		const at = work.note ? state.modified(work.note) : null;
		if (!work.note || state.listedAt === null || at === null || at <= state.listedAt) continue;
		listed ??= await state.listed();
		if (!listed) continue;
		const body = await state.body(work.note);
		if (body !== null && passagesDiffer(listed.get(work.id), passagesOf(body, state.passageWords).map((p) => p.id))) out.push(work.id);
		await state.pause();
	}
	return out;
}
