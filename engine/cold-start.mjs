// One cold start, for measure.mjs, in a process of its own: decompressing, compiling,
// parsing the style and its locales, and the first reference. Prints the milliseconds.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const HERE = 'engine';
const zipped = gzipSync(readFileSync(`${HERE}/pkg/sci_graph_references_bg.wasm`), { level: 9 });
const { initSync, Engine } = await import(pathToFileURL(`${HERE}/pkg/sci_graph_references.js`).href);
const read = (f) => readFileSync(`${HERE}/csl/${f}`, 'utf8');
const style = read('apa.csl');
const locales = [read('locales-en-US.xml'), read('locales-fr-CA.xml'), read('locales-fr-FR.xml')];
const item = JSON.stringify([{ id: 'a', type: 'article-journal', title: 'A title', author: [{ family: 'Price', given: 'J. S.' }], issued: { 'date-parts': [[2003]] }, 'container-title': 'A journal', volume: '1', page: '1-2' }]);

const start = performance.now();
initSync({ module: gunzipSync(zipped) });
const compiled = performance.now();
const engine = new Engine(style, locales);
const parsed = performance.now();
engine.format(item, 'en-US');
const first = performance.now();
console.log(JSON.stringify({ compile: compiled - start, parse: parsed - compiled, first: first - parsed, total: first - start }));
