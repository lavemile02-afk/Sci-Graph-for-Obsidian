/** Which year labels fit on screen. No Obsidian and no Pixi here. */

const LABEL_GAP = 44;

/** Marks far enough apart on screen, on their row, the most important first. */
export function spacedMarks(marks: readonly { at: number; rank: number; row?: number }[], scale: number, gap = LABEL_GAP): Set<number> {
	const order = marks.map((m, i) => ({ ...m, i })).sort((a, b) => b.rank - a.rank || a.at - b.at);
	const kept: { at: number; i: number; row: number }[] = [];
	for (const mark of order) {
		const row = mark.row ?? 0;
		if (kept.every((k) => k.row !== row || Math.abs(k.at - mark.at) * scale >= gap)) kept.push({ at: mark.at, i: mark.i, row });
	}
	return new Set(kept.map((k) => k.i));
}
