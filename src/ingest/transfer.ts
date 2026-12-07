import type { AssertionValue } from '../core/model';
import { isEmptyValue, readFrontmatter } from './frontmatter';
import type { Frontmatter } from './frontmatter';
import { shownValue } from './ghostActions';
import { WRITTEN_KEYS } from './integration';

/**
 * Writing a ghost's metadata in the frontmatter of its note (decision 22): a preview
 * per key, and only what it says is done. Only adds, or replaces what the user
 * ticked: that is the confirmation of decision 6. No Obsidian here.
 */

export interface TransferRow {
	key: string;
	ghost: AssertionValue;
	/** What the note says, through its old keys too. */
	note: AssertionValue | undefined;
	/** By default, only empty keys are filled. */
	write: boolean;
}

export function transferPlan(values: Record<string, AssertionValue>, frontmatter: Frontmatter | null): TransferRow[] {
	const read = readFrontmatter(frontmatter).values;
	const rows: TransferRow[] = [];
	for (const key of WRITTEN_KEYS) {
		const ghost = values[key];
		if (ghost === undefined) continue;
		const note = read[key];
		if (shownValue(ghost) === shownValue(note)) continue;
		rows.push({ key, ghost, note, write: note === undefined && isEmptyValue(frontmatter?.[key]) });
	}
	return rows;
}

/** Writes in `frontmatter` the rows that say so. Nothing is removed. */
export function applyTransfer(frontmatter: Frontmatter, rows: TransferRow[]): void {
	for (const row of rows) if (row.write) frontmatter[row.key] = row.ghost;
}
