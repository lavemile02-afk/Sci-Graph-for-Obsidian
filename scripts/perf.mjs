// Performance of the plugin in a real Obsidian, one table: loading, opening the graph (Chronological and Map), editing a
// note, rest, memory, frames/s of the Map. It needs only Node 22+, Obsidian, this file, obsidianDriver.mjs and a vault
// with the plugin in .obsidian/plugins/sci-graph (Map: with a computed map). The vault given is only read: everything
// runs on a copy in the temporary folder, removed at the end, and the instance cannot reach the network.
//
//   node scripts/perf.mjs <vault folder> [CPU throttling rate, 4] [--runs 3] [--json <file>] [--profile <folder>]
//        [--chronological-percent default] [--map-percent 100] [--keep] [--only-edits]
//
// OBSIDIAN_EXE names Obsidian when it is not at its usual place. The throttling slows the window's thread only, not
// the workers, and its own work counts in the processes' CPU. --profile writes a CPU profile of each phase (use it
// with --runs 1: sampling slows a little). Three runs take about half an hour at x4.
// Do not touch the Obsidian window it opens: a covered or minimised window draws differently.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { launch, sleep } from './obsidianDriver.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(`--${name}`);
	return at >= 0 ? args[at + 1] : fallback;
};
const positional = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && !['--keep', '--only-edits'].includes(args[i - 1])));
const source = positional[0] ? resolve(positional[0]) : null;
const rate = Number(positional[1] ?? 4);
const runs = Number(option('runs', 3));
const profileDir = option('profile', null);
// Only a title changed, with a graph open and with none: a few minutes instead of half an hour.
const onlyEdits = args.includes('--only-edits');
const percentOf = (text) => (text === 'default' ? null : Number(text));
const STYLES = {
	Chronological: { style: 'chronological', visiblePercent: percentOf(option('chronological-percent', 'default')) },
	Map: { style: 'map', visiblePercent: percentOf(option('map-percent', '100')) },
};
if (!source || !existsSync(join(source, '.obsidian', 'plugins', 'sci-graph', 'main.js')) || !(rate >= 1) || !(runs >= 1)) {
	throw new Error('Usage: node scripts/perf.mjs <vault with the plugin installed> [CPU rate] [--runs 3]');
}
if (profileDir) mkdirSync(profileDir, { recursive: true });

const vault = join(tmpdir(), `SG-Perf-Run-${process.pid}`);
const P = `app.plugins.plugins['sci-graph']`;

// Runs in every document before Obsidian's own scripts: the times of the plugin's loading, long tasks, timers.
const BOOT = String.raw`(() => {
	const S = window.__perf = { long: [], marks: {}, stacks: false, fired: {} };
	new PerformanceObserver((l) => { for (const e of l.getEntries()) S.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
	const mark = (name) => { S.marks[name] ??= performance.now(); };
	// The plugin instance is caught as Obsidian stores it, between its construction and the call of onload.
	const instrument = (plugin) => {
		const onload = plugin.onload;
		plugin.onload = async function () {
			const t = performance.now();
			// Registered before the plugin's own callback, so it runs just before the corpus is read.
			this.app.workspace.onLayoutReady(() => {
				mark('layoutReady');
				const poll = () => (this.ready ? mark('ready') : setTimeout(poll, 5));
				poll();
			});
			await onload.apply(this, arguments);
			// Until its promise resolves: it reads the settings first.
			S.marks.onloadMs = performance.now() - t;
		};
	};
	const hook = (plugins) => {
		const load = plugins.loadPlugin;
		plugins.loadPlugin = function (id, ...rest) {
			if (id === 'sci-graph') S.loadAt = performance.now();
			return load.call(this, id, ...rest);
		};
		// Not enumerable until it holds the plugin, so that nothing meets an empty entry.
		Object.defineProperty(plugins.plugins, 'sci-graph', { configurable: true, enumerable: false, get: () => undefined,
			set: (plugin) => {
				Object.defineProperty(plugins.plugins, 'sci-graph', { configurable: true, enumerable: true, writable: true, value: plugin });
				S.marks.scriptMs = performance.now() - S.loadAt;
				instrument(plugin);
			} });
	};
	// Plugins load after the vault has been read: looking every millisecond or so finds the app well before.
	const look = () => {
		const plugins = window.app?.plugins;
		if (!plugins?.plugins) setTimeout(look, 0);
		else if (!plugins.plugins['sci-graph']) hook(plugins);
	};
	look();
	const site = () => (new Error().stack ?? '').split('\n').filter((l) => l.includes('plugin:sci-graph')).slice(0, 2).map((l) => l.trim().replace(/^at /, '')).join(' < ') || 'obsidian';
	const count = (key) => { S.fired[key] = (S.fired[key] ?? 0) + 1; };
	for (const kind of ['setTimeout', 'setInterval', 'requestAnimationFrame']) {
		const original = window[kind];
		window[kind] = function (callback, ...rest) {
			if (typeof callback !== 'function') return original.call(window, callback, ...rest);
			const from = kind === 'setInterval' || S.stacks ? site() : 'earlier';
			return original.call(window, function (...a) { if (S.stacks) count(kind + ' ' + from); return callback.apply(this, a); }, ...rest);
		};
	}
})()`;

