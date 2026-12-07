import workerCode from 'map-worker:code';
import type { Bundles } from '../analysis/edgeBundles';
import type { MapPort } from '../analysis/mapService';
import type { MapJob, MapOutput } from '../analysis/mapCompute';
import type { LinkRows } from '../analysis/mapStrings';
import type { MapRequest, MapResponse } from './mapProtocol';

/** Runs the map's computation in a web worker, started for each job and stopped when it ends or is cancelled. */
export class MapRunner implements MapPort {
	private worker: Worker | null = null;
	private stop: ((error: Error) => void) | null = null;

	compute(job: MapJob, onProgress: (stage: string, share: number) => void): Promise<MapOutput> {
		return this.run<MapOutput>({ type: 'compute', job }, onProgress);
	}

	bundle(positions: Float32Array, links: LinkRows, onProgress: (stage: string, share: number) => void): Promise<Bundles> {
		return this.run<Bundles>({ type: 'bundle', positions, links }, onProgress);
	}

	order(positions: Float32Array, links: LinkRows): Promise<Uint32Array> {
		return this.run<Uint32Array>({ type: 'order', positions, links }, () => undefined);
	}

	private run<T>(request: MapRequest, onProgress: (stage: string, share: number) => void): Promise<T> {
		if (this.worker) return Promise.reject(new Error('The map is already being computed.'));
		const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
		const worker = new Worker(url);
		this.worker = worker;
		return new Promise<T>((resolve, reject) => {
			const end = (error: Error | null, result?: T): void => {
				worker.terminate();
				URL.revokeObjectURL(url);
				this.worker = this.stop = null;
				if (error) reject(error);
				else resolve(result as T);
			};
			this.stop = end;
			worker.onmessage = (event: MessageEvent<MapResponse>) => {
				const r = event.data;
				if (r.type === 'progress') onProgress(r.stage, r.share);
				else if (r.type === 'done') end(null, r.output as T);
				else if (r.type === 'bundled') end(null, r.bundles as T);
				else if (r.type === 'ordered') end(null, r.order as T);
				else end(new Error(r.error));
			};
			worker.onerror = (event) => {
				event.preventDefault();
				end(new Error(event.message || 'The map worker failed.'));
			};
			worker.postMessage(request);
		});
	}

	cancel(): void {
		this.stop?.(new Error('cancelled'));
	}
}
