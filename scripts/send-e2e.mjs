// Send works and receive works in Obsidian, between two throwaway vaults made here and removed at the end. Two works
// whose images share their names, a file of the same name in another folder of the receiver's (each note must show its
// own) and one at the receiver's root (Obsidian shows that one: the report must say it). Statements and an extraction
// must be there after a restart.
// With the folder of a downloaded potion model, also checks that a received work is not embedded again.
//
//   npm run build && node scripts/send-e2e.mjs <folder for the captures> [<…/models/potion-base-8M>]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { launch, sleep } from './obsidianDriver.mjs';

const out = process.argv[2];
const model = process.argv[3];
if (!out) throw new Error('Give the folder for the captures.');
mkdirSync(out, { recursive: true });
const A = join(tmpdir(), 'SG-Send-A');
const B = join(tmpdir(), 'SG-Send-B');
const packages = join(tmpdir(), 'sg-send-packages');

/** A square PNG of one colour. */
function png(r, g, b) {
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const sum = Buffer.alloc(4);
		sum.writeUInt32BE(crc32(body) >>> 0);
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		return Buffer.concat([length, body, sum]);
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(64, 0);
	head.writeUInt32BE(64, 4);
	head.set([8, 2, 0, 0, 0], 8);
	const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 64 }, () => [r, g, b]).flat())]);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(64).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

const note = (title, author, year, text, extra) => `---
title: "${title}"
author:
  - "${author}"
issued: ${year}
rating: five
---

# Results

${text}

![](_page_0_Picture_1.png)

${extra}

# References

Price, J. S. (1996). Hydrology and microclimate of a partly restored cutover bog, Quebec. Hydrological Processes, 10, 1263-1272.
`;
const WORDS = 'The water table rose to within ten centimetres of the surface two years after rewetting, and the moss cover spread over most of the former drainage ditches in the following summers.';

function vault(root, files) {
	rmSync(root, { recursive: true, force: true });
	const plugin = join(root, '.obsidian', 'plugins', 'sci-graph');
	mkdirSync(plugin, { recursive: true });
	for (const file of ['main.js', 'manifest.json', 'styles.css']) cpSync(file, join(plugin, file));
	if (model) cpSync(model, join(plugin, 'models', 'potion-base-8M'), { recursive: true });
	writeFileSync(join(root, '.obsidian', 'community-plugins.json'), '["sci-graph"]');
	writeFileSync(join(plugin, 'data.json'), JSON.stringify({ literatureQuery: 'Papers' }));
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(join(root, path, '..'), { recursive: true });
		writeFileSync(join(root, path), content);
	}
}

vault(A, {
	'Papers/Bog/Rewetting a bog.md': note('Rewetting a cutover bog', 'Rochefort, Line', 2019, WORDS, '![[detail.png]]'),
	'Papers/Bog/_page_0_Picture_1.png': png(200, 30, 30),
	'Attachments/detail.png': png(30, 30, 200),
	'Papers/Fen/Carbon in a fen.md': note('Carbon balance of a restored fen', 'Strack, Maria', 2014, 'Carbon dioxide uptake returned within five years of restoration, while methane release stayed far above the values of natural fens nearby.', '![](figures/flux.png)'),
	'Papers/Fen/_page_0_Picture_1.png': png(30, 160, 30),
	'Papers/Fen/figures/flux.png': png(200, 160, 30),
});
// Names the receiver already has: one in a folder, one at the root.
vault(B, { 'Elsewhere/_page_0_Picture_1.png': png(0, 0, 0), 'detail.png': png(0, 0, 0), 'Papers/Own note.md': '---\ntitle: "Something else entirely"\nauthor:\n  - "Ng, A"\nissued: 2001\n---\n\nText of my own.\n' });
rmSync(packages, { recursive: true, force: true });
mkdirSync(packages, { recursive: true });

const P = `app.plugins.plugins['sci-graph']`;
const log = (name, value) => console.log(name, JSON.stringify(value));
const button = (text) => `[...document.querySelectorAll('.modal button')].find((b) => b.textContent === ${JSON.stringify(text)})`;

