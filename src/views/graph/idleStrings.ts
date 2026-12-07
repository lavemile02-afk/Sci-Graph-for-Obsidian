import { automaticRegion, isDark } from './mapColors';
import { lineLength, Rect, visibleRun } from './pulses';
import type { SceneLink } from './sceneNode';
import type { Theme } from './theme';

/** Strings tried before giving up: zoomed close, few of them cross the view. */
const TRIES = 300;
/** A shorter stretch than this on screen, in pixels, is not worth a pulse. */
const SHORTEST_PX = 40;
/** Steps across the view a long segment is cut into. */
const STEPS = 40;

/** A random link between two works shown, as a straight line. */
export function linkAt(links: readonly SceneLink[], r: number, hidden: (link: SceneLink) => boolean): number[] | null {
	const link = links[Math.floor(r * links.length)];
	if (!link || hidden(link)) return null;
	const { source, target } = link;
	return [source.x ?? 0, source.y ?? 0, target.x ?? 0, target.y ?? 0];
}

/** The stretch on screen of one of the strings `at` offers for a number from 0 to 1. */
export function pickString(at: (r: number) => number[] | null, rect: Rect, scale: number, random: () => number = Math.random): number[] | null {
	const step = (rect.right - rect.left) / STEPS;
	if (!(step > 0)) return null;
	for (let i = 0; i < TRIES; i++) {
		const line = at(random());
		const run = line ? visibleRun(line, rect, step) : [];
		if (lineLength(run) * scale >= SHORTEST_PX) return run;
	}
	return null;
}

/** The map's colours: the palette's regions, or eight of the automatic ones. */
export function pulseColors(theme: Theme | null): number[] {
	if (theme?.regions?.length) return theme.regions;
	const dark = theme ? isDark(theme.background.color) : true;
	return Array.from({ length: 8 }, (_, i) => automaticRegion(i, 8, dark));
}
