import { isbn10to13, usableDoi } from '../core/identifiers';
import { AssertionValue, timestamp, WorkFile } from '../core/model';
import { displayed, ranked } from '../core/priority';
import type { Corpus } from './corpus';
import { ghostValues, WRITTEN_KEYS } from './integration';

/**
 * Editing a ghost note: what is typed becomes `user` statements in the ghost
 * store, over what lists and catalogues said, which stays. No Obsidian here.
 */

const LIST_KEYS = new Set(['author', 'editor']);

/** What a typed value means for its key. */
export function parseTyped(key: string, text: string): AssertionValue {
	const value = text.trim();
	if (LIST_KEYS.has(key)) return value.split(/\s*;\s*/).filter(Boolean);
	if (key === 'issued' && /^\d{4}$/.test(value)) return Number(value);
	if (key === 'DOI') return usableDoi(value) ?? value;
	return value;
}

/** A value as it is shown in a field: persons are separated by semicolons, since a name holds a comma. */
export const shownValue = (value: AssertionValue | undefined): string => (Array.isArray(value) ? value.join('; ') : value === undefined ? '' : String(value));

const sameValue = (a: AssertionValue | undefined, b: AssertionValue | undefined): boolean => shownValue(a) === shownValue(b);

function externalOf(key: string, value: AssertionValue): { scheme: string; value: string } | null {
	const text = shownValue(value);
	if (key === 'DOI') {
		const doi = usableDoi(text);
		return doi ? { scheme: 'doi', value: doi } : null;
	}
	if (key === 'ISBN') {
		const isbn = isbn10to13(text) ?? (/^\d{13}$/.test(text.replace(/-/g, '')) ? text.replace(/-/g, '') : null);
		return isbn ? { scheme: 'isbn', value: isbn } : null;
	}
	return null;
}

/**
 * Sets what the user says of a key. Typing again replaces the user's own value, kept
 * nowhere else; an empty field, or the value the other sources show, takes it back.
 */
export function setGhostValue(corpus: Corpus, work: WorkFile, key: string, text: string): void {
	const mine = work.assertions.find((a) => a.predicate === key && a.source === 'user');
	const others = displayed(work.assertions.filter((a) => a.source !== 'user'), key);
	const value = parseTyped(key, text);
	const nothing = shownValue(value) === '' || sameValue(value, others);
	// Only the identifier this key gives: another key must leave the user's ISBN and DOI.
	const dropExternal = () => {
		const scheme = key === 'DOI' ? 'doi' : key === 'ISBN' ? 'isbn' : null;
		work.external_ids = work.external_ids.filter((e) => !(e.source === 'user' && e.scheme === scheme));
	};
	if (nothing) {
		if (!mine) return;
		work.assertions = work.assertions.filter((a) => a !== mine);
		corpus.forgetAddition(mine.id);
		dropExternal();
	} else if (mine) {
		if (sameValue(mine.value, value)) return;
		mine.value = value;
		mine.recorded = timestamp(new Date());
		dropExternal();
	} else corpus.assert(work, 'user', { predicate: key, value });
	if (!nothing) {
		const external = externalOf(key, value);
		if (external) corpus.addExternal(work, 'user', external.scheme, external.value);
	}
	corpus.index.put(work);
	corpus.touch(work);
}

/** What "Open DOI" and "Open URL" open: the value shown, the user's first; never one it replaced. */
export const shownLink = (work: WorkFile, key: 'DOI' | 'URL'): string => shownValue(displayed(work.assertions, key)).trim();

/**
 * Whether free versions a catalogue gave are this work's: given under the DOI shown, or, when
 * they do not say their DOI, as long as the user did not correct it.
 */
export function linksFit(work: WorkFile, links: { doi?: string }): boolean {
	if (links.doi) return links.doi.toLowerCase() === shownLink(work, 'DOI').toLowerCase();
	return ranked(work.assertions, 'DOI')[0]?.source !== 'user';
}

/** Other works that already hold this DOI: the user is told, and offered to merge. */
export function holdersOfDoi(corpus: Corpus, work: WorkFile, text: string): WorkFile[] {
	const doi = usableDoi(text.trim());
	if (!doi) return [];
	return corpus.index.withExternalId('doi', doi).filter((w) => w.id !== work.id && !w.redirect);
}

export function setUserText(corpus: Corpus, work: WorkFile, text: string): void {
	if (work.user_text === text) return;
	work.user_text = text;
	corpus.touch(work);
}

/** Whether there is something to discard. */
export const hasChanges = (work: WorkFile): boolean => Boolean(work.user_text) || work.assertions.some((a) => a.source === 'user' && WRITTEN_KEYS.includes(a.predicate as (typeof WRITTEN_KEYS)[number]));

/** Forgets what was written on a ghost: its values are those of its sources again. Decisions on links stay. */
export function discardGhostChanges(corpus: Corpus, work: WorkFile): void {
	const written = work.assertions.filter((a) => a.source === 'user' && WRITTEN_KEYS.includes(a.predicate as (typeof WRITTEN_KEYS)[number]));
	work.assertions = work.assertions.filter((a) => !written.includes(a));
	for (const a of written) corpus.forgetAddition(a.id);
	work.external_ids = work.external_ids.filter((e) => e.source !== 'user');
	work.user_text = '';
	corpus.index.put(work);
	corpus.touch(work);
}

/** The frontmatter of a new note: CSL keys in the order of the specification, simple values. */
export const noteFrontmatter: (work: WorkFile) => Record<string, AssertionValue> = ghostValues;

/** The text of a new note: its properties, and what the user wrote on its ghost as its body. */
export const newNoteText = (yaml: string, userText: string): string => `---\n${yaml}---\n${userText ? `\n${userText}\n` : ''}`;

/** The first folder, by path, holding one of these notes; empty when they are all at the root. */
export function firstFolderOf(paths: Iterable<string>): string {
	const folders = [...paths].filter((p) => p.includes('/')).map((p) => p.slice(0, p.lastIndexOf('/'))).sort((a, b) => a.localeCompare(b));
	return folders[0] ?? '';
}

/** A file name from a label: without what a file name cannot have. */
export function fileNameOf(label: string): string {
	return label.replace(/[\\/:*?"<>|#^[\]]/g, '').replace(/\s+/g, ' ').trim();
}
