import { nameId } from './ids';
import type { Entity } from './model';
import type { ConceptProposal, Sheet } from './sheets';

/**
 * What accepting a proposed concept does (extraction spec 3.4): the concept is made, without a note, and the
 * entities that carried its label are linked to it. Pure: the caller keeps the concept and writes the sheets.
 */

export interface AcceptedProposal {
	/** The concept's id in `entities/concepts.json`; the links read `concept:<id>`. */
	id: string;
	entity: Entity;
	/** The works whose sheets changed. */
	works: string[];
}

export function acceptProposal(sheets: ReadonlyMap<string, Sheet>, proposal: ConceptProposal): AcceptedProposal {
	const id = nameId(proposal.label);
	const touched = new Set<string>();
	for (const place of proposal.entities) {
		const value = sheets.get(place.work)?.sections[place.section]?.values.find((v) => v.id === place.id);
		// Only what is still free: the user may have decided otherwise since the proposal was made.
		if (!value || value.link) continue;
		value.link = `concept:${id}`;
		touched.add(place.work);
	}
	return { id, entity: { label: proposal.label, external_ids: [], redirect: null, note: null }, works: [...touched] };
}
