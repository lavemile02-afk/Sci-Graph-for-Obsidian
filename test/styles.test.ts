import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** The rules of styles.css whose selector list holds `selector`, as their bodies. */
function rulesOf(css: string, selector: string): string[] {
	const out: string[] = [];
	for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		const selectors = (m[1] ?? '').split(',').map((s) => s.trim());
		if (selectors.includes(selector)) out.push(m[2] ?? '');
	}
	return out;
}

// A rule inserted inside a selector list once gave the hidden empty and loading notices a card's box: an empty panel at the left of the graph.
test('every hidden overlay of the graph view is removed from the page, and gets no other box', () => {
	const css = readFileSync('styles.css', 'utf8');
	for (const selector of ['.sci-graph-view-empty.is-hidden', '.sci-graph-view-loading.is-hidden', '.sci-graph-view-hint.is-hidden']) {
		const rules = rulesOf(css, selector);
		assert.ok(rules.length > 0, `${selector} has a rule`);
		assert.ok(rules.every((body) => /display:\s*none/.test(body) && !/position:/.test(body)), `${selector} is only hidden`);
	}
});
