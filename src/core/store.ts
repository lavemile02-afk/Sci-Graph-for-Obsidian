import { EntitiesFile, EntityKind, EpisodeFile, GhostShard, ImportMemory, PathsFile, ReadingListFile, SCHEMA_VERSION, SNAPSHOT_LAYOUT, SnapshotFile, StoredGhost, StoredWork } from './model';
import { isReading, SHARDS } from './ghosts';
import { PASSAGES_FILE, REFERENCES_FILE, SECTIONS_FILE } from './indexFiles';
import { gzipLines, readGzipLines, readSnapshotBytes, snapshotLines } from './snapshot';
import { breather } from './cooperative';
import { randomToken } from './ids';
import type { Sheet } from './sheets';

/**
 * The `.sci-graph/` folder. Writes are atomic and retried (Windows locks files
 * for a moment); a last failure is logged, never thrown, since the graph in
 * memory stays right and the file is written again at the next change.
 * Only the file operations below touch the disk: the plugin hands over Obsidian's
 * adapter, the tests and benchmarks a plain folder.
 */
export interface FileSystem {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
	readBinary(path: string): Promise<ArrayBuffer>;
	writeBinary(path: string, data: Uint8Array): Promise<void>;
	/** Moves a file over another one, in one step. */
	replace(from: string, to: string): Promise<void>;
	remove(path: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	/** Files directly in a folder, with their full paths. */
	list(path: string): Promise<string[]>;
	/** Folders directly in a folder, with their full paths; only to move older layouts. */
	folders?(path: string): Promise<string[]>;
	/** Removes an empty folder. */
	removeFolder?(path: string): Promise<void>;
	/** Time and size of a file; absent where the file system does not say. */
	stat?(path: string): Promise<{ mtime: number; size: number } | null>;
}

export const ROOT = '.sci-graph';
/** Where agents leave what they extracted (format spec 7). */
const INBOX = `${ROOT}/episodes/inbox`;
/** What the catalogues answered: durable, since asking again costs their budget (specification 9.4). */
export const CATALOGUES = `${ROOT}/catalogues`;
/** Where they lived until 2026-11-10, moved at the first opening. */
const OLD_CATALOGUES = `${ROOT}/cache/catalogues`;
/** Files of `cache/` that were catalogue answers, and their place now. */
const MOVED_FROM_CACHE: [string, string][] = [
	['catalogue-state.json', 'state.json'],
	['openalex-links.json', 'openalex-links.json'],
];
const RETRY_DELAYS = [500, 2000];

const ENTITY_FILES: Record<EntityKind, string> = { person: 'persons', venue: 'venues', concept: 'concepts', keyword: 'keywords' };

/** A JSON file as the specification writes it: tabs, LF, a final line end, known keys first. */
export function serialize(value: unknown): string {
	return `${JSON.stringify(value, null, '\t')}\n`;
}

const WORK_KEYS: (keyof StoredWork)[] = ['schema_version', 'id', 'born_in', 'redirect', 'note', 'external_ids', 'assertions', 'references', 'user_text'];

function inOrder<T extends object>(value: T, keys: (keyof T)[]): T {
	const out = {} as T;
	for (const key of keys) if (key in value) out[key] = value[key];
	// A field of a later version is kept.
	return Object.assign(out, value);
}

export class SciGraphStore {
	/** Files of a later version than this plugin: read as well as possible, never written again. */
	private readonly tooRecent = new Set<string>();
	private readonly made = new Set<string>();

	constructor(
		private readonly fs: FileSystem,
		private readonly sleep: (ms: number) => Promise<void>,
		private readonly log: (message: string, error: unknown) => void = () => undefined,
	) {}

	private async readJson<T>(path: string): Promise<T | null> {
		try {
			if (!(await this.fs.exists(path))) return null;
			const data = JSON.parse(await this.fs.read(path)) as T & { schema_version?: number };
			if ((data.schema_version ?? 0) > SCHEMA_VERSION) this.tooRecent.add(path);
			return data;
		} catch (error) {
			// A damaged file is left as it is, and is not written over by accident.
			this.tooRecent.add(path);
			this.log(`could not read ${path}`, error);
			return null;
		}
	}

