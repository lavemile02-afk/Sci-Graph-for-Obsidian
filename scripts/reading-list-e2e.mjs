// The reading list in Obsidian, on the lab vault: the panel over the graph (default and Map styles), the hover, the
// filters, a removal and its restore, the export and a reload; captures in dark and light. What it writes in the
// vault (removals, a pinned ghost, the exported note) is put back at the end.
//
//   npm run build && node scripts/reading-list-e2e.mjs <folder for the captures and the exported note>
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, sleep } from './obsidianDriver.mjs';

const out = process.argv[2];
if (!out) throw new Error('Give the folder for the captures.');
mkdirSync(out, { recursive: true });
const vault = join(tmpdir(), 'SG-Map-Lab');
const plugin = join(vault, '.obsidian', 'plugins', 'sci-graph');
for (const file of ['main.js', 'manifest.json', 'styles.css']) cpSync(file, join(plugin, file));
// Everything the run may write, kept aside and put back.
const kept = ['.sci-graph/ghosts', '.sci-graph/cache', '.sci-graph/reading-list.json', '.obsidian/workspace.json', '.obsidian/appearance.json', '.obsidian/plugins/sci-graph/data.json'];
const backup = join(tmpdir(), 'sg-reading-backup');
rmSync(backup, { recursive: true, force: true });
for (const path of kept) if (existsSync(join(vault, path))) cpSync(join(vault, path), join(backup, path), { recursive: true });

const P = `app.plugins.plugins['sci-graph']`;
const VIEW = `app.workspace.getLeavesOfType('sci-graph-graph')[0].view`;
const ROWS = `[...document.querySelectorAll('.sci-graph-reading-row')]`;
let exported = null;

async function open() {
	const app = await launch({ vault, port: 9343 });
	const { run, until, cdp } = app;
	await until('typeof app !== "undefined" && app.workspace?.layoutReady === true', 60);
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
	await run(`(() => { const trust = () => { const b = [...document.querySelectorAll('.modal button')].find((x) => /Faire confiance|Trust author/.test(x.textContent)); if (b) { b.click(); return true; } return false; }; const i = setInterval(() => { if (trust()) clearInterval(i); }, 200); setTimeout(() => clearInterval(i), 60000); })()`);
	await sleep(8000);
	await run(`(() => { app.setting?.close?.(); document.querySelectorAll('.modal-close-button').forEach((b) => b.click()); window.focus(); })()`);
	if (!(await run(`!!${P}`))) {
		await run('app.plugins.setEnable(true)');
		await run('app.plugins.loadManifests()');
		await run(`app.plugins.enablePluginAndSave('sci-graph')`);
	}
	await until(`${P}?.ready === true`, 900);
	await run(`(() => { window.sgErrors = []; const error = console.error; console.error = (...a) => { window.sgErrors.push(a.map(String).join(' ').slice(0, 300)); error(...a); }; window.addEventListener('error', (e) => window.sgErrors.push(e.message)); window.addEventListener('unhandledrejection', (e) => window.sgErrors.push(String(e.reason))); })()`);
	return app;
}

