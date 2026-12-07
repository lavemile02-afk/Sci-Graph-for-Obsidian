/**
 * The files of `.sci-graph/`, as `docs/spec/format-v0.md` fixes them.
 * No Obsidian here. Fields a later version adds are kept when a file is written
 * again, so these shapes describe what is read, not all that may be there.
 */

/**
 * 2: ghost works left `works/` for the ghost store and the snapshot (2026-11-05).
 * 3: `works/` and `episodes/` keep only what cannot be recomputed (decision 37).
 */
export const SCHEMA_VERSION = 4;

export type Status = 'suggested' | 'established' | 'rejected' | 'superseded';

/** Sources of the base vocabulary; a personal vocabulary may add others. */
export type SourceId = 'user' | 'note' | 'bibliography' | 'openalex' | 'crossref' | 'local-estimate' | 'agent' | 'import' | (string & {});

export type AssertionValue = string | number | string[];

/** A value or a relation, with where it comes from (specification 3.1). */
export interface Assertion {
	id: string;
	predicate: string;
	/** For a key: exactly one of `value` and `object`. */
	value?: AssertionValue;
	/** For a relation: `work:…`, `topic:…`, `person:…`, `venue:…`, `keyword:…`, `concept:…`, `note:…`. */
	object?: string;
	source: SourceId;
	episode: string;
	status: Status;
	recorded: string;
	score?: number;
	statement?: string;
	/** The subject, when it is not the work of the file (`mentions` from a note). */
	subject?: string;
	rank?: number;
	label?: string;
	/** `cites`: the reference-list entry it comes from. */
	reference?: string;
	/** A copy received when another work was merged into this one. */
	merged_from?: string;
	/** Came in a package of works: kept, since nothing here could recompute it. */
	received?: boolean;
}

export interface ExternalId {
	scheme: string;
	value: string;
	source: SourceId;
	episode: string;
	status: Status;
	recorded: string;
	merged_from?: string;
	received?: boolean;
}

/** W3C TextQuoteSelector: never a line number. */
export interface Anchor {
	type: 'TextQuoteSelector';
	exact: string;
	prefix: string;
	suffix: string;
}

/** What the reference parser found in an entry: CSL keys, simple values. */
export interface ParsedReference {
	author?: string[];
	issued?: number;
	title?: string;
	'container-title'?: string;
	volume?: string;
	issue?: string;
	page?: string;
	DOI?: string;
}

/** A work a reference-list entry may be: it counts nowhere until accepted. */
export interface Proposal {
	target: string;
	score: number;
	reasons: string[];
	episode: string;
}

export interface ReferenceEntry {
	id: string;
	anchor: Anchor;
	parsed: ParsedReference;
	source: SourceId;
	episode: string;
	proposals?: Proposal[];
	orphaned?: boolean;
	merged_from?: string;
}

/** The work in memory: what its file keeps, and what notes and caches gave back. */
export interface WorkFile {
	schema_version: number;
	id: string;
	born_in: string;
	redirect: string | null;
	/** Null: the work is a ghost note. */
	note: string | null;
	external_ids: ExternalId[];
	assertions: Assertion[];
	references: ReferenceEntry[];
	user_text: string;
	/** A ghost a link of the user points to: kept, even with nothing else to keep. */
	pinned?: boolean;
	/** A ghost in the store: what entries recognize it by, since links are recomputed. */
	identity?: ParsedReference;
}

/** An entry as a work file keeps it: only one a decision is about, without what the note gives back. */
export type StoredEntry = Pick<ReferenceEntry, 'id' | 'anchor'> & Partial<ReferenceEntry>;

/** `works/<id>.json`: only what cannot be recomputed (decision 37). */
export type StoredWork = Omit<WorkFile, 'references'> & { references: StoredEntry[] };

/** A work the user removed from the reading list (spec 11). */
export interface RemovedWork {
	id: string;
	recorded: string;
}

/** `.sci-graph/reading-list.json` (spec 11): only the removals are kept. */
export interface ReadingListFile {
	schema_version: number;
	removed: RemovedWork[];
}

/** What cannot be recomputed of a ghost work (decision 12): only this is stored. */
export interface StoredGhost {
	id: string;
	born_in: string;
	redirect: string | null;
	external_ids: ExternalId[];
	assertions: Assertion[];
	/** Entries of a note that was deleted: its work stays, as a ghost, with its links. */
	references?: ReferenceEntry[];
	user_text: string;
	pinned?: boolean;
	identity?: ParsedReference;
}

/** One of the 16 files of `ghosts/`. */
export interface GhostShard {
	schema_version: number;
	shard: string;
	ghosts: Record<string, StoredGhost>;
}

/** [predicate, value, object, source, rank, reference, episode, score]; the episode only when a source's reading does not imply it (null when only the score follows), the score only for a topic. */
export type SnapshotAssertion = [string, AssertionValue | null, string | null, SourceId, number | null, string | null, (string | null)?, number?];

/** [id, exact, prefix, suffix, parsed, proposals] */
export type SnapshotEntry = [string, string, string, string, ParsedReference, Omit<Proposal, 'episode'>[] | null];

/** A work in the snapshot: what is computed again from notes and lists. `r` only for a work with a note. */
export interface SnapshotRow {
	i: string;
	x: [string, string, SourceId, string?][];
	a: SnapshotAssertion[];
	r?: SnapshotEntry[];
}

