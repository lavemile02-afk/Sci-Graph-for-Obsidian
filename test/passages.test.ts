import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passagesOf } from '../src/ingest/passages';
import { passageId } from '../src/core/sha256';

const words = (n: number, w = 'word'): string => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');

test('paragraphs of a section are joined, sections kept apart, short and excluded sections dropped', () => {
	const body = [
		'# Introduction',
		words(100, 'a'),
		'',
		words(100, 'b'),
		'',
		'## Short',
		'Too few words here.',
		'',
		'# Methods',
		words(40, 'm'),
		'',
		'# References',
		words(60, 'r'),
		'',
		'# Acknowledgements',
		words(60, 'k'),
	].join('\n');
	const ps = passagesOf(body);
	assert.deepEqual(ps.map((p) => [p.section, p.words]), [['Introduction', 200], ['Methods', 40]]);
	assert.equal(ps[0]?.id, passageId(ps[0]?.text ?? ''));
	assert.equal(ps[0]?.kind, 'text');
});

test('a long paragraph is cut at 300 words and a section closes at 300', () => {
	const ps = passagesOf(`# Results\n${words(650)}`);
	assert.deepEqual(ps.map((p) => p.words), [300, 300, 50]);
});

test('tables and captions are apart, and embeds and links are cleaned', () => {
	const body = [
		'# Results',
		`See [the paper](https://x.org) ${words(25)} ![[fig.png]] ![alt](a.png)`,
		'',
		'| a | b |',
		'|---|---|',
		`| ${words(12, 'c')} | ${words(12, 'd')} |`,
		'',
		`Figure 2. ${words(25, 'cap')}`,
	].join('\n');
	const ps = passagesOf(body);
	assert.deepEqual(ps.map((p) => p.kind), ['text', 'table', 'caption']);
	assert.ok(ps[0]?.text.startsWith('See the paper word0'));
	assert.ok(!ps[0]?.text.includes('fig.png') && !ps[0]?.text.includes('https'));
	assert.ok(!ps[1]?.text.includes('|') && !ps[1]?.text.includes('---'));
});

test('exact is a substring of the body, with the text just before it as prefix', () => {
	const body = ['# Intro', '', `**Peat** is [wet](x.md) ${words(120)}`, '', '## Site', `${'long '.repeat(30)}${words(30)}`, ''].join('\r\n');
	const ps = passagesOf(body);
	assert.equal(ps.length, 2);
	for (const p of ps) {
		assert.ok(p.exact.length > 0 && p.exact.length <= 80);
		const at = body.indexOf(p.exact);
		assert.ok(at >= 0, 'exact found in the body');
		assert.ok(body.slice(0, at).endsWith(p.prefix));
		assert.ok(p.prefix.length <= 32);
	}
	assert.ok(ps[0]?.exact.startsWith('**Peat** is [wet](x.md)'));
	assert.equal(ps[1]?.exact.length, 80);
});
