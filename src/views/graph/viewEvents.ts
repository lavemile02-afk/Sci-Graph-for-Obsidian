import { ItemView, Scope } from 'obsidian';
import type { GraphScene } from './scene';

/** What the view does when the workspace changes under it. */
export interface WorkspaceHooks {
	/** The theme changed: the colours follow. */
	themeChanged(): void;
	/** Escape cleared the selection. */
	selectionCleared(): void;
}

/** The workspace events a graph view listens to, and its Escape key, while it is the active view. */
export function bindWorkspace(view: ItemView, scene: () => GraphScene, hooks: WorkspaceHooks): void {
	const workspace = view.app.workspace;
	view.registerEvent(workspace.on('css-change', () => hooks.themeChanged()));
	view.registerEvent(workspace.on('active-leaf-change', () => scene().resume()));
	view.registerEvent(workspace.on('layout-change', () => scene().resume()));
	// Escape clears the selection.
	view.scope = new Scope(view.app.scope);
	view.scope.register([], 'Escape', () => {
		if (!scene().selected) return true;
		scene().select(null);
		hooks.selectionCleared();
		return false;
	});
}
