import { App, TFile } from 'obsidian';
import { colorFor, ColorGroup } from './colorGroups';
import { collectQueryData, QueryData } from './groupQueries';
import type { GraphScene, SceneNode } from './scene';
import { parseCssColor } from './theme';

/** The file behind a work of the scene, if the vault still has it. */
function filesOf(app: App, nodes: readonly SceneNode[]): TFile[] {
	return nodes.flatMap((n) => {
		const file = n.data.file ? app.vault.getAbstractFileByPath(n.data.file.path) : null;
		return file instanceof TFile ? [file] : [];
	});
}

/** "collection:My library": the works of an imported bibliography file, ghost notes too, which have no file to match. */
const COLLECTION = /^collection:\s*(.+)$/i;

/** Colors each work by the first color group whose query its note, or its collection, matches. */
export function applyGroups(app: App, scene: GraphScene, groups: readonly ColorGroup[], collections: ReadonlyMap<string, ReadonlySet<string>> = new Map()): void {
	const tests = groups.filter((g) => g.query.trim()).map((g) => {
		const name = COLLECTION.exec(g.query.trim())?.[1]?.trim().toLowerCase();
		const members = name === undefined ? null : [...collections].find(([n]) => n.toLowerCase() === name)?.[1] ?? new Set<string>();
		const byFile = members ? null : colorFor(app, [g], 'title');
		return (node: SceneNode, file: TFile | null): string | null => (members ? (members.has(node.data.id) ? g.color : null) : file && byFile ? byFile(file) : null);
	});
	for (const node of scene.nodes) {
		const found = node.data.file ? app.vault.getAbstractFileByPath(node.data.file.path) : null;
		const file = found instanceof TFile ? found : null;
		const color = tests.reduce<string | null>((chosen, test) => chosen ?? test(node, file), null);
		node.groupColor = color ? parseCssColor(color, '#999999') : null;
	}
	scene.invalidate();
}

/** What the group queries can match, over the notes of the works shown, and the collections. */
export function queryDataOf(app: App, scene: GraphScene, collections: Iterable<string> = []): QueryData {
	return { ...collectQueryData(app, filesOf(app, scene.nodes)), collections: [...collections].sort((a, b) => a.localeCompare(b)) };
}
