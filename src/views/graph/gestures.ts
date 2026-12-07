/**
 * What a press of the mouse on the graph means (owner, 2026-11-10), from how long it lasted and how
 * far the pointer went. On a work: a short click selects it; a second short click on the same work
 * soon after opens it (the first already selected it, without waiting); a move beyond the slop drags
 * it, whatever the time; a long press without moving does nothing. On the background: a short click
 * clears the selection, a move pans, a long press does nothing. No Obsidian, no Pixi here.
 */

/** The thresholds, in one place, to be calibrated. */
export const GESTURE = {
	/** A click is shorter than this, in milliseconds. */
	clickMs: 250,
	/** A click moves less than this, in pixels on screen. */
	slopPx: 4,
	/** Two clicks on the same work closer than this are a double click, in milliseconds. */
	doubleMs: 400,
};

export interface Press {
	/** The work under the pointer when it went down, or null on the background. */
	work: string | null;
	at: number;
	x: number;
	y: number;
	/** Ctrl, or Cmd on a Mac. */
	ctrl: boolean;
}

export type Gesture =
	| { kind: 'select'; work: string }
	| { kind: 'open'; work: string }
	| { kind: 'open-tab'; work: string }
	| { kind: 'drop'; work: string }
	| { kind: 'deselect' }
	| { kind: 'pan-end' }
	| { kind: 'none' };

/** Follows one press after the other; `move` says when a drag or a pan begins. */
export class GestureTracker {
	private press: Press | null = null;
	private moved = false;
	/** The last short click on a work, for the double click. */
	private lastClick: { work: string; at: number } | null = null;

	constructor(private readonly limits = GESTURE) {}

	down(press: Press): void {
		this.press = press;
		this.moved = false;
	}

	/** True once the pointer has gone beyond the slop: from then on it drags (or pans). */
	move(x: number, y: number): boolean {
		const p = this.press;
		if (!p) return false;
		if (!this.moved && Math.hypot(x - p.x, y - p.y) > this.limits.slopPx) this.moved = true;
		return this.moved;
	}

	get dragging(): boolean {
		return this.press !== null && this.moved;
	}

	/** The press ends: what it was. `cancelled` when the window lost the pointer. */
	up(at: number, cancelled = false): Gesture {
		const p = this.press;
		this.press = null;
		if (!p) return { kind: 'none' };
		if (this.moved) {
			this.lastClick = null;
			return p.work ? { kind: 'drop', work: p.work } : { kind: 'pan-end' };
		}
		if (cancelled || at - p.at >= this.limits.clickMs) return { kind: 'none' };
		if (!p.work) {
			this.lastClick = null;
			return { kind: 'deselect' };
		}
		if (p.ctrl) {
			this.lastClick = null;
			return { kind: 'open-tab', work: p.work };
		}
		const last = this.lastClick;
		if (last && last.work === p.work && p.at - last.at <= this.limits.doubleMs) {
			this.lastClick = null;
			return { kind: 'open', work: p.work };
		}
		this.lastClick = { work: p.work, at };
		return { kind: 'select', work: p.work };
	}
}
