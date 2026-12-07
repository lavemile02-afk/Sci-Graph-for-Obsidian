import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passagesOf } from '../src/ingest/passages';
import { sectionOfPassage, sectionsOf, SECTION_MAX_WORDS } from '../src/ingest/sections';
import { passageId } from '../src/core/sha256';

const words = (n: number, w = 'word'): string => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');

test('a section is the text under its heading without its subsections, with the passages path', () => {
	const body = ['# Methods', words(30, 'm'), '## Study site', words(30, 's'), '# Results', words(30, 'r')].join('\n');
	const sections = sectionsOf(body);
	assert.deepEqual(sections.map((s) => s.path), ['Methods', 'Methods > Study site', 'Results']);
	assert.ok(!sections[0]?.text.includes('s0'), 'the subsection is a section of its own');
	assert.equal(sections[0]?.part, null);
	assert.equal(sections[0]?.words, 30);
});

test('the sections the passages leave out are left out, tables and captions stay in place', () => {
	const body = ['# Results', words(25, 'a'), '', '| col | val |', '|---|---|', '| x | 1 |', '', 'Table 1. A caption', '', words(5, 'b'), '# References', words(40, 'r'), '# Acknowledgements', words(40, 'k')].join('\n');
	const sections = sectionsOf(body);
	assert.equal(sections.length, 1);
	const text = sections[0]?.text ?? '';
	assert.ok(text.indexOf('a24') < text.indexOf('| col | val |') && text.indexOf('| col | val |') < text.indexOf('Table 1. A caption') && text.indexOf('Table 1.') < text.indexOf('b0'));
});

test('a note without headings is one section with an empty path', () => {
	const sections = sectionsOf(words(50));
	assert.equal(sections.length, 1);
	assert.equal(sections[0]?.path, '');
});

test('the id is s- and 12 hex digits of the hash of the text; the text is NFC with whitespace collapsed', () => {
	const [section] = sectionsOf(`# A\n${words(10)}\n\n   ${words(12, 'x')}\nété`);
	assert.ok(section);
	assert.equal(section.id, `s-${passageId(section.text)}`);
	assert.match(section.id, /^s-[0-9a-f]{12}$/);
	assert.ok(!/\s{2}|\n/.test(section.text));
	assert.ok(section.text.endsWith('été'), 'composed');
});

test('a section under 20 words is joined to the next sibling, not to a child or when alone', () => {
	const body = ['# Intro', 'One short line only.', '# Methods', words(30, 'm'), '# Results', 'Tiny.', '## Detail', words(30, 'd')].join('\n');
	const sections = sectionsOf(body);
	assert.deepEqual(sections.map((s) => s.path), ['Methods', 'Results', 'Results > Detail']);
	assert.deepEqual(sections[0]?.members, ['Intro', 'Methods']);
	assert.ok(sections[0]?.text.startsWith('One short line only. m0'));
	assert.equal(sections[1]?.words, 1, 'a short section followed by its child stays alone');
});

test('a section over 1,500 words is cut between paragraphs into near-equal parts', () => {
	const paragraph = (i: number): string => words(500, `p${i}x`);
	const body = ['# Results', ...[0, 1, 2, 3].map(paragraph).flatMap((p) => [p, ''])].join('\n');
	const sections = sectionsOf(body);
	assert.deepEqual(sections.map((s) => s.path), ['Results (1/2)', 'Results (2/2)']);
	assert.deepEqual(sections.map((s) => s.part), [[1, 2], [2, 2]]);
	assert.deepEqual(sections.map((s) => s.words), [1000, 1000]);
	assert.ok(sections[0]?.text.endsWith('p1x499') && sections[1]?.text.startsWith('p2x0'), 'the cut is between paragraphs');
	assert.notEqual(sections[0]?.id, sections[1]?.id);
});

test('a paragraph longer than 1,500 words stays whole', () => {
	const body = ['# R', words(100, 'a'), '', words(SECTION_MAX_WORDS + 200, 'big'), '', words(100, 'c')].join('\n');
	const sections = sectionsOf(body);
	assert.ok(sections.length >= 2);
	assert.ok(sections.some((s) => s.text.includes('big0') && s.text.includes(`big${SECTION_MAX_WORDS + 199}`)));
});

