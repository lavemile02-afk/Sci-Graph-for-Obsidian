import { AbstractInputSuggest, App } from 'obsidian';
import type { GraphNode } from '../../core/graphTypes';
import { searchWorks } from './search';

/** The search field of the graph: authors, year and words of the title, in any order. A result under the pointer is previewed in the graph. */
export class WorkSuggest extends AbstractInputSuggest<GraphNode> {
	constructor(app: App, private readonly input: HTMLInputElement, private readonly works: () => GraphNode[], private readonly chosen: (work: GraphNode) => void, private readonly preview: (work: GraphNode | null) => void) {
		super(app, input);
	}

	getSuggestions(query: string): GraphNode[] {
		return searchWorks(query, this.works());
	}

	renderSuggestion(work: GraphNode, el: HTMLElement): void {
		el.createDiv({ text: work.label });
		if (work.title) el.createEl('small', { text: work.title, cls: 'sci-graph-muted' });
		el.addEventListener('mouseenter', () => this.preview(work));
		el.addEventListener('mouseleave', () => this.preview(null));
	}

	close(): void {
		super.close();
		this.preview(null);
	}

	selectSuggestion(work: GraphNode): void {
		this.input.value = work.label;
		this.chosen(work);
		this.close();
	}
}
