import { App, TFile, WorkspaceLeaf } from 'obsidian';
import type { WorkFile } from '../core/model';
import { GHOST_VIEW, GhostView } from '../views/ghost/ghostView';
import { GRAPH_VIEW, GraphView } from '../views/graph/graphView';
import { WORK_SHEET_VIEW, WorkSheetView } from '../views/panel/workSheetView';
import { SEARCH_VIEW } from '../views/search/searchView';

/** Opening works and finding the views already open: what the plugin and its hosts share. */

/** Where a work opens: a new tab (true), the active one (false), or this leaf. */
export type OpenPlace = boolean | WorkspaceLeaf;

/** Ctrl + click (Cmd on a Mac) opens in a new tab, as everywhere in Obsidian. */
export const placeOf = (event: MouseEvent): OpenPlace => event.ctrlKey || event.metaKey;

/** A link in a note or in the side sheet always opens a new tab: the reader keeps the page they were on, and a ghost view has no history of its own to go back with. */
export const LINK_PLACE: OpenPlace = true;

const leafOf = (app: App, place: OpenPlace): WorkspaceLeaf => (typeof place === 'boolean' ? app.workspace.getLeaf(place) : place);

/** A work's note; a ghost has none yet, and shows in its ghost view. */
export async function openWork(app: App, work: WorkFile, place: OpenPlace): Promise<void> {
	if (work.note) {
		const file = app.vault.getAbstractFileByPath(work.note);
		if (file instanceof TFile) {
			await leafOf(app, place).openFile(file);
			return;
		}
	}
	await openGhost(app, work, place);
}

async function openGhost(app: App, work: WorkFile, place: OpenPlace): Promise<void> {
	const { workspace } = app;
	const shown = ghostViews(app).find((v) => v.workShown?.id === work.id);
	if (shown) {
		await workspace.revealLeaf(shown.leaf);
		return;
	}
	const leaf = leafOf(app, place);
	await leaf.setViewState({ type: GHOST_VIEW, active: true, state: { id: work.id } });
	await workspace.revealLeaf(leaf);
}

export function ghostViews(app: App): GhostView[] {
	return app.workspace.getLeavesOfType(GHOST_VIEW).map((l) => l.view).filter((v): v is GhostView => v instanceof GhostView);
}

export function graphViews(app: App): GraphView[] {
	return app.workspace.getLeavesOfType(GRAPH_VIEW).map((l) => l.view).filter((v): v is GraphView => v instanceof GraphView);
}

export async function openGraph(app: App): Promise<WorkspaceLeaf> {
	const leaf = app.workspace.getLeaf('tab');
	await leaf.setViewState({ type: GRAPH_VIEW, active: true });
	await app.workspace.revealLeaf(leaf);
	return leaf;
}

/** The reading list floats over the graph: the one open, else a new one. */
export async function openReadingList(app: App): Promise<void> {
	const open = graphViews(app)[0];
	if (open) await app.workspace.revealLeaf(open.leaf);
	const view = open ?? (await openGraph(app)).view;
	if (view instanceof GraphView) view.toggleReadingList(true);
}

export async function openWorkSheet(app: App): Promise<WorkSheetView | null> {
	const { workspace } = app;
	const leaf = workspace.getLeavesOfType(WORK_SHEET_VIEW)[0] ?? workspace.getRightLeaf(false);
	if (!leaf) return null;
	await leaf.setViewState({ type: WORK_SHEET_VIEW, active: true });
	await workspace.revealLeaf(leaf);
	return leaf.view instanceof WorkSheetView ? leaf.view : null;
}

export function sheets(app: App): WorkSheetView[] {
	return app.workspace.getLeavesOfType(WORK_SHEET_VIEW).map((l) => l.view).filter((v): v is WorkSheetView => v instanceof WorkSheetView);
}

export function renderSheets(app: App): void {
	for (const sheet of sheets(app)) sheet.render();
}

/** The corpus search, in the left sidebar as Obsidian's own search: a result opens in the main area, beside it. */
export async function openSearch(app: App): Promise<void> {
	const { workspace } = app;
	const leaf = workspace.getLeavesOfType(SEARCH_VIEW)[0] ?? workspace.getLeftLeaf(false);
	if (!leaf) return;
	await leaf.setViewState({ type: SEARCH_VIEW, active: true });
	await workspace.revealLeaf(leaf);
}