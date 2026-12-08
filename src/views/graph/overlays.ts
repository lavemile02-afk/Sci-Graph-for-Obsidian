import type { GraphEdge, WorkGraph } from '../../core/graphTypes';
import { renderCatalogueBanner } from '../catalogueBanner';
import type { GraphHost } from './graphHost';
import { type DrawnLinks, renderEmpty, renderHint } from './graphText';
import type { SceneNode } from './scene';
import { type GuideHost, StartGuide } from './startGuide';

/** The texts laid over the graph: status line, empty message, loading card, hover hint and catalogue banner. */
export class Overlays {
	readonly status: HTMLElement;
	private readonly empty: HTMLElement;
	private readonly loading: HTMLElement;
	private readonly hint: HTMLElement;
	private readonly banner: HTMLElement;

	/** The steps to a first map; the view tells it when a download or a computation moves. */
	readonly guide: StartGuide;

	constructor(el: HTMLElement, guide: GuideHost) {
		this.status = el.createDiv({ cls: 'sci-graph-view-status', text: 'Loading…' });
		this.empty = el.createDiv({ cls: 'sci-graph-view-empty is-hidden' });
		this.guide = new StartGuide(el.createDiv({ cls: 'sci-graph-view-guide is-hidden' }), guide);
		this.loading = el.createDiv({ cls: 'sci-graph-view-loading is-hidden' });
		this.hint = el.createDiv({ cls: 'sci-graph-view-hint is-hidden' });
		this.banner = el.createDiv({ cls: 'sci-graph-catalogue-banner sci-graph-view-banner is-hidden' });
	}

	/** The line that says when today's budget holds works back; the plugin's one status decides it. */
	showBudget(host: GraphHost): void {
		renderCatalogueBanner(this.banner, host);
	}

	setLoading(step: string | null): void {
		const el = this.loading;
		el.toggleClass('is-hidden', step === null);
		el.empty();
		if (step) el.createDiv({ cls: 'sci-graph-view-loading-card', text: step });
	}

	showEmpty(graph: WorkGraph, noMap: boolean, openSettings: () => void): void {
		// Without a map the guide says all there is to do, the choice of the notes included.
		if (noMap) {
			this.empty.addClass('is-hidden');
			this.guide.show(graph.nodes.filter((n) => n.depth === 0).length);
		} else {
			this.guide.hide();
			renderEmpty(this.empty, graph, openSettings);
		}
	}

	showHint(node: SceneNode | null, edges: readonly GraphEdge[], drawn: DrawnLinks, shown: (id: string) => boolean, keywords: string): void {
		const el = this.hint;
		el.toggleClass('is-hidden', node === null);
		if (node) renderHint(el, node, edges, drawn, shown, keywords);
	}
}
