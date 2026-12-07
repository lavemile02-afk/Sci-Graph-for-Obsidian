import { cslItem, CslItem } from '../format/csl';
import { renderReferences } from '../format/references';
import { readFrontmatter } from '../ingest/frontmatter';
import { noteInputs } from './references';

/** The reference engine as the plugin uses it, for its benchmark (engine/measure.mjs). */
export { renderReferences };

/** The items of the notes that say enough to be rendered, with their own `Citation`. */
export function itemsOfNotes(files: { path: string; text: string }[]): { items: CslItem[]; citations: Map<string, string> } {
	const items: CslItem[] = [];
	const citations = new Map<string, string>();
	for (const input of noteInputs(files)) {
		const meta = readFrontmatter(input.frontmatter);
		const { type, title, author, issued } = meta.values;
		if (!meta.citation || meta.citation.length < 10 || !type || !title || !author || !issued) continue;
		const id = `n${items.length}`;
		items.push(cslItem(id, (key) => meta.values[key]));
		citations.set(id, meta.citation);
	}
	return { items, citations };
}
