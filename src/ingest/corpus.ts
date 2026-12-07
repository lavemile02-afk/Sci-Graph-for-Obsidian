import { bodyOf } from '../core/anchors';
import { applyStored, derivedId, emptyGhost, isReading, readingEpisode, shardOf, storedPart } from '../core/ghosts';
import { GraphIndex, WORK_PREFIX } from '../core/graphIndex';
import { episodeId, familyOfPerson, nameId, norm, personId, randomToken, workId } from '../core/ids';
import { Assertion, AssertionValue, counts, EntityKind, EpisodeFile, SCHEMA_VERSION, SnapshotFile, SourceId, StoredGhost, timestamp, WorkFile } from '../core/model';
import { applyRow, fromSnapshotGhost } from '../core/snapshot';
import { displayedList, displayedText } from '../core/priority';
import { titleOverlap } from './bibliography';
import { linkSteps, rederiveGhost, relinkUnlinkedEntries } from './corpusLinking';
import { locateEntries } from './entryLocation';
import { Attachment, attachmentOf } from './integration';
import { doiInText, Frontmatter, NoteMetadata, readFrontmatter } from './frontmatter';

/**
 * From notes to works: recognizes the work of each note, stores what it says as
 * assertions, reads its reference list and links each entry, creating ghost works
 * for what is not in the corpus. Nothing here writes to a note. No Obsidian here;
 * the plugin saves what `dirty` lists.
 */

export interface NoteInput {
	path: string;
	text: string;
	frontmatter: Frontmatter | null;
}

export interface CorpusOptions {
	now?: () => Date;
	random?: () => number;
	/** Whether additions of a source arrive as `established` (decision 18). */
	trusted?: (source: SourceId) => boolean;
	/** Whether the citation links of Better Citations are read as `mentions` (decision 31). */
	readsCitationLinks?: () => boolean;
}

export { locateEntries };

/** By default only what the user wrote or said counts as established. */
const defaultTrust = (source: SourceId): boolean => source === 'user' || source === 'note';

/** Share of a title that makes a moved note found again without asking (decision 11). */
const SAME_TITLE = 0.9;

export interface MoveProposal {
	path: string;
	work: string;
}

export class Corpus {
	readonly dirtyWorks = new Set<string>();
	/** Works that lost their note: their file goes, and what cannot be recomputed goes to the store. */
	readonly removedWorks = new Set<string>();
	/** The files of the ghost store to write again. */
	readonly dirtyShards = new Set<string>();
	/** What is recomputed changed: the snapshot is out of date. */
	snapshotStale = false;
	readonly dirtyEntities = new Set<EntityKind>();
	pathsChanged = false;
	/** Note path → work id: `paths.json`, which is the reference for `work.note`. */
	paths: Record<string, string> = {};
	/** Works whose note went away outside Obsidian: their note may be back under another name. */
	readonly missing = new Map<string, string>();
	/** Notes that may be a moved note: proposed to the user, never decided here. */
	moveProposals: MoveProposal[] = [];
	readonly refused = new Set<string>();
	private readonly open = new Map<SourceId, EpisodeFile>();
	private readonly written = new Map<string, number>();
	/** Ghosts just attached automatically to a note: the plugin offers Undo and the transfer of metadata. */
	readonly attachments: Attachment[] = [];
	/** Note path and ghost id: this note must not take this ghost, as the user said. */
	private readonly refusedGhosts = new Set<string>();
	/** Works of notes outside the literature notes, by id: their files stay, they are not in the graph. */
	private readonly aside = new Map<string, WorkFile>();

	readonly now: () => Date;
	private readonly random: () => number;
	readonly trusted: (source: SourceId) => boolean;
	readonly readsCitationLinks: () => boolean;
	/** DOIs no catalogue knows: damaged by the conversion, they identify nothing. */
	readonly refutedDois = new Set<string>();

	constructor(readonly index: GraphIndex, options: CorpusOptions = {}) {
		this.now = options.now ?? (() => new Date());
		this.random = options.random ?? Math.random;
		this.trusted = options.trusted ?? defaultTrust;
		this.readsCitationLinks = options.readsCitationLinks ?? (() => true);
	}