const log = (name, value) => console.log(name, JSON.stringify(value));
let app = await open();
try {
	let { run, until, cdp } = app;
	const shot = async (name) => {
		await run(`document.querySelectorAll('.notice').forEach((n) => n.remove())`);
		await sleep(400);
		writeFileSync(join(out, `${name}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
		console.log('shot', name);
	};
	const theme = async (value) => {
		await run(`app.changeTheme(${JSON.stringify(value)}); app.workspace.trigger('css-change')`);
		await sleep(1500);
	};
	const mouse = async (selector) => {
		const at = await run(`(() => { const r = ${selector}.getBoundingClientRect(); return { x: r.x + 40, y: r.y + 12 }; })()`);
		await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
		await sleep(900);
	};
	/** The hovered row's point: drawn, on screen, and clear of the panel. */
	const point = () => run(`(() => { const v = ${VIEW}, s = v.scene, n = s.hovered; if (!n) return null; const c = s.getCamera(), w = v.contentEl.clientWidth, h = v.contentEl.clientHeight; const x = w / 2 + (n.x - c.x) * c.scale, y = h / 2 + (n.y - c.y) * c.scale; const panel = v.contentEl.querySelector('.sci-graph-reading'); return { id: n.data.id, wanted: n.wanted, alpha: +n.sprite.alpha.toFixed(2), x: Math.round(x), y: Math.round(y), panelRight: panel.offsetLeft + panel.offsetWidth, clear: x > panel.offsetLeft + panel.offsetWidth && x < w && y > 0 && y < h }; })()`);

	await theme('obsidian');
	await run(`app.workspace.getLeavesOfType('sci-graph-graph').forEach((l) => l.detach())`);
	let t = Date.now();
	await run(`app.commands.executeCommandById('sci-graph:open-reading-list')`);
	await until(`${ROWS}.length > 0`, 180);
	log('open to first rows, ms', Date.now() - t);
	await sleep(15000);
	log('rows', await run(`[${ROWS}.length, ${ROWS}.slice(0, 5).map((r) => r.innerText.replace(/\\s+/g, ' '))]`));
	for (const style of ['chronological', 'map']) {
		await run(`${VIEW}.setStyle('${style}')`);
		await sleep(15000);
		await run(`${VIEW}.fit()`);
		await sleep(3000);
		// The 40th row: far down the list, hidden by the Map's levels of detail unless the list keeps it.
		const points = [];
		for (const i of [0, 4, 39]) {
			await run(`${ROWS}[${i}].scrollIntoView({ block: 'center' })`);
			await mouse(`${ROWS}[${i}]`);
			points.push(await point());
		}
		log(`${style}: hovered points`, points);
		await run(`document.querySelector('.sci-graph-reading').scrollTop = 0`);
		await mouse(`${ROWS}[1]`);
		log(`${style}: tooltip`, await run(`document.querySelector('.tooltip')?.innerText ?? null`));
		await shot(`${style}-dark`);
		await theme('moonstone');
		await mouse(`${ROWS}[1]`);
		await shot(`${style}-light`);
		await theme('obsidian');
	}

	const choose = (value) => run(`(() => { const s = document.querySelector('.sci-graph-reading select'); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`);
	for (const side of ['citing', 'cited', 'all']) {
		await choose(side);
		await sleep(500);
		log(`filter ${side}`, await run(`${ROWS}.slice(0, 3).map((r) => r.innerText.replace(/\\s+/g, ' ').slice(0, 140))`));
	}
	await run(`(() => { const y = document.querySelector('.sci-graph-reading input'); y.value = '2020'; y.dispatchEvent(new Event('input')); })()`);
	await sleep(1500);
	log('from 2020', await run(`${ROWS}.slice(0, 3).map((r) => r.innerText.replace(/\\s+/g, ' ').slice(0, 140))`));
	await run(`(() => { const y = document.querySelector('.sci-graph-reading input'); y.value = ''; y.dispatchEvent(new Event('input')); })()`);
	await sleep(1500);

	// A narrow view: the panel stays within it.
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 620, height: 800, deviceScaleFactor: 1, mobile: false });
	await run(`app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse()`);
	await sleep(2000);
	log('narrow', await run(`(() => { const v = ${VIEW}.contentEl, p = v.querySelector('.sci-graph-reading'); return { view: v.clientWidth, right: p.offsetLeft + p.offsetWidth, inset: ${VIEW}.leftInset() }; })()`));
	await shot('narrow');
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
	await sleep(1500);

	// Removal, then restore.
	const first = await run(`${ROWS}[0].dataset.id`);
	await run(`${ROWS}[0].querySelector('[aria-label="Remove from list"]').click()`);
	await sleep(500);
	await shot('remove-confirm');
	await run(`[...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Remove').click()`);
	await sleep(5000);
	log('removed', await run(`(async () => ({ id: ${JSON.stringify(first)}, stillListed: ${ROWS}.some((r) => r.dataset.id === ${JSON.stringify(first)}), onGraph: ${VIEW}.scene.byId.has(${JSON.stringify(first)}), pinned: ${P}.index.works.get(${JSON.stringify(first)}).pinned === true, file: await app.vault.adapter.read('.sci-graph/reading-list.json') }))()`));
	await run(`document.querySelector('.sci-graph-reading [aria-label="More"]').click()`);
	await sleep(500);
	await shot('menu');
	await run(`[...document.querySelectorAll('.menu-item')].find((i) => i.textContent.startsWith('Restore')).click()`);
	await sleep(1000);
	await shot('restore');
	await run(`[...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Put back').click()`);
	await sleep(1000);
	for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(5000);
	log('put back', await run(`${ROWS}[0].dataset.id === ${JSON.stringify(first)}`));

	// Export, then reload: the note must not become a publication.
	const count = () => run(`(() => { let works = 0, notes = 0, cites = 0; for (const w of ${P}.index.works.values()) { works++; if (w.note) notes++; cites += w.assertions.filter((a) => a.predicate === 'cites').length; } return { works, notes, cites }; })()`);
	const before = await count();
	await run(`document.querySelector('.sci-graph-reading [aria-label="More"]').click()`);
	await sleep(300);
	await run(`[...document.querySelectorAll('.menu-item')].find((i) => i.textContent.startsWith('Export')).click()`);
	await sleep(500);
	await shot('export-dialog');
	t = Date.now();
	await run(`[...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Export').click()`);
	await until(`app.workspace.getActiveFile()?.basename.startsWith('Reading list')`, 120);
	log('export, ms', Date.now() - t);
	exported = await run(`app.workspace.getActiveFile().path`);
	await sleep(8000);
	await run(`app.commands.executeCommandById('markdown:toggle-preview')`).catch(() => undefined);
	await sleep(2000);
	await shot('exported-note');
	const text = await run(`app.vault.adapter.read(${JSON.stringify(exported)})`);
	writeFileSync(join(out, 'Reading list (example).md'), text);
	log('export', { path: exported, lines: text.split('\n').length, literature: await run(`${P}.isLiterature(app.workspace.getActiveFile())`), before, after: await count() });
	log('review ambiguous', await run(`(async () => { app.commands.executeCommandById('sci-graph:review-ambiguous-references'); await new Promise((r) => setTimeout(r, 800)); const n = document.querySelectorAll('.suggestion-item').length; const notice = [...document.querySelectorAll('.notice')].map((x) => x.textContent); document.querySelector('.prompt')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return { items: n, notice }; })()`));
	log('errors', await run('window.sgErrors'));
	await app.close();

	app = await open();
	({ run, until, cdp } = app);
	await sleep(15000);
	log('after reload', { counts: await count(), noteIsWork: await run(`!!${P}.index.workOfNote(${JSON.stringify(exported)})`), before });
	log('errors', await run('window.sgErrors'));
} finally {
	await app.close();
	if (exported) rmSync(join(vault, exported), { force: true });
	for (const path of kept) {
		rmSync(join(vault, path), { recursive: true, force: true });
		if (existsSync(join(backup, path))) cpSync(join(backup, path), join(vault, path), { recursive: true });
	}
	rmSync(backup, { recursive: true, force: true });
}
