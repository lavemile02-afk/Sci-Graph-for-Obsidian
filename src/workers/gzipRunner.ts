import workerCode from 'gzip-worker:code';
import { gzipLines, textParts } from '../core/snapshot';

/** `gzipLines` off the window's thread, where compressing a large snapshot takes seconds on a laptop. */
export async function gzipInWorker(lines: readonly string[], pause: () => Promise<void> = () => Promise.resolve()): Promise<Uint8Array> {
	const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
	let worker: Worker | null = null;
	try {
		worker = new Worker(url);
		const answer = new Promise<ArrayBuffer>((resolve, reject) => {
			if (!worker) return;
			worker.onmessage = ({ data }: MessageEvent<ArrayBuffer | string>) => (typeof data === 'string' ? reject(new Error(data)) : resolve(data));
			worker.onerror = (event) => {
				event.preventDefault();
				reject(new Error(event.message || 'The compression worker failed.'));
			};
		});
		// A failure while the parts are still being sent is not left unhandled.
		answer.catch(() => undefined);
		for (const part of textParts(lines)) {
			worker.postMessage(part);
			await pause();
		}
		worker.postMessage(null);
		return new Uint8Array(await answer);
	} catch (error) {
		console.warn('Sci-Graph: could not compress in a worker', error);
		return gzipLines(lines, pause);
	} finally {
		worker?.terminate();
		URL.revokeObjectURL(url);
	}
}
