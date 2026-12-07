/** Electron's file and folder picker, as other plugins reach it: Obsidian has no API of its own for a path outside the vault. */

interface FileFilter {
	name: string;
	extensions: string[];
}

type Dialog = { showOpenDialog: (options: { properties: string[]; filters?: FileFilter[] }) => Promise<{ canceled: boolean; filePaths: string[] }> };

/** The full path chosen; null when cancelled, or when this Obsidian does not give the picker. */
export async function pickPath(properties: string[], filters?: FileFilter[]): Promise<string | null> {
	const load = (name: string): { dialog?: Dialog; remote?: { dialog?: Dialog } } | null => {
		try {
			return (window as unknown as { require?: (name: string) => never }).require?.(name) ?? null;
		} catch {
			return null;
		}
	};
	const dialog = load('@electron/remote')?.dialog ?? load('electron')?.remote?.dialog;
	if (!dialog) return null;
	const answer = await dialog.showOpenDialog({ properties, ...(filters ? { filters } : {}) });
	return answer.canceled ? null : (answer.filePaths[0] ?? null);
}
