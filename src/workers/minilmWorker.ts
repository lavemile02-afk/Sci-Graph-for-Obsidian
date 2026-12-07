/**
 * Entry point of the multilingual model's embedding worker, bundled on its own by esbuild with ONNX Runtime Web and
 * embedded in main.js as text (see esbuild.config.mjs and `embedRunner.ts`): the library runs here only, never in
 * Obsidian's window. The model, its tokenizer and the runtime's binary are sent to it.
 */
import { ONNX_FILE, TOKENIZER_FILE, WASM_FILE } from '../analysis/embedModel';
import { textKey } from '../core/sha256';
import { answerKeys, failure } from './embedCore';
import type { EmbedRequest, EmbedResponse } from './embedProtocol';
import { MiniLM } from './minilmCore';

const scope = self as unknown as {
	postMessage(message: unknown, transfer: Transferable[]): void;
	onmessage: ((event: MessageEvent<EmbedRequest>) => void) | null;
};

let model: MiniLM | null = null;

async function handle(request: EmbedRequest): Promise<EmbedResponse> {
	try {
		const keys = answerKeys(request);
		if (keys) return keys;
		if (request.type === 'load') {
			const { files } = request;
			model = await MiniLM.load(new Uint8Array(files[ONNX_FILE] as ArrayBuffer), new TextDecoder().decode(files[TOKENIZER_FILE]), files[WASM_FILE] as ArrayBuffer);
			return { id: request.id, ok: true, dims: model.dims };
		}
		if (!model || request.type !== 'embed') throw new Error('The embedding model is not loaded.');
		const vectors = await model.embed(request.texts);
		return { id: request.id, ok: true, keys: request.texts.map((t) => textKey(request.modelKey, t)), dims: model.dims, vectors };
	} catch (error) {
		return failure(request.id, error);
	}
}

// One request at a time, in order: the runner waits for each answer before it sends the next batch to this worker.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event) => {
	queue = queue.then(async () => {
		const response = await handle(event.data);
		scope.postMessage(response, response.ok && response.vectors ? [response.vectors.buffer] : []);
	});
};
