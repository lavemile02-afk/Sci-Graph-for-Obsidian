import type { ExtractionError, ExtractionResult, RefusalFile } from './extraction';
import { episodeId } from './ids';
import { hashText } from './indexFiles';
import { SCHEMA_VERSION, timestamp, type EpisodeFile } from './model';
import { valuesOfEpisode } from './sheetReview';
import type { Sheet } from './sheets';

/**
 * What the inbox of the agents (format spec 7, extraction spec 3 and 4) needs apart from validation: the kind of a
 * file, the work ids it gives under their redirects, the episode a stored file becomes, and the refusals the
 * plugin writes next to a file. Pure: the caller reads and writes the files.
 */

export const EXTRACTION_KIND = 'extraction';

type Json = Record<string, unknown>;

function parse(raw: string): Json | null {
	try {
		const json: unknown = JSON.parse(raw);
		return typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as Json) : null;
	} catch {
		return null;
	}
}

/**
 * Only extractions are stored from the inbox for now: any other kind, or none, is refused with a code of its own,
 * since the generic additions of format spec 7 are not built. A file that is not JSON is left to the validation.
 */
export function unsupportedKind(raw: string): ExtractionError | null {
	const json = parse(raw);
	if (!json || json.kind === EXTRACTION_KIND) return null;
	const kind = typeof json.kind === 'string' ? `'${json.kind}'` : 'none';
	return { code: 'unsupported-kind', path: 'kind', message: `The kind is ${kind}: only '${EXTRACTION_KIND}' is read from the inbox for now.` };
}

/**
 * The file with the ids of its `works` followed through redirects (a work merged into another is the other one);
 * the text itself when none changes, so that the file is validated as it was written.
 */
export function followRedirects(raw: string, resolve: (id: string) => string): string {
	const json = parse(raw);
	if (!json || !Array.isArray(json.works)) return raw;
	let changed = false;
	const works = (json.works as unknown[]).map((entry) => {
		if (typeof entry !== 'object' || entry === null || typeof (entry as Json).work !== 'string') return entry;
		const id = (entry as { work: string }).work;
		const to = resolve(id);
		if (to === id) return entry;
		changed = true;
		return { ...(entry as Json), work: to };
	});
	return changed ? JSON.stringify({ ...json, works }) : raw;
}

/** What the episode of a stored file says of its agent: its model and what it was asked, kept as written. */
export function agentOf(raw: string): { model: string | null; instructions: string | null } {
	const json = parse(raw);
	return { model: typeof json?.model === 'string' ? json.model : null, instructions: typeof json?.instructions === 'string' ? json.instructions : null };
}

/** An episode of kind extraction, before its values are laid: filled by `fillEpisode`. */
export function startEpisode(now: Date, random: () => number): EpisodeFile {
	const at = timestamp(now);
	return {
		schema_version: SCHEMA_VERSION,
		id: episodeId(now, 'agent', random),
		kind: EXTRACTION_KIND,
		source: 'agent',
		model: null,
		version: null,
		started: at,
		ended: at,
		instructions: null,
		counts: { assertions: 0, references: 0, external_ids: 0, works_created: 0, skipped_duplicates: 0, skipped_rejected: 0 },
		additions: [],
		review: null,
		undone: null,
	};
}

/** The episode a stored file becomes: its additions are the values it laid, as `sheet-value`. */
export function fillEpisode(episode: EpisodeFile, sheets: Iterable<Sheet>, raw: string, now: Date): EpisodeFile {
	const added = valuesOfEpisode(sheets, episode.id);
	return {
		...episode,
		...agentOf(raw),
		file_hash: hashText(raw),
		ended: timestamp(now),
		counts: { ...episode.counts, assertions: added.length },
		additions: added.map((a) => ({ work: a.work, kind: 'sheet-value', id: a.value.id })),
	};
}

/** The refusal of a whole file for an error of the inbox itself. */
export function inboxRefusal(file: string, errors: ExtractionError[], now: Date): RefusalFile {
	return { schema_version: SCHEMA_VERSION, file, refused_at: timestamp(now), whole_file: true, errors, refused: [], warnings: [] };
}

/** True when a file validated stores nothing: everything in it is refused or out of date. */
export const storesNothing = (result: ExtractionResult): boolean => result.accepted.sections.length + result.accepted.works.length === 0;
