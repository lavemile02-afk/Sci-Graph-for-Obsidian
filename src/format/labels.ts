import { familyOfPerson } from '../core/ids';
import type { WorkFile } from '../core/model';
import { displayedList, displayedText } from '../core/priority';

/**
 * "Price et al., 2003", for lists and labels of the graph: synchronous and cheap, where
 * the reference engine answers later and is kept for what is read as a citation. No Obsidian here.
 */
export function workLabel(work: WorkFile, language: string): string {
	// At most three are looked at: a paper may name a thousand authors.
	const names: string[] = [];
	for (const person of displayedList(work.assertions, 'author')) {
		const family = familyOfPerson(person);
		if (family) names.push(family);
		if (names.length === 3) break;
	}
	const year = displayedText(work.assertions, 'issued').slice(0, 4) || (language === 'fr' ? 's.d.' : 'n.d.');
	if (names.length === 0) {
		const title = displayedText(work.assertions, 'title') || (work.note ?? work.id).replace(/^.*\//, '').replace(/\.md$/, '');
		return year === 's.d.' || year === 'n.d.' ? title.slice(0, 60) : `${title.slice(0, 50)}, ${year}`;
	}
	if (names.length === 1) return `${names[0]}, ${year}`;
	if (names.length === 2) return `${names[0]} ${language === 'fr' ? 'et' : '&'} ${names[1]}, ${year}`;
	return `${names[0]} et al., ${year}`;
}

/** A line of a list of works: its label, and what tells it apart: its note, or the title of a ghost. */
export function workChoice(work: WorkFile, language: string): string {
	const label = workLabel(work, language);
	const detail = work.note ? work.note.replace(/\.md$/, '') : displayedText(work.assertions, 'title');
	return detail && detail !== label ? `${label} — ${detail}` : label;
}
