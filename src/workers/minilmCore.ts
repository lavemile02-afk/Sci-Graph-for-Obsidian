import * as ort from 'onnxruntime-web/wasm';
import { readUnigram, tokenIds, Unigram } from '../analysis/unigram';

/**
 * The multilingual model (paraphrase-multilingual-MiniLM-L12-v2, Int8 ONNX) run by ONNX Runtime Web on its WASM
 * backend, one thread: the texts cut by its tokenizer to 128 tokens, the last hidden states averaged over the tokens
 * (sentence-transformers' mean pooling for this model), then brought to length 1. Runs in the multilingual embedding
 * worker, and in Node for the parity script. No Obsidian here.
 */

export const MAX_TOKENS = 128;

export class MiniLM {
	readonly dims = 384;

	private constructor(private readonly session: ort.InferenceSession, private readonly tokenizer: Unigram) {}

	/** `wasm` is the runtime's binary, downloaded with the model: the library fetches nothing itself. */
	static async load(model: Uint8Array, tokenizerJson: string, wasm: ArrayBuffer): Promise<MiniLM> {
		ort.env.wasm.wasmBinary = wasm;
		// Obsidian is not cross-origin isolated (no shared memory), and the plugin runs the library in its own workers.
		ort.env.wasm.numThreads = 1;
		ort.env.wasm.proxy = false;
		const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
		return new MiniLM(session, readUnigram(tokenizerJson));
	}

	/** The ids the model reads for a text (for the parity script and the measures). */
	ids(text: string): number[] {
		return tokenIds(this.tokenizer, text, MAX_TOKENS);
	}

	/**
	 * A row of `dims` numbers of length 1 per text. One text per run: the Int8 model quantizes its activations over the
	 * whole input, so texts run together would change each other's vectors, and a cached vector must depend on its text
	 * alone. On one WASM thread it is not slower (no padding).
	 */
	async embed(texts: string[]): Promise<Float32Array> {
		const out = new Float32Array(texts.length * this.dims);
		for (const [i, text] of texts.entries()) {
			const ids = this.ids(text);
			const shape = [1, ids.length];
			const tensor = (values: (id: number) => bigint): ort.Tensor => new ort.Tensor('int64', BigInt64Array.from(ids, values), shape);
			const result = await this.session.run({ input_ids: tensor(BigInt), attention_mask: tensor(() => 1n), token_type_ids: tensor(() => 0n) });
			const hidden = (result.last_hidden_state as ort.Tensor).data as Float32Array;
			const v = out.subarray(i * this.dims, (i + 1) * this.dims);
			for (let j = 0; j < ids.length; j++) for (let d = 0; d < this.dims; d++) v[d] = (v[d] as number) + (hidden[j * this.dims + d] as number);
			let norm = 0;
			for (let d = 0; d < this.dims; d++) norm += (v[d] as number) ** 2;
			// Dividing by the number of tokens would not change the direction: only the length is set.
			norm = Math.sqrt(norm) || 1;
			for (let d = 0; d < this.dims; d++) v[d] = (v[d] as number) / norm;
		}
		return out;
	}
}
