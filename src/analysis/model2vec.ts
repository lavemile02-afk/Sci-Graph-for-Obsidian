
/**
 * model2vec static embeddings (https://github.com/MinishLab/model2vec), read
 * here without any downloaded code: the weights (a `model.safetensors` file:
 * one vector per token) and the vocabulary (`tokenizer.json`, a WordPiece
 * tokenizer as BERT's). A text's vector is the mean of its tokens' vectors,
 * scaled to length 1, as model2vec does (tokens without special tokens, the
 * unknown token dropped, at most 512 tokens).
 *
 * No Obsidian or Pixi here.
 */

/** One tensor of a safetensors file. */
export interface Tensor {
	dtype: string;
	shape: number[];
	data: Float32Array;
}

/** Half precision to single. */
function halfToFloat(h: number): number {
	const sign = h & 0x8000 ? -1 : 1;
	const exponent = (h >> 10) & 0x1f;
	const fraction = h & 0x3ff;
	if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
	if (exponent === 31) return fraction ? NaN : sign * Infinity;
	return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/**
 * The tensors of a safetensors file (https://github.com/huggingface/safetensors):
 * 8 bytes of header length (little endian), a JSON header (name → dtype,
 * shape, byte offsets), then the data. F32, F16 and BF16 are read, as single precision.
 */
export function readSafetensors(bytes: Uint8Array): Map<string, Tensor> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const headerLength = Number(view.getBigUint64(0, true));
	const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLength))) as Record<string, { dtype: string; shape: number[]; data_offsets: [number, number] } | Record<string, string>>;
	const start = 8 + headerLength;
	const out = new Map<string, Tensor>();
	for (const [name, info] of Object.entries(header)) {
		if (name === '__metadata__') continue;
		const { dtype, shape, data_offsets: offsets } = info as { dtype: string; shape: number[]; data_offsets: [number, number] };
		const [from, to] = offsets;
		const count = shape.reduce((a, b) => a * b, 1);
		const data = new Float32Array(count);
		const base = start + from;
		if (dtype === 'F32') {
			for (let i = 0; i < count; i++) data[i] = view.getFloat32(base + 4 * i, true);
		} else if (dtype === 'F16') {
			for (let i = 0; i < count; i++) data[i] = halfToFloat(view.getUint16(base + 2 * i, true));
		} else if (dtype === 'BF16') {
			const word = new DataView(new ArrayBuffer(4));
			for (let i = 0; i < count; i++) {
				word.setUint32(0, view.getUint16(base + 2 * i, true) << 16);
				data[i] = word.getFloat32(0);
			}
		} else {
			throw new Error(`safetensors: tensor ${name} is of type ${dtype}, which is not read`);
		}
		if (to - from !== count * (dtype === 'F32' ? 4 : 2)) throw new Error(`safetensors: tensor ${name} has a wrong size`);
		out.set(name, { dtype, shape, data });
	}
	return out;
}

/** BERT's WordPiece tokenizer, from a `tokenizer.json` of Hugging Face's tokenizers. */
export interface WordPiece {
	vocab: Map<string, number>;
	unk: number | null;
	prefix: string;
	maxChars: number;
	lowercase: boolean;
	stripAccents: boolean;
}

interface TokenizerJson {
	normalizer?: { type?: string; lowercase?: boolean; strip_accents?: boolean | null } | null;
	model?: { type?: string; vocab?: Record<string, number>; unk_token?: string; continuing_subword_prefix?: string; max_input_chars_per_word?: number };
}

export function readTokenizer(json: string): WordPiece {
	const data = JSON.parse(json) as TokenizerJson;
	const model = data.model;
	if (!model || model.type !== 'WordPiece' || !model.vocab) throw new Error(`tokenizer.json: a WordPiece tokenizer was expected (found ${model?.type ?? 'none'})`);
	const vocab = new Map(Object.entries(model.vocab));
	const lowercase = data.normalizer?.lowercase ?? true;
	return {
		vocab,
		unk: vocab.get(model.unk_token ?? '[UNK]') ?? null,
		prefix: model.continuing_subword_prefix ?? '##',
		maxChars: model.max_input_chars_per_word ?? 100,
		lowercase,
		// BERT strips accents when lowercasing, unless told otherwise.
		stripAccents: data.normalizer?.strip_accents ?? lowercase,
	};
}