	private async folder(path: string): Promise<void> {
		if (this.made.has(path)) return;
		if (!(await this.fs.exists(path))) await this.fs.mkdir(path);
		this.made.add(path);
	}

	/** Temporary file, then a move over the target; returns whether the file was written. */
	async writeJson(path: string, value: unknown): Promise<boolean> {
		const data = serialize(value);
		return this.writeAtomic(path, (temporary) => this.fs.write(temporary, data));
	}

	private async writeAtomic(path: string, write: (temporary: string) => Promise<void>): Promise<boolean> {
		if (this.tooRecent.has(path)) return false;
		try {
			await this.writeOrThrow(path, write);
			return true;
		} catch (error) {
			this.log(`could not write ${path}`, error);
			return false;
		}
	}

	/** The same, for what must not be lost without a word: the last failure is thrown. */
	private async writeOrThrow(path: string, write: (temporary: string) => Promise<void>): Promise<void> {
		if (this.tooRecent.has(path)) throw new Error(`${path} is of a later version, or damaged: it is not written over.`);
		for (let attempt = 0; ; attempt++) {
			const temporary = `${path}.tmp-${randomToken(4)}`;
			try {
				const parent = path.slice(0, path.lastIndexOf('/'));
				for (let at = parent.indexOf('/'); at >= 0; at = parent.indexOf('/', at + 1)) await this.folder(parent.slice(0, at));
				await this.folder(parent);
				await write(temporary);
				await this.fs.replace(temporary, path);
				return;
			} catch (error) {
				await this.fs.remove(temporary).catch(() => undefined);
				const delay = RETRY_DELAYS[attempt];
				if (delay === undefined) throw new Error(`Could not write ${path}: ${error instanceof Error ? error.message : String(error)}`);
				await this.sleep(delay);
			}
		}
	}

	workPath = (id: string): string => `${ROOT}/works/${id}.json`;

	/** A listing fails when a temporary file goes while it is read: a previous instance may still be saving. */
	private async listFolder(folder: string): Promise<string[]> {
		for (let attempt = 0; ; attempt++) {
			try {
				return await this.fs.list(folder);
			} catch (error) {
				const delay = RETRY_DELAYS[attempt];
				if (delay === undefined) throw error;
				await this.sleep(delay);
			}
		}
	}

	async loadWorks(onProgress?: (done: number, total: number) => void): Promise<StoredWork[]> {
		const folder = `${ROOT}/works`;
		if (!(await this.fs.exists(folder))) return [];
		const files = (await this.listFolder(folder)).filter((f) => f.endsWith('.json'));
		const works: StoredWork[] = [];
		const pause = breather();
		for (const [i, file] of files.entries()) {
			const work = await this.readJson<StoredWork>(file);
			if (work?.id) works.push(work);
			onProgress?.(i + 1, files.length);
			await pause();
		}
		return works;
	}

	saveWork = (work: StoredWork): Promise<boolean> => this.writeJson(this.workPath(work.id), inOrder(work, WORK_KEYS));

	async removeWork(id: string): Promise<void> {
		await this.fs.remove(this.workPath(id)).catch((error: unknown) => this.log(`could not remove the work ${id}`, error));
	}

	/** Every ghost of the store, whichever of the 16 files it is in. */
	async loadGhosts(): Promise<StoredGhost[]> {
		const out: StoredGhost[] = [];
		for (const shard of SHARDS) {
			const file = await this.readJson<GhostShard>(`${ROOT}/ghosts/${shard}.json`);
			if (file?.ghosts) out.push(...Object.values(file.ghosts));
		}
		return out;
	}

