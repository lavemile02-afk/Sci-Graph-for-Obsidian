import { familyOfPerson, nameKey, norm } from '../core/ids';
import { displayedList, displayedText } from '../core/priority';
import type { WorkFile } from '../core/model';
import { titleOverlap } from '../ingest/bibliography';
import type { Corpus } from '../ingest/corpus';
import type { CatalogueRecord } from './catalogue';

/** Looking a work up in Crossref by what is known of it: no Obsidian here. */

/** What a work is known by, to look for it: the reference as a note wrote it, or what is known. */
export function referenceText(corpus: Corpus, work: WorkFile): string {
	for (const { from, assertion } of corpus.index.citersOf(work.id)) {
		const citer = corpus.index.works.get(from);
		const link = citer?.assertions.find((a) => a.id === assertion);
		const reference = citer?.references.find((r) => r.id === link?.reference);
		if (reference) return reference.anchor.exact;
	}
	return [displayedText(work.assertions, 'author'), displayedText(work.assertions, 'issued'), displayedText(work.assertions, 'title')].filter(Boolean).join(' ');
}

const SAME_TITLE = 0.9;

export function certainly(work: WorkFile, candidate: CatalogueRecord): boolean {
	const family = (name: string | undefined) => nameKey(familyOfPerson(name ?? ''));
	const theirs = Array.isArray(candidate.values.author) ? candidate.values.author[0] : undefined;
	const ours = displayedList(work.assertions, 'author')[0];
	const title = displayedText(work.assertions, 'title');
	const other = typeof candidate.values.title === 'string' ? candidate.values.title : '';
	if (!theirs || !ours || family(theirs) !== family(ours) || !title || !other) return false;
	if (String(candidate.values.issued ?? '') !== displayedText(work.assertions, 'issued').slice(0, 4)) return false;
	return norm(title) === norm(other) || (titleOverlap(title, other) >= SAME_TITLE && titleOverlap(other, title) >= SAME_TITLE);
}