/** Run in the sender's window: a publisher from OpenAlex on each work, and one extracted value on the bog's. */
const ADD = `(async () => {
	const plugin = ${P};
	const at = '2026-01-01T00:00:00Z';
	for (const work of plugin.index.works.values()) {
		if (!work.note) continue;
		plugin.corpus.assert(work, 'openalex', { predicate: 'publisher', value: 'A publisher' }, plugin.corpus.newEpisode('metadata', 'openalex'));
		if (!work.note.includes('Bog')) continue;
		const value = { id: 'x-q', slot: 'question', value: 'How fast?', quote: 'The water table rose to within ten centimetres', episode: 'ep-x', status: 'suggested', recorded: at };
		const counts = { assertions: 0, references: 0, external_ids: 0, works_created: 0, skipped_duplicates: 0, skipped_rejected: 0 };
		await plugin.sheets.service.receive([{ schema_version: 4, work: work.id, sections: {}, work_values: [value] }], { schema_version: 4, id: 'ep-x', kind: 'extraction', source: 'agent', model: 'm', version: null, started: at, ended: at, instructions: null, counts, additions: [], review: null, undone: null });
	}
})()`;
const SHEETS = `[...${P}.sheets.service.sheets.values()].flatMap((sheet) => sheet.work_values).map((v) => [v.slot, v.status])`;

