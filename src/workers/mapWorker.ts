/**
 * Entry point of the map worker, bundled on its own by esbuild and embedded in main.js as text (see
 * esbuild.config.mjs and `mapRunner.ts`). Cancelling is done by stopping the worker, so nothing is listened for here.
 */
import { boxOf, bundleEdges, selectEdges } from '../analysis/edgeBundles';
import { computeFullMap } from '../analysis/mapCompute';
import { orderedLinks } from '../analysis/mapStrings';
import type { MapRequest, MapResponse } from './mapProtocol';

const scope = self as unknown as {
	postMessage(message: MapResponse, transfer?: Transferable[]): void;
	onmessage: ((event: MessageEvent<MapRequest>) => void) | null;
};

const progress = (stage: string, share: number): void => scope.postMessage({ type: 'progress', stage, share });

async function answer(request: MapRequest): Promise<MapResponse> {
	if (request.type === 'compute') return { type: 'done', output: await computeFullMap(request.job, { progress }) };
	const { positions, links } = request;
	if (request.type === 'order') return { type: 'ordered', order: selectEdges(positions, orderedLinks(links), Infinity, boxOf(positions)) };
	return { type: 'bundled', bundles: await bundleEdges(positions, orderedLinks(links), { progress: (share) => progress('Bundling the citations', share) }) };
}

scope.onmessage = (event) => {
	answer(event.data).then(
		(response) => scope.postMessage(response),
		(error: unknown) => scope.postMessage({ type: 'error', error: error instanceof Error ? error.message : String(error) }),
	);
};
