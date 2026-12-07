// The trial of Hayagriva: size, loading time, time per reference, and fidelity.
//
//   cargo build --release --target wasm32-unknown-unknown   (in engine)
//   wasm-bindgen --target web --out-dir engine/pkg <the .wasm>
// then delete the "tslint:disable" and "eslint-disable" lines of the two .d.ts files: the plugin directory refuses them.
//   node engine/measure.mjs
//
// Fidelity is measured against data/apa-reference-samples/ when it exists:
//   references.json   the references, as CSL-JSON exported from Zotero
//   bibliography.txt  the same references as Zotero writes them in APA 7, one per line
// Otherwise, an indicative comparison with the Citation property of the notes of
// vault-copy/Documents, which is not the criterion of the protocol. Only aggregates
// reach the report; the differences, one by one, go to bench/hayagriva-private/.
import esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { engineAssets } from '../scripts/engine-assets.mjs';

await esbuild.build({ entryPoints: { engine: 'src/bench/engine.ts' }, outdir: '.bench-build', bundle: true, platform: 'node', format: 'esm', outExtension: { '.js': '.mjs' }, alias: { obsidian: './test/obsidian-stub.ts' }, plugins: [engineAssets], define: { 'import.meta.url': '""' }, loader: { '.gz': 'base64' }, logLevel: 'warning' });
const helpers = await import(pathToFileURL(resolve('.bench-build/engine.mjs')).href);
rmSync('.bench-build', { recursive: true, force: true });
const HERE = 'engine';
const WASM = process.argv.includes('--wasm') ? process.argv[process.argv.indexOf('--wasm') + 1] : `${HERE}/pkg/sci_graph_references_bg.wasm`;
const CSL = `${HERE}/csl`;
const REPORT = 'bench/REPORT.md';
const CITEPROC = 'C:/Dev/sci-graph-citeproc/render.cjs';
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;
const gz = (buf) => gzipSync(buf, { level: 9 });
const b64 = (buf) => Math.ceil(buf.length / 3) * 4;

// ----- Size -----
const wasm = readFileSync(WASM);
const glue = readFileSync(`${HERE}/pkg/sci_graph_references.js`);
const style = readFileSync(`${CSL}/apa.csl`);
const en = readFileSync(`${CSL}/locales-en-US.xml`);
const frCa = readFileSync(`${CSL}/locales-fr-CA.xml`);
const frFr = readFileSync(`${CSL}/locales-fr-FR.xml`);
const data = Buffer.concat([style, en, frCa, frFr]);

// What main.js would really gain: the same bundling as the plugin, minified.
const bundle = await esbuild.build({
	stdin: {
		contents: `import init from './pkg/sci_graph_references.js';
import wasm from 'virtual:wasm';
import style from 'virtual:csl';
globalThis.keep = [init, wasm, style];`,
		resolveDir: HERE,
	},
	bundle: true,
	write: false,
	minify: true,
	format: 'cjs',
	target: 'es2021',
	plugins: [{
		name: 'virtual',
		setup(build) {
			build.onResolve({ filter: /^virtual:/ }, (a) => ({ path: a.path, namespace: 'virtual' }));
			build.onLoad({ filter: /.*/, namespace: 'virtual' }, (a) => ({
				contents: gz(a.path === 'virtual:wasm' ? wasm : data).toString('base64'),
				loader: 'text',
			}));
		},
	}],
});
const sizes = {
	wasm: wasm.length,
	wasmGzip: gz(wasm).length,
	glue: glue.length,
	csl: data.length,
	cslGzip: gz(data).length,
	addedEngineOnly: b64(gz(wasm)) + glue.length,
	added: bundle.outputFiles[0].contents.length,
};

// ----- Time -----
const { initSync, Engine } = await import(pathToFileURL(`${HERE}/pkg/sci_graph_references.js`).href);
const locales = [en.toString(), frCa.toString(), frFr.toString()];
const coldRuns = Array.from({ length: 7 }, () => JSON.parse(execFileSync(process.execPath, [`${HERE}/cold-start.mjs`], { encoding: 'utf8' })));
const cold = (key) => median(coldRuns.map((r) => r[key]));
initSync({ module: wasm });
const engine = new Engine(readFileSync(`${CSL}/apa-sci-graph.csl`, 'utf8'), locales);
const render = (items) => helpers.renderReferences({ format: (i, l) => engine.format(i, l) }, items, 'en-US');
const synthetic = (n) => Array.from({ length: n }, (_, i) => ({
	id: `r${i}`,
	type: 'article-journal',
	title: `Hydrology of a restored peatland, part ${i}`,
	author: [{ family: `Price${i}`, given: 'J. S.' }, { family: 'Rochefort', given: 'L.' }],
	issued: { 'date-parts': [[1990 + (i % 30)]] },
	'container-title': 'Journal of Hydrology',
	volume: String(i + 1),
	page: '10-20',
	DOI: `10.1000/test.${i}`,
}));
const perReference = {};
for (const n of [1, 100, 1000]) {
	const items = JSON.stringify(synthetic(n));
	const times = [];
	for (let i = 0; i < (n === 1000 ? 3 : 15); i++) {
		const start = performance.now();
		engine.format(items, 'en-US');
		times.push(performance.now() - start);
	}
	perReference[n] = median(times);
}