	/** Before everything is read again: what was saved comes back from the files. */
	reset(): void {
		this.dirtyWorks.clear();
		this.removedWorks.clear();
		this.dirtyShards.clear();
		this.dirtyEntities.clear();
		this.pathsChanged = false;
		this.paths = {};
		this.missing.clear();
		this.moveProposals = [];
		this.attachments.length = 0;
		this.aside.clear();
	}

	/** Runs a reading and says whether it changed anything: a note saved with nothing new rebuilds no view. */
	changes(read: () => void): boolean {
		const changed = this.watchChanges();
		try {
			read();
		} catch (error) {
			changed();
			throw error;
		}
		return changed();
	}

	/** The same over a reading that gives the hand back: call what it returns at the end, once. */
	watchChanges(): () => boolean {
		const before = { stale: this.snapshotStale, paths: this.pathsChanged };
		this.snapshotStale = this.pathsChanged = false;
		return () => {
			const changed = this.snapshotStale || this.pathsChanged;
			this.snapshotStale ||= before.stale;
			this.pathsChanged ||= before.paths;
			return changed;
		};
	}

	/** This work's note is not a literature note: it leaves the graph, and nothing of it is lost. */
	setAside(work: WorkFile): void {
		this.aside.set(work.id, work);
	}

	/** A note set aside that is a literature note now. */
	private bringBack(path: string): void {
		const work = this.aside.get(this.paths[path] ?? '');
		if (!work) return;
		this.aside.delete(work.id);
		work.note = path;
		this.index.put(work);
		this.snapshotStale = true;
	}

	/** A note set aside is gone for good: like any note, it leaves a ghost with all it knows. */
	private ghostOfAside(id: string): void {
		const work = this.aside.get(id);
		if (!work) return;
		this.aside.delete(id);
		this.index.put(work);
		this.becomeGhost(work);
	}

	// ----- Episodes -----

