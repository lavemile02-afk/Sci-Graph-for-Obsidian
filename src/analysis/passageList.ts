/**
 * The passage lists `cache/passages/<model key>.jsonl.gz` (format spec 5), one per model since the passages' size
 * depends on the model, read back as the passage ids of each work, and what differs between two such lists: which
 * works' passages changed. No Obsidian here.
 */
import { gzipLines, readGzipLines } from '../core/snapshot';
import { writeFileAtomic } from '../core/atomicFile';
import { FileSystem, ROOT } from '../core/store';

export const passageListPath = (modelKey: string): string => `${ROOT}/cache/passages/${modelKey}.jsonl.gz`;

/** Passage ids of each work that has passages, in the order of the note. */
export type PassageIds = Map<string, string[]>;

/** The list as it was last written, once the works it lists were placed on the map; null when there is none or it is damaged. */
export async function readPassageIds(fs: FileSystem, modelKey: string): Promise<PassageIds | null> {
	const path = passageListPath(modelKey);
	if (!(await fs.exists(path))) return null;
	const out: PassageIds = new Map();
	try {
		await readGzipLines(await fs.readBinary(path), (line) => {
			const row = JSON.parse(line) as { id: string; work: string };
			const ids = out.get(row.work);
			if (ids) ids.push(row.id);
			else out.set(row.work, [row.id]);
		});
	} catch {
		return null;
	}
	return out;
}

export async function writePassageList(fs: FileSystem, modelKey: string, rows: string[], pause: () => Promise<void>): Promise<void> {
	await writeFileAtomic(fs, passageListPath(modelKey), await gzipLines(rows, pause));
}

/** Whether a work's passages differ (a work absent from a list has none). */
export const passagesDiffer = (before: readonly string[] | undefined, after: readonly string[] | undefined): boolean => {
	const a = before ?? [];
	const b = after ?? [];
	return a.length !== b.length || a.some((id, i) => id !== b[i]);
};

/** The works whose passages are not the same in the two lists, a work that lost all its passages included. */
export const changedWorks = (before: PassageIds, after: PassageIds): string[] => [...new Set([...before.keys(), ...after.keys()])].filter((id) => passagesDiffer(before.get(id), after.get(id)));
