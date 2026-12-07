import type { GraphEdge, WorkGraph } from '../../core/graphTypes';
import { shownOf } from './graphModel';
import type { SceneLink, SceneNode } from './sceneNode';

/** What the graph view writes: its status line, its empty states, the line of the hovered or selected work. */

/** "N literature notes · N other works · N citations", of what is shown. */
export function summaryOf(nodes: readonly SceneNode[], links: readonly SceneLink[]): string {
	const shown = nodes.filter((n) => n.wanted);
	const inFolder = shown.filter((n) => n.data.depth === 0).length;
	const citations = links.filter((l) => l.source.wanted && l.target.wanted).length;
	return `${inFolder.toLocaleString()} literature notes · ${(shown.length - inFolder).toLocaleString()} other works · ${citations.toLocaleString()} citations`;
}

/** The view's empty state, if it has nothing to show. */
export function renderEmpty(el: HTMLElement, graph: WorkGraph, openSettings: () => void): void {
	el.empty();
	const empty = graph.nodes.every((n) => n.depth !== 0);
	if (empty) {
		el.createDiv({ text: 'No literature notes found.' });
		el.createEl('button', { text: 'Open settings' }).addEventListener('click', openSettings);
	}
	el.toggleClass('is-hidden', !empty);
}

/** The works a work reaches by links the Map only draws, each way. */
export interface DrawnLinks {
	out: readonly SceneNode[];
	inward: readonly SceneNode[];
}

/** Writes "Label — Title · cites N · cited by N" into `el`, with what is shown when it is not all, and under it the work's keywords (its finest region's name, when there is a map). */
export function renderHint(el: HTMLElement, node: SceneNode, edges: readonly GraphEdge[], drawn: DrawnLinks, shown: (id: string) => boolean, keywords: string): void {
	const shownTo = (edge: GraphEdge, other: string) => edge.source !== edge.target && shown(other);
	const out = edges.filter((e) => e.source === node.data.id);
	const inward = edges.filter((e) => e.target === node.data.id);
	// The links the Map only draws are the work's links too (the owner counts what the map shows).
	const cites = shownOf(out.length + drawn.out.length, out.filter((e) => shownTo(e, e.target)).length + drawn.out.filter((n) => n.wanted).length);
	const citedBy = shownOf(inward.length + drawn.inward.length, inward.filter((e) => shownTo(e, e.source)).length + drawn.inward.filter((n) => n.wanted).length);
	// The two words take the colors of the links they count (the theme's focused and incoming colors, in styles.css).
	el.empty();
	el.appendText(`${node.data.label}${node.data.title ? ` — ${node.data.title}` : ''} · `);
	el.createSpan({ cls: 'sci-graph-hint-cites', text: 'cites' });
	el.appendText(` ${cites} · `);
	el.createSpan({ cls: 'sci-graph-hint-cited-by', text: 'cited by' });
	el.appendText(` ${citedBy}`);
	if (keywords) el.createDiv({ cls: 'sci-graph-hint-keywords', text: keywords });
}