// Defined after each load.
const PAGE = String.raw`(() => {
	const S = window.__perf;
	const P = () => app.plugins.plugins['sci-graph'];
	const leafOf = () => app.workspace.getLeavesOfType('sci-graph-graph')[0];
	const wait = (ms) => new Promise((r) => setTimeout(r, ms));
	S.tasks = (from, to = performance.now()) => {
		const mine = S.long.filter(([s, d]) => s + d > from && s < to).map(([, d]) => d);
		return { longest: Math.round(Math.max(0, ...mine)), over50: mine.filter((d) => d > 50).length, total: Math.round(mine.reduce((a, d) => a + d, 0)) };
	};
	// Until no long task for the given time.
	S.quiet = async (ms, limit) => {
		const t0 = performance.now();
		for (;;) {
			await wait(250);
			const last = S.long.length ? S.long[S.long.length - 1][0] + S.long[S.long.length - 1][1] : 0;
			const now = performance.now();
			if (now - Math.max(last, t0) >= ms || now - t0 > limit) return { until: Math.max(last, t0), now };
		}
	};
	// Opens the graph and waits until 3 s pass with no frame, no layout update, no long task and nothing queued.
	S.open = (state, limit) => new Promise((done) => {
		Object.assign(P().graphState, state);
		const t0 = performance.now();
		let wrapped = null, first = null, lastFrame = t0, lastLayout = t0, lastBusy = t0;
		app.commands.executeCommandById('sci-graph:open-graph');
		const placed = (scene) => scene.nodes.filter((n) => n.wanted && n.x !== undefined).length;
		const tick = () => {
			const leaf = leafOf();
			if (leaf?.loadIfDeferred) void leaf.loadIfDeferred();
			const view = leaf?.view;
			if (view?.scene?.pixi && !wrapped) {
				wrapped = view;
				const scene = view.scene, frame = scene.frame, onLayout = view.onLayout;
				scene.frame = function () {
					const before = scene.framesDrawn;
					frame.call(this);
					if (scene.framesDrawn === before) return;
					lastFrame = performance.now();
					if (S.camera) S.camera.push(lastFrame);
					if (first === null && placed(scene) > 0) first = lastFrame - t0;
				};
				view.onLayout = function (u) { lastLayout = performance.now(); return onLayout.call(this, u); };
				void app.workspace.revealLeaf(leaf);
			}
			const now = performance.now();
			if (wrapped) {
				const scene = wrapped.scene;
				if (first === null && scene.framesDrawn > 0 && placed(scene) > 0) first = now - t0;
				if (wrapped.queueLength > 0 || scene.layoutMoving) lastBusy = now;
				const long = S.long[S.long.length - 1];
				const last = Math.max(lastFrame, lastLayout, lastBusy, long ? long[0] + long[1] : t0, t0 + first);
				if (first !== null && now - last >= 3000) return done({ drawn: first, settled: last - t0, works: scene.nodes.filter((n) => n.wanted).length, links: scene.links.length, ...S.tasks(t0, last), toDraw: S.tasks(t0, t0 + first) });
			}
			if (now - t0 > limit) return done({ drawn: first, settled: null, works: wrapped?.scene.nodes.length ?? 0, ...S.tasks(t0, now), toDraw: S.tasks(t0, t0 + (first ?? now - t0)) });
			setTimeout(tick, 20);
		};
		tick();
	});
	S.close = async () => { app.workspace.detachLeavesOfType('sci-graph-graph'); app.workspace.requestSaveLayout(); await wait(3000); };
	S.camera = null;
	S.move = (kind, seconds) => new Promise((done) => {
		const scene = leafOf().view.scene;
		scene.cameraMode = null;
		const home = { ...scene.getCamera() };
		const reach = (0.15 * scene.pixi.screen.width) / home.scale;
		S.camera = [];
		const start = performance.now();
		const tick = () => {
			const t = (performance.now() - start) / (seconds * 1000);
			if (t >= 1) {
				const frames = S.camera;
				S.camera = null;
				scene.setCamera(home);
				const gaps = frames.slice(1).map((x, i) => x - frames[i]).sort((a, b) => a - b);
				return done({ fps: frames.length / seconds, p95: gaps[Math.floor(gaps.length * 0.95)] ?? 0, ...S.tasks(start) });
			}
			scene.setCamera(kind === 'pan'
				? { x: home.x + reach * Math.sin(4 * Math.PI * t), y: home.y + 0.5 * reach * (Math.cos(4 * Math.PI * t) - 1), scale: home.scale }
				: { x: home.x, y: home.y, scale: home.scale * Math.exp(Math.log(8) * Math.sin(Math.PI * t)) });
			scene.requestFrame();
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
	// What the plugin runs after an edit: each call, when it started and how long until it ended.
	S.watch = () => {
		S.calls = [];
		const p = P();
		const targets = [['plugin', p, ['readOne', 'changed', 'writeChanges', 'saveSnapshot', 'refreshEditors']], ['corpus', p.corpus, ['readNote', 'linkNote']],
			['sheets', p.sheets, ['noteRead', 'writeIndex']], ['map', p.map, ['countPending']], ...app.workspace.getLeavesOfType('sci-graph-graph').map((l) => ['view', l.view, ['dataChanged', 'loadData', 'reload', 'display']])];
		for (const [label, object, names] of targets) for (const name of names) {
			const original = object?.[name];
			if (typeof original !== 'function' || original.__watched) continue;
			const wrapper = function (...a) {
				const call = { name: label + '.' + name, at: performance.now(), sync: 0, wall: null };
				S.calls.push(call);
				const result = original.apply(this, a);
				call.sync = performance.now() - call.at;
				const end = () => { call.wall = performance.now() - call.at; };
				if (result?.then) result.then(end, end); else end();
				return result;
			};
			wrapper.__watched = true;
			object[name] = wrapper;
		}
	};
	S.edit = async (kind) => {
		const files = app.vault.getMarkdownFiles().filter((f) => P().index.workOfNote(f.path)).sort((a, b) => a.path.localeCompare(b.path));
		const titled = files.filter((f) => { const m = app.metadataCache.getFileCache(f)?.frontmatter; return m && (m.title || m.Titre) && f.stat.size > 4000; });
		const file = titled[Math.floor(titled.length / 2)] ?? files[0];
		S.watch();
		S.editAt = performance.now();
		if (kind === 'body') await app.vault.process(file, (text) => { const at = text.indexOf(' the ', Math.floor(text.length / 3)); return at < 0 ? text + '\nperf\n' : text.slice(0, at) + ' one ' + text.slice(at + 5); });
		else await app.fileManager.processFrontMatter(file, (m) => { const key = m.title ? 'title' : 'Titre'; m[key] = String(m[key] ?? 'Title').replace(/ \(\d+\)$/, '') + ' (' + Math.floor(Math.random() * 1e6) + ')'; });
		return file.path;
	};
	S.memory = async () => {
		for (let i = 0; i < 3; i++) { window.gc?.(); await wait(300); }
		const metrics = require('@electron/remote').app.getAppMetrics();
		return { heapMB: performance.memory.usedJSHeapSize / 1048576, workingSetMB: metrics.reduce((a, m) => a + m.memory.workingSetSize, 0) / 1024,
			privateMB: metrics.reduce((a, m) => a + (m.memory.privateBytes ?? 0), 0) / 1024, processes: metrics.length };
	};
	// main.js compiled and run once more, apart from Obsidian (its modules stubbed); a new comment each time so that
	// nothing compiled before is reused.
	S.evaluate = async () => {
		const code = await app.vault.adapter.read(app.vault.configDir + '/plugins/sci-graph/main.js');
		const Stub = function () { return Stub; };
		const stubs = new Proxy({}, { get: (_, name) => (name === '__esModule' ? false : Stub) });
		const need = (name) => (name === 'obsidian' || name.startsWith('@') || name === 'electron' ? stubs : window.require(name));
		const module = { exports: {} };
		const t = performance.now();
		new Function('require', 'module', 'exports', code + '\n//' + Math.random())(need, module, module.exports);
		return performance.now() - t;
	};
	S.speed = () =>{ const t = performance.now(); let x = 0; for (let i = 0; i < 2e7; i++) x += Math.sqrt(i); return x > 0 ? performance.now() - t : 0; };
})()`;