	/** One file of the store; an empty one leaves no file. */
	async saveShard(shard: string, ghosts: Record<string, StoredGhost>): Promise<boolean> {
		const path = `${ROOT}/ghosts/${shard}.json`;
		if (Object.keys(ghosts).length > 0) return this.writeJson(path, { schema_version: SCHEMA_VERSION, shard, ghosts } satisfies GhostShard);
		if (!this.tooRecent.has(path)) await this.fs.remove(path).catch((error: unknown) => this.log(`could not remove ${path}`, error));
		return true;
	}

	/** Null when it is missing, damaged or from another version: it is then computed again. */
	async loadSnapshot(pause?: () => Promise<void>): Promise<SnapshotFile | null> {
		const path = `${ROOT}/cache/snapshot.jsonl.gz`;
		try {
			if (!(await this.fs.exists(path))) return null;
			const data = await readSnapshotBytes(await this.fs.readBinary(path), pause);
			return data.schema_version === SCHEMA_VERSION && data.layout === SNAPSHOT_LAYOUT ? data : null;
		} catch (error) {
			this.log('could not read the snapshot', error);
			return null;
		}
	}

	/** `compress`: the plugin compresses in a worker. */
	async saveSnapshot(snapshot: SnapshotFile, pause?: () => Promise<void>, compress = gzipLines): Promise<boolean> {
		const bytes = await compress(await snapshotLines(snapshot, pause), pause);
		return this.writeAtomic(`${ROOT}/cache/snapshot.jsonl.gz`, (temporary) => this.fs.writeBinary(temporary, bytes));
	}

	/** A rebuildable file of `cache/`, written as it is. */
	writeCacheText = (name: string, text: string): Promise<boolean> => this.writeAtomic(`${ROOT}/cache/${name}`, (temporary) => this.fs.write(temporary, text));

	readCacheJson = <T>(name: string): Promise<T | null> => this.readJson<T>(`${ROOT}/cache/${name}`);

	async loadPaths(): Promise<Record<string, string>> {
		return (await this.readJson<PathsFile>(`${ROOT}/paths.json`))?.paths ?? {};
	}

	savePaths = (paths: Record<string, string>): Promise<boolean> =>
		this.writeJson(`${ROOT}/paths.json`, { schema_version: SCHEMA_VERSION, paths } satisfies PathsFile);

	async loadEntities(kind: EntityKind): Promise<EntitiesFile> {
		return (await this.readJson<EntitiesFile>(`${ROOT}/entities/${ENTITY_FILES[kind]}.json`)) ?? { schema_version: SCHEMA_VERSION, kind, entities: {} };
	}

	saveEntities = (file: EntitiesFile): Promise<boolean> => this.writeJson(`${ROOT}/entities/${ENTITY_FILES[file.kind]}.json`, file);

	saveEpisode = (episode: EpisodeFile): Promise<boolean> => this.writeJson(`${ROOT}/episodes/${episode.id}.json`, episode);

	loadEpisode = (id: string): Promise<EpisodeFile | null> => this.readJson<EpisodeFile>(`${ROOT}/episodes/${id}.json`);

	/** The episodes of one kind, the latest first. */
	async loadEpisodesOfKind(kind: string): Promise<EpisodeFile[]> {
		const folder = `${ROOT}/episodes`;
		if (!(await this.fs.exists(folder))) return [];
		const found: EpisodeFile[] = [];
		for (const file of await this.listFolder(folder)) {
			if (!file.endsWith('.json')) continue;
			const episode = await this.readJson<EpisodeFile>(file);
			if (episode?.kind === kind) found.push(episode);
		}
		return found.sort((a, b) => b.ended.localeCompare(a.ended));
	}

	/** Every stored episode, oldest first. */
	async listEpisodes(): Promise<EpisodeFile[]> {
		const folder = `${ROOT}/episodes`;
		if (!(await this.fs.exists(folder))) return [];
		const found: EpisodeFile[] = [];
		for (const file of await this.listFolder(folder)) {
			if (!file.endsWith('.json')) continue;
			const episode = await this.readJson<EpisodeFile>(file);
			if (episode?.id) found.push(episode);
		}
		return found.sort((a, b) => a.started.localeCompare(b.started));
	}

