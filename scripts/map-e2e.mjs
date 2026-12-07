// First end-to-end run of the map pipeline, in a separate Obsidian instance on a TEMPORARY COPY of a vault: the copy
// loses its map, vectors and bundle cache, then the plugin computes the vectors and the map itself (the commands),
// recomputes the map, undoes it, and the Map is photographed. The vault given is only read.
//
//   npm run build && node scripts/map-e2e.mjs <vault> <folder for the screenshots>
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, sleep } from './obsidianDriver.mjs';

const [from, out] = process.argv.slice(2);
if (!from || !out || !existsSync(from)) throw new Error('Give the vault to copy and the folder for the screenshots.');
mkdirSync(out, { recursive: true });
const vault = join(tmpdir(), 'SG-E2E-Vault');
rmSync(vault, { recursive: true, force: true });
cpSync(from, vault, { recursive: true });
const S = join(vault, '.sci-graph');
for (const gone of ['map', 'vectors', join('cache', 'bundles.bin')]) rmSync(join(S, gone), { recursive: true, force: true });
const plugin = join(vault, '.obsidian', 'plugins', 'sci-graph');
rmSync(join(plugin, 'models'), { recursive: true, force: true });
for (const file of ['main.js', 'manifest.json', 'styles.css']) cpSync(file, join(plugin, file));

