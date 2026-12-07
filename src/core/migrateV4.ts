import { FileSystem, ROOT, serialize } from './store';
import { PathsFile, SCHEMA_VERSION, timestamp } from './model';

/**
 * From version 3 to version 4 of the `.sci-graph/` folder (specification of version 4, section 4).
 * Works, ghosts, entities and episodes keep their content, so only three things change: the names
 * the user gave to regions move to `map/names.json`, the former meaning cache goes, and `paths.json`
 * is written again as the witness. Every step checks its own state, so an interrupted migration
 * resumes at the next opening. Nothing outside `.sci-graph/` is touched. No Obsidian here.
 */

const RENAMES = `${ROOT}/region-names.json`;
/** The file is renamed, never deleted: a name must not be lost with the old map. */
const RENAMES_KEPT = `${ROOT}/region-names.v3.json`;
const NAMES = `${ROOT}/map/names.json`;
const OLD_MEANING = `${ROOT}/cache/meaning`;
const PATHS = `${ROOT}/paths.json`;

/** The tree's levels, from the domain down to the leaf. */
const LEVELS = { domain: 0, group: 1, leaf: 2 } as const;

export interface NameEntry {
	name: string;
	level: number;
	anchors: string[];
	recorded: string;
	from: string;
}

interface NamesFile {
	schema_version: number;
	names: NameEntry[];
}

export interface MigrationResult {
	/** The opening found a version-3 folder (or older) and ran the steps. */
	ran: boolean;
	/** Names of `region-names.json` that `map/names.json` now holds. */
	names: number;
	/** Files removed from `cache/meaning/`. */
	removed: number;
}

/** Temporary file, then a move over the target: a crash never leaves half a file. */
async function writeAtomic(fs: FileSystem, path: string, text: string): Promise<void> {
	const parent = path.slice(0, path.lastIndexOf('/'));
	for (let at = parent.indexOf('/'); at >= 0; at = parent.indexOf('/', at + 1)) await ensureFolder(fs, parent.slice(0, at));
	await ensureFolder(fs, parent);
	const temporary = `${path}.tmp-migrate`;
	try {
		await fs.write(temporary, text);
		await fs.replace(temporary, path);
	} catch (error) {
		await fs.remove(temporary).catch(() => undefined);
		throw error;
	}
}

async function ensureFolder(fs: FileSystem, path: string): Promise<void> {
	if (!(await fs.exists(path))) await fs.mkdir(path);
}

/** The renames of the former file, as it was written (`{ renames: [...] }`) or as a bare array; what is not a name is left out. */
export function parseOldNames(value: unknown, recorded: string): NameEntry[] {
	const list = Array.isArray(value) ? value : (value as { renames?: unknown } | null)?.renames;
	if (!Array.isArray(list)) return [];
	const out: NameEntry[] = [];
	for (const r of list as { name?: unknown; kind?: unknown; anchors?: unknown }[]) {
		if (typeof r?.name !== 'string' || r.name.trim() === '' || !Array.isArray(r.anchors)) continue;
		if (r.kind !== 'leaf' && r.kind !== 'group' && r.kind !== 'domain') continue;
		out.push({ name: r.name.trim(), level: LEVELS[r.kind], anchors: r.anchors.filter((a): a is string => typeof a === 'string'), recorded, from: 'v3' });
	}
	return out;
}

const keyOf = (n: NameEntry): string => JSON.stringify([n.name, n.level, n.anchors]);

/** Step 1. Returns how many names were taken in; a damaged file on either side is left as it is. */
async function moveNames(fs: FileSystem, now: Date): Promise<number> {
	if (!(await fs.exists(RENAMES))) return 0;
	let old: unknown;
	try {
		old = JSON.parse(await fs.read(RENAMES));
	} catch {
		return 0;
	}
	let file: NamesFile = { schema_version: SCHEMA_VERSION, names: [] };
	if (await fs.exists(NAMES)) {
		try {
			const known = JSON.parse(await fs.read(NAMES)) as Partial<NamesFile>;
			// A file of a later version is not written over.
			if ((known.schema_version ?? 0) > SCHEMA_VERSION || !Array.isArray(known.names)) return 0;
			file = { ...known, schema_version: SCHEMA_VERSION, names: known.names };
		} catch {
			return 0;
		}
	}
	const seen = new Set(file.names.map(keyOf));
	const added = parseOldNames(old, timestamp(now)).filter((n) => !seen.has(keyOf(n)) && seen.add(keyOf(n)));
	if (added.length > 0) await writeAtomic(fs, NAMES, serialize({ ...file, names: [...file.names, ...added] }));
	// If a file of the same name was already kept, the new one stays where it is: nothing is overwritten.
	if (!(await fs.exists(RENAMES_KEPT))) await fs.replace(RENAMES, RENAMES_KEPT);
	return added.length;
}

/** Step 2. The folder holds files, and perhaps folders: they go from the bottom up. */
async function removeTree(fs: FileSystem, folder: string): Promise<number> {
	if (!(await fs.exists(folder))) return 0;
	let removed = 0;
	for (const sub of (await fs.folders?.(folder)) ?? []) removed += await removeTree(fs, sub);
	for (const file of await fs.list(folder)) {
		await fs.remove(file);
		removed++;
	}
	await fs.removeFolder?.(folder);
	return removed;
}

async function pathsVersion(fs: FileSystem): Promise<number | null> {
	if (!(await fs.exists(PATHS))) return null;
	try {
		return (JSON.parse(await fs.read(PATHS)) as Partial<PathsFile>).schema_version ?? 0;
	} catch {
		return Number.NaN;
	}
}

/**
 * Runs once, when `paths.json` is at version 3 or older, after the migrations of older versions.
 * A folder without `paths.json` (not yet used) gets the first two steps, which cost nothing there.
 * A `paths.json` that cannot be read stops everything: it is not written over.
 */
export async function migrateV4(fs: FileSystem, now: Date = new Date()): Promise<MigrationResult> {
	const version = await pathsVersion(fs);
	if (version !== null && (Number.isNaN(version) || version >= SCHEMA_VERSION)) return { ran: false, names: 0, removed: 0 };
	const names = await moveNames(fs, now);
	const removed = await removeTree(fs, OLD_MEANING);
	if (version !== null) {
		const paths = (JSON.parse(await fs.read(PATHS)) as PathsFile).paths ?? {};
		await writeAtomic(fs, PATHS, serialize({ schema_version: SCHEMA_VERSION, paths } satisfies PathsFile));
	}
	return { ran: true, names, removed };
}
