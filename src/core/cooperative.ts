/**
 * Giving the hand back during long computations. A message, not a timer:
 * timers are slowed down to once a second or less while Obsidian's window is
 * in the background. No Obsidian here (MessageChannel exists in Node too).
 */

/** Waits for the next turn of the event loop. */
export function pause(): Promise<void> {
	return new Promise<void>((resolve) => {
		const channel = new MessageChannel();
		channel.port1.onmessage = () => {
			channel.port1.close();
			resolve();
		};
		channel.port2.postMessage(null);
	});
}

/** A pause taken only once `ms` of work went by since the last one: cheap to call in a loop. */
export function breather(ms = 30): () => Promise<void> {
	let last = performance.now();
	return async () => {
		if (performance.now() - last < ms) return;
		await pause();
		last = performance.now();
	};
}