	/** What each imported bibliography file left: the entries' works, its collection, what a new reading compares against. */
	async loadImports(): Promise<ImportMemory[]> {
		const folder = `${ROOT}/imports`;
		if (!(await this.fs.exists(folder))) return [];
		const found: ImportMemory[] = [];
		for (const file of await this.listFolder(folder)) {
			if (!file.endsWith('.json')) continue;
			const memory = await this.readJson<ImportMemory>(file);
			if (memory?.id && memory.entries) found.push(memory);
		}
		return found;
	}

	/** Thrown if it cannot be written: a reading the file does not remember would be treated again as new. */
	saveImport = (memory: ImportMemory): Promise<void> => this.writeOrThrow(`${ROOT}/imports/${memory.id}.json`, (temporary) => this.fs.write(temporary, serialize(memory)));

	/** A file of `catalogues/`, as it is: what was asked, and answers kept whole. */
	writeCatalogueText = (name: string, text: string): Promise<boolean> => this.writeAtomic(`${CATALOGUES}/${name}`, (temporary) => this.fs.write(temporary, text));

	/** The same, thrown if it cannot be written: the state must not say asked what was not kept. */
	writeCatalogueTextOrThrow = (name: string, text: string): Promise<void> => this.writeOrThrow(`${CATALOGUES}/${name}`, (temporary) => this.fs.write(temporary, text));

	readCatalogueJson = <T>(name: string): Promise<T | null> => this.readJson<T>(`${CATALOGUES}/${name}`);

	/**
	 * Catalogue answers kept in `cache/` until 2026-11-10 move to `catalogues/`, once: nothing is
	 * asked again. A file already at its new place is not written over; the old one is then left.
	 */
	async moveCataloguesOutOfCache(): Promise<number> {
		let moved = 0;
		const move = async (from: string, to: string): Promise<void> => {
			if (!(await this.fs.exists(from)) || (await this.fs.exists(to))) return;
			const parent = to.slice(0, to.lastIndexOf('/'));
			for (let at = parent.indexOf('/'); at >= 0; at = parent.indexOf('/', at + 1)) await this.folder(parent.slice(0, at));
			await this.folder(parent);
			await this.fs.replace(from, to);
			moved++;
		};
		try {
			for (const [old, now] of MOVED_FROM_CACHE) await move(`${ROOT}/cache/${old}`, `${CATALOGUES}/${now}`);
			if (!(await this.fs.exists(OLD_CATALOGUES))) return moved;
			for (const file of await this.listFolder(OLD_CATALOGUES)) await move(file, `${CATALOGUES}/${file.slice(OLD_CATALOGUES.length + 1)}`);
			for (const folder of (await this.fs.folders?.(OLD_CATALOGUES)) ?? []) {
				for (const file of await this.listFolder(folder)) await move(file, `${CATALOGUES}/${file.slice(OLD_CATALOGUES.length + 1)}`);
				if ((await this.listFolder(folder)).length === 0) await this.fs.removeFolder?.(folder);
			}
			if ((await this.listFolder(OLD_CATALOGUES)).length === 0 && ((await this.fs.folders?.(OLD_CATALOGUES)) ?? []).length === 0) await this.fs.removeFolder?.(OLD_CATALOGUES);
		} catch (error) {
			// What is not moved stays where it was, and is moved at the next opening.
			this.log('could not move the catalogue answers out of cache/', error);
		}
		return moved;
	}

	/** One file before the answers came by parts (2026-11-09); still read. */
	private responsesPath = (episode: string): string => `${CATALOGUES}/${episode}.jsonl.gz`;
	private partsFolder = (episode: string): string => `${CATALOGUES}/${episode}`;
	private partPath = (episode: string, part: number): string => `${this.partsFolder(episode)}/${String(part).padStart(4, '0')}.jsonl.gz`;

