import { openalexIdOf, WorkFile } from '../core/model';
import { displayedText } from '../core/priority';
import { DOCUMENT_TYPE } from '../core/vocabulary';
import type { OpenAlexCatalogue } from './catalogue';
import { askByParts } from './catalogueAbstracts';
import type { LentSession } from './catalogueState';

/**
 * The command "Get the document types and topics of the works": one pass over the works of the graph,
 * asking OpenAlex for the two fields only, by id, never started by itself. Which works wait, and
 * their walk by parts; the service lends it its session. No Obsidian here.
 */

/** Works with an OpenAlex id and no document type shown, not asked yet: a work answered without a type was asked all the same. */
export const typeIds = (works: WorkFile[], asked: Record<string, number> = {}): string[] =>
	works.flatMap((work) => {
		const id = openalexIdOf(work);
		return id && !work.redirect && asked[id] === undefined && !displayedText(work.assertions, DOCUMENT_TYPE) ? [id] : [];
	});

export const askTypes = (openalex: OpenAlexCatalogue, works: WorkFile[], session: LentSession, progress: (text: string) => void): Promise<string | null> =>
	askByParts(typeIds(works, session.state.typesAt), (part, onProgress) => openalex.types(part, onProgress), 'typesAt', 'Asking for the document types and topics', session, progress);
