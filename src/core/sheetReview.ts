import { counts, timestamp, type EpisodeFile, type Status } from './model';
import { emptySheet, supersedeEarlier, type Sheet, type SheetValue } from './sheets';

/**
 * What the review of an episode asks of the sheets (format spec 6, extraction spec 5.2): which values the episode
 * laid, how they stand, taking them back and putting them back. The accepting and rejecting are in `sheets.ts`.
 * Pure: the caller keeps the sheets and writes the files.
 */

export interface PlacedValue {
	work: string;
	/** The section the value is in; null for a value of the work's own. */
	section: string | null;
	value: SheetValue;
}

/** Every value of an episode, in the order of the sheets. */
export function valuesOfEpisode(sheets: Iterable<Sheet>, episode: string): PlacedValue[] {
	const out: PlacedValue[] = [];
	for (const sheet of sheets) {
		for (const [section, entry] of Object.entries(sheet.sections)) for (const value of entry.values) if (value.episode === episode) out.push({ work: sheet.work, section, value });
		for (const value of sheet.work_values) if (value.episode === episode) out.push({ work: sheet.work, section: null, value });
	}
	return out;
}

/**
 * One value decided on its own (format spec 6.2: individual decisions are allowed). Nothing is superseded by it:
 * a single value does not say a section again. Returns the work, or null when the value is not found or was
 * superseded (what a newer episode replaced is not decided again).
 */
export function decideValue(sheets: Iterable<Sheet>, id: string, status: 'established' | 'rejected'): string | null {
	for (const sheet of sheets) {
		const value = [...Object.values(sheet.sections).flatMap((s) => s.values), ...sheet.work_values].find((v) => v.id === id);
		if (!value) continue;
		if (value.status === 'superseded') return null;
		value.status = status;
		return sheet.work;
	}
	return null;
}

/** How the values of every episode stand, in one pass over the sheets. */
export function tallyValues(sheets: Iterable<Sheet>): Map<string, Record<Status, number>> {
	const out = new Map<string, Record<Status, number>>();
	const add = (v: SheetValue): void => {
		const tally = out.get(v.episode) ?? { suggested: 0, established: 0, rejected: 0, superseded: 0 };
		tally[v.status]++;
		out.set(v.episode, tally);
	};
	for (const sheet of sheets) {
		for (const entry of Object.values(sheet.sections)) entry.values.forEach(add);
		sheet.work_values.forEach(add);
	}
	return out;
}

/** The line the review shows of an extraction: model, works, sections and values. */
export function extractionSummary(sheets: Iterable<Sheet>, episode: EpisodeFile): string {
	const placed = valuesOfEpisode(sheets, episode.id);
	const works = new Set(placed.map((p) => p.work)).size;
	const sections = new Set(placed.flatMap((p) => (p.section ? [`${p.work}\u0000${p.section}`] : []))).size;
	const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
	return `${episode.model ?? 'An agent'}: ${plural(works, 'work')}, ${plural(sections, 'section')}, ${plural(placed.length, 'value')}.`;
}

/** A value taken back, with where it was, so that it can be put back (format spec 6.3: `undone`). */
export interface UndoneValue {
	work: string;
	section: string | null;
	/** The section's path and part, to make its entry again when it left with its last value. */
	path: string;
	part: [number, number] | null;
	value: SheetValue;
}

/**
 * Takes the values of an episode out of the sheets and returns them. What the episode's values had superseded
 * (the latest earlier say of each list) counts again, since the episode that corrected it is gone. A section left
 * without values leaves with them; so does a sheet left empty (the caller removes its file).
 */
export function undoSheetEpisode(sheets: Map<string, Sheet>, episode: string, trusted: boolean): UndoneValue[] {
	const undone: UndoneValue[] = [];
	for (const sheet of [...sheets.values()]) {
		const cut = (values: SheetValue[]): SheetValue[] => {
			const gone = values.filter((v) => v.episode === episode);
			if (gone.length === 0) return values;
			const kept = values.filter((v) => v.episode !== episode);
			if (gone.some((v) => v.status === 'established')) revive(kept, trusted);
			return kept;
		};
		for (const [section, entry] of Object.entries(sheet.sections)) {
			for (const value of entry.values) if (value.episode === episode) undone.push({ work: sheet.work, section, path: entry.path, part: entry.part, value });
			entry.values = cut(entry.values);
			if (entry.values.length === 0) delete sheet.sections[section];
		}
		for (const value of sheet.work_values) if (value.episode === episode) undone.push({ work: sheet.work, section: null, path: '', part: null, value });
		sheet.work_values = cut(sheet.work_values);
		if (Object.keys(sheet.sections).length === 0 && sheet.work_values.length === 0) sheets.delete(sheet.work);
	}
	return undone;
}

/** The superseded values of the latest episode that was superseded in a list count again, as their source's trust says. */
function revive(values: SheetValue[], trusted: boolean): void {
	const superseded = values.filter((v) => v.status === 'superseded');
	const latest = superseded.reduce((best, v) => (v.recorded > best ? v.recorded : best), '');
	const episode = superseded.find((v) => v.recorded === latest)?.episode;
	for (const v of superseded) if (v.episode === episode) v.status = trusted ? 'established' : 'suggested';
}

/** Puts back what `undoSheetEpisode` took out, as it was; what it said again supersedes earlier values as accepting did. Returns the works touched. */
export function restoreSheetEpisode(sheets: Map<string, Sheet>, undone: readonly UndoneValue[]): string[] {
	const touched = new Set<string>();
	const byList = new Map<string, UndoneValue[]>();
	for (const item of undone) {
		let sheet = sheets.get(item.work);
		if (!sheet) sheets.set(item.work, (sheet = emptySheet(item.work)));
		const values = item.section === null ? sheet.work_values : (sheet.sections[item.section] ??= { path: item.path, part: item.part, values: [] }).values;
		values.push(item.value);
		touched.add(item.work);
		const key = `${item.work}\u0000${item.section ?? ''}`;
		byList.set(key, [...(byList.get(key) ?? []), item]);
	}
	for (const items of byList.values()) {
		const first = items[0] as UndoneValue;
		const sheet = sheets.get(first.work) as Sheet;
		const values = first.section === null ? sheet.work_values : (sheet.sections[first.section] as { values: SheetValue[] }).values;
		const established = items.map((i) => i.value).filter((v) => v.status === 'established' && counts(v));
		if (established.length > 0) supersedeEarlier(values, established, first.section === null);
	}
	return [...touched];
}

/** Marks an episode reviewed, the way the review of statements does. */
export function markReviewed(episode: EpisodeFile, state: 'accepted' | 'rejected' | 'undone', now: Date): void {
	episode.review = { state, at: timestamp(now) };
}
