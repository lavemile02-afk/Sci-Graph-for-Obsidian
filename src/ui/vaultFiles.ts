import { rename } from 'fs/promises';
import { App, FileSystemAdapter } from 'obsidian';
import type { FileSystem } from '../core/store';

/** The hidden `.sci-graph/` folder, which the Vault API does not see, through the adapter. */
export function vaultFiles(app: App): FileSystem {
	const adapter = app.vault.adapter;
	return {
		exists: (path) => adapter.exists(path, true),
		read: (path) => adapter.read(path),
		write: (path, data) => adapter.write(path, data),
		readBinary: (path) => adapter.readBinary(path),
		writeBinary: (path, data) => adapter.writeBinary(path, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer),
		replace: async (from, to) => {
			// The adapter's own rename refuses an existing target; the plugin is desktop only.
			if (adapter instanceof FileSystemAdapter) await rename(adapter.getFullPath(from), adapter.getFullPath(to));
			else {
				if (await adapter.exists(to)) await adapter.remove(to);
				await adapter.rename(from, to);
			}
		},
		remove: async (path) => {
			if (await adapter.exists(path)) await adapter.remove(path);
		},
		mkdir: (path) => adapter.mkdir(path),
		list: async (path) => (await adapter.list(path)).files.map((f) => f.replace(/\\/g, '/')),
		folders: async (path) => (await adapter.list(path)).folders.map((f) => f.replace(/\\/g, '/')),
		removeFolder: (path) => adapter.rmdir(path, false),
		stat: async (path) => {
			const stat = await adapter.stat(path);
			return stat ? { mtime: stat.mtime, size: stat.size } : null;
		},
	};
}