// ----- Fidelity -----
const normalize = (s) => s.replace(/[_*]/g, '').replace(/ /g, ' ').replace(/[‐‑]/g, '-').replace(/\s+/g, ' ').trim();
const asciiFold = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Where a rendering first differs from the expected text, and what kind of difference it is. */
function classify(got, want) {
	if (got === want) return 'identical';
	if (got.toLowerCase() === want.toLowerCase()) return 'capitalization only';
	if (asciiFold(got) === asciiFold(want)) return 'punctuation only';
	const authorsEnd = want.search(/\(\d{4}[a-z]?\)|\(s\.d\.\)|\(n\.d\.\)/);
	let at = 0;
	while (at < got.length && got[at] === want[at]) at++;
	if (authorsEnd > 0 && at < authorsEnd) return 'authors';
	if (/https?:|doi/i.test(want.slice(Math.max(0, at - 12), at + 12)) || /https?:|doi/i.test(got.slice(Math.max(0, at - 12), at + 12))) return 'DOI or URL';
	return 'title, container or locator';
}

/** Each expected text with its closest rendering, by the words they share. */
function pair(renderings, expected) {
	const bag = (s) => new Set(asciiFold(s).split(' '));
	const bags = renderings.map((r) => ({ r, words: bag(r.reference) }));
	return expected.map((want) => {
		const words = bag(want);
		let best = null;
		let score = -1;
		for (const b of bags) {
			let shared = 0;
			for (const w of words) if (b.words.has(w)) shared++;
			const s = shared / (words.size + b.words.size - shared || 1);
			if (s > score) {
				score = s;
				best = b.r;
			}
		}
		return { want, got: best };
	});
}

function summary(pairs) {
	const counts = {};
	for (const { want, got } of pairs) {
		const kind = classify(normalize(got?.reference ?? ''), normalize(want));
		counts[kind] = (counts[kind] ?? 0) + 1;
	}
	return counts;
}

const SAMPLES = 'data/apa-reference-samples';
let fidelity;
const privateDir = 'bench/hayagriva-private';
mkdirSync(privateDir, { recursive: true });
if (existsSync(`${SAMPLES}/references.json`) && existsSync(`${SAMPLES}/bibliography.txt`)) {
	const items = JSON.parse(readFileSync(`${SAMPLES}/references.json`, 'utf8'));
	const expected = readFileSync(`${SAMPLES}/bibliography.txt`, 'utf8').split(/\r?\n/).filter((l) => l.trim());
	const pairs = pair(await render(items), expected);
	fidelity = { kind: 'zotero', total: expected.length, counts: summary(pairs) };
	writeFileSync(`${privateDir}/differences.json`, JSON.stringify(pairs.filter((p) => normalize(p.got?.reference ?? '') !== normalize(p.want)), null, 1));
} else {
	// As the plugin reads them: the same aliases, the same export.
	const dir = 'vault-copy/Documents';
	const { items, citations } = helpers.itemsOfNotes(readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => ({ path: `Documents/${f}`, text: readFileSync(join(dir, f), 'utf8') })));
	// The notes use the French adaptation for the author list ("et" for ", &"): compared with APA's form.
	const expected = items.map((i) => normalize(citations.get(i.id)).replace(/ et ([^()]*?\(\d{4}[a-z]?\))/, ', & $1'));
	writeFileSync(`${privateDir}/items.json`, JSON.stringify(items));
	// The reference, on the very items the plugin gives the engine: run again whenever they change.
	if (existsSync(CITEPROC)) execFileSync(process.execPath, [CITEPROC, `${privateDir}/items.json`, `${CSL}/apa.csl`, `${CSL}/locales-en-US.xml`, `${privateDir}/reference-rendering.json`], { stdio: 'ignore' });
	const rendered = await render(items);
	const pairs = pair(rendered, expected);
	fidelity = { kind: 'vault', total: expected.length, counts: summary(pairs) };
	// The reference rendering, made outside this repository from items.json (see WORKLOG.md).
	const referenceFile = `${privateDir}/reference-rendering.json`;
	if (existsSync(referenceFile)) {
		const reference = JSON.parse(readFileSync(referenceFile, 'utf8'));
		const compared = rendered.map((r) => ({ want: reference.items[r.id]?.reference ?? '', got: r, wantCitation: reference.items[r.id]?.citation ?? '' }));
		fidelity.reference = {
			tool: reference.tool,
			total: compared.length,
			counts: summary(compared),
			citations: compared.filter((c) => normalize(c.got.citation) === normalize(c.wantCitation)).length,
		};
		writeFileSync(`${privateDir}/reference-differences.json`, JSON.stringify(compared.filter((c) => normalize(c.got.reference) !== normalize(c.want)), null, 1));
	}
	writeFileSync(`${privateDir}/differences.json`, JSON.stringify(pairs.filter((p) => normalize(p.got?.reference ?? '') !== normalize(p.want)), null, 1));
}

