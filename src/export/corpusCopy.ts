import { constants } from 'fs';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { promisify } from 'util';
import { gunzip, gzip } from 'zlib';
import { pause } from '../core/cooperative';
import type { ExportPlan, PlanFile } from '../core/exportPlan';
import { holdsAnswers, isCompressed, redactionOf, redactText } from '../core/exportRedact';

/** Every file under a folder of the vault on disk, as vault-relative paths with sizes (the hidden `.sci-graph/` is invisible to the Vault API). */
export async function listFolder(root: string, folder: string): Promise<PlanFile[]> {
	const out: PlanFile[] = [];
	const walk = async (relative: string): Promise<void> => {
		let entries;
		try {
			entries = await readdir(join(root, relative), { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = `${relative}/${entry.name}`;
			if (entry.isDirectory()) await walk(path);
			else if (entry.isFile()) out.push({ path, size: (await stat(join(root, path))).size });
		}
	};
	await walk(folder);
	return out;
}

export interface CopyProgress {
	files: number;
	bytes: number;
	/** Abstracts from catalogues left out of the copies, when the export does not include them. */
	abstractsLeftOut: number;
	/** A file that could not be copied, with the reason: the export goes on without it. */
	failures: string[];
}

export interface CopyResult extends CopyProgress {
	cancelled: boolean;
}

/**
 * Copies a file as it is, or, when it may hold abstracts a catalogue gave, with those taken out of a copy:
 * the file in the vault is only read. A file that holds none is copied byte for byte.
 */
async function copyOne(source: string, target: string, redaction: ReturnType<typeof redactionOf>, progress: CopyProgress): Promise<void> {
	if (!redaction) return copyFile(source, target, constants.COPYFILE_EXCL);
	const bytes = await readFile(source);
	const compressed = isCompressed(redaction);
	const text = (compressed ? await promisify(gunzip)(bytes) : bytes).toString('utf8');
	const done = redactText(redaction, text);
	if (done.text === text) return copyFile(source, target, constants.COPYFILE_EXCL);
	const out = Buffer.from(done.text, 'utf8');
	await writeFile(target, compressed ? await promisify(gzip)(out) : out, { flag: 'wx' });
	if (holdsAnswers(redaction)) progress.abstractsLeftOut += done.removed;
}

/**
 * Copies the planned files from the vault to the destination, keeping their relative paths. Never
 * overwrites (a file already there fails and is reported), never touches the source. One file per turn
 * of the event loop at least, and a slice of the time for the window: a 100 MB vector file does not freeze it.
 */
export async function copyPlan(
	plan: ExportPlan,
	from: string,
	to: string,
	onProgress: (progress: CopyProgress) => void,
	cancelled: () => boolean,
	withCatalogueAbstracts: boolean,
): Promise<CopyResult> {
	const progress: CopyProgress = { files: 0, bytes: 0, abstractsLeftOut: 0, failures: [] };
	const made = new Set<string>();
	let last = 0;
	for (const { file } of plan.files) {
		if (cancelled()) return { ...progress, cancelled: true };
		const target = join(to, file.path);
		try {
			const folder = dirname(target);
			if (!made.has(folder)) {
				await mkdir(folder, { recursive: true });
				made.add(folder);
			}
			await copyOne(join(from, file.path), target, withCatalogueAbstracts ? null : redactionOf(file.path), progress);
			progress.files++;
			progress.bytes += file.size;
		} catch (error) {
			progress.failures.push(`${file.path}: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (performance.now() - last > 80) {
			onProgress(progress);
			await pause();
			last = performance.now();
		}
	}
	onProgress(progress);
	return { ...progress, cancelled: false };
}

/**
 * Writes `EXPORT.txt` at the destination's root, unless one is already there. Not `.md`: every
 * Markdown file of a vault whose literature setting is empty is read as a literature note, and the
 * report would become a work of the colleague's graph.
 */
export async function writeReport(to: string, text: string): Promise<void> {
	await writeFile(join(to, 'EXPORT.txt'), text, { flag: 'wx' });
}

/** How many entries a folder holds, or null when it does not exist. */
export async function entriesOf(folder: string): Promise<number | null> {
	try {
		return (await readdir(folder)).length;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}
