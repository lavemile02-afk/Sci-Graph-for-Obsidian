/**
 * The embedding models the plugin downloads, each pinned to one revision of its repository so that what is fetched
 * is what was checked (size and SHA-256). Format spec 2.1, 5 and 6. No Obsidian here.
 */

export interface ModelFile {
	name: string;
	url: string;
	bytes: number;
	sha256: string;
}

export interface EmbedModel {
	/** What the setting "Model for the map" stores: stable across revisions. */
	id: 'potion' | 'multilingual';
	name: string;
	license: string;
	/** First 8 hex digits of the weights' SHA-256 (spec 2.1). */
	revision: string;
	/** Name of the vector folder and of the passage list, and part of every text's cache key (the model is part of the key). */
	key: string;
	/** `static`: model2vec, read in plain TypeScript; `onnx`: a transformer run by ONNX Runtime Web. */
	kind: 'static' | 'onnx';
	/** Words of a passage at most (spec 5, W8): a transformer reads only its first 128 tokens. */
	passageWords: number;
	/** Whether the work's title is put before each passage (spec 2.4): it would take a short model's few tokens. */
	titled: boolean;
	/**
	 * The search view's mode at opening (bench/REPORT.md, "Measured again"): potion's meaning side follows its words
	 * and its fusion ranks below the words alone, so it starts on words; the multilingual model starts on both.
	 */
	searchMode: 'words' | 'both';
	files: ModelFile[];
}

export const WEIGHTS_FILE = 'model.safetensors';
export const TOKENIZER_FILE = 'tokenizer.json';
export const ONNX_FILE = 'model_quantized.onnx';
export const WASM_FILE = 'ort-wasm-simd-threaded.wasm';

const POTION_BASE = 'https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23';
const MINILM_BASE = 'https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/2c4055b12046f11709e9df2c122e59ffbdc2f900';
/** The runtime's binary, of the exact version of `onnxruntime-web` in package.json: it is not bundled in main.js. */
const RUNTIME_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist';

export const EMBED_MODEL: EmbedModel = {
	id: 'potion',
	name: 'potion-base-8M',
	license: 'MIT',
	revision: 'f65d0f32',
	key: 'potion-base-8m-f65d0f32',
	kind: 'static',
	passageWords: 300,
	titled: true,
	searchMode: 'words',
	files: [
		{ name: WEIGHTS_FILE, url: `${POTION_BASE}/${WEIGHTS_FILE}`, bytes: 30236760, sha256: 'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2' },
		{ name: TOKENIZER_FILE, url: `${POTION_BASE}/${TOKENIZER_FILE}`, bytes: 683666, sha256: 'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50' },
	],
};

export const MULTILINGUAL_MODEL: EmbedModel = {
	id: 'multilingual',
	name: 'paraphrase-multilingual-MiniLM-L12-v2',
	license: 'Apache-2.0 (the runtime ONNX Runtime Web: MIT)',
	revision: '66fc00f5',
	key: 'minilm-l12-int8-66fc00f5',
	kind: 'onnx',
	passageWords: 60,
	titled: false,
	searchMode: 'both',
	files: [
		{ name: ONNX_FILE, url: `${MINILM_BASE}/onnx/${ONNX_FILE}`, bytes: 118308126, sha256: '66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc' },
		{ name: TOKENIZER_FILE, url: `${MINILM_BASE}/${TOKENIZER_FILE}`, bytes: 17082913, sha256: 'b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441' },
		{ name: WASM_FILE, url: `${RUNTIME_BASE}/${WASM_FILE}`, bytes: 14848852, sha256: '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d' },
	],
};

export const MODELS: readonly EmbedModel[] = [EMBED_MODEL, MULTILINGUAL_MODEL];

/** The model of a vector folder or of a map's `model`; null for one this version does not know. */
export const modelOfKey = (key: string): EmbedModel | null => MODELS.find((m) => m.key === key) ?? null;

/** The model a setting names; potion for anything else. */
export const modelOfId = (id: string): EmbedModel => MODELS.find((m) => m.id === id) ?? EMBED_MODEL;

/** The hosts a model's files come from, for the disclosure. */
export const hostsOf = (model: EmbedModel): string[] => [...new Set(model.files.map((f) => new URL(f.url).host))];

/** Size of a model's files, in MB. */
export const megabytesOf = (model: EmbedModel): number => Math.round(model.files.reduce((n, f) => n + f.bytes, 0) / 1e6);

/** Memory one worker of the multilingual model holds, in GB (measured on the owner's corpus: ~740 MB). */
const ONNX_WORKER_GB = 0.75;

/**
 * Workers of the multilingual model on a machine: half the cores, at most 4, and at most a quarter of its memory, at
 * least 1 (8 GB: 2; 16 GB and 8 cores: 4). One worker per WASM thread: Obsidian is not cross-origin isolated, so
 * ONNX Runtime cannot run one worker on several threads with a single copy of the model.
 */
export const onnxWorkerCount = (cores: number, memoryGB: number): number =>
	Math.max(1, Math.min(4, Math.floor(cores / 2), Math.floor((memoryGB / 4) / ONNX_WORKER_GB)));

/** The pieces a file is asked in, so that a download can say how far it is: `requestUrl` tells nothing before the end. */
export const PIECE_BYTES = 2 * 1024 * 1024;

export interface Piece {
	status: number;
	bytes: ArrayBuffer;
}

/** The bytes of a file, asked piece by piece with the HTTP header `Range`; `onBytes` says how many are there. */
export async function downloadInPieces(file: ModelFile, get: (range: string) => Promise<Piece>, onBytes: (got: number) => void): Promise<ArrayBuffer> {
	const out = new Uint8Array(file.bytes);
	for (let at = 0; at < file.bytes; at += PIECE_BYTES) {
		const end = Math.min(at + PIECE_BYTES, file.bytes) - 1;
		const { status, bytes } = await get(`bytes=${at}-${end}`);
		// A server that ignores the range answers with the whole file.
		if (status === 200) {
			onBytes(bytes.byteLength);
			return bytes;
		}
		if (status !== 206 || bytes.byteLength !== end - at + 1) throw new Error(`${new URL(file.url).host} answered ${status} with ${bytes.byteLength} bytes for ${file.name}.`);
		out.set(new Uint8Array(bytes), at);
		onBytes(end + 1);
	}
	return out.buffer;
}

/** Whether downloaded bytes are the file that was pinned: same size and same digest. */
export function fitsFile(file: ModelFile, bytes: number, sha256Hex: string): boolean {
	return bytes === file.bytes && sha256Hex === file.sha256;
}
