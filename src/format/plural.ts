/** "1 note", "2 notes". No Obsidian here. */
export const counted = (n: number, singular: string, plural = `${singular}s`): string => `${n} ${n === 1 ? singular : plural}`;

/** "has" or "have", after a count. */
export const hasOrHave = (n: number): string => (n === 1 ? 'has' : 'have');
