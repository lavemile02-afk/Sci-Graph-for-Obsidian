import { inlineMarkup } from '../format/inlineMarkup';

/** Appends a note's text with its subscripts, superscripts, bold and italic drawn, and any other markup removed. */
export function renderMarkup(parent: HTMLElement, text: string): void {
	for (const seg of inlineMarkup(text)) {
		let el = parent;
		// Nested elements, outermost first, so that a bold subscript stays one run of text.
		if (seg.bold) el = el.createEl('strong');
		if (seg.italic) el = el.createEl('em');
		if (seg.sub) el = el.createEl('sub');
		if (seg.sup) el = el.createEl('sup');
		el.appendText(seg.text);
	}
}
