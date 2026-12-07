/**
 * Keeps a costly step of the frame to a share of the time: after a step that took `ms`, the
 * frames rest for `REST_FACTOR` times as long before it runs again. No Obsidian here.
 */

/** The step takes a fifth of the time at most. */
const REST_FACTOR = 4;

export class Pacer {
	private until = 0;

	/** Whether the step may run at `now` (ms). */
	due(now: number): boolean {
		return now >= this.until;
	}

	/** The step that began at `started` just ended. */
	done(started: number, now: number): void {
		this.until = now + (now - started) * REST_FACTOR;
	}
}
