import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GraphIndex } from '../src/core/graphIndex';
import { WorkFile } from '../src/core/model';
import { Corpus, NoteInput } from '../src/ingest/corpus';

// A note is read again each time it is saved: the views are rebuilt only when that reading changed something.

const note = (path: string, fm: Record<string, unknown>, text = ''): NoteInput => ({ path, frontmatter: fm, text });
const LIST = '# References\n\nClymo, R. S. (1970). The growth of Sphagnum. Journal of Ecology, 58, 13-49. https://doi.org/10.1000/clymo1\n';
// The end of the body, long enough to be all that an anchor of the list sees before it.
const END = '## Discussion\n\nThe last sentence of the discussion, long enough to be all the context.\n\n';
const citing = (title = 'Citing', body = 'Some text.\n\n'): NoteInput => note('C.md', { title, author: ['Citing, A.'], issued: 2020 }, body + END + LIST);

const read = (corpus: Corpus, input: NoteInput): boolean =>
	corpus.changes(() => {
		corpus.readNote(input);
		corpus.linkNote(input);
	});

test('an unchanged note, or an edit that says nothing new of its work, changes nothing', () => {
	const corpus = new Corpus(new GraphIndex());
	assert.equal(read(corpus, citing()), true);
	assert.equal(read(corpus, citing()), false);
	assert.equal(read(corpus, citing('Citing', 'Some other text, far from the list. '.repeat(20) + '\n\n')), false);
	assert.equal(read(corpus, citing('A new title')), true);
});

test('a proposal already made is not a change when the note is read again', () => {
	const corpus = new Corpus(new GraphIndex());
	for (const [path, title] of [['A.md', 'Peat growth in bogs of the north'], ['B.md', 'Peat growth in bogs of the south']]) {
		corpus.readNote(note(path as string, { title, author: ['Gore, A.'], issued: 1983 }));
	}
	const input = note('D.md', { title: 'Citing again', author: ['Other, B.'], issued: 2001 }, '# References\n\nGore, A. (1983). Peat growth in bogs.\n');
	read(corpus, input);
	const work = corpus.index.workOfNote('D.md') as WorkFile;
	assert.ok(work.references[0]?.proposals?.length, 'the entry must have proposals for this test to mean anything');
	assert.equal(read(corpus, input), false);
});

test('a note brought back into the literature notes is a change', () => {
	const corpus = new Corpus(new GraphIndex());
	read(corpus, citing());
	const work = corpus.index.workOfNote('C.md') as WorkFile;
	corpus.index.remove(work.id);
	corpus.setAside(work);
	assert.equal(read(corpus, citing()), true);
});

test('what was stale before stays stale', () => {
	const corpus = new Corpus(new GraphIndex());
	read(corpus, citing());
	corpus.snapshotStale = true;
	corpus.pathsChanged = false;
	assert.equal(read(corpus, citing()), false);
	assert.equal(corpus.snapshotStale, true);
});
