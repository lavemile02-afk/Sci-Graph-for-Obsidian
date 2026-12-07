import { App, MarkdownView, TFile } from 'obsidian';
import type { Range } from '../core/anchors';
import { withoutProperties } from '../ingest/noteText';
import type { OpenPlace } from './navigation';

/** Lines shown above the place a note is opened at. */
const CONTEXT_LINES = 3;

/**
 * Opens a note at a place found in its text: `locate` gets the body (without the properties) and answers where,
 * as offsets in it; null opens the note at its start. With `select`, the stretch is selected so that the eye finds it.
 */
export async function openNoteAt(app: App, file: TFile, place: OpenPlace, locate: (body: string) => Range | null, select: boolean): Promise<void> {
	const leaf = typeof place === 'boolean' ? app.workspace.getLeaf(place) : place;
	const raw = await app.vault.cachedRead(file);
	const body = withoutProperties(raw);
	const found = locate(body);
	if (!found) {
		await leaf.openFile(file, { active: true });
		return;
	}
	const start = raw.length - body.length + found.start;
	const end = raw.length - body.length + found.end;
	// Lines and columns, not offsets: the editor holds the text with its line ends reduced to LF.
	const posOf = (offset: number): { line: number; ch: number } => {
		const before = raw.slice(0, offset);
		return { line: before.split('\n').length - 1, ch: offset - (before.lastIndexOf('\n') + 1) };
	};
	const range = { from: posOf(start), to: posOf(end) };
	const line = range.from.line;
	// `scroll` (the first line shown, as Obsidian keeps it in a note's history) and not the editor's scrollIntoView,
	// which CodeMirror skips while it believes the editor out of sight, as right after opening.
	await leaf.openFile(file, { active: true, eState: { line, scroll: Math.max(0, line - CONTEXT_LINES) } });
	const view = leaf.view;
	if (select && view instanceof MarkdownView && view.getMode() === 'source') view.editor.setSelection(range.from, range.to);
	else if (view instanceof MarkdownView && view.getMode() === 'source') view.editor.setCursor(range.from);
}
