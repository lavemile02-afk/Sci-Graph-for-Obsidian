const FIRST_PLAUSIBLE_YEAR = 1500;

/** A year that can go on the timeline; any other goes to its "?" column, and never stretches it. No Obsidian here. */
export const plausibleYear = (year: number | null | undefined, thisYear = new Date().getFullYear()): number | null => (year !== null && year !== undefined && year >= FIRST_PLAUSIBLE_YEAR && year <= thisYear + 1 ? year : null);
