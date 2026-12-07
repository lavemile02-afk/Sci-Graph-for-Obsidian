import { WORK_PREFIX, GraphIndex } from './graphIndex';
import { counts, ReferenceEntry, WorkFile } from './model';

/** The state of a margin button (specification 4.3). No Obsidian here. */
export type EntryState = 'linked' | 'ghost' | 'proposed' | 'unlinked';

export interface EntryLink {
	state: EntryState;
	target: WorkFile | null;
}

export function entryLink(work: WorkFile, reference: ReferenceEntry, index: GraphIndex): EntryLink {
	const link = work.assertions.find((a) => a.predicate === 'cites' && a.reference === reference.id && counts(a));
	const target = link?.object?.startsWith(WORK_PREFIX) ? index.resolve(link.object.slice(WORK_PREFIX.length)) : null;
	if (target) return { state: target.note ? 'linked' : 'ghost', target };
	return { state: reference.proposals?.length ? 'proposed' : 'unlinked', target: null };
}
