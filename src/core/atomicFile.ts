import type { FileSystem } from './store';

/**
 * Writes a file the way the store does (a temporary file, then a move over the target), for the files of
 * `vectors/` and `cache/` that are written by their own module. One retry: Windows locks a file for a moment.
 * No Obsidian here.
 */
export async function writeFileAtomic(fs: FileSystem, path: string, data: string | Uint8Array, sleep: (ms: number) => Promise<void> = () => Promise.resolve()): Promise<void> {
	const parent = path.slice(0, path.lastIndexOf('/'));
	for (let at = parent.indexOf('/'); at >= 0; at = parent.indexOf('/', at + 1)) await ensureFolder(fs, parent.slice(0, at));
	await ensureFolder(fs, parent);
	for (let attempt = 0; ; attempt++) {
		const temporary = `${path}.tmp-${Math.random().toString(36).slice(2, 8)}`;
		try {
			if (typeof data === 'string') await fs.write(temporary, data);
			else await fs.writeBinary(temporary, data);
			await fs.replace(temporary, path);
			return;
		} catch (error) {
			await fs.remove(temporary).catch(() => undefined);
			if (attempt >= 1) throw new Error(`Could not write ${path}: ${error instanceof Error ? error.message : String(error)}`);
			await sleep(500);
		}
	}
}

async function ensureFolder(fs: FileSystem, path: string): Promise<void> {
	if (path && !(await fs.exists(path))) await fs.mkdir(path);
}
