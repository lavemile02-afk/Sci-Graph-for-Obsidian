/**
 * How many works may arrive or leave at each frame, starting from about 100 a second. It goes
 * down only when the arrivals themselves make the frame slow: when drawing the works already
 * visible is what costs, fewer arrivals would change nothing but the wait. No Obsidian here.
 */

const START_RATE = 100;
const MIN_RATE = 20;
const MAX_RATE = 4000;
/** Above this frame time (ms) the window is struggling. */
const SLOW_FRAME = 30;
const FAST_FRAME = 22;
/** The arrivals are the cause of a slow frame when they take at least this share of it. */
const CAUSE_SHARE = 0.25;
/** Under this share they cost nothing that matters, however slow the frame is. */
const SMALL_SHARE = 0.1;
/** A frame this long is no measure: the window was hidden, or a menu held it. */
const IGNORED_FRAME = 1000;
const SMOOTHING = 0.1;

export class AdaptiveBudget {
	rate = START_RATE;
	private lastAt: number | null = null;
	private owed = 0;
	private frame = FAST_FRAME;
	private cost = 0;

	/** What the arrivals of the last frame took, in ms. */
	took(ms: number): void {
		this.cost += (ms - this.cost) * SMOOTHING;
	}

	/** The works allowed for the frame drawn at `now` (ms). */
	take(now: number): number {
		const elapsed = this.lastAt === null ? 0 : now - this.lastAt;
		this.lastAt = now;
		if (elapsed <= 0 || elapsed > IGNORED_FRAME) return elapsed > 0 ? 1 : Math.ceil(this.rate / 60);
		this.frame += (elapsed - this.frame) * SMOOTHING;
		const share = this.cost / this.frame;
		if (this.frame > SLOW_FRAME && share >= CAUSE_SHARE) this.rate = Math.max(MIN_RATE, this.rate * 0.95);
		else if (this.frame < FAST_FRAME || share < SMALL_SHARE) this.rate = Math.min(MAX_RATE, this.rate * 1.04);
		this.owed += (this.rate * elapsed) / 1000;
		const whole = Math.floor(this.owed);
		this.owed -= whole;
		return whole;
	}

	/** The queue is empty: the next one starts a fresh count of time, with what was learned of the window. */
	rest(): void {
		this.lastAt = null;
		this.owed = 0;
		this.cost = 0;
	}
}
