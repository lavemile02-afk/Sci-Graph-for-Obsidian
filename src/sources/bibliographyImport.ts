import type { GraphIndex } from '../core/graphIndex';
import { familyOfPerson, nameId, shortHash } from '../core/ids';
import { counts, EpisodeFile, ImportCounts, ImportedEntry, ImportMemory, ImportRecord, SCHEMA_VERSION, SourceId, timestamp, WorkFile } from '../core/model';
import { displayed } from '../core/priority';
import { counted } from '../format/plural';
import type { Corpus } from '../ingest/corpus';
import { shownValue } from '../ingest/ghostActions';
import { keyed, KeyedRecord, valuesOf } from '../ingest/importRecord';
import { readBibtex } from '../ingest/readBibtex';
import { readCslJson } from '../ingest/readCslJson';
import { readRis } from '../ingest/readRis';
import { matchRecord, RecordMatch, titleIndexOf } from './importMatch';

/**
 * Importing a bibliography file exported from Zotero, ResearchRabbit or another manager: each
 * entry is laid on the work it certainly is, or on a new ghost note, or waits as a proposal. One
 * reading is one episode of the source `import`, reviewed like a catalogue's; the file is
 * remembered (`imports/`), so that reading it again treats only what is new or changed. No
 * note and no frontmatter is written. No Obsidian here.
 */

export const IMPORT_SOURCE: SourceId = 'import';
export const IMPORT_KIND = 'import-bibliography-file';

export type BibFormat = ImportMemory['format'];