test('sections do not depend on the passage size, and each passage belongs to the part where it starts', () => {
	const paragraph = (i: number): string => words(100, `q${i}w`);
	const body = ['# Results', ...Array.from({ length: 20 }, (_, i) => paragraph(i)).flatMap((p) => [p, ''])].join('\n');
	const sections = sectionsOf(body);
	assert.equal(sections.length, 2);
	for (const size of [100, 300, 500]) {
		const passages = passagesOf(body, size);
		for (const p of passages) assert.ok(sectionOfPassage(sections, p), `size ${size}`);
	}
	// 300-word passages hold three paragraphs: the fourth (paragraphs 9 to 11) starts in part 1 and ends in part 2.
	const passages = passagesOf(body, 300);
	assert.equal(passages.length, 7);
	assert.deepEqual(sectionOfPassage(sections, passages[3] as (typeof passages)[0])?.part, [1, 2]);
	assert.deepEqual(sectionOfPassage(sections, passages[4] as (typeof passages)[0])?.part, [2, 2]);
});

test('a passage of a heading written twice is told apart by its text; a passage of no section gives null', () => {
	const body = ['# Notes', words(30, 'one'), '# Notes', words(30, 'two')].join('\n');
	const sections = sectionsOf(body);
	// Both blocks are 30 words: with this size each closes its own passage.
	const passages = passagesOf(body, 30);
	assert.equal(sections.length, 2);
	assert.equal(passages.length, 2);
	assert.equal(sectionOfPassage(sections, passages[1] as (typeof passages)[0])?.id, sections[1]?.id);
	assert.equal(sectionOfPassage(sections, { section: 'Elsewhere', exact: 'x', prefix: '' }), null);
});

test('sections keep their offsets in the body', () => {
	const body = `# A\n\nfirst ${words(25, 'a')}\n\n# B\n\nsecond ${words(25, 'b')}\n`;
	const [a, b] = sectionsOf(body);
	assert.ok(body.slice(a?.start, a?.end).startsWith('first'));
	assert.ok(body.slice(b?.start, b?.end).startsWith('second') && body.slice(b?.start, b?.end).endsWith('b24'));
});

const repeat = (n: number, w: string): string => Array.from({ length: n }, () => w).join(' ');

test('a running head of the pages opens no section; a numbered heading and a repeated plain heading do', () => {
	const body = [
		'# Peat oxidation', '', repeat(30, 'alpha'), '', '### *280 CANADIAN JOURNAL OF SOIL SCIENCE*', '', repeat(30, 'beta'),
		'', '# 1 INTRODUCTION', '', repeat(30, 'gamma'), '', '## 282 Peat oxidation in a cutover bog', '', repeat(30, 'delta'),
		'', '# Methods', '', repeat(30, 'epsilon'), '', '## 284 Peat oxidation in a cutover bog', '', repeat(30, 'zeta'), '', '# Methods', '', repeat(30, 'eta'),
	].join('\n');
	const sections = sectionsOf(body);
	assert.deepEqual(sections.map((s) => s.path), ['Peat oxidation', '1 INTRODUCTION', 'Methods', 'Methods']);
	assert.ok((sections[0] as { text: string }).text.includes('beta') && !(sections[0] as { text: string }).text.includes('CANADIAN'));
	assert.ok((sections[1] as { text: string }).text.includes('delta'));
	// The passages still cut at the running head: they find their section by its members.
	for (const p of passagesOf(body)) assert.notEqual(sectionOfPassage(sections, p), null, p.section);
});

test('a section numbers its sentences, a table by row, never across paragraphs', () => {
	const body = ['# Results', '', 'The bog dried. It burned in 1999 (Price et al., 2003)', 'over two days.', '', '| a | b |', '| 1 | 2 |', '', 'Last one here.'].join('\n');
	const [s] = sectionsOf(body);
	assert.ok(s);
	assert.deepEqual(s.sentences.map((r) => s.text.slice(r.start, r.end)), ['The bog dried.', 'It burned in 1999 (Price et al., 2003) over two days.', '| a | b |', '| 1 | 2 |', 'Last one here.']);
});
