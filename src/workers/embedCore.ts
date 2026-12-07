import { TOKENIZER_FILE, WEIGHTS_FILE } from '../analysis/embedModel';
import { encode, readStaticModel, StaticModel } from '../analysis/model2vec';
import { textKey } from '../core/sha256';
import type { EmbedRequest, EmbedResponse } from './embedProtocol';

/** The answer to a request every embedding worker answers alike, or null for the ones its model answers. */
export function answerKeys(request: EmbedRequest): EmbedResponse | null {
	return request.type === 'keys' ? { id: request.id, ok: true, keys: request.texts.map((t) => textKey(request.modelKey, t)) } : null;
}

export const failure = (id: number, error: unknown): EmbedResponse => ({ id, ok: false, error: error instanceof Error ? error.message : String(error) });

/**
 * The work of the default model's embedding worker, apart from the messages: keys of texts, loading of the model,
 * vectors of texts. It runs in the worker; the runner runs it in Obsidian when no worker can be started. No Obsidian here.
 */
export class EmbedCore {
	private model: StaticModel | null = null;

	handle(request: EmbedRequest): EmbedResponse {
		try {
			const keys = answerKeys(request);
			if (keys) return keys;
			if (request.type === 'load') {
				this.model = readStaticModel(new Uint8Array(request.files[WEIGHTS_FILE] as ArrayBuffer), new TextDecoder().decode(request.files[TOKENIZER_FILE]));
				return { id: request.id, ok: true, dims: this.model.dims };
			}
			const model = this.model;
			if (!model || request.type !== 'embed') throw new Error('The embedding model is not loaded.');
			const vectors = new Float32Array(request.texts.length * model.dims);
			// A text without any known token has no direction: its row stays zero, and the caller treats it as having no vector.
			request.texts.forEach((text, i) => {
				const v = encode(model, text);
				if (v) vectors.set(v, i * model.dims);
			});
			return { id: request.id, ok: true, keys: request.texts.map((t) => textKey(request.modelKey, t)), dims: model.dims, vectors };
		} catch (error) {
			return failure(request.id, error);
		}
	}
}
