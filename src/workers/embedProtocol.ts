/** What the main thread and the embedding workers say to each other. No Obsidian here. */

/** The bytes of a model's files, by file name (`EmbedModel.files`). */
export type ModelBytes = Record<string, ArrayBuffer>;

export type EmbedRequest =
	| { id: number; type: 'keys'; modelKey: string; texts: string[] }
	| { id: number; type: 'load'; files: ModelBytes }
	| { id: number; type: 'embed'; modelKey: string; texts: string[] };

export type EmbedResponse =
	| { id: number; ok: true; keys?: string[]; dims?: number; vectors?: Float32Array }
	| { id: number; ok: false; error: string };