/** `cache/snapshot.jsonl.gz`: rebuildable, so that opening does not read every note. */
/** Raised when the rows hold more than they did (2: a topic's score): an older snapshot is built again from the notes and `catalogues/`. */
export const SNAPSHOT_LAYOUT = 2;

export interface SnapshotFile {
	schema_version: number;
	layout?: number;
	built: string;
	/** The works with a note and the links decided on them, when it was built. */
	fingerprint: string;
	/** Note path → [modified time, size]: a note that has not changed is not read. */
	notes: Record<string, [number, number]>;
	/** Catalogue episode → how many parts of its answers the rows hold; the others are laid at opening. */
	catalogues?: Record<string, number>;
	rows: SnapshotRow[];
}

export interface EpisodeAddition {
	work: string;
	/** `sheet-value`: a value of an extraction sheet (`sheets/<work>.json`), `id` being the value's. */
	kind: 'assertion' | 'reference' | 'external_id' | 'work' | 'sheet-value';
	id: string;
}

export interface EpisodeCounts {
	assertions: number;
	references: number;
	external_ids: number;
	works_created: number;
	skipped_duplicates: number;
	skipped_rejected: number;
}

export interface EpisodeFile {
	schema_version: number;
	id: string;
	kind: string | null;
	/** Null only for an import, whose assertions each keep their original source. */
	source: SourceId | null;
	model: string | null;
	version: string | null;
	started: string;
	ended: string;
	instructions: string | null;
	counts: EpisodeCounts;
	additions: EpisodeAddition[];
	review: { state: 'accepted' | 'rejected' | 'undone'; at: string } | null;
	undone: unknown[] | null;
	/** An extraction: the hash of the inbox file it was read from, so that the same file is never laid twice. */
	file_hash?: string;
	/** An import of a bibliography file: what it found in the file. Absent for every other episode. */
	import?: ImportCounts;
}

/** What one reading of a bibliography file did, by entry of the file. */
export interface ImportCounts {
	file: string;
	collection: string;
	new: number;
	changed: number;
	unchanged: number;
	removed: number;
	/** Entries laid on a work already known (DOI, author-year-title, title and year, or the work of an earlier reading). */
	matched: number;
	/** New ghost notes. */
	created: number;
	/** Entries left for the user to decide: several candidates, or a title alone. */
	proposed: number;
}

/** One entry of a bibliography file (RIS, BibTeX, CSL-JSON), whatever its format. */
export interface ImportRecord {
	/** A CSL type, or null when the file's type has none. */
	type: string | null;
	title: string | null;
	/** "Family, Given", or an organization whole. */
	authors: string[];
	year: number | null;
	doi: string | null;
	/** The journal, or the book of a chapter: CSL `container-title`. */
	journal: string | null;
	volume: string | null;
	issue: string | null;
	page: string | null;
	publisher: string | null;
	abstract: string | null;
	url: string | null;
	/** 13 digits each. */
	isbn: string[];
	language: string | null;
	keywords: string[];
	/** The 8 characters of a Zotero item, when the file gives them. */
	zoteroKey: string | null;
	/** BibTeX's key, or a CSL-JSON id that is not a Zotero item's. */
	citationKey: string | null;
}

/** What an import remembers of an entry of its file, by the entry's stable key. */
export interface ImportedEntry {
	/** The content's hash: a different one makes the entry changed. */
	hash: string;
	title: string;
	/** The work it was laid on; null while it waits as a proposal. */
	work: string | null;
	/** How its work was found: a rule of the matching, `new` (a ghost made for it), `proposal`, or `chosen` by the user. */
	match: string;
	/** The episode that last laid it. */
	episode: string;
	/** While a proposal waits: the works it may be, and the entry itself. */
	candidates?: string[];
	record?: ImportRecord;
	/** When a reading of the file no longer found it: reported, never deleted. */
	removed?: string;
}

/** `imports/<id>.json`: an imported bibliography file, its collection, and what each of its entries became. */
export interface ImportMemory {
	schema_version: number;
	id: string;
	/** A path in the vault, or a full path outside it. */
	file: string;
	format: 'ris' | 'bibtex' | 'csl-json';
	/** The name of the collection its entries form; by default the file's name. */
	collection: string;
	/** Its readings, oldest first. */
	episodes: string[];
	read: string;
	entries: Record<string, ImportedEntry>;
}

export interface PathsFile {
	schema_version: number;
	paths: Record<string, string>;
}

export interface Entity {
	label: string;
	external_ids: ExternalId[];
	redirect: string | null;
	note?: string | null;
	parent?: string | null;
}

export type EntityKind = 'person' | 'venue' | 'concept' | 'keyword';

export interface EntitiesFile {
	schema_version: number;
	kind: EntityKind;
	entities: Record<string, Entity>;
}

/** An assertion that counts, in colors, files for the LLM (decision 15). */
export const counts = (a: { status: Status }): boolean => a.status === 'suggested' || a.status === 'established';
/** A work's OpenAlex id, among its ids that count; null without one. */
export const openalexIdOf = (work: WorkFile): string | null => work.external_ids.find((e) => e.scheme === 'openalex' && counts(e))?.value ?? null;

export const timestamp = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, 'Z');