const hashes = (dir) => Object.fromEntries(readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, createHash('sha256').update(readFileSync(join(dir, e.name))).digest('hex').slice(0, 12)]));
const P = `app.plugins.plugins['sci-graph']`;
const V = `app.workspace.getLeavesOfType('sci-graph-graph')[0].view`;
const app = await launch({ vault, port: 9341 });
try {
	const { run, until, cdp } = app;
	await until('typeof app !== "undefined" && app.workspace?.layoutReady === true', 60);
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
	await run('app.plugins.setEnable(true)');
	await run('app.plugins.loadManifests()');
	await run(`app.plugins.enablePluginAndSave('sci-graph')`);
	await until(`${P}?.ready === true`, 600);
	console.log('works', await run(`${P}.index.works.size`));
	// Long tasks, and a heartbeat on the main thread: its worst gap says whether the window stayed responsive.
	await run(`(() => { window.__long = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ entryTypes: ['longtask'] }); window.__gap = 0; let last = performance.now(); setInterval(() => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - last - 50); last = n; }, 50); })()`);
	const take = () => run(`(() => { const l = window.__long; const r = { count: l.length, longest: Math.round(Math.max(0, ...l)), gap: Math.round(window.__gap) }; window.__long = []; window.__gap = 0; return r; })()`);
	// The disclosure window is accepted as soon as it shows.
	await run(`new MutationObserver(() => { const b = document.querySelector('.modal button.mod-cta'); if (b && b.textContent === 'Download') b.click(); }).observe(document.body, { childList: true, subtree: true })`);

	// 1. The vectors.
	await take();
	let t = Date.now();
	await run(`app.commands.executeCommandById('sci-graph:compute-vectors')`);
	await until(`${P}.vectors.lastReport !== null`, 3600);
	const vectorSeconds = (Date.now() - t) / 1000;
	await sleep(1500);
	console.log('vectors: wall', vectorSeconds, 'report', JSON.stringify(await run(`${P}.vectors.lastReport`)), 'long tasks', JSON.stringify(await take()));
	console.log('vector files', existsSync(join(S, 'vectors')) ? readdirSync(join(S, 'vectors')) : 'none');

	// 2. The map.
	const mapRun = async (label) => {
		await take();
		t = Date.now();
		await run(`${P}.map.lastReport = null; app.commands.executeCommandById('sci-graph:recompute-map')`);
		await until(`${P}.map.lastReport !== null`, 3600);
		const wall = (Date.now() - t) / 1000;
		await sleep(1500);
		console.log(`${label}: wall ${wall} s, report ${JSON.stringify(await run(`${P}.map.lastReport`))}, long tasks ${JSON.stringify(await take())}`);
	};
	await mapRun('map 1');
	const one = hashes(join(S, 'map'));
	console.log('map files', JSON.stringify(one), 'previous', existsSync(join(S, 'map', 'previous')) ? readdirSync(join(S, 'map', 'previous')) : 'none');
	await mapRun('map 2');
	const two = hashes(join(S, 'map'));
	const prev = existsSync(join(S, 'map', 'previous')) ? hashes(join(S, 'map', 'previous')) : {};
	console.log('after 2nd: map', JSON.stringify(two), 'previous', JSON.stringify(prev));
	await run(`app.commands.executeCommandById('sci-graph:undo-recompute-map')`);
	await sleep(3000);
	const undone = hashes(join(S, 'map'));
	console.log('after undo: map', JSON.stringify(undone), 'previous', existsSync(join(S, 'map', 'previous')) ? JSON.stringify(hashes(join(S, 'map', 'previous'))) : 'none');
	const same = Object.keys(one).every((f) => one[f] === undone[f]);
	console.log('undo restores the first map:', same);
	if (!same) console.log('first', JSON.stringify(one), 'undone', JSON.stringify(undone));

	// 3. The captures.
	await run(`document.querySelectorAll('.modal-close-button').forEach((b) => b.click())`);
	await run(`app.commands.executeCommandById('sci-graph:open-graph')`);
	const shown = () => run(`(async () => { const win = require('@electron/remote').getCurrentWindow(); if (win.isMinimized() || !win.isVisible()) win.showInactive(); const leaf = app.workspace.getLeavesOfType('sci-graph-graph')[0]; await leaf.loadIfDeferred?.(); await app.workspace.revealLeaf(leaf); })()`);
	await until(`${V}?.scene?.pixi && ${V}.scene.nodes.length > 0`, 300);
	await shown();
	const shot = async (name) => {
		await shown();
		const clip = await run(`(() => { const r = ${V}.contentEl.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 }; })()`);
		writeFileSync(join(out, `${name}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', clip })).data, 'base64'));
		console.log(`shot ${name}`);
	};
	const theme = async (name) => {
		await run(`(() => { app.changeTheme?.('${name === 'dark' ? 'obsidian' : 'moonstone'}'); app.workspace.trigger('css-change'); })()`);
		await sleep(1500);
	};
	await run(`(() => { const style = document.createElement('style'); style.textContent = '.modal-container,.notice-container{display:none !important}'; document.head.append(style); })()`);
	await run(`${V}.setStyle('map')`);
	await until(`(() => { const s = ${V}.scene; return s.style === 'map' && s.nodes.some((n) => n.wanted && n.x !== undefined); })()`, 120);
	await sleep(4000);
	console.log('regions per level on the map layer', JSON.stringify(await run(`(() => { try { return ${P}.map.lastReport.levels; } catch { return null; } })()`)));
	await run(`(() => { const s = ${V}.scene; const notes = s.nodes.filter((n) => n.wanted && n.data.depth === 0 && n.x !== undefined); notes.sort((a, b) => Math.abs(a.neighbors.size - 60) - Math.abs(b.neighbors.size - 60)); window.__pick = notes[0]; })()`);
	for (const th of ['dark', 'light']) {
		await theme(th);
		await run(`${V}.scene.setHovered(null); ${V}.scene.fitToView()`);
		await sleep(5000);
		if (th === 'dark') await shot('1-fitted-dark');
		await run(`${V}.scene.setHovered(window.__pick)`);
		await sleep(1500);
		await shot(`2-hover-${th}`);
	}
	await theme('dark');
	await run(`(() => { const s = ${V}.scene; s.setHovered(null); const f = s.map.fineFade(s.pixi.screen); s.cameraMode = null; s.zoom = null; s.setCamera({ x: window.__pick.x, y: window.__pick.y, scale: f.from + (f.to - f.from) * 1.6 }); s.invalidate(); })()`);
	await sleep(2500);
	await shot('3-very-close');
	// The top-level names, as the files hold them.
	const regions = JSON.parse(readFileSync(join(S, 'map', 'regions.json'), 'utf8'));
	console.log('regions.json', JSON.stringify(regions).slice(0, 1500));
} finally {
	await app.close();
	rmSync(vault, { recursive: true, force: true });
}
