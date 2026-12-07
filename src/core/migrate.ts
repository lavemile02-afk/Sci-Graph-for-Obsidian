import { entryId, readingEpisode, shardOf, storedPart, storedWork } from './ghosts';
import { WORK_PREFIX } from './graphIndex';
import { counts, ParsedReference, ReferenceEntry, SourceId, StoredEntry, StoredGhost, StoredWork, WorkFile } from './model';

/**
 * Files of older versions, as they are read (specification 1.2). Version 1 had a
 * file per ghost; versions 1 and 2 kept reference lists and everything read from
 * notes in the work files. No Obsidian here.
 */

/** Versions 3 and 4 have the same content (specification of version 4, section 1): only older files are migrated. */
const LAST_REWRITTEN = 2;

export interface Migrated {
	/** The works with a note, as the files give them. */
	works: WorkFile[];
	stored: StoredGhost[];
	/** Works to write again, in the current version. */
	rewrite: string[];
	/** Work files of ghosts, whose content went to the store. */
	removed: string[];
	shards: Set<string>;
	/** Files of an older version were found: the stored readings of notes can go too. */
	older: boolean;
}

/** An entry as the file gives it: what it does not say comes back when the note is read. */
function fullEntry(entry: StoredEntry): ReferenceEntry {
	return { parsed: {}, source: 'bibliography', episode: readingEpisode('bibliography'), ...entry };
}

/** Entry ids used to be ranks: they now come from the text, and what points to them follows. */
function rehash(references: ReferenceEntry[], assertions: { reference?: string }[]): void {
	const taken = new Set<string>();
	const renamed = new Map<string, string>();
	for (const reference of references) {
		const id = /^r-\d+$/.test(reference.id) ? entryId(reference.anchor.exact, taken) : reference.id;
		taken.add(id);
		renamed.set(reference.id, id);
		reference.id = id;
	}
	for (const a of assertions) if (a.reference) a.reference = renamed.get(a.reference) ?? a.reference;
}

export function migrateFiles(files: StoredWork[], ghosts: StoredGhost[], trusted: (source: SourceId) => boolean): Migrated {
	const out: Migrated = { works: [], stored: [...ghosts], rewrite: [], removed: [], shards: new Set(), older: false };
	// Old files still say which entry made which ghost: the last chance to know it.
	const identities = new Map<string, ParsedReference>();
	for (const file of files) {
		if (file.schema_version > LAST_REWRITTEN) continue;
		const entries = new Map(file.references.map((r) => [r.id, r]));
		for (const a of file.assertions) {
			const parsed = a.reference ? entries.get(a.reference)?.parsed : undefined;
			if (a.predicate !== 'cites' || !a.object?.startsWith(WORK_PREFIX) || !parsed) continue;
			const target = a.object.slice(WORK_PREFIX.length);
			if (!identities.has(target)) identities.set(target, parsed);
		}
	}

	const kept: WorkFile[] = [];
	for (const file of files) {
		const work: WorkFile = { ...file, references: file.references.map(fullEntry) };
		if (file.schema_version > LAST_REWRITTEN) {
			out.works.push(work);
			continue;
		}
		out.older = true;
		rehash(work.references, work.assertions);
		if (!work.note) {
			// A file of the first version, when ghosts had one: only what must be kept stays.
			const keep = storedPart(work, trusted);
			if (keep) {
				out.stored.push(keep);
				out.shards.add(shardOf(work.id));
			}
			out.removed.push(work.id);
			continue;
		}
		const trimmed = storedWork(work, trusted);
		kept.push({ ...trimmed, references: trimmed.references.map(fullEntry) });
		out.rewrite.push(work.id);
	}
	out.works.push(...kept);

	for (const ghost of out.stored) {
		if (ghost.references?.some((r) => /^r-\d+$/.test(r.id))) {
			rehash(ghost.references, ghost.assertions);
			out.shards.add(shardOf(ghost.id));
		}
		const identity = ghost.identity ?? identities.get(ghost.id);
		if (identity && !ghost.identity) {
			ghost.identity = identity;
			out.shards.add(shardOf(ghost.id));
		}
	}
	if (!out.older) return out;

	// A link the user chose must find its ghost again, even one with nothing else to keep.
	const withNote = new Set(out.works.map((w) => w.id));
	const inStore = new Set(out.stored.map((g) => g.id));
	for (const work of kept) {
		for (const a of work.assertions) {
			if (a.predicate !== 'cites' || !counts(a) || !a.object?.startsWith(WORK_PREFIX)) continue;
			const id = a.object.slice(WORK_PREFIX.length);
			if (withNote.has(id) || inStore.has(id)) continue;
			const identity = identities.get(id);
			out.stored.push({ id, born_in: readingEpisode('bibliography'), redirect: null, external_ids: [], assertions: [], user_text: '', pinned: true, ...(identity ? { identity } : {}) });
			inStore.add(id);
			out.shards.add(shardOf(id));
		}
	}
	return out;
}