// ----- The copy and the instance -----

console.error(`Copying ${source} to ${vault}...`);
rmSync(vault, { recursive: true, force: true });
cpSync(source, vault, { recursive: true, preserveTimestamps: true });
const obsidian = join(vault, '.obsidian');
rmSync(join(obsidian, 'workspace.json'), { force: true });
const dataFile = join(obsidian, 'plugins', 'sci-graph', 'data.json');
const data = existsSync(dataFile) ? JSON.parse(readFileSync(dataFile, 'utf8')) : {};
writeFileSync(dataFile, JSON.stringify({ ...data, idleEnabled: false }));

const app = await launch({ vault, port: 9300 + (process.pid % 600), flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
const { cdp, run, until } = app;
const raw = { source, rate, runs, machine: { cpu: cpus()[0].model, threads: cpus().length, ramGB: Math.round(totalmem() / 2 ** 30) }, startup: [], open: {}, rest: {}, edits: {}, memory: {}, fps: {}, profiles: [] };
const log = (message) => console.error(`[${new Date().toTimeString().slice(0, 8)}] ${message}`);

const busy = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
const profiled = async (name, work) => {
	if (!profileDir || raw.profiles.includes(name)) return work();
	await cdp.send('Profiler.enable');
	await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
	await cdp.send('Profiler.start');
	const result = await work();
	const { profile } = await cdp.send('Profiler.stop');
	writeFileSync(join(profileDir, `${name}.cpuprofile`), JSON.stringify(profile));
	raw.profiles.push(name);
	return result;
};

async function window_() {
	await run(`(() => { const w = require('@electron/remote').getCurrentWindow(); if (w.isMinimized() || !w.isVisible()) w.showInactive(); })()`);
}

/** Reloads Obsidian's window with the plugin enabled: what happens when the user starts it, caches in place. */
async function start(index) {
	await cdp.send('Page.reload');
	await sleep(1500);
	await until('window.__perf?.marks.ready !== undefined', 900);
	await run(PAGE);
	const marks = await run('window.__perf.marks');
	const loading = await run(`window.__perf.tasks(0, ${marks.ready})`);
	const reading = await run(`window.__perf.tasks(${marks.layoutReady}, ${marks.ready})`);
	// The index files are written 30 s after the notes are read: the wait covers it.
	await sleep(40000);
	const settled = await run('window.__perf.quiet(5000, 180000)');
	const after = await run(`window.__perf.tasks(${marks.ready}, ${settled.now})`);
	raw.startup.push({ scriptMs: marks.scriptMs, onloadMs: marks.onloadMs, readyMs: marks.ready - marks.layoutReady, reading, loading, after, quietAfterMs: settled.until - marks.ready });
	await window_();
	log(`start ${index}: ready ${Math.round(marks.ready - marks.layoutReady)} ms after layout`);
}

async function rest(name) {
	await run('window.__perf.quiet(4000, 60000)');
	await sleep(3000);
	await run(`(() => { const S = window.__perf; S.fired = {}; S.stacks = true; require('@electron/remote').app.getAppMetrics(); })()`);
	const frames = () => run(`app.workspace.getLeavesOfType('sci-graph-graph')[0]?.view?.scene?.framesDrawn ?? 0`);
	const f0 = await frames();
	const before = await busy();
	const t0 = await run('performance.now()');
	await profiled(`rest-${name}`, () => sleep(30000));
	const after = await busy();
	const cpu = await run(`require('@electron/remote').app.getAppMetrics().reduce((a, m) => a + m.cpu.percentCPUUsage, 0)`);
	const fired = await run('(() => { window.__perf.stacks = false; return window.__perf.fired; })()');
	raw.rest[name] = { frames: (await frames()) - f0, busyMs: (after.TaskDuration - before.TaskDuration) * 1000, scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000, processCpuPercent: cpu, tasks: await run(`window.__perf.tasks(${t0})`), fired };
}

async function edits(name, times) {
	for (const kind of onlyEdits ? ['title'] : ['body', 'title']) {
		const key = `${kind} edit, ${name}`;
		raw.edits[key] = [];
		for (let i = 0; i < times; i++) {
			await run('window.__perf.quiet(4000, 90000)');
			const m0 = await busy();
			let m10, sample;
			await profiled(`edit-${kind}-${name}`.replaceAll(' ', '-'), async () => {
				await run(`window.__perf.edit('${kind}')`);
				await sleep(10000);
				m10 = await busy();
				sample = { first: await run('window.__perf.tasks(window.__perf.editAt, window.__perf.editAt + 10000)') };
				// The snapshot is written 20 s after a change, the index files 30 s after: the window goes on until both.
				await sleep(40000);
			});
			const m50 = await busy();
			sample.first.busyMs = (m10.TaskDuration - m0.TaskDuration) * 1000;
			sample.later = { ...(await run('window.__perf.tasks(window.__perf.editAt + 10000, window.__perf.editAt + 50000)')), busyMs: (m50.TaskDuration - m10.TaskDuration) * 1000 };
			sample.calls = await run('window.__perf.calls.map((c) => ({ name: c.name, at: Math.round(c.at - window.__perf.editAt), sync: Math.round(c.sync), wall: c.wall === null ? null : Math.round(c.wall) }))');
			raw.edits[key].push(sample);
			log(`${key} ${i + 1}: busy ${Math.round(sample.first.busyMs)} ms, longest ${sample.first.longest} ms`);
		}
	}
}

try {
	await until('typeof app !== "undefined" && app.workspace?.layoutReady === true', 90);
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
	await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: BOOT });
	await cdp.send('Performance.enable');

	// Warm-up, not measured: Obsidian indexes the copy, the plugin writes its caches, each style opens once.
	log('warm-up (not measured)');
	await run('app.plugins.setEnable(true)');
	await run('app.plugins.loadManifests()');
	await run(`app.plugins.enablePluginAndSave('sci-graph')`);
	await until(`${P}?.ready === true`, 1800);
	await cdp.send('Page.reload');
	await sleep(1500);
	await until('window.__perf?.marks.ready !== undefined', 900);
	await run(PAGE);
	await window_();
	raw.works = await run(`${P}.index.works.size`);
	raw.notes = await run(`app.vault.getMarkdownFiles().length`);
	for (const [name, state] of Object.entries(STYLES)) {
		const opened = await run(`window.__perf.open(${JSON.stringify(state)}, 900000)`);
		log(`warm-up ${name}: ${JSON.stringify(opened)}`);
		await sleep(5000);
		await run('window.__perf.close()');
	}
	await sleep(25000);

	await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
	raw.speedX1 = await run('window.__perf.speed()');
	await cdp.send('Emulation.setCPUThrottlingRate', { rate });

	let starts = 0;
	if (onlyEdits) {
		await start(++starts);
		raw.speedThrottled = await run('window.__perf.speed()');
		for (const [name, state] of Object.entries(STYLES)) {
			await run(`window.__perf.open(${JSON.stringify(state)}, 600000)`);
			await edits(`${name} open`, runs);
			await run('window.__perf.close()');
		}
		await edits('no view', runs);
	}
	for (const [name, state] of onlyEdits ? [] : Object.entries(STYLES)) {
		raw.open[name] = [];
		raw.memory[`after opening ${name}`] = [];
		for (let r = 0; r < runs; r++) {
			if (profileDir && !raw.profiles.includes('startup')) await profiled('startup', () => start(++starts));
			else await start(++starts);
			raw.speedThrottled = await run('window.__perf.speed()');
			(raw.memory.ready ??= []).push(await run('window.__perf.memory()'));
			const cold = await profiled(`open-${name}`, () => run(`window.__perf.open(${JSON.stringify(state)}, 600000)`));
			raw.memory[`after opening ${name}`].push(await run('window.__perf.memory()'));
			await run('window.__perf.close()');
			const warm = await run(`window.__perf.open(${JSON.stringify(state)}, 600000)`);
			raw.open[name].push({ cold, warm });
			log(`${name} ${r + 1}: drawn ${Math.round(cold.drawn)} ms, settled ${Math.round(cold.settled)} ms, again ${Math.round(warm.drawn)} ms`);
			if (r === 0) {
				await rest(`${name} open`);
				if (name === 'Map') for (const kind of ['pan', 'zoom']) {
					raw.fps[kind] = [];
					for (let i = 0; i < runs; i++) raw.fps[kind].push(await profiled(`map-${kind}`, () => run(`window.__perf.move('${kind}', 6)`)));
				}
				await edits(`${name} open`, runs);
			}
			await run('window.__perf.close()');
			if (r === 0 && name === 'Map') {
				await rest('no view');
				await edits('no view', runs);
			}
			// Last before the reload: it leaves a second copy of the code in memory.
			(raw.evaluate ??= []).push(await run('window.__perf.evaluate()'));
		}
	}
} finally {
	if (option('json', null)) writeFileSync(option('json'), JSON.stringify(raw, null, 1));
	await app.close();
	if (!args.includes('--keep')) {
		try {
			rmSync(vault, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
		} catch {
			console.warn(`Could not remove ${vault}.`);
		}
	}
}

// ----- The table -----

const median = (values = []) => {
	const s = values.filter((v) => v !== null && v !== undefined && !Number.isNaN(v)).sort((a, b) => a - b);
	return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
const cell = (values, digits = 0) => {
	const m = median(values);
	if (m === null) return '-';
	const f = (v) => v.toFixed(digits);
	return values.length > 1 ? `${f(m)} (${f(Math.min(...values))}-${f(Math.max(...values))})` : f(m);
};
const rows = [];
const row = (what, values = [], unit, budget, digits) => {
	const m = median(values);
	rows.push(`| ${what} | ${cell(values, digits)} | ${unit} | ${budget === undefined || m === null ? '' : budget(m) ? 'ok' : 'OVER'} |`);
};
const block = (v) => v <= 50;
const s = raw.startup;
row('main.js compiled and run', raw.evaluate, 'ms', block);
row('plugin script at startup (read, compile, run, construct)', s.map((x) => x.scriptMs), 'ms', block);
row('plugin onload',s.map((x) => x.onloadMs), 'ms', block);
row('layout ready to plugin ready', s.map((x) => x.readyMs), 'ms');
row('  longest task while reading the corpus', s.map((x) => x.reading.longest), 'ms', block);
row('  tasks > 50 ms while reading', s.map((x) => x.reading.over50), 'tasks');
row('background after ready: busy in long tasks', s.map((x) => x.after.total), 'ms');
row('  longest task after ready', s.map((x) => x.after.longest), 'ms', block);
for (const [name, samples] of Object.entries(raw.open)) {
	for (const [when, label] of [['cold', 'first opening'], ['warm', 'opened again']]) {
		const of = samples.map((x) => x[when]);
		const works = of[0]?.works;
		row(`${name} (${works} works), ${label}: drawn`, of.map((x) => x.drawn), 'ms', (v) => v <= 2000);
		row(`${name}, ${label}: settled`, of.map((x) => x.settled), 'ms');
		row(`${name}, ${label}: longest task`, of.map((x) => x.longest), 'ms', block);
		row(`${name}, ${label}: tasks > 50 ms`, of.map((x) => x.over50), 'tasks');
		row(`${name}, ${label}: total of long tasks`, of.map((x) => x.total), 'ms');
	}
}
for (const [name, samples] of Object.entries(raw.edits)) {
	row(`${name}: main thread busy, 0-10 s`, samples.map((x) => x.first.busyMs), 'ms');
	row(`${name}: longest task, 0-10 s`, samples.map((x) => x.first.longest), 'ms', block);
	row(`${name}: main thread busy, 10-50 s`, samples.map((x) => x.later.busyMs), 'ms');
	row(`${name}: longest task, 10-50 s`, samples.map((x) => x.later.longest), 'ms', block);
}
for (const [name, r] of Object.entries(raw.rest)) {
	row(`rest 30 s, ${name}: frames drawn`, [r.frames], 'frames', (v) => v === 0);
	row(`rest 30 s, ${name}: main thread busy`, [r.busyMs], 'ms');
	row(`rest 30 s, ${name}: CPU of all processes`, [r.processCpuPercent], '%', undefined, 1);
	row(`rest 30 s, ${name}: timers and frame callbacks`, [Object.values(r.fired).reduce((a, n) => a + n, 0)], 'fired');
}
for (const [name, samples] of Object.entries(raw.memory)) {
	// "ready" is taken once the background work after the start has ended (the index files included).
	row(`memory ${name === 'ready' ? 'after the start has settled' : name}: JS heap`,samples.map((x) => x.heapMB), 'MB');
	row(`memory ${name}: all processes, private`, samples.map((x) => x.privateMB), 'MB');
}
for (const [kind, samples] of Object.entries(raw.fps)) {
	row(`Map ${kind}: frames/s`, samples.map((x) => x.fps), 'fps', (v) => v >= 55, 1);
	row(`Map ${kind}: 95th percentile between frames`, samples.map((x) => x.p95), 'ms');
	row(`Map ${kind}: longest task`, samples.map((x) => x.longest), 'ms', block);
}
let graphics = '';
try {
	graphics = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController).Name -join ", "']).toString().trim();
} catch {
	// Not Windows.
}
console.log(`\nSci-Graph performance: ${source}`);
console.log(`${raw.notes} notes, ${raw.works} works. CPU throttled x${rate} (a fixed loop: ${Math.round(raw.speedX1)} ms at x1, ${Math.round(raw.speedThrottled)} ms throttled). ${raw.machine.cpu}, ${raw.machine.threads} threads, ${raw.machine.ramGB} GB, ${graphics}. Median (min-max) of ${runs} runs.\n`);
console.log('| measure | value | unit | budget |\n|---|---|---|---|');
console.log(rows.join('\n'));