/** Punctuation as BERT splits it: ASCII symbols and Unicode punctuation. */
const PUNCTUATION = /[!-/:-@[-`{-~\p{P}]/u;

/** BERT's normalization and pre-tokenization: clean, lowercase, without accents, split on spaces and punctuation. */
export function preTokenize(text: string, t: Pick<WordPiece, 'lowercase' | 'stripAccents'>): string[] {
	// As the tokenizers library cleans: every "other" character is dropped (controls, format and private-use ones,
	// like the glyph some converters leave after a trademark name), except tab and line ends, which are spaces.
	let s = text.replace(/[\p{C}\uFFFD]/gu, (c) => (c === '\t' || c === '\n' || c === '\r' ? ' ' : ''));
	// Chinese characters stand alone, as BERT does.
	s = s.replace(/[一-鿿㐀-䶿豈-﫿]/g, (c) => ` ${c} `);
	if (t.lowercase) s = s.toLowerCase();
	if (t.stripAccents) s = s.normalize('NFD').replace(/\p{Mn}/gu, '');
	const out: string[] = [];
	for (const word of s.split(/\s+/)) {
		if (!word) continue;
		let current = '';
		for (const ch of word) {
			if (PUNCTUATION.test(ch)) {
				if (current) out.push(current);
				out.push(ch);
				current = '';
			} else current += ch;
		}
		if (current) out.push(current);
	}
	return out;
}

/** The token ids of a text (greedy longest match, as WordPiece does), without special tokens. */
export function tokenIds(text: string, t: WordPiece, maxTokens = 512): number[] {
	const ids: number[] = [];
	for (const word of preTokenize(text, t)) {
		if (ids.length >= maxTokens) break;
		const chars = [...word];
		if (chars.length > t.maxChars) {
			if (t.unk !== null) ids.push(t.unk);
			continue;
		}
		const pieces: number[] = [];
		let start = 0;
		let bad = false;
		while (start < chars.length) {
			let end = chars.length;
			let found: number | undefined;
			while (start < end) {
				const piece = (start > 0 ? t.prefix : '') + chars.slice(start, end).join('');
				found = t.vocab.get(piece);
				if (found !== undefined) break;
				end--;
			}
			if (found === undefined) {
				bad = true;
				break;
			}
			pieces.push(found);
			start = end;
		}
		if (bad) {
			if (t.unk !== null) ids.push(t.unk);
		} else ids.push(...pieces);
	}
	return ids.slice(0, maxTokens);
}

/** A model2vec model: the token vectors (rows of `dims`), optional per-token weights, and the tokenizer. */
export interface StaticModel {
	embeddings: Float32Array;
	dims: number;
	weights: Float32Array | null;
	tokenizer: WordPiece;
	normalize: boolean;
}

/** A model from its files: `model.safetensors` (tensor "embeddings", optional "weights") and `tokenizer.json`. */
export function readStaticModel(safetensors: Uint8Array, tokenizerJson: string, normalize = true): StaticModel {
	const tensors = readSafetensors(safetensors);
	const embeddings = tensors.get('embeddings') ?? [...tensors.values()].find((t) => t.shape.length === 2);
	if (!embeddings || embeddings.shape.length !== 2) throw new Error('model.safetensors: no embeddings tensor');
	const weights = tensors.get('weights');
	return { embeddings: embeddings.data, dims: embeddings.shape[1] ?? 0, weights: weights?.data ?? null, tokenizer: readTokenizer(tokenizerJson), normalize };
}

/** A text's vector: the mean of its tokens' vectors (the unknown token dropped), of length 1; null without any known token. */
export function encode(model: StaticModel, text: string): Float32Array | null {
	const ids = tokenIds(text, model.tokenizer).filter((id) => id !== model.tokenizer.unk);
	const rows = model.embeddings.length / Math.max(1, model.dims);
	const out = new Float32Array(model.dims);
	let total = 0;
	for (const id of ids) {
		if (id < 0 || id >= rows) continue;
		const w = model.weights ? (model.weights[id] ?? 1) : 1;
		const base = id * model.dims;
		for (let j = 0; j < model.dims; j++) out[j] = (out[j] ?? 0) + w * (model.embeddings[base + j] ?? 0);
		total += w;
	}
	if (total === 0) return null;
	let norm = 0;
	for (let j = 0; j < model.dims; j++) {
		out[j] = (out[j] ?? 0) / total;
		norm += (out[j] ?? 0) ** 2;
	}
	if (norm === 0) return null;
	// Vectors are compared by direction: the vector is of length 1 whatever `normalize` says.
	norm = Math.sqrt(norm);
	for (let j = 0; j < model.dims; j++) out[j] = (out[j] ?? 0) / norm;
	return out;
}
