import { Assertion, AssertionValue, counts, ExternalId, ParsedReference, SCHEMA_VERSION, SourceId, StoredEntry, StoredGhost, StoredWork, WorkFile } from './model';
import { norm, shortHash, wideHash } from './ids';

/**
 * What is kept and what is recomputed (decisions 12 and 37). Ghost works have no
 * file: what cannot be recomputed lives in a store of 16 files. A work with a note
 * keeps in its file only decisions, what was written, and agents' additions.
 * The rest comes back from notes and caches, through the snapshot. No Obsidian here.
 */

export const SHARDS = '0123456789abcdef'.split('');

/** The file of the store that holds a ghost: an edit rewrites one small file. */
export const shardOf = (id: string): string => shortHash(id)[0] ?? '0';

/** Sources whose additions can be computed again from notes and cached answers. */
const RECOMPUTED = new Set<SourceId>(['note', 'bibliography', 'openalex', 'crossref', 'semanticscholar', 'local-estimate']);
/** Sources read from the notes or computed here: a session of theirs is not stored as an episode. */
const READINGS = new Set<SourceId>(['note', 'bibliography', 'local-estimate']);

export const isReading = (source: SourceId): boolean => READINGS.has(source);

/** The reserved episode of what is recomputed: it names the reading, and has no file. */
export const readingEpisode = (source: SourceId): string => `ep-reading-${source}`;

/** What makes two assertions the same statement, whoever recorded it and when. */
export function assertionKey(a: Pick<Assertion, 'predicate' | 'object' | 'value' | 'source' | 'reference'>): string {
	const value = Array.isArray(a.value) ? a.value.join('\u0000') : a.value === undefined ? '' : String(a.value);
	return [a.source, a.predicate, a.object ?? '', norm(value), a.reference ?? ''].join('\u0001');
}

/** The id of a recomputed assertion: the same statement always gets the same id. */
export const derivedId = (a: Pick<Assertion, 'predicate' | 'object' | 'value' | 'source' | 'reference'>): string => idOfKey(assertionKey(a));

/** The same, from a key already made. */
export const idOfKey = (key: string): string => `a-${wideHash(key)}`;

type Statement = Pick<Assertion, 'source' | 'status'> & Partial<Pick<Assertion, 'merged_from' | 'reference' | 'received'>>;

/**
 * Whether a statement can be left to the next recomputation: nobody decided on it,
 * and what it comes from is still there. Without its note, what the note said cannot
 * be read again, nor can the links of its reference list.
 */
export function isRecomputed(a: Statement, work: Pick<WorkFile, 'note'>, trusted: (source: SourceId) => boolean): boolean {
	if (!RECOMPUTED.has(a.source) || a.merged_from || a.received) return false;
	if (!work.note && (a.source === 'note' || a.reference)) return false;
	return a.status === 'superseded' || a.status === (trusted(a.source) ? 'established' : 'suggested');
}

/** The id of an entry, from its text: the same entry after a new reading, or a new conversion. */
export const entryHash = (exact: string): string => wideHash(exact.replace(/\s+/g, ' ').trim());

/** An id free in the list: entries with the same text are told apart by their order. */
export function entryId(exact: string, taken: Set<string>): string {
	const base = `r-${entryHash(exact)}`;
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) {
		if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
	}
}

/** What entries recognize a kept ghost by, now that its links are recomputed. */
function identityOf(ghost: WorkFile): ParsedReference | undefined {
	if (ghost.identity) return ghost.identity;
	const identity: Record<string, AssertionValue> = {};
	for (const a of ghost.assertions) {
		// A refused value is no identity: read back as a reference list's, it would count again.
		if (a.source === 'user' || a.source === 'agent' || a.value === undefined || !counts(a) || a.predicate in identity) continue;
		if (['author', 'issued', 'title', 'DOI'].includes(a.predicate)) identity[a.predicate] = a.value;
	}
	return Object.keys(identity).length > 0 ? identity : undefined;
}

