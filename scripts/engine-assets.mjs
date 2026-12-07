// The reference engine inside a bundle: the compiled WebAssembly, and the style and locales,
// each as gzip + base64 text. A plugin is a single file.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

// Byte 9 of a gzip header names the system that compressed: set to "unknown", so that main.js is the same
// whether it is built on Windows or on Linux, and a rebuild from the sources matches the released file.
const pack = (buffer) => {
	const packed = gzipSync(buffer, { level: 9 });
	packed[9] = 255;
	return packed.toString('base64');
};

export const engineAssets = {
	name: 'engine-assets',
	setup(build) {
		build.onResolve({ filter: /^engine-assets:/ }, (args) => ({ path: args.path, namespace: 'engine-assets' }));
		build.onLoad({ filter: /.*/, namespace: 'engine-assets' }, (args) => {
			if (args.path === 'engine-assets:wasm') return { contents: pack(readFileSync('engine/pkg/sci_graph_references_bg.wasm')), loader: 'text' };
			const read = (name) => readFileSync(`engine/csl/${name}`, 'utf8');
			const data = { style: read('apa-sci-graph.csl'), locales: { 'en-US': read('locales-en-US.xml'), 'fr-CA': read('locales-fr-CA.xml'), 'fr-FR': read('locales-fr-FR.xml') } };
			return { contents: pack(Buffer.from(JSON.stringify(data))), loader: 'text' };
		});
	},
};
