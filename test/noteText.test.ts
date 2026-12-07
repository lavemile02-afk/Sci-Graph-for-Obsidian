import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteBody, withoutEmbeds } from '../src/ingest/noteText';

test('embeds leave the text of a note; the text of links stays', () => {
	assert.equal(withoutEmbeds('Before ![[Beck_page_0_Figure_0.jpeg]] after ![a map](images/map.png) end.'), 'Before  after  end.');
	const body = noteBody('---\ntitle: T\n---\n### Liens :\n- [[Peatland]]\nSome text.\n![[figure.png]]\n');
	assert.ok(body.includes('[[Peatland]]'));
	assert.ok(body.includes('Some text.'));
	assert.ok(!body.includes('figure.png'));
});
