import { shardOf, SHARDS, storedWork } from '../core/ghosts';
import { GraphIndex } from '../core/graphIndex';
import { migrateFiles } from '../core/migrate';
import { buildSnapshot, fingerprint } from '../core/snapshot';
import { SciGraphStore, FileSystem } from '../core/store';
import { bodyOf } from '../core/anchors';
import { nameKey } from '../core/ids';
import { usableDoi } from '../core/identifiers';
import { counts } from '../core/model';
import { displayedText } from '../core/priority';
import { bibliographyEntries, BibEntry, titleOverlap } from '../ingest/bibliography';
import { Corpus, locateEntries, NoteInput } from '../ingest/corpus';
import { parseReference } from '../ingest/referenceParser';
import { surnameOf } from '../sources/openalexClient';

/**
 * The benchmarks of step 1: reading reference lists, the parser against catalogue
 * metadata, and matching. Only aggregates leave `measure`; the entries themselves
 * go to a private file, for checking by hand.
 */

export interface CachedWork {
	title: string;
	year: number | null;
	authors: string[];
	venue: string | null;
}

export interface BenchCatalogue {
	doiToId: Record<string, string | null>;
	works: Record<string, CachedWork>;
}

/** Just enough YAML for the properties of these notes. */
export function plainFrontmatter(raw: string): Record<string, unknown> | null {
	const block = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(raw.replace(/\r\n/g, '\n'))?.[1];
	if (block === undefined) return null;
	const unquote = (v: string) => v.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').replace(/\\"/g, '"');
	const out: Record<string, unknown> = {};
	let list: string[] | null = null;
	for (const line of block.split('\n')) {
		const item = /^\s*-\s+(.*)$/.exec(line);
		if (item && list) {
			list.push(unquote(item[1] ?? ''));
			continue;
		}
		const pair = /^([^\s:#][^:]*):[ \t]*(.*)$/.exec(line);
		if (!pair) continue;
		const key = pair[1] ?? '';
		const value = (pair[2] ?? '').trim();
		list = null;
		if (value === '') {
			list = [];
			out[key] = list;
		} else if (value.startsWith('[') && value.endsWith(']')) out[key] = value.slice(1, -1).split(',').map(unquote).filter(Boolean);
		else out[key] = unquote(value);
	}
	return out;
}

export function noteInputs(files: { path: string; text: string }[]): NoteInput[] {
	return files.map(({ path, text }) => ({ path, text, frontmatter: plainFrontmatter(text) }));
}

const share = (n: number, of: number): string => `${of === 0 ? '–' : ((100 * n) / of).toFixed(1)} %`;

export interface ParserFieldScore {
	entries: number;
	authors: number;
	yearExact: number;
	yearNear: number;
	title: number;
	all: number;
	allExact: number;
	/** The criterion of decision 35: first author's family name, year within one year, title. */
	firstAuthor: number;
	identifying: number;
	/** Entries the parser reads as not author-year: it gave no authors, and rightly gives no title. */
	notAuthorYear: number;
	container: number;
	containerKnown: number;
}

/** Whether the parser's authors are those of the catalogue, as far as the entry lists them. */
export function sameAuthors(parsed: string[], catalogue: string[], etAl: boolean): boolean {
	if (parsed.length === 0 || catalogue.length === 0) return false;
	const gold = catalogue.map((a) => nameKey(surnameOf(a)));
	const families = parsed.map((p) => nameKey(p.split(',')[0] ?? ''));
	if (families[0] !== gold[0] && !gold[0]?.endsWith(families[0] ?? '\u0000') && !families[0]?.endsWith(gold[0] ?? '\u0000')) return false;
	const inGold = families.filter((f) => gold.some((g) => g === f || g.endsWith(f) || f.endsWith(g))).length;
	if (inGold < families.length) return false;
	return etAl || families.length >= gold.length || families.length >= 6;
}

export function scoreParser(entries: BibEntry[], catalogue: BenchCatalogue): ParserFieldScore & { misses: { text: string; fields: string[] }[] } {
	const score = { entries: 0, authors: 0, yearExact: 0, yearNear: 0, title: 0, all: 0, allExact: 0, firstAuthor: 0, identifying: 0, notAuthorYear: 0, container: 0, containerKnown: 0, misses: [] as { text: string; fields: string[]; numbered: boolean; got: string; gold: string }[] };
	for (const entry of entries) {
		const doi = usableDoi(entry.doi);
		const id = doi ? catalogue.doiToId[doi] : null;
		const work = id ? catalogue.works[id] : null;
		if (!work) continue;
		score.entries++;
		const parsed = parseReference(entry);
		const etAl = /\bet al\b|…|\.\.\./i.test(entry.text.slice(0, entry.text.indexOf(entry.year ?? '') + 1));
		const authors = sameAuthors(parsed.author ?? [], work.authors, etAl);
		// A list gives the year of the issue, a catalogue often that of the online publication.
		const year = parsed.issued !== undefined && work.year !== null && Math.abs(parsed.issued - work.year) <= 1;
		if (parsed.issued === work.year) score.yearExact++;
		const title = Boolean(parsed.title) && titleOverlap(work.title, parsed.title ?? '') >= 0.8 && titleOverlap(parsed.title ?? '', work.title) >= 0.8;
		if (authors) score.authors++;
		const family = (p: string | undefined): string => nameKey((p ?? '').split(',')[0] ?? '');
		const gold = nameKey(surnameOf(work.authors[0] ?? ''));
		const found = family(parsed.author?.[0]);
		const first = Boolean(found && gold) && (found === gold || gold.endsWith(found) || found.endsWith(gold));
		if (first) score.firstAuthor++;
		if (first && year && title) score.identifying++;
		if (year) score.yearNear++;
		if (title) score.title++;
		if (!parsed.author?.length && !parsed.title) score.notAuthorYear++;
		if (authors && parsed.issued === work.year && title) score.allExact++;
		if (authors && year && title) score.all++;
		else {
			score.misses.push({
				text: entry.text.slice(0, 200),
				fields: [...(authors ? [] : ['A']), ...(year ? [] : ['Y']), ...(title ? [] : ['T'])],
				numbered: !parsed.author?.length && !parsed.title,
				got: `${(parsed.author ?? []).slice(0, 3).join(' | ')} (${parsed.author?.length ?? 0}) ${parsed.issued} ${(parsed.title ?? '').slice(0, 70)}`,
				gold: `${work.authors.slice(0, 3).join(' | ')} (${work.authors.length}) ${work.year} ${work.title.slice(0, 70)}`,
			});
		}
		if (work.venue) {
			score.containerKnown++;
			if (parsed['container-title'] && titleOverlap(parsed['container-title'], work.venue) >= 0.5) score.container++;
		}
	}
	return score;
}

export interface MatchSample {
	entry: string;
	target: string;
	reason: string;
}

export interface ReferenceMeasures {
	notes: number;
	notesWithList: number;
	entries: number;
	withAuthorYear: number;
	parser: ReturnType<typeof scoreParser>;
	works: number;
	ghosts: number;
	links: number;
	linksToNotes: number;
	byDoi: number;
	byTitle: number;
	proposed: number;
	unlinked: number;
	titleSample: MatchSample[];
	ms: number;
	fileBytes: number;
}

export function measure(files: { path: string; text: string }[], catalogue: BenchCatalogue, random: () => number): ReferenceMeasures {
	const inputs = noteInputs(files);
	const allEntries: BibEntry[] = [];
	let notesWithList = 0;
	for (const input of inputs) {
		const entries = bibliographyEntries(bodyOf(input.text));
		if (entries.length > 0) notesWithList++;
		allEntries.push(...entries);
	}
	const started = performance.now();
	const corpus = new Corpus(new GraphIndex(), { random });
	for (const input of inputs) corpus.readNote(input);
	for (const input of inputs) corpus.linkNote(input);
	const ms = performance.now() - started;

	const works = [...corpus.index.works.values()];
	const notes = works.filter((w) => w.note);
	const measures: ReferenceMeasures = {
		notes: inputs.length,
		notesWithList,
		entries: allEntries.length,
		withAuthorYear: allEntries.filter((e) => e.firstAuthor && e.year).length,
		parser: scoreParser(allEntries, catalogue),
		works: works.length,
		ghosts: works.length - notes.length,
		links: 0,
		linksToNotes: 0,
		byDoi: 0,
		byTitle: 0,
		proposed: 0,
		unlinked: 0,
		titleSample: [],
		ms,
		fileBytes: notes.reduce((sum, w) => sum + JSON.stringify(storedWork(w, corpus.trusted)).length, 0),
	};
	for (const work of notes) {
		const body = bodyOf(inputs.find((i) => i.path === work.note)?.text ?? '');
		// By the whole text of the entry: many entries of an author start alike.
		const entries = new Map(locateEntries(body).map((f) => [body.slice(f.start, f.end), f.entry]));
		for (const reference of work.references) {
			const link = work.assertions.find((a) => a.reference === reference.id && a.predicate === 'cites' && counts(a));
			const target = link ? corpus.index.resolve((link.object ?? '').replace('work:', '')) : null;
			if (target) {
				measures.links++;
				if (target.note) measures.linksToNotes++;
			} else if (reference.proposals?.length) measures.proposed++;
			else measures.unlinked++;
			const entry = entries.get(reference.anchor.exact);
			if (!entry) continue;
			const now = target?.note ? target.id : null;
			const sample = (id: string | null, reason: string): MatchSample => ({ entry: entry.text.slice(0, 220), target: id ? `${corpus.index.works.get(id)?.note} : ${displayedText(corpus.index.works.get(id)?.assertions ?? [], 'title')}` : '', reason });
			if (now) {
				const byDoi = Boolean(reference.parsed.DOI) && target?.external_ids.some((e) => e.scheme === 'doi' && e.value === reference.parsed.DOI);
				if (byDoi) measures.byDoi++;
				else {
					measures.byTitle++;
					measures.titleSample.push(sample(now, 'author, year and title'));
				}
			}
		}
	}
	return measures;
}

export interface StoreMeasures {
	notes: number;
	ghosts: number;
	writeWorksMs: number;
	writeSnapshotMs: number;
	loadWorksMs: number;
	loadSnapshotMs: number;
	rebuildMs: number;
	sameGhosts: boolean;
	differing: number;
	ghostPerEdit: number;
	editedShardMs: number;
	sizes: Record<string, number>;
	storeEdited: number;
}

const RECORDED = '2026-11-05T12:00:00Z';

/** Writes the corpus to a real folder, opens it twice, and simulates edits, for sizes and times. */
export async function measureStore(files: { path: string; text: string }[], fs: FileSystem, folderSize: (sub: string) => number, random: () => number, stamp: (path: string) => [number, number]): Promise<StoreMeasures> {
	const inputs = noteInputs(files);
	const corpus = new Corpus(new GraphIndex(), { random });
	for (const input of inputs) corpus.readNote(input);
	for (const input of inputs) corpus.linkNote(input);
	const store = new SciGraphStore(fs, () => Promise.resolve(), (message, error) => console.error(message, error));
	const trusted = corpus.trusted;
	let t = performance.now();
	for (const work of corpus.index.works.values()) if (work.note) await store.saveWork(storedWork(work, trusted));
	await store.savePaths(corpus.paths);
	for (const shard of SHARDS) await store.saveShard(shard, corpus.shardContent(shard));
	for (const kind of ['person', 'venue', 'concept', 'keyword'] as const) await store.saveEntities({ schema_version: 2, kind, entities: Object.fromEntries(corpus.index.entities[kind]) });
	for (const episode of corpus.finishEpisodes()) await store.saveEpisode(episode);
	const writeWorksMs = performance.now() - t;
	const allGhosts = [...corpus.index.works.values()].filter((w) => !w.note);
	const notes = Object.fromEntries(inputs.map((i) => [i.path, stamp(i.path)]));
	t = performance.now();
	await store.saveSnapshot(await buildSnapshot(corpus.index.works.values(), fingerprint(corpus.index.works.values(), trusted), notes, RECORDED, trusted));
	const writeSnapshotMs = performance.now() - t;
	const sizes: Record<string, number> = {};
	for (const sub of ['works', 'ghosts', 'entities', 'episodes', 'cache', 'paths.json']) sizes[sub] = folderSize(sub);

	// Opening, as the plugin does it: the works with a note, then the snapshot.
	t = performance.now();
	const fresh = new SciGraphStore(fs, () => Promise.resolve());
	const loaded = migrateFiles(await fresh.loadWorks(), await fresh.loadGhosts(), trusted);
	const stored = loaded.stored;
	const loadWorksMs = performance.now() - t;
	t = performance.now();
	const snapshot = await fresh.loadSnapshot();
	const fast = new Corpus(new GraphIndex(), { random });
	for (const work of loaded.works) fast.index.put(work);
	if (snapshot) await fast.loadSnapshot(snapshot, stored);
	const loadSnapshotMs = performance.now() - t;

	// The same without the snapshot: what happens when it is deleted. Every note is read again.
	t = performance.now();
	const again = migrateFiles(await fresh.loadWorks(), await fresh.loadGhosts(), trusted);
	const slow = new Corpus(new GraphIndex(), { random });
	for (const work of again.works) slow.index.put(work);
	await slow.loadStoredGhosts(again.stored);
	for (const input of inputs) slow.readNote(input);
	for (const input of inputs) slow.linkNote(input);
	const rebuildMs = performance.now() - t;
	const signatures = (c: Corpus) => new Map([...c.index.works.values()].filter((w) => !w.note).map((w) => [w.id, w.assertions.map((a) => a.id).sort().join(',')]));
	const fastGhosts = signatures(fast);
	const slowGhosts = signatures(slow);
	const differing = [...new Set([...fastGhosts.keys(), ...slowGhosts.keys()])].filter((id) => fastGhosts.get(id) !== slowGhosts.get(id));
	const sameGhosts = differing.length === 0 && fast.index.works.size === corpus.index.works.size;

	// A thousand ghosts edited: a kilobyte of text, an abstract, one decision each.
	const edited = allGhosts.slice(0, 1000);
	for (const ghost of edited) {
		ghost.user_text = 'x'.repeat(1000);
		ghost.assertions.push({ id: 'a-user01', predicate: 'abstract', value: 'y'.repeat(800), source: 'user', episode: 'ep-2026-11-05-user-abcd', status: 'established', recorded: RECORDED });
		const first = ghost.assertions[0];
		if (first) first.status = 'established';
	}
	const shard = shardOf(edited[0]?.id ?? '');
	const content = corpus.shardContent(shard);
	t = performance.now();
	await store.saveShard(shard, content);
	const editedShardMs = performance.now() - t;
	for (const s of SHARDS) await store.saveShard(s, corpus.shardContent(s));
	return {
		notes: loaded.works.length,
		ghosts: allGhosts.length,
		writeWorksMs,
		writeSnapshotMs,
		loadWorksMs,
		loadSnapshotMs,
		rebuildMs,
		sameGhosts,
		differing: differing.length,
		ghostPerEdit: folderSize('ghosts') / edited.length,
		editedShardMs,
		sizes,
		storeEdited: folderSize('ghosts'),
	};
}

export function storeSection(s: StoreMeasures): string {
	const mb = (n: number | undefined): string => `${((n ?? 0) / 1048576).toFixed(2)} MB`;
	return `## Ghost store and snapshot

Command: \`npm run bench:references\`, the ${s.notes} notes of \`vault-copy/Documents\`, written to a real folder, on this computer's disk, in Node.

| On disk | Size |
|---|---:|
| \`works/\`: ${s.notes} files, nothing decided yet, so nothing but the ids | ${mb(s.sizes.works)} |
| \`ghosts/\`, at first: nothing was edited, so nothing to keep | ${mb(s.sizes.ghosts)} |
| \`ghosts/\`, with 1,000 ghosts edited (1 KB of text, an abstract, a decision each) | ${mb(s.storeEdited)}, about ${(s.ghostPerEdit / 1024).toFixed(1)} KB per ghost |
| \`cache/\`: the snapshot of ${s.notes} works with their lists and ${s.ghosts} ghosts, compressed | ${mb(s.sizes.cache)} |
| \`entities/\` | ${mb(s.sizes.entities)} |
| \`episodes/\` | ${mb(s.sizes.episodes)} |
| \`paths.json\` | ${mb(s.sizes['paths.json'])} |

| Time | ms |
|---|---:|
| Writing the works, the store, the entities and the episodes | ${s.writeWorksMs.toFixed(0)} |
| Writing the snapshot | ${s.writeSnapshotMs.toFixed(0)} |
| Opening: reading \`works/\` and \`ghosts/\` | ${s.loadWorksMs.toFixed(0)} |
| Opening: reading the snapshot, and the graph in memory | ${s.loadSnapshotMs.toFixed(0)} |
| Without the snapshot: reading every note again | ${s.rebuildMs.toFixed(0)} |
| Saving one edit: writing one file of the store, with 1,000 ghosts edited | ${s.editedShardMs.toFixed(1)} |

The snapshot and reading every note again give the same ghosts, under the same ids: ${s.sameGhosts ? 'yes' : `**no**, ${s.differing} differ`}.

Limits: Node, one machine, unloaded; the edits are simulated. In Obsidian, see the next section.
`;
}

export { measureIntegration, integrationSection } from './ghostIntegration';

export function reportSection(m: ReferenceMeasures, sampleChecked: string): string {
	const p = m.parser;
	return `## Reference lists: reading, parser and matching

Command: \`npm run bench:references\` (the notes of \`vault-copy/Documents\`; the parser against \`data/openalex-cache-benchmark.json\`).

| Reading | Value | Criterion |
|---|---:|---|
| Notes, with a reference list | ${m.notes}, ${m.notesWithList} | |
| Entries | ${m.entries} | |
| Entries with author and year | ${share(m.withAuthorYear, m.entries)} | at least 96.4 % |

| Parser, ${p.entries} entries with a DOI known to OpenAlex | Right | Criterion |
|---|---:|---|
| First author's family name | ${share(p.firstAuthor, p.entries)} | |
| Year, within one year of the catalogue's | ${share(p.yearNear, p.entries)} (exact: ${share(p.yearExact, p.entries)}) | |
| Title | ${share(p.title, p.entries)} | |
| **First author, year within one year, title (decision 35)** | **${share(p.identifying, p.entries)}** | at least 90 % |
| The same, among entries in an author-year form | ${share(p.identifying, p.entries - p.notAuthorYear)} | |
| The whole author list | ${share(p.authors, p.entries)} | reported |
| Whole author list, year within one year, title | ${share(p.all, p.entries)} | reported |
| The same, exact year | ${share(p.allExact, p.entries)} | reported |
| Entries not in an author-year form, left out by the parser (decision 24) | ${share(p.notAuthorYear, p.entries)} | |
| The three together among the others, year within one year | ${share(p.all, p.entries - p.notAuthorYear)} | |
| Container (at least half of its words; abbreviated titles count as missed) | ${share(p.container, p.containerKnown)} | |

| Matching | Value |
|---|---:|
| Works, of which ghost notes | ${m.works}, ${m.ghosts} |
| Entries linked, of which to a note | ${m.links}, ${m.linksToNotes} |
| Links to a note by DOI; by author, year and title | ${m.byDoi}; ${m.byTitle} |
| Entries with proposals; not linked | ${m.proposed}; ${m.unlinked} |
| Time for the corpus in Node; size of the work files | ${(m.ms / 1000).toFixed(1)} s; ${(m.fileBytes / 1048576).toFixed(1)} MB |

Precision of matching (criterion: 100 % on a sample checked by hand): ${sampleChecked}

Limits: the catalogue's year may differ from the one a list gives (an online date); the rule for a right title is at least 80 % of the words of each title found in the other, and the catalogue is one source, sometimes wrong. Time without writing the files.
`;
}