async function open(root, port) {
	const app = await launch({ vault: root, port });
	const { run, until, cdp } = app;
	await until('typeof app !== "undefined" && app.workspace?.layoutReady === true', 60);
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 950, deviceScaleFactor: 1, mobile: false });
	await run(`(() => { const trust = () => { const b = [...document.querySelectorAll('.modal button')].find((x) => /Faire confiance|Trust author/.test(x.textContent)); if (b) { b.click(); return true; } return false; }; const i = setInterval(() => { if (trust()) clearInterval(i); }, 200); setTimeout(() => clearInterval(i), 30000); })()`);
	await sleep(5000);
	if (!(await run(`!!${P}`))) {
		await run('app.plugins.setEnable(true)');
		await run('app.plugins.loadManifests()');
		await run(`app.plugins.enablePluginAndSave('sci-graph')`);
	}
	await until(`${P}?.ready === true`, 120);
	await run(`(() => { app.setting?.close?.(); document.querySelectorAll('.modal-close-button').forEach((b) => b.click()); window.sgErrors = []; const error = console.error; console.error = (...a) => { window.sgErrors.push(a.map(String).join(' ').slice(0, 300)); error(...a); }; window.addEventListener('error', (e) => window.sgErrors.push(e.message)); window.addEventListener('unhandledrejection', (e) => window.sgErrors.push(String(e.reason))); })()`);
	const shot = async (name) => {
		await run(`document.querySelectorAll('.notice').forEach((n) => n.remove())`);
		await sleep(500);
		writeFileSync(join(out, `${name}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
		console.log('shot', name);
	};
	const text = () => run(`[...document.querySelectorAll('.modal')].map((m) => m.innerText).join('\\n---\\n')`);
	return { ...app, shot, text };
}

const files = (root, folder = '') =>
	readdirSync(join(root, folder), { withFileTypes: true }).flatMap((e) => (e.name.startsWith('.') ? [] : e.isDirectory() ? files(root, join(folder, e.name)) : [join(folder, e.name).replace(/\\/g, '/')]));

let app = await open(A, 9351);
let packagePath;
try {
	const { run, until, shot, text } = app;
	if (model) {
		await run(`${P}.vectors.compute(false)`);
		log('vectors of A', await run(`${P}.vectors.lastReport?.embedded`));
	}
	// What a catalogue and an agent would have added.
	await run(ADD);
	await run(`app.commands.executeCommandById('sci-graph:send-works')`);
	await until(`!!${button('Select all')}`, 30);
	await run(`${button('Select all')}.click()`);
	await shot('send-list');
	await run(`[...document.querySelectorAll('.modal .setting-item')].find((i) => i.innerText.startsWith('Include the extraction')).querySelector('.checkbox-container').click()`);
	await run(`${button('Continue')}.click()`);
	await until(`!!${button('Write the package')}`, 30);
	await run(`(() => { const i = document.querySelector('.modal input[type=text]'); i.value = ${JSON.stringify(packages)}; i.dispatchEvent(new Event('input')); })()`);
	await shot('send-summary');
	log('summary', await text());
	await run(`${button('Write the package')}.click()`);
	await until(`/Written:|not written/.test(document.querySelector('.modal')?.innerText ?? '')`, 60);
	log('written', await text());
	log('errors in A', await run('window.sgErrors'));
	packagePath = join(packages, readdirSync(packages)[0]);
	log('package bytes', statSync(packagePath).size);
} finally {
	await app.close();
}

app = await open(B, 9352);
try {
	let { run, until, shot, text, cdp } = app;
	const receive = async (name) => {
		await run(`app.commands.executeCommandById('sci-graph:receive-works')`);
		await until(`!!document.querySelector('.modal input[type=file]')`, 30);
		const { root } = await cdp.send('DOM.getDocument');
		const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.modal input[type=file]' });
		await cdp.send('DOM.setFileInputFiles', { nodeId, files: [packagePath] });
		await until(`!!${button('Receive')} || /Nothing was written/.test(document.querySelector('.modal')?.innerText ?? '')`, 60);
		await shot(`${name}-preview`);
		log(`${name} preview`, await text());
		const started = Date.now();
		await run(`${button('Receive')}.click()`);
		await until(`!!${button('Close')}`, 90);
		log(`${name} seconds`, (Date.now() - started) / 1000);
		await shot(`${name}-report`);
		log(`${name} report`, await text());
		await run(`${button('Close')}.click()`);
	};
	await receive('receive');
	await sleep(4000);
	log('files of B', files(B));
	const identical = files(B).filter((f) => f.startsWith('Papers/') && !f.endsWith('Own note.md')).map((f) => {
		const sources = files(A).filter((s) => s.endsWith(f.slice(f.lastIndexOf('/') + 1)));
		return [f, sources.some((s) => readFileSync(join(A, s)).equals(readFileSync(join(B, f))))];
	});
	log('identical to a file of A', identical);
	log('images resolve to', await run(`app.vault.getMarkdownFiles().filter((f) => f.path !== 'Papers/Own note.md').flatMap((f) => (app.metadataCache.getFileCache(f)?.embeds ?? []).map((e) => [f.path, e.link, app.metadataCache.getFirstLinkpathDest(decodeURIComponent(e.link), f.path)?.path ?? null]))`));
	for (const path of await run(`app.vault.getMarkdownFiles().filter((f) => f.path !== 'Papers/Own note.md').map((f) => f.path)`)) {
		await run(`(async () => { const leaf = app.workspace.getLeaf(false); await leaf.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(path)}), { state: { mode: 'preview' } }); })()`);
		await sleep(2500);
		log(`shown in ${path}`, await run(`[...app.workspace.activeLeaf.view.containerEl.querySelectorAll('.markdown-preview-view img')].map((i) => decodeURIComponent(i.src.replace(/\\?.*$/, '').split('SG-Send-B/')[1] ?? i.src))`));
		await shot(`note-${path.slice(path.lastIndexOf('/') + 1, -3).replace(/\W+/g, '-')}`);
	}
	log('works', await run(`[...${P}.index.works.values()].filter((w) => w.note).map((w) => [w.note, w.assertions.filter((a) => a.received).length])`));
	if (model) {
		await run(`${P}.vectors.compute(false)`);
		log('vectors of B (embedded, reused)', await run(`[${P}.vectors.lastReport?.embedded, ${P}.vectors.lastReport?.reused]`));
	}
	log('errors in B', await run('window.sgErrors'));
	await app.close();

	app = await open(B, 9352);
	({ run, until, shot, text, cdp } = app);
	log('after reload', await run(`[...${P}.index.works.values()].filter((w) => w.note).map((w) => [w.note, w.assertions.filter((a) => a.received).length])`));
	log('extraction after reload', await run(SHEETS));
	const before = files(B).length;
	await receive('again');
	log('files written the second time', files(B).length - before);
	log('errors after reload', await run('window.sgErrors'));
} finally {
	await app.close();
	for (const root of [A, B, packages]) if (existsSync(root)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
