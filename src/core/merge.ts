import { Assertion, WorkFile } from './model';
import { randomToken } from './ids';
import { WORK_PREFIX } from './graphIndex';

/**
 * Two ids of one work (decision 13): one redirects to the other, which receives
 * a copy of what it holds. Nothing is deleted, so it can be undone.
 */

const inFile = (taken: Set<string>, prefix: string, random: () => number): string => {
	for (;;) {
		const id = `${prefix}${randomToken(6, random)}`;
		if (!taken.has(id)) {
			taken.add(id);
			return id;
		}
	}
};

export interface MergeContext {
	episode: string;
	recorded: string;
	random?: () => number;
}

/** `from` redirects to `into`. Returns nothing: both are changed, and both must be saved. */
export function mergeWorks(from: WorkFile, into: WorkFile, context: MergeContext): void {
	if (from.id === into.id || from.redirect) return;
	const random = context.random ?? Math.random;
	const ids = new Set(into.assertions.map((a) => a.id));
	const refIds = new Set(into.references.map((r) => r.id));
	const renamed = new Map<string, string>();
	for (const reference of from.references) {
		const id = refIds.has(reference.id) ? inFile(refIds, 'r-m', random) : reference.id;
		refIds.add(id);
		renamed.set(reference.id, id);
		into.references.push({ ...reference, id, merged_from: from.id });
	}
	for (const assertion of from.assertions) {
		const copy: Assertion = { ...assertion, id: ids.has(assertion.id) ? inFile(ids, 'a-', random) : assertion.id, merged_from: from.id };
		ids.add(copy.id);
		if (copy.reference) copy.reference = renamed.get(copy.reference) ?? copy.reference;
		into.assertions.push(copy);
	}
	for (const external of from.external_ids) into.external_ids.push({ ...external, merged_from: from.id });
	from.redirect = into.id;
	from.assertions.push({
		id: inFile(new Set(from.assertions.map((a) => a.id)), 'a-', random),
		predicate: 'same-as',
		object: `${WORK_PREFIX}${into.id}`,
		source: 'user',
		episode: context.episode,
		status: 'established',
		recorded: context.recorded,
	});
}

/** Undoes `mergeWorks`: everything copied leaves `into`, and the `same-as` is rejected. */
export function undoMerge(from: WorkFile, into: WorkFile): void {
	into.assertions = into.assertions.filter((a) => a.merged_from !== from.id);
	into.references = into.references.filter((r) => r.merged_from !== from.id);
	into.external_ids = into.external_ids.filter((e) => e.merged_from !== from.id);
	from.redirect = null;
	for (const a of from.assertions) {
		if (a.predicate === 'same-as' && a.object === `${WORK_PREFIX}${into.id}` && a.status === 'established') a.status = 'rejected';
	}
}