// ----- Report -----
const revisions = JSON.parse(readFileSync(`${CSL}/REVISIONS.json`, 'utf8'));
const table = Object.entries(fidelity.counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} | ${((100 * v) / fidelity.total).toFixed(1)} % |`).join('\n');
const referenceTable = fidelity.reference
	? `**Fidelity against ${fidelity.reference.tool}, the processor Zotero uses, on the same CSL-JSON (${fidelity.reference.total} references rebuilt from the notes; criterion: at least 95 % identical).** It was run as a local measuring tool, outside this repository. Same in-text citation: ${fidelity.reference.citations} of ${fidelity.reference.total}.

| Result | References | Share |
|---|---:|---:|
${Object.entries(fidelity.reference.counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} | ${((100 * v) / fidelity.reference.total).toFixed(1)} % |`).join('\n')}

`
	: '';
const section = `## Reference engine: Hayagriva

Command: \`node engine/measure.mjs\` (Node ${process.version}, Hayagriva 0.10.1, styles ${revisions.styles.slice(0, 7)}, locales ${revisions.locales.slice(0, 7)}).

| Size | Bytes |
|---|---:|
| WebAssembly, raw | ${mb(sizes.wasm)} |
| WebAssembly, gzip | ${mb(sizes.wasmGzip)} |
| JavaScript glue | ${(sizes.glue / 1024).toFixed(1)} KB |
| APA style and en-US, fr-CA, fr-FR locales, raw | ${(sizes.csl / 1024).toFixed(1)} KB |
| The same, gzip | ${(sizes.cslGzip / 1024).toFixed(1)} KB |
| **Added to \`main.js\`: engine alone (gzip + base64)** | **${mb(sizes.addedEngineOnly)}** |
| **Added to \`main.js\`: engine, APA and three locales** | **${mb(sizes.added)}** |

| Time (median) | ms |
|---|---:|
| Cold start, in a new process: decompressing and compiling | ${cold('compile').toFixed(1)} |
| Cold start: parsing the APA style and three locales | ${cold('parse').toFixed(1)} |
| Cold start: the first reference | ${cold('first').toFixed(1)} |
| **Cold start, in all** | **${cold('total').toFixed(1)}** |
| Formatting 1 reference | ${perReference[1].toFixed(2)} |
| Formatting 100 references, as one list | ${perReference[100].toFixed(1)} (${(perReference[100] / 100).toFixed(2)} per reference) |
| Formatting 1,000 references, as one list | ${perReference[1000].toFixed(0)} (${(perReference[1000] / 1000).toFixed(2)} per reference) |

${referenceTable}${fidelity.kind === 'zotero' ? `Fidelity against Zotero's APA 7 output, ${fidelity.total} references (criterion: at least 95 % identical):` : `Comparison with the \`Citation\` property of ${fidelity.total} notes of the vault, rebuilt from their other properties (old keys, simple values, so less information than Zotero's CSL-JSON; the notes' French adaptation of the author list is brought back to APA's form before comparing).`}

| Result | References | Share |
|---|---:|---:|
${table}

Limits: times are from Node, one machine, unloaded; the size assumes the style and locales stay in \`main.js\`.
`;
mkdirSync('bench', { recursive: true });
const before = existsSync(REPORT) ? readFileSync(REPORT, 'utf8') : '# Benchmarks\n\nEach section is rewritten by its command. Only aggregates reach this file.\n';
const start = before.indexOf('## Reference engine: Hayagriva');
const end = start < 0 ? -1 : before.indexOf('\n## ', start + 5);
const after = start < 0 ? `${before.trimEnd()}\n\n${section}` : `${before.slice(0, start)}${section}${end < 0 ? '' : before.slice(end + 1)}`;
writeFileSync(REPORT, after);
console.log(section);
