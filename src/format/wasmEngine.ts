import { Engine, initSync } from '../../engine/pkg/sci_graph_references';
import cslPacked from 'engine-assets:csl';
import wasmPacked from 'engine-assets:wasm';
import type { RawEngine } from './references';

/**
 * The compiled reference engine, started the first time it is needed: it adds
 * about 50 ms, which an opening should not pay for. No Obsidian here.
 */

interface BundledCsl {
	style: string;
	locales: Record<string, string>;
}

async function unpack(base64: string): Promise<Uint8Array> {
	const packed = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
	const stream = new Blob([packed as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

let started = false;
let csl: BundledCsl | null = null;

/** An engine for a style; without one, the bundled APA 7. Throws if the style cannot be read. */
export async function startEngine(style?: string): Promise<RawEngine> {
	if (!started) {
		initSync({ module: (await unpack(wasmPacked)) as BufferSource });
		started = true;
	}
	csl ??= JSON.parse(new TextDecoder().decode(await unpack(cslPacked))) as BundledCsl;
	const engine = new Engine(style ?? csl.style, Object.values(csl.locales));
	return { format: (items, locale) => engine.format(items, locale) };
}
