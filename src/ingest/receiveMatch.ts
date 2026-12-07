import { authorYearKey, type GraphIndex } from '../core/graphIndex';
import { norm } from '../core/ids';
import type { Assertion, ExternalId, WorkFile } from '../core/model';
import type { PackagedWork } from '../core/workPackage';
import { doiInText, readFrontmatter, type Frontmatter } from './frontmatter';
import { titleLikeness } from './integration';
import { differentDois, doisOf, titlesOf } from './matching';

/**
 * Whether a work that is received is already a note of the vault (send spec 3.1): never an uncertain match.
 * No Obsidian here.
 */

const SAME_TITLE = 0.9;
/** Under this likeness, a work of the same author and year is another one. */
const ALIKE_TITLE = 0.6;

export type ReceiveMatch = { kind: 'new' } | { kind: 'there'; work: WorkFile } | { kind: 'uncertain'; works: WorkFile[] };

/** The received work as the matching reads one: what its note says, then what came with it. */
export function incomingWork(frontmatter: Frontmatter | null, body: string, packaged: PackagedWork): WorkFile {
	const meta = readFrontmatter(frontmatter);
	const said = (predicate: string, value: Assertion['value'], source: string, i: number): Assertion => ({ id: `a-in${i}`, predicate, value, source, episode: '', status: 'suggested', recorded: '' });
	const assertions = [
		...Object.entries(meta.values).map(([predicate, value], i) => said(predicate, value, 'note', i)),
		...packaged.assertions.filter((a) => a.value !== undefined).map((a, i) => said(a.predicate, a.value, a.source, 1000 + i)),
	];
	const doi = meta.externalIds.some((e) => e.scheme === 'doi') ? null : doiInText(body);
	const ids = [...meta.externalIds, ...(doi ? [{ scheme: 'doi', value: doi }] : []), ...packaged.external_ids];
	const external_ids: ExternalId[] = ids.map(({ scheme, value }) => ({ scheme, value, source: 'import', episode: '', status: 'suggested', recorded: '' }));
	return { schema_version: 0, id: '', born_in: '', redirect: null, note: null, external_ids, assertions, references: [], user_text: '' };
}

export function matchReceived(index: GraphIndex, incoming: WorkFile): ReceiveMatch {
	const isNote = (w: WorkFile): boolean => !!w.note && !w.redirect;
	const found = (works: WorkFile[]): ReceiveMatch | null => {
		const all = [...new Set(works)];
		return all.length === 1 && all[0] ? { kind: 'there', work: all[0] } : all.length > 1 ? { kind: 'uncertain', works: all } : null;
	};
	const dois = doisOf(incoming);
	const byDoi = found(dois.flatMap((doi) => index.withExternalId('doi', doi).filter(isNote)));
	if (byDoi) return byDoi;
	const agreeing = (w: WorkFile): boolean => isNote(w) && !differentDois(dois, doisOf(w));
	// Chapters of a book share its ISBN: the title must agree as well.
	const byIsbn = found(incoming.external_ids.filter((e) => e.scheme === 'isbn').flatMap((e) => index.withExternalId('isbn', e.value).filter((w) => agreeing(w) && titleLikeness(incoming, w) >= SAME_TITLE)));
	if (byIsbn) return byIsbn;
	const key = authorYearKey(incoming);
	const candidates = key ? index.withAuthorYear(key).filter(agreeing) : [];
	const sure = found(candidates.filter((w) => titleLikeness(incoming, w) >= SAME_TITLE));
	if (sure) return sure;
	const near = new Set(candidates.filter((w) => titleLikeness(incoming, w) >= ALIKE_TITLE));
	// The same title without the same author or year (or without any): the user says.
	const titles = new Set(titlesOf(incoming).map(norm).filter(Boolean));
	if (titles.size > 0) for (const w of index.works.values()) if (agreeing(w) && titlesOf(w).some((t) => titles.has(norm(t)))) near.add(w);
	return near.size > 0 ? { kind: 'uncertain', works: [...near] } : { kind: 'new' };
}