/** What must be kept of a ghost; null when all of it can be computed again. */
export function storedPart(ghost: WorkFile, trusted: (source: SourceId) => boolean): StoredGhost | null {
	const assertions = ghost.assertions.filter((a) => !isRecomputed(a, ghost, trusted));
	const external_ids = ghost.external_ids.filter((e) => !isRecomputed(e, ghost, trusted));
	if (assertions.length === 0 && external_ids.length === 0 && !ghost.user_text && ghost.references.length === 0 && !ghost.redirect && !ghost.pinned) return null;
	const identity = identityOf(ghost);
	return {
		id: ghost.id,
		born_in: ghost.born_in,
		redirect: ghost.redirect,
		external_ids,
		assertions,
		...(ghost.references.length > 0 ? { references: ghost.references } : {}),
		user_text: ghost.user_text,
		...(ghost.pinned ? { pinned: true } : {}),
		...(identity ? { identity } : {}),
	};
}

/** What a work with a note keeps in its file. A field of a later version stays. */
export function storedWork(work: WorkFile, trusted: (source: SourceId) => boolean): StoredWork {
	const assertions = work.assertions.filter((a) => !isRecomputed(a, work, trusted));
	const decided = new Set(assertions.map((a) => a.reference));
	const references: StoredEntry[] = [];
	for (const r of work.references) {
		if (r.merged_from) references.push(r);
		else if (decided.has(r.id)) references.push({ id: r.id, anchor: r.anchor, ...(r.orphaned ? { orphaned: true } : {}) });
	}
	return { ...work, schema_version: SCHEMA_VERSION, external_ids: work.external_ids.filter((e) => !isRecomputed(e, work, trusted)), assertions, references };
}

export const emptyGhost = (id: string, born_in: string): WorkFile => ({
	schema_version: SCHEMA_VERSION,
	id,
	born_in,
	redirect: null,
	note: null,
	external_ids: [],
	assertions: [],
	references: [],
	user_text: '',
});

/** Lays what was kept over what was recomputed: a decision replaces the statement it is about. */
export function applyStored(ghost: WorkFile, stored: StoredGhost, trusted: (source: SourceId) => boolean = () => false): void {
	ghost.born_in = stored.born_in;
	ghost.redirect = stored.redirect ?? null;
	ghost.user_text = stored.user_text ?? '';
	ghost.references = stored.references ?? [];
	if (stored.pinned) ghost.pinned = true;
	const decided = new Set(stored.assertions.map(assertionKey));
	ghost.assertions = [...ghost.assertions.filter((a) => !decided.has(assertionKey(a))), ...stored.assertions];
	const external = (e: ExternalId) => `${e.source}\u0001${e.scheme}\u0001${e.value}`;
	const keptIds = new Set(stored.external_ids.map(external));
	ghost.external_ids = [...ghost.external_ids.filter((e) => !keptIds.has(external(e))), ...stored.external_ids];
	if (stored.identity) {
		ghost.identity = stored.identity;
		const source: SourceId = 'bibliography';
		addDerived(ghost, stored.identity, source, readingEpisode(source), '', trusted(source) ? 'established' : 'suggested');
	}
}

/** Adds what a reference says of its ghost, unless the ghost already has it. */
export function addDerived(ghost: WorkFile, parsed: ParsedReference, source: SourceId, episode: string, recorded: string, status: Assertion['status']): boolean {
	const before = ghost.assertions.length + ghost.external_ids.length;
	for (const [predicate, value] of Object.entries(parsed) as [string, AssertionValue | undefined][]) {
		if (value === undefined) continue;
		const fields = { predicate, value, source };
		const id = derivedId(fields);
		if (ghost.assertions.some((a) => a.id === id)) continue;
		const key = assertionKey(fields);
		if (ghost.assertions.some((a) => assertionKey(a) === key)) continue;
		ghost.assertions.push({ id, predicate, value, source, episode, status, recorded });
	}
	if (parsed.DOI && !ghost.external_ids.some((e) => e.scheme === 'doi' && e.value === parsed.DOI && e.source === source)) {
		ghost.external_ids.push({ scheme: 'doi', value: parsed.DOI, source, episode, status, recorded });
	}
	return ghost.assertions.length + ghost.external_ids.length !== before;
}

