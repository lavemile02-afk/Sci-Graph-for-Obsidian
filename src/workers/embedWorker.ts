/**
 * Entry point of the embedding worker, bundled on its own by esbuild and embedded in main.js as text
 * (see esbuild.config.mjs and `embedRunner.ts`). The model's weights never are: they are sent to it.
 */
import { EmbedCore } from './embedCore';
import type { EmbedRequest } from './embedProtocol';

const scope = self as unknown as {
	postMessage(message: unknown, transfer: Transferable[]): void;
	onmessage: ((event: MessageEvent<EmbedRequest>) => void) | null;
};

const core = new EmbedCore();

scope.onmessage = (event) => {
	const response = core.handle(event.data);
	scope.postMessage(response, response.ok && response.vectors ? [response.vectors.buffer] : []);
};
