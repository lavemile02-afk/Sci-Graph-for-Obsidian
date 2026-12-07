// Renders the sampled Zotero items with the plugin's engine (APA 7) and compares with Zotero's own APA.
// Reads bench/references-private/ (made by scripts/zotero-samples.mjs); writes compare.json there.
import esbuild from 'esbuild';
import { readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT = 'bench/references-private';
const build = '.bench-build-zotero';
rmSync(build, { recursive: true, force: true });
await esbuild.build({ entryPoints: { references: 'src/format/references.ts' }, outdir: build, bundle: true, platform: 'node', format: 'esm', outExtension: { '.js': '.mjs' }, logLevel: 'warning' });
const { renderReferences } = await import(pathToFileURL(resolve(build, 'references.mjs')).href);
rmSync(build, { recursive: true, force: true });

const { initSync, Engine } = await import(pathToFileURL('engine/pkg/sci_graph_references.js').href);
initSync({ module: readFileSync('engine/pkg/sci_graph_references_bg.wasm') });
const read = (f) => readFileSync(`engine/csl/${f}`, 'utf8');
const engine = new Engine(read('apa-sci-graph.csl'), [read('locales-en-US.xml'), read('locales-fr-CA.xml'), read('locales-fr-FR.xml')]);
const raw = { format: (items, locale) => engine.format(items, locale) };

const items = new Map();
// Every library fetched by zotero-samples.mjs (csl-<group>.json).
for (const f of readdirSync(OUT).filter((f) => /^csl-\d+\.json$/.test(f))) for (const i of JSON.parse(readFileSync(`${OUT}/${f}`, 'utf8'))) items.set(i.id.split('/').pop(), i);
const zotero = JSON.parse(readFileSync(`${OUT}/zotero-apa.json`, 'utf8'));

const NBSP = '\u00a0';
const decode = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, NBSP).replace(/&amp;/g, '&');
const plain = (html) => decode(html.replace(/<[^>]+>/g, '')).trim();
// The engine's own markup, if any (the title's italics come through as tags), to plain text too.
const plainEngine = (s) => s.replace(/<\/?[a-z][^>]*>/gi, '').trim();
const normalize = (s) => s.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u00a0\u2009\u202f]/g, ' ').replace(/\s+/g, ' ').trim();

// Two ways of feeding the plugin's engine (renderReferences, which makes Zotero's items ready as the plugin's own):
//  alone:    each item rendered on its own, as Zotero renders it (a bibliography of one item): the criterion;
//  grouped:  all sampled items rendered together, as the plugin groups works alike (year letters on items entered twice).
const base = zotero.map((z) => ({ ...items.get(z.key), id: z.key }));
const alone = new Map();
for (const i of base) for (const r of await renderReferences(raw, [i], 'en-US')) alone.set(r.id, r.reference);
const grouped = new Map((await renderReferences(raw, base, 'en-US')).map((r) => [r.id, r.reference]));
const rows = zotero.map((z) => {
	const item = items.get(z.key);
	const theirs = plain(z.html);
	const variant = (m) => {
		const ours = plainEngine(m.get(z.key) ?? '');
		return { ours, strict: ours === theirs, normalized: normalize(ours) === normalize(theirs) };
	};
	return {
		key: z.key, group: z.group, type: item.type, language: item.language ?? '', zoteroHtml: z.html, zotero: theirs,
		oursHtml: alone.get(z.key), alone: variant(alone), grouped: variant(grouped),
		nbsp: theirs.includes(NBSP), oursHasMarkup: /<[a-z]/i.test(alone.get(z.key) ?? ''),
	};
});
writeFileSync(`${OUT}/compare.json`, JSON.stringify(rows, null, 1));
for (const v of ['alone', 'grouped']) console.log(v, 'strict', rows.filter((r) => r[v].strict).length, 'normalized', rows.filter((r) => r[v].normalized).length, 'of', rows.length);
console.log('nbspInZotero', rows.filter((r) => r.nbsp).length, 'markupInOurs', rows.filter((r) => r.oursHasMarkup).length);