/** By the name first, then by what the text looks like: an export renamed `.txt` is still read. */
export function formatOf(name: string, text: string): BibFormat | null {
	const extension = /\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase();
	if (extension === 'ris') return 'ris';
	if (extension === 'bib' || extension === 'bibtex' || extension === 'biblatex') return 'bibtex';
	if (extension === 'json') return 'csl-json';
	const start = text.replace(/^\s+/, '');
	if (start.startsWith('[') || start.startsWith('{')) return 'csl-json';
	if (/^TY {1,2}-/m.test(start)) return 'ris';
	if (/@\s*[A-Za-z]+\s*[{(]/.test(start)) return 'bibtex';
	return null;
}

export function readBibliography(format: BibFormat, text: string): ImportRecord[] {
	if (format === 'ris') return readRis(text);
	if (format === 'bibtex') return readBibtex(text);
	return readCslJson(text);
}

/** "Bibliography/My library.ris" → "my-library-3fa2": readable, and two files of one name apart. */
export const memoryId = (file: string): string => `${nameId(file.replace(/^.*[/\\]/, '').replace(/\.[^.]*$/, '')).slice(0, 40)}-${shortHash(file)}`;

export const collectionName = (file: string): string => file.replace(/^.*[/\\]/, '').replace(/\.[^.]*$/, '') || file;

export function newMemory(file: string, format: BibFormat, now: Date): ImportMemory {
	return { schema_version: SCHEMA_VERSION, id: memoryId(file), file, format, collection: collectionName(file), episodes: [], read: timestamp(now), entries: {} };
}

export type EntryChange = 'new' | 'changed' | 'unchanged';

export interface PlannedEntry extends KeyedRecord {
	change: EntryChange;
	/** Unchanged entries are not matched again: `none` for them. */
	match: RecordMatch | { kind: 'remembered'; target: WorkFile };
}

export interface ImportPlan {
	entries: PlannedEntry[];
	/** Keys the file had and no longer has. */
	removed: string[];
	counts: Omit<ImportCounts, 'file' | 'collection'>;
}

/** What a reading would do, for its preview: nothing changes here. An entry of an undone episode is new again. */
export function planImport(records: ImportRecord[], memory: ImportMemory | null, index: GraphIndex, undone: ReadonlySet<string>): ImportPlan {
	const titles = titleIndexOf(index);
	const known = (entry: ImportedEntry | undefined): entry is ImportedEntry => Boolean(entry && !undone.has(entry.episode));
	const entries = keyed(records).map((item): PlannedEntry => {
		const before = memory?.entries[item.key];
		if (!known(before)) return { ...item, change: 'new', match: matchRecord(item.record, index, titles) };
		if (before.hash === item.hash) return { ...item, change: 'unchanged', match: { kind: 'none' } };
		// A changed entry stays on its work: its key says it is the same entry.
		const target = before.work ? index.resolve(before.work) : null;
		return { ...item, change: 'changed', match: target ? { kind: 'remembered', target } : matchRecord(item.record, index, titles) };
	});
	const present = new Set(entries.map((e) => e.key));
	const removed = Object.entries(memory?.entries ?? {}).filter(([key, entry]) => !present.has(key) && known(entry) && !entry.removed).map(([key]) => key);
	const treated = entries.filter((e) => e.change !== 'unchanged');
	const of = (kind: string) => treated.filter((e) => e.match.kind === kind).length;
	return {
		entries,
		removed,
		counts: {
			new: entries.filter((e) => e.change === 'new').length,
			changed: entries.filter((e) => e.change === 'changed').length,
			unchanged: entries.filter((e) => e.change === 'unchanged').length,
			removed: removed.length,
			matched: of('certain') + of('remembered'),
			created: of('none'),
			proposed: of('uncertain'),
		},
	};
}

/**
 * Lays what an entry says on its work, under the rules of specification 3.5: what the work
 * already shows is not said again, and a value refused earlier does not come back. What an
 * earlier reading of the same file said otherwise is corrected by its source (3.3): superseded.
 */
function lay(corpus: Corpus, work: WorkFile, record: ImportRecord, episode: EpisodeFile, own: ReadonlySet<string>): void {
	for (const [predicate, value] of Object.entries(valuesOf(record))) {
		for (const a of work.assertions) {
			if (a.source === IMPORT_SOURCE && a.predicate === predicate && own.has(a.episode) && counts(a) && shownValue(a.value) !== shownValue(value)) a.status = 'superseded';
		}
		if (shownValue(displayed(work.assertions, predicate)) === shownValue(value)) {
			episode.counts.skipped_duplicates++;
			continue;
		}
		corpus.assert(work, IMPORT_SOURCE, { predicate, value }, episode);
	}
	const ids: [string, string][] = [...(record.doi ? [['doi', record.doi] as [string, string]] : []), ...record.isbn.map((isbn): [string, string] => ['isbn', isbn])];
	for (const [scheme, value] of ids) {
		if (work.external_ids.some((e) => e.scheme === scheme && e.value === value && counts(e))) continue;
		corpus.addExternal(work, IMPORT_SOURCE, scheme, value, episode);
	}
	for (const keyword of record.keywords) {
		const object = corpus.keywordObject(keyword);
		if (work.assertions.some((a) => a.predicate === 'about' && a.object === object && counts(a))) continue;
		corpus.assert(work, IMPORT_SOURCE, { predicate: 'about', object }, episode);
	}
	corpus.index.put(work);
	corpus.touch(work);
}

/** A new ghost note for an entry no work is: its id is made here, once, from what the entry says. */
function ghostFor(corpus: Corpus, item: KeyedRecord, episode: EpisodeFile): WorkFile {
	const { record } = item;
	const work = corpus.createWork(IMPORT_SOURCE, null, { author: familyOfPerson(record.authors[0] ?? ''), year: record.year, title: record.title, fallbackText: record.doi ?? item.key }, episode);
	episode.additions.push({ work: work.id, kind: 'work', id: work.id });
	return work;
}

const entryOf = (item: KeyedRecord, work: WorkFile | null, match: string, episode: EpisodeFile): ImportedEntry => ({ hash: item.hash, title: item.record.title ?? item.record.doi ?? item.key, work: work?.id ?? null, match, episode: episode.id });

/** One reading of the file, as planned: the episode receives the statements, the memory what each entry became. */
export function applyImport(corpus: Corpus, plan: ImportPlan, memory: ImportMemory, episode: EpisodeFile, now: Date = corpus.now()): ImportCounts {
	const own = new Set(memory.episodes);
	for (const item of plan.entries) {
		const before = memory.entries[item.key];
		if (item.change === 'unchanged') {
			if (before?.removed) delete before.removed;
			continue;
		}
		const { match } = item;
		if (match.kind === 'certain' || match.kind === 'remembered') {
			lay(corpus, match.target, item.record, episode, own);
			memory.entries[item.key] = entryOf(item, match.target, match.kind === 'remembered' ? (before?.match ?? 'remembered') : match.reason, episode);
		} else if (match.kind === 'none') {
			const work = ghostFor(corpus, item, episode);
			lay(corpus, work, item.record, episode, own);
			memory.entries[item.key] = entryOf(item, work, 'new', episode);
		} else {
			memory.entries[item.key] = { ...entryOf(item, null, 'proposal', episode), candidates: match.candidates.map((c) => c.target.id), record: item.record };
		}
	}
	for (const key of plan.removed) {
		const entry = memory.entries[key];
		if (entry) entry.removed = timestamp(now);
	}
	memory.episodes.push(episode.id);
	memory.read = timestamp(now);
	const told: ImportCounts = { file: memory.file, collection: memory.collection, ...plan.counts };
	episode.import = told;
	episode.ended = timestamp(now);
	return told;
}

/** The entries of a file that wait for the user: several works fit, or a title alone. */
export const proposalsOf = (memory: ImportMemory, undone: ReadonlySet<string>): [string, ImportedEntry][] =>
	Object.entries(memory.entries).filter(([, e]) => e.match === 'proposal' && e.record && !e.removed && !undone.has(e.episode));

/** The user decides a proposal: the entry is this work, or a new ghost note. Its statements join the episode that proposed it. */
export function decideProposal(corpus: Corpus, memory: ImportMemory, key: string, choice: WorkFile | 'new', episode: EpisodeFile): WorkFile | null {
	const entry = memory.entries[key];
	if (!entry?.record || entry.match !== 'proposal') return null;
	const item: KeyedRecord = { key, hash: entry.hash, record: entry.record };
	const work = choice === 'new' ? ghostFor(corpus, item, episode) : choice;
	lay(corpus, work, entry.record, episode, new Set(memory.episodes));
	memory.entries[key] = { ...entryOf(item, work, choice === 'new' ? 'new' : 'chosen', episode), title: entry.title };
	if (episode.import) {
		episode.import.proposed--;
		if (choice === 'new') episode.import.created++;
		else episode.import.matched++;
	}
	return work;
}

/** The collections the imported files form, by name: the works of their entries still in the file. */
export function collectionsOf(memories: readonly ImportMemory[], index: GraphIndex, undone: ReadonlySet<string>): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const memory of memories) {
		const ids = out.get(memory.collection) ?? new Set<string>();
		for (const entry of Object.values(memory.entries)) {
			if (!entry.work || entry.removed || undone.has(entry.episode)) continue;
			const work = index.resolve(entry.work);
			if (work) ids.add(work.id);
		}
		out.set(memory.collection, ids);
	}
	return out;
}

/** What the episode's line in the review says. */
export const importSummary = (told: ImportCounts): string =>
	`${told.collection}: ${told.new} new, ${told.changed} changed, ${told.unchanged} unchanged, ${told.removed} removed; ${told.matched} on known works, ${counted(told.created, 'new ghost note')}, ${told.proposed} to decide.`;