	/** One part of what a catalogue answered in an episode: rebuildable, but from the network. Thrown if it cannot be written. */
	async writeResponsePart(episode: string, part: number, lines: unknown[], pause?: () => Promise<void>): Promise<void> {
		const texts: string[] = [];
		for (const line of lines) {
			texts.push(`${JSON.stringify(line)}\n`);
			await pause?.();
		}
		const bytes = await gzipLines(texts, pause);
		await this.writeOrThrow(this.partPath(episode, part), (temporary) => this.fs.writeBinary(temporary, bytes));
	}

	/** The parts written for an episode, in order. */
	async responseParts(episode: string): Promise<string[]> {
		const parts: string[] = [];
		if (await this.fs.exists(this.responsesPath(episode))) parts.push(this.responsesPath(episode));
		const folder = this.partsFolder(episode);
		if (await this.fs.exists(folder)) parts.push(...(await this.listFolder(folder)).filter((f) => f.endsWith('.jsonl.gz')).sort());
		return parts;
	}

	/** The parts of an episode that brought nothing. Thrown if they cannot be removed. */
	async removeResponses(episode: string): Promise<void> {
		for (const path of await this.responseParts(episode)) await this.fs.remove(path);
	}

	/** The records of the parts from `from` on (all of them by default); null when there are none. */
	async readResponses<T>(episode: string, pause?: () => Promise<void>, from = 0): Promise<T[] | null> {
		const parts = await this.responseParts(episode);
		if (parts.length === 0) return null;
		const out: T[] = [];
		for (const path of parts.slice(from)) {
			try {
				await readGzipLines(await this.fs.readBinary(path), (line) => out.push(JSON.parse(line) as T), pause);
			} catch (error) {
				this.log(`could not read ${path}`, error);
			}
		}
		return out;
	}

	saveEpisodeOrThrow = (episode: EpisodeFile): Promise<void> => this.writeOrThrow(`${ROOT}/episodes/${episode.id}.json`, (temporary) => this.fs.write(temporary, serialize(episode)));

	// ----- Sheets of extraction, derived files for agents, and the inbox (extraction spec 2, 4 and 5) -----

	/** One file per work with extracted values: durable, since an agent's work is not recomputed. */
	async loadSheets(): Promise<Sheet[]> {
		const folder = `${ROOT}/sheets`;
		if (!(await this.fs.exists(folder))) return [];
		const found: Sheet[] = [];
		const pause = breather();
		for (const file of await this.listFolder(folder)) {
			if (!file.endsWith('.json')) continue;
			const sheet = await this.readJson<Sheet>(file);
			if (sheet?.work && sheet.sections) found.push({ ...sheet, work_values: sheet.work_values ?? [] });
			await pause();
		}
		return found;
	}

	saveSheet = (sheet: Sheet): Promise<boolean> => this.writeJson(`${ROOT}/sheets/${sheet.work}.json`, sheet);

	/** The proposed concepts the user turned down (the keys of `proposedConcepts`): kept for good, like a rejected statement. */
	async loadConceptRefusals(): Promise<string[]> {
		return (await this.readJson<{ keys?: string[] }>(`${ROOT}/refused-concepts.json`))?.keys ?? [];
	}

	saveConceptRefusals = (keys: readonly string[]): Promise<boolean> => this.writeJson(`${ROOT}/refused-concepts.json`, { schema_version: SCHEMA_VERSION, keys });

	/** The removals from the reading list (spec 11); unknown fields stay. */
	async loadReadingList(): Promise<ReadingListFile> {
		const file = await this.readJson<Partial<ReadingListFile>>(`${ROOT}/reading-list.json`);
		return { ...file, schema_version: SCHEMA_VERSION, removed: Array.isArray(file?.removed) ? file.removed.filter((r) => typeof r?.id === 'string') : [] };
	}

	/** False when it could not be written (a newer or damaged file is never written over). */
	saveReadingList = (file: ReadingListFile): Promise<boolean> => this.writeJson(`${ROOT}/reading-list.json`, file);