	episode(source: SourceId): EpisodeFile {
		const found = this.open.get(source);
		if (found) return found;
		const at = timestamp(this.now());
		const episode: EpisodeFile = {
			schema_version: SCHEMA_VERSION,
			id: isReading(source) ? readingEpisode(source) : episodeId(this.now(), source, this.random),
			kind: null,
			source,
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
		this.open.set(source, episode);
		return episode;
	}

	userEpisode = (): EpisodeFile => this.episode('user');

	/** A session that is not a source's own: an importation, or a catalogue's answers. The caller saves it. */
	newEpisode(kind: string, source: SourceId | null = null): EpisodeFile {
		const at = timestamp(this.now());
		return { schema_version: SCHEMA_VERSION, id: episodeId(this.now(), source ?? kind, this.random), kind, source, model: null, version: null, started: at, ended: at, instructions: null, counts: { assertions: 0, references: 0, external_ids: 0, works_created: 0, skipped_duplicates: 0, skipped_rejected: 0 }, additions: [], review: null, undone: null };
	}

	/** Forgets an addition the user took back in the same session. */
	forgetAddition(id: string): void {
		const episode = this.open.get('user');
		if (episode) episode.additions = episode.additions.filter((a) => a.id !== id);
	}

	/** Closes the sessions under way; only those that bring what cannot be recomputed leave a file. */
	finishEpisodes(): EpisodeFile[] {
		const done = [...this.open.values()].filter((e) => e.additions.length > 0 && !isReading(e.source ?? '') && this.written.get(e.id) !== e.additions.length);
		const today = timestamp(this.now()).slice(0, 10);
		for (const e of done) {
			e.ended = timestamp(this.now());
			this.written.set(e.id, e.additions.length);
		}
		// What the user does in a day is one episode, written again as it grows: not a file per edit.
		for (const [source, e] of this.open) if (source !== 'user' || e.started.slice(0, 10) !== today) this.open.delete(source);
		return done;
	}

	// ----- Adding, under the rules of specification 3.5 -----

	/** A work with a note is one file; a ghost, one file of the store. */
	touch(work: WorkFile): void {
		if (work.note) this.dirtyWorks.add(work.id);
		else this.dirtyShards.add(shardOf(work.id));
		this.snapshotStale = true;
	}

	/** What a file of the store must hold now. */
	shardContent(shard: string): Record<string, StoredGhost> {
		const out: Record<string, StoredGhost> = {};
		for (const work of this.index.works.values()) {
			if (work.note || shardOf(work.id) !== shard) continue;
			const stored = storedPart(work, this.trusted);
			if (stored) out[work.id] = stored;
		}
		return out;
	}

	/** No snapshot: only what the store keeps, before the notes are read and bring the rest back. */
	async loadStoredGhosts(stored: Iterable<StoredGhost>, pause: () => Promise<void> = () => Promise.resolve()): Promise<void> {
		await this.layGhosts(new Map(), stored, pause);
		this.snapshotStale = true;
	}

	/** The snapshot under what the files keep: much faster than reading the notes, and the same. */
	async loadSnapshot(snapshot: Pick<SnapshotFile, 'rows' | 'built'>, stored: Iterable<StoredGhost>, pause: () => Promise<void> = () => Promise.resolve()): Promise<void> {
		const ghosts = new Map<string, WorkFile>();
		for (const row of snapshot.rows) {
			const work = this.index.works.get(row.i);
			if (work?.note) {
				applyRow(work, row, snapshot.built, this.trusted);
				this.index.put(work);
			} else ghosts.set(row.i, fromSnapshotGhost(row, snapshot.built, this.trusted));
			await pause();
		}
		await this.layGhosts(ghosts, stored, pause);
	}

	private async layGhosts(ghosts: Map<string, WorkFile>, stored: Iterable<StoredGhost>, pause: () => Promise<void>): Promise<void> {
		for (const keep of stored) {
			if (this.index.works.get(keep.id)?.note) continue;
			const ghost = ghosts.get(keep.id) ?? emptyGhost(keep.id, keep.born_in);
			applyStored(ghost, keep, this.trusted);
			ghosts.set(keep.id, ghost);
		}
		for (const ghost of ghosts.values()) {
			this.index.put(ghost);
			await pause();
		}
	}

	/** A ghost nothing cites any more and that holds nothing to keep is gone: a next rebuild would not make it. */
	async pruneGhosts(pause: () => Promise<void> = () => Promise.resolve()): Promise<void> {
		for (const work of [...this.index.works.values()]) {
			await pause();
			// A work a catalogue says cites the corpus stays, cited by nothing.
			if (work.note || this.index.citersOf(work.id).length > 0 || storedPart(work, this.trusted) || work.assertions.some((a) => a.predicate === 'cites' && counts(a))) continue;
			this.index.remove(work.id);
			this.snapshotStale = true;
		}
	}

	private static same(a: AssertionValue | undefined, b: AssertionValue | undefined): boolean {
		const text = (v: AssertionValue | undefined) => (Array.isArray(v) ? v.join('\u0000') : v === undefined ? '' : String(v));
		return norm(text(a)) === norm(text(b)) && (Array.isArray(a) ? a.length : 1) === (Array.isArray(b) ? b.length : 1);
	}

	assert(work: WorkFile, source: SourceId, fields: Pick<Assertion, 'predicate'> & Partial<Assertion>, episode: EpisodeFile = this.episode(source)): Assertion | null {
		const sameContent = (a: Assertion) => a.predicate === fields.predicate && a.object === fields.object && Corpus.same(a.value, fields.value) && a.reference === fields.reference;
		if (work.assertions.some((a) => a.source === source && counts(a) && sameContent(a))) {
			episode.counts.skipped_duplicates++;
			return null;
		}
		if (source !== 'user' && work.assertions.some((a) => a.status === 'rejected' && sameContent(a))) {
			episode.counts.skipped_rejected++;
			return null;
		}
		const taken = new Set(work.assertions.map((a) => a.id));
		// What is read again gets the same id each time: a decision on it still applies.
		let id = isReading(source) ? derivedId({ ...fields, source }) : `a-${randomToken(6, this.random)}`;
		while (taken.has(id)) id = `a-${randomToken(6, this.random)}`;
		const assertion: Assertion = { id, source, episode: episode.id, status: this.trusted(source) ? 'established' : 'suggested', recorded: timestamp(this.now()), ...fields };
		work.assertions.push(assertion);
		episode.counts.assertions++;
		if (!isReading(source)) episode.additions.push({ work: work.id, kind: 'assertion', id });
		this.touch(work);
		return assertion;
	}

	addExternal(work: WorkFile, source: SourceId, scheme: string, value: string, episode: EpisodeFile = this.episode(source)): void {
		if (work.external_ids.some((e) => e.scheme === scheme && e.value === value && e.source === source && e.status !== 'superseded')) return;
		work.external_ids.push({ scheme, value, source, episode: episode.id, status: this.trusted(source) ? 'established' : 'suggested', recorded: timestamp(this.now()) });
		episode.counts.external_ids++;
		if (!isReading(source)) episode.additions.push({ work: work.id, kind: 'external_id', id: `${scheme}:${value}` });
		this.touch(work);
	}

	private entity(kind: EntityKind, id: string, label: string): void {
		const map = this.index.entities[kind];
		if (map.has(id)) return;
		map.set(id, { label, external_ids: [], redirect: null });
		this.dirtyEntities.add(kind);
	}

	/** A keyword a source names: its entity, and the object of the `about` that says it. */
	keywordObject(name: string): string {
		const id = nameId(name);
		this.entity('keyword', id, name);
		return `keyword:${id}`;
	}

	createWork(source: SourceId, note: string | null, input: Parameters<typeof workId>[0], episode: EpisodeFile = this.episode(source)): WorkFile {
		const work: WorkFile = {
			schema_version: SCHEMA_VERSION,
			id: workId(input, (id) => this.index.works.has(id) || this.aside.has(id)),
			born_in: episode.id,
			redirect: null,
			note,
			external_ids: [],
			assertions: [],
			references: [],
			user_text: '',
		};
		episode.counts.works_created++;
		this.index.put(work);
		this.touch(work);
		return work;
	}

	/** Persons and venue as relations, beside the values: undoing the episode takes both away. */
	private relationsOf(values: Record<string, AssertionValue>): (Pick<Assertion, 'predicate'> & Partial<Assertion>)[] {
		const out: (Pick<Assertion, 'predicate'> & Partial<Assertion>)[] = [];
		const authors = values.author;
		if (Array.isArray(authors)) {
			authors.forEach((person, i) => {
				const id = personId(person);
				this.entity('person', id, person);
				out.push({ predicate: 'authored-by', object: `person:${id}`, rank: i + 1 });
			});
		}
		const venue = values['container-title'];
		if (typeof venue === 'string' && venue) {
			const id = nameId(venue);
			this.entity('venue', id, venue);
			out.push({ predicate: 'published-in', object: `venue:${id}` });
		}
		return out;
	}

	// ----- Notes -----

	/** A startup against what is on disk: notes gone from where they were are looked for under another name. */
	reconcile(existing: Iterable<string>): void {
		const present = new Set(existing);
		for (const [path, id] of Object.entries(this.paths)) {
			if (present.has(path)) continue;
			this.ghostOfAside(id);
			const work = this.index.works.get(id);
			delete this.paths[path];
			this.pathsChanged = true;
			if (work && work.note === path) {
				this.missing.set(id, path);
				this.becomeGhost(work);
			}
		}
		// paths.json is the reference; a work file out of step with it is brought back.
		for (const [path, id] of Object.entries(this.paths)) {
			const work = this.index.works.get(id);
			if (work && work.note !== path) {
				work.note = path;
				this.index.put(work);
				this.touch(work);
			}
		}
	}

	/** A work loses its note: no more file, and it stays as a ghost with all it knows. */
	becomeGhost(work: WorkFile): void {
		this.removedWorks.add(work.id);
		this.dirtyWorks.delete(work.id);
		work.note = null;
		this.index.put(work);
		this.touch(work);
	}

	/** A ghost gets its note: same id, and now its file. What was recomputed stays out of it. */
	attach(work: WorkFile, path: string, offerUndo = false): void {
		if (!work.note) {
			if (offerUndo && !this.missing.has(work.id)) this.attachments.push(attachmentOf(work, path));
			delete work.pinned;
			delete work.identity;
			this.dirtyShards.add(shardOf(work.id));
			this.removedWorks.delete(work.id);
			const kept = storedPart(work, this.trusted);
			work.assertions = kept?.assertions ?? [];
			work.external_ids = kept?.external_ids ?? [];
			work.references = kept?.references ?? [];
		}
		work.note = path;
		this.paths[path] = work.id;
		this.pathsChanged = true;
		this.missing.delete(work.id);
		this.index.put(work);
		this.touch(work);
	}

	/** The work a new note belongs to, if it can be sure of it. */
	private recognize(meta: NoteMetadata, doi: string | null, path: string): WorkFile | null {
		const free = (work: WorkFile) => !work.note && !this.refusedGhosts.has(`${path}\u0000${work.id}`);
		const identifiers = [...(doi ? [{ scheme: 'doi', value: doi }] : []), ...meta.externalIds];
		for (const scheme of ['doi', 'isbn', 'pmid', 'pmcid']) {
			for (const id of identifiers.filter((e) => e.scheme === scheme)) {
				const holders = this.index.withExternalId(id.scheme, id.value).filter(free);
				if (holders.length === 1 && holders[0]) return holders[0];
			}
		}
		// Only a note that went away is found again by author, year and title. A ghost is
		// never attached this way: the user decides (section 6.4).
		const authors = Array.isArray(meta.values.author) ? meta.values.author : [];
		const title = typeof meta.values.title === 'string' ? meta.values.title : '';
		const first = authors[0];
		if (!first || !title || !meta.values.issued) return null;
		for (const id of this.missing.keys()) {
			const work = this.index.works.get(id);
			if (!work) continue;
			const other = displayedText(work.assertions, 'title');
			const sameYear = displayedText(work.assertions, 'issued').slice(0, 4) === String(meta.values.issued).slice(0, 4);
			const sameAuthor = familyOfPerson(displayedList(work.assertions, 'author')[0] ?? '') === familyOfPerson(first);
			if (sameYear && sameAuthor && titleOverlap(title, other) >= SAME_TITLE && titleOverlap(other, title) >= SAME_TITLE) return work;
		}
		return null;
	}

	/** Reads what a note says of its work. Run on all notes first, so that links find each other. */
	readNote(input: NoteInput): WorkFile {
		const meta = readFrontmatter(input.frontmatter);
		const body = bodyOf(input.text);
		const hasDoiProperty = meta.externalIds.some((e) => e.scheme === 'doi');
		const textDoi = hasDoiProperty ? null : doiInText(body);

		this.bringBack(input.path);
		const own = this.mergedAway(input.path);
		if (own) return own;
		let work = this.index.workOfNote(input.path);
		if (!work) {
			work = this.recognize(meta, textDoi, input.path);
			if (work) this.attach(work, input.path, true);
			else {
				const authors = Array.isArray(meta.values.author) ? meta.values.author : [];
				work = this.createWork('note', input.path, {
					author: familyOfPerson(authors[0] ?? ''),
					year: String(meta.values.issued ?? '').slice(0, 4),
					title: typeof meta.values.title === 'string' ? meta.values.title : null,
					fallbackText: input.path.replace(/^.*\//, '').replace(/\.md$/, ''),
				});
				this.paths[input.path] = work.id;
				this.pathsChanged = true;
				this.storeRefusals(work, input.path);
			}
		}

		const wanted: (Pick<Assertion, 'predicate'> & Partial<Assertion>)[] = Object.entries(meta.values).map(([predicate, value]) => ({ predicate, value }));
		wanted.push(...this.relationsOf(meta.values));
		for (const name of meta.keywords) {
			const id = nameId(name);
			this.entity('keyword', id, name);
			wanted.push({ predicate: 'about', object: `keyword:${id}` });
		}
		// What the note no longer says goes: it is read from the note, and kept nowhere (decision 37).
		const said = work.assertions.length;
		work.assertions = work.assertions.filter((a) => a.source !== 'note' || !counts(a) || a.predicate === 'part-of' || a.predicate === 'mentions' || wanted.some((w) => w.predicate === a.predicate && w.object === a.object && Corpus.same(w.value, a.value)));
		if (work.assertions.length !== said) this.touch(work);
		for (const fields of wanted) this.assert(work, 'note', fields);
		const ids = [...meta.externalIds, ...(textDoi ? [{ scheme: 'doi', value: textDoi }] : [])];
		const known = work.external_ids.length;
		work.external_ids = work.external_ids.filter((e) => e.source !== 'note' || !counts(e) || ids.some((i) => i.scheme === e.scheme && i.value === e.value));
		if (work.external_ids.length !== known) this.touch(work);
		for (const id of ids) this.addExternal(work, 'note', id.scheme, id.value);
		this.index.put(work);
		return work;
	}

	/** A note whose work was merged into another: it says nothing more of it. */
	mergedAway(path: string): WorkFile | null {
		const own = this.index.works.get(this.paths[path] ?? '');
		return own?.redirect && own.note ? this.index.resolve(own.id) : null;
	}

	/** This note is not that ghost: never proposed again, and said in its file. */
	refuseGhost(path: string, ghostId: string): void {
		this.refusedGhosts.add(`${path}\u0000${ghostId}`);
		const work = this.index.workOfNote(path);
		if (work) this.storeRefusals(work, path);
	}

	private storeRefusals(work: WorkFile, path: string): void {
		const prefix = `${path}\u0000`;
		for (const key of this.refusedGhosts) {
			if (!key.startsWith(prefix)) continue;
			const object = `${WORK_PREFIX}${key.slice(prefix.length)}`;
			if (!work.assertions.some((a) => a.predicate === 'same-as' && a.object === object)) this.assert(work, 'user', { predicate: 'same-as', object, status: 'rejected' });
		}
	}


	/** Reads a note's reference list and links its entries. Run after `readNote` on all notes. */
	linkNote(input: NoteInput): void {
		for (const step of linkSteps(this, input)) void step;
	}

	/** The same, giving the hand back: a book's list has thousands of entries. */
	async linkNoteSoftly(input: NoteInput, pause: () => Promise<void>): Promise<void> {
		for (const step of linkSteps(this, input)) {
			void step;
			await pause();
		}
	}


	/** A ghost's citers changed: what entries say of it is read from those that cite it now. */
	rederive(ghost: WorkFile): void {
		rederiveGhost(this, ghost);
	}

	/** After notes were added: entries still without a link may now find one. */
	async relinkUnlinked(pause: () => Promise<void> = () => Promise.resolve()): Promise<void> {
		await relinkUnlinkedEntries(this, pause);
	}

	// ----- What Obsidian tells -----

	renameNote(oldPath: string, newPath: string): void {
		const id = this.paths[oldPath];
		if (!id) return;
		delete this.paths[oldPath];
		this.paths[newPath] = id;
		this.pathsChanged = true;
		const aside = this.aside.get(id);
		if (aside) aside.note = newPath;
		const work = this.index.works.get(id);
		if (work) {
			work.note = newPath;
			this.index.put(work);
			this.touch(work);
		}
	}

	/** A deleted note: its work stays, as a ghost, with all it knows. */
	removeNote(path: string): void {
		const id = this.paths[path];
		if (!id) return;
		delete this.paths[path];
		this.pathsChanged = true;
		this.ghostOfAside(id);
		const work = this.index.works.get(id);
		if (work?.note === path) this.becomeGhost(work);
	}
}