	async removeSheet(work: string): Promise<void> {
		await this.fs.remove(`${ROOT}/sheets/${work}.json`).catch((error: unknown) => this.log(`could not remove the sheet of ${work}`, error));
	}

	/** A file of `index/`, derived and never read back: written as it is. */
	writeIndexText = (name: string, text: string): Promise<boolean> => this.writeAtomic(`${ROOT}/index/${name}`, (temporary) => this.fs.write(temporary, text));

	/** What `index/` holds now, to leave an unchanged file alone at the first writing after the start. */
	async readIndexText(name: string): Promise<string | null> {
		const path = `${ROOT}/index/${name}`;
		try {
			return (await this.fs.exists(path)) ? await this.fs.read(path) : null;
		} catch {
			return null;
		}
	}

	/** Whether the three files of `index/` are there and were made from this signature. */
	async indexIsOf(signature: string): Promise<boolean> {
		if ((await this.readCacheJson<{ signature: string }>('index-signature.json'))?.signature !== signature) return false;
		for (const name of [SECTIONS_FILE, REFERENCES_FILE, PASSAGES_FILE]) if (!(await this.hasIndexFile(name))) return false;
		return true;
	}

	hasIndexFile = (name: string): Promise<boolean> => this.fs.exists(`${ROOT}/index/${name}`);

	saveIndexSignature = (signature: string): Promise<boolean> => this.writeCacheText('index-signature.json', JSON.stringify({ signature }));

	/** The folder agents write to; made at the start so that they find it. */
	async ensureInbox(): Promise<void> {
		try {
			for (const folder of [ROOT, `${ROOT}/episodes`, INBOX]) await this.folder(folder);
		} catch (error) {
			this.log('could not make the inbox', error);
		}
	}

	/** Names of the files waiting in the inbox: a refusal and the temporary names agents write under are not among them. */
	async inboxFiles(): Promise<string[]> {
		if (!(await this.fs.exists(INBOX))) return [];
		return (await this.listFolder(INBOX)).map((f) => f.slice(f.lastIndexOf('/') + 1)).filter((n) => n.endsWith('.json') && !n.endsWith('.refused.json')).sort();
	}

	/** What tells a file of the inbox from its earlier version: its time and size where the file system gives them. */
	inboxSignature = async (name: string): Promise<string | null> => {
		const stat = await this.fs.stat?.(`${INBOX}/${name}`);
		return stat ? `${stat.mtime}:${stat.size}` : null;
	};

	readInboxText = (name: string): Promise<string> => this.fs.read(`${INBOX}/${name}`);

	/** `<name>.refused.json`, next to the file it speaks of. */
	writeRefusal = (name: string, value: unknown): Promise<boolean> => this.writeAtomic(`${INBOX}/${name.replace(/\.json$/, '')}.refused.json`, (temporary) => this.fs.write(temporary, serialize(value)));

	/** A corrected file replaces its refusal: the old one goes. */
	async removeRefusal(name: string): Promise<void> {
		await this.fs.remove(`${INBOX}/${name.replace(/\.json$/, '')}.refused.json`).catch(() => undefined);
	}

	async removeInboxFile(name: string): Promise<void> {
		await this.fs.remove(`${INBOX}/${name}`).catch((error: unknown) => this.log(`could not remove ${name} from the inbox`, error));
	}

	/** Readings of notes stored by an older version: they bring nothing that cannot be recomputed. */
	async removeReadingEpisodes(): Promise<void> {
		const folder = `${ROOT}/episodes`;
		if (!(await this.fs.exists(folder))) return;
		for (const file of await this.listFolder(folder)) {
			if (!file.endsWith('.json')) continue;
			const episode = await this.readJson<EpisodeFile>(file);
			if (episode?.source && isReading(episode.source)) await this.fs.remove(file).catch((error: unknown) => this.log(`could not remove ${file}`, error));
		}
	}
}
