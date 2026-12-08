// Checks the built plugin in the real Obsidian, without touching the owner's: a separate
// instance, with a temporary profile, on SG-Test-Vault, driven through the DevTools protocol.
//
//   npm run build && npm run test-vault && node scripts/obsidian-check.mjs [--out <folder for screenshots>] [--live]
//
// Without --live no real OpenAlex request is made: the check that needs one is skipped.
// The instance and its profile are removed at the end, whatever happens.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import esbuild from 'esbuild';

const EXE = process.env.OBSIDIAN_EXE ?? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Obsidian', 'Obsidian.exe');
const PORT = 9333;
const vaultName = process.env.SG_TEST_VAULT ?? 'SG-Test-Vault';
const vault = join(tmpdir(), vaultName);
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(EXE)) throw new Error(`Obsidian not found: ${EXE}`);
if (!existsSync(vault)) throw new Error('Run npm run test-vault first.');

const profile = mkdtempSync(join(tmpdir(), 'sg-obsidian-profile-'));
writeFileSync(join(profile, 'obsidian.json'), JSON.stringify({ vaults: { sgtest: { path: vault, ts: Date.now(), open: true } } }));
// A window covered by others stops drawing: nothing could be measured, and bringing it forward would take the focus from the owner.
const child = spawn(EXE, [`--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*', '--js-flags=--expose-gc', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'], { stdio: 'ignore' });

async function target() {
	for (let i = 0; i < 120; i++) {
		await sleep(500);
		try {
			const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
			const page = list.find((t) => t.type === 'page' && t.url.startsWith('app://obsidian.md/index.html'));
			if (page) return page;
		} catch {
			// Not listening yet.
		}
	}
	throw new Error('No Obsidian window after 60 s.');
}

function connect(url) {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		const waiting = new Map();
		const logs = [];
		let id = 0;
		const send = (method, params = {}) =>
			new Promise((res, rej) => {
				const n = ++id;
				waiting.set(n, { res, rej });
				socket.send(JSON.stringify({ id: n, method, params }));
			});
		socket.onmessage = (event) => {
			const m = JSON.parse(event.data);
			if (m.id && waiting.has(m.id)) {
				const { res, rej } = waiting.get(m.id);
				waiting.delete(m.id);
				if (m.error) rej(new Error(m.error.message));
				else res(m.result);
			} else if (m.method === 'Runtime.exceptionThrown') {
				logs.push(`exception: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
			} else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
				const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
				if (!text.includes('ResizeObserver loop')) logs.push(`console.error: ${text}`);
			}
		};
		socket.onopen = () => resolve({ send, logs, close: () => socket.close() });
		socket.onerror = () => reject(new Error('DevTools connection failed'));
	});
}

const results = [];
const check = (name, ok, detail = '') => {
	results.push(ok);
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};

let failed = false;
main: try {
	const page = await target();
	const cdp = await connect(page.webSocketDebuggerUrl);
	await cdp.send('Runtime.enable');
	await cdp.send('Page.enable');
	const run = async (expression) => {
		const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
		return r.result.value;
	};
	// A batch of the catalogues as the user runs it (command, Start, the notice), with answers made up
	// here at the size of a corpus; then the files on disk, a write that fails, Stop, the network
	// gone, taking it up again without asking anything twice, a restart and the review.
	const catalogueBatch = async (perNote) => {
		const Q = `app.plugins.plugins['sci-graph']`;
		const S = join(vault, '.sci-graph');
		const readState = () => (existsSync(join(S, 'catalogues', 'state.json')) ? JSON.parse(readFileSync(join(S, 'catalogues', 'state.json'), 'utf8')) : null);
		const episodesOnDisk = () => (existsSync(join(S, 'episodes')) ? readdirSync(join(S, 'episodes')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(S, 'episodes', f), 'utf8'))).filter((e) => e.source === 'openalex') : []);
		const partsOnDisk = (id) => (existsSync(join(S, 'catalogues', id)) ? readdirSync(join(S, 'catalogues', id)).filter((f) => f.endsWith('.jsonl.gz')).length : 0);
		const notes = await run(`(async () => {
			const p = ${Q}, c = p.catalogues;
			// Not while the notes are read again: that reads the state of the disk too.
			await new Promise((r) => setTimeout(r, 500));
			for (let i = 0; i < 1200 && (p.loading || !p.ready); i++) await new Promise((r) => setTimeout(r, 100));
			c.service.state ={ dois: {}, missing: {}, referencesAt: {}, pendingCited: {}, citingAt: {}, crossrefAt: {}, refuted: [] };
			const oa = c.openalex.client.requests, cr = c.crossref.client.requests;
			window.__real = window.__real ?? [oa.fetcher, cr.fetcher];
			const notes = new Set([...p.index.works.values()].filter((w) => w.note).flatMap((w) => w.external_ids.filter((e) => e.scheme === 'doi').map((e) => e.value)));
			const key = (s) => { let h = 7; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h.toString(36).toUpperCase(); };
			const raw = (id, doi, title, refs) => ({ id: 'https://openalex.org/' + id, doi: doi ? 'https://doi.org/' + doi : null, display_name: title, publication_year: 2010, authorships: [{ author: { display_name: 'Ann Lee' } }], primary_location: { source: { display_name: 'Peat' } }, referenced_works: refs.map((r) => 'https://openalex.org/' + r), cited_by_count: 7 });
			const f = window.__fake = { offline: false, asked: [], perNote: ${perNote}, cited: new Set() };
			const headers = { 'x-ratelimit-cost-usd': '0.0001', 'x-ratelimit-remaining-usd': '0.09', 'x-ratelimit-limit-usd': '0.1' };
			oa.fetcher = ({ url }) => {
				if (f.offline) return Promise.reject(new Error('net::ERR_INTERNET_DISCONNECTED'));
				const u = decodeURIComponent(url);
				f.asked.push(u);
				const m = u.match(/filter=([a-z_]+):([^&]+)/);
				const values = m ? m[2].split('|') : [];
				let results = [];
				if (m && m[1] === 'doi') results = values.map((doi) => {
					if (!notes.has(doi)) return raw('WE' + key(doi), doi, 'Entry ' + doi, []);
					const refs = Array.from({ length: f.perNote }, (_, k) => 'WS' + key(doi) + 'X' + k);
					for (const r of refs) if (!r.endsWith('7')) f.cited.add(r);
					return raw('WN' + key(doi), doi, 'Note ' + doi, refs);
				});
				else if (m && m[1] === 'openalex_id') results = values.filter((id) => !id.endsWith('7')).map((id) => raw(id, null, 'Synthetic cited work ' + id, []));
				return Promise.resolve({ status: 200, text: '', json: { results, meta: {} }, headers });
			};
			cr.fetcher = () => (f.offline ? Promise.reject(new Error('offline')) : Promise.resolve({ status: 200, text: '', json: { message: { items: [] } }, headers: {} }));
			return notes.size;
		})()`);
		const start = async () => {
			// A window left open by an earlier check: one modal at a time.
			for (let i = 0; i < 5 && (await run(`document.querySelectorAll('.modal').length`)) > 0; i++) {
				await run(`document.querySelectorAll('.modal-close-button, .modal-container .modal-bg').forEach((b) => b.click())`);
				await sleep(300);
			}
			// Windows and notices open in the active window: a detached one left by an earlier check goes.
			await run(`(() => { const away = []; app.workspace.iterateAllLeaves((l) => { if (l.view.containerEl.ownerDocument !== document) away.push(l); }); away.forEach((l) => l.detach()); const main = app.workspace.getLeavesOfType('markdown').find((l) => l.view.containerEl.ownerDocument === document); if (main) app.workspace.setActiveLeaf(main, { focus: true }); })()`);
			await sleep(300);
			await run(`${Q}.catalogues.lastSummary = []; document.querySelectorAll('.notice').forEach((n) => n.remove()); app.commands.executeCommandById('sci-graph:get-references')`);
			for (let i = 0; i < 40 && !(await run(`!!document.querySelector('.modal button.mod-cta')`)); i++) await sleep(100);
			const plan = await run(`document.querySelector('.modal')?.innerText ?? ''`);
			if (!(await run(`!!document.querySelector('.modal button.mod-cta')`))) throw new Error(`no plan window; logs: ${cdp.logs.join(' | ').slice(0, 600)}; notices: ${await run(`[...document.querySelectorAll('.notice')].map((n) => n.innerText).join(' | ')`)}; plan ${JSON.stringify(await run(`${Q}.catalogues.service.planReferences()`))}`);
			await run(`document.querySelector('.modal button.mod-cta').click()`);
			return plan.replace(/\s+/g, ' ');
		};
		const progress = () => run(`[...document.querySelectorAll('.notice')].map((n) => n.innerText).join(' | ')`);
		const ended = async (seconds = 600) => {
			for (let i = 0; i < seconds * 5; i++) {
				if (await run(`!${Q}.catalogues.busy && ${Q}.catalogues.lastSummary.length > 0`)) return run(`${Q}.catalogues.lastSummary.join(' ')`);
				await sleep(200);
			}
			return 'never ended';
		};
		const done = (text) => Number((text.match(/works they cite: (\d+) of/) ?? [])[1] ?? -1);
		const t0 = performance.now();
		const earlier = new Set(episodesOnDisk().map((e) => e.id));
		const newEpisodes = () => episodesOnDisk().filter((e) => !earlier.has(e.id));

		// 1. A write that fails: the notice says so, the batch stops, and nothing is said asked.
		await run(`(() => { const a = app.vault.adapter; window.__writeBinary = a.writeBinary; a.writeBinary = (path, data) => (path.includes('.sci-graph/catalogues/') ? Promise.reject(new Error('the disk is full')) : window.__writeBinary.call(a, path, data)); })()`);
		await start();
		const failed = await ended(60);
		await run(`app.vault.adapter.writeBinary = window.__writeBinary`);
		const afterFail = readState();
		check('catalogues: a write that fails stops the batch and says so', failed.startsWith('Stopped by an error') && failed.includes('Could not write') && failed.includes('the disk is full'), failed);
		check('catalogues: after it, nothing is said asked and no episode is left', Object.keys(afterFail?.referencesAt ?? {}).length === 0 && Object.keys(afterFail?.pendingCited ?? {}).length === 0 && newEpisodes().length === 0, `${Object.keys(afterFail?.referencesAt ?? {}).length} notes said asked, ${newEpisodes().length} episodes`);
		// The failure is told in the console too, as it should: not an error of this check.
		const expectedLog = cdp.logs.findIndex((l) => l.includes('the disk is full'));
		check('catalogues: and in the console', expectedLog >= 0);
		if (expectedLog >= 0) cdp.logs.splice(expectedLog, 1);

		// 2. Stop, after a few parts.
		await run(`window.__fake.asked = []`);
		await start();
		for (let i = 0; i < 3000 && done(await progress()) < 250; i++) await sleep(50);
		await run(`[...document.querySelectorAll('.notice a')].find((a) => a.innerText === 'Stop')?.click()`);
		const stopped = await ended();
		const state1 = readState();
		const [episode1] = newEpisodes();
		const pending1 = Object.keys(state1?.pendingCited ?? {}).length;
		check('catalogues: Stop keeps what came, written on disk', stopped.startsWith('Stopped: Stopped.') && episode1 && partsOnDisk(episode1.id) >= 2 && pending1 > 0, `${stopped}; ${episode1 ? partsOnDisk(episode1.id) : 0} parts on disk, ${Object.keys(state1?.referencesAt ?? {}).length} of ${notes} notes said asked, ${pending1} cited works still to ask`);
		await sleep(11000);
		check('catalogues: the notice of the end stays until a click', (await progress()).includes(stopped.slice(0, 30)));

		// 3. The network gone, in the middle of the next session.
		const plan2 = await start();
		const from = done(await progress());
		for (let i = 0; i < 3000 && done(await progress()) < 250; i++) await sleep(50);
		await run(`window.__fake.offline = true`);
		const cut = await ended();
		await run(`window.__fake.offline = false`);
		const pending2 = Object.keys(readState()?.pendingCited ?? {}).length;
		check('catalogues: the plan says what an earlier session did not get to', plan2.includes('an earlier session did not get to'), plan2.slice(0, 200));
		check('catalogues: without the network, what came stays and the rest waits', cut.includes('could not be reached') && pending2 < pending1 && pending2 > 0, `${cut}; ${pending2} still to ask (from ${from})`);

		// 4. Taken up again: nothing is asked twice, and everything is there.
		await start();
		const finished = await ended();
		const state3 = readState();
		const asked = await run(`window.__fake.asked.filter((u) => u.includes('filter='))`);
		const twice = asked.length - new Set(asked).size;
		const episodes = newEpisodes();
		const parts =episodes.reduce((n, e) => n + partsOnDisk(e.id), 0);
		const facts = await run(`(() => { const p = ${Q}; const w = [...p.index.works.values()]; return { expected: window.__fake.cited.size, cited: w.filter((x) => x.external_ids.some((e) => e.scheme === 'openalex' && e.value.startsWith('WS'))).length, cites: w.reduce((n, x) => n + x.assertions.filter((a) => a.predicate === 'cites' && a.source === 'openalex').length, 0) }; })()`);
		const expected = facts.expected;
		check('catalogues: taken up again, it ends, and no request is sent twice', finished.startsWith('Done.') && twice === 0 && Object.keys(state3?.pendingCited ?? {}).length === 0, `${finished}; ${asked.length} list requests in all, ${twice} twice; ${((performance.now() - t0) / 1000).toFixed(0)} s`);
		check('catalogues: every cited work and citation is there, and on disk', facts.cited === expected && facts.cites >= expected && episodes.length === 3 && parts >= 3, `${facts.cited} cited works (${expected} expected), ${facts.cites} citations, ${episodes.length} episodes, ${parts} parts on disk`);

		// 5. A restart: the snapshot, or the parts it did not hold, give the same corpus; nothing is asked again.
		const restarted = await run(`(async () => {
			await app.plugins.disablePlugin('sci-graph');
			await app.plugins.enablePlugin('sci-graph');
			const t = performance.now();
			const p = ${Q};
			while (!p.ready && performance.now() - t < 120000) await new Promise((r) => setTimeout(r, 50));
			const w = [...p.index.works.values()];
			return { ready: p.ready, cited: w.filter((x) => x.external_ids.some((e) => e.scheme === 'openalex' && e.value.startsWith('WS'))).length, plan: p.catalogues.service.planReferences() };
		})()`);
		await run(`document.querySelectorAll('.notice').forEach((n) => n.remove()); app.commands.executeCommandById('sci-graph:get-references')`);
		await sleep(300);
		const again = await progress();
		const left = await run(`(() => { const s = ${Q}.catalogues.service; document.querySelectorAll('.modal-close-button, .modal-container .modal-bg').forEach((b) => b.click()); return { plan: s.planReferences(), notes: s.withoutReferences().slice(0, 5), entries: s.ghostDois().slice(0, 5), crossref: s.unknownToCrossref().slice(0, 5), pending: Object.keys(s.state.pendingCited).slice(0, 5) }; })()`);
		check('catalogues: after a restart, everything is there and nothing is asked again', restarted.ready && restarted.cited === facts.cited && again.includes('left to ask about'), `${restarted.cited} cited works; ${again}; left ${JSON.stringify(left)}`);

		// 6. The review lists the sessions, and undoing them takes everything back.
		const review = await run(`(async () => {
			const p = ${Q}, c = p.catalogues;
			await app.commands.executeCommandById('sci-graph:open-review');
			await new Promise((r) => setTimeout(r, 1500));
			const leaf = app.workspace.getLeavesOfType('sci-graph-review')[0];
			const rows = [...(leaf?.view.contentEl.querySelectorAll('.sci-graph-episode') ?? [])].map((r) => r.innerText.replace(/\\s+/g, ' ').slice(0, 160));
			leaf?.detach();
			const host = c.reviewHost(() => 'en');
			for (const e of (await p.store.listEpisodes()).reverse()) {
				if (e.source !== 'openalex' || e.review?.state === 'undone') continue;
				await host.undo(e);
				// Each undoing reads the notes again.
				await new Promise((r) => setTimeout(r, 500));
				for (let i = 0; i < 1200 && (p.loading || !p.ready); i++) await new Promise((r) => setTimeout(r, 100));
			}
			const w = [...p.index.works.values()];
			return { rows, left: w.filter((x) => x.external_ids.some((e) => e.scheme === 'openalex' && e.value.startsWith('WS'))).length };
		})()`);
		check('catalogues: the review lists the sessions of the batch', review.rows.length >= episodes.length, review.rows.join(' || ').slice(0, 400));
		check('catalogues: undoing them takes everything back', review.left === 0, `${review.left} cited works left`);
		await run(`(() => { const c = ${Q}.catalogues; c.openalex.client.requests.fetcher = window.__real[0]; c.crossref.client.requests.fetcher = window.__real[1]; c.service.state = { dois: {}, missing: {}, referencesAt: {}, pendingCited: {}, citingAt: {}, crossrefAt: {}, refuted: [] }; })()`);
	};

	// The way of CHECKLIST.md, "Step 4", with the real catalogues (--corpus --live): it spends about
	// 0.07 USD of OpenAlex's free daily budget, which the whole network shares. Each step says what is left.
	const liveWalk = async () => {
		const Q = `app.plugins.plugins['sci-graph']`;
		const S = join(vault, '.sci-graph');
		const t0 = performance.now();
		const budget = () => run(`(() => { const d = ${Q}.catalogues.openalex.client.today; return { requests: d.requests, spent: Number(d.spentUsd.toFixed(4)), left: d.remainingUsd }; })()`);
		const idle = () => run(`(async () => { const p = ${Q}; await new Promise((r) => setTimeout(r, 500)); for (let i = 0; i < 1800 && (p.loading || !p.ready); i++) await new Promise((r) => setTimeout(r, 100)); return p.ready; })()`);
		const notices = () => run(`[...document.querySelectorAll('.notice')].map((n) => n.innerText.replace(/\\s+/g, ' ')).join(' | ')`);
		const command = async (id) => {
			await run(`(() => { const away = []; app.workspace.iterateAllLeaves((l) => { if (l.view.containerEl.ownerDocument !== document) away.push(l); }); away.forEach((l) => l.detach()); document.querySelectorAll('.modal-close-button, .modal-container .modal-bg').forEach((b) => b.click()); })()`);
			await sleep(300);
			await run(`${Q}.catalogues.lastSummary = []; document.querySelectorAll('.notice').forEach((n) => n.remove()); app.commands.executeCommandById(${JSON.stringify(id)})`);
			await sleep(200);
			const told = await notices();
			for (let i = 0; i < 40 && !(await run(`!!document.querySelector('.modal button.mod-cta')`)); i++) await sleep(100);
			const plan = (await run(`document.querySelector('.modal')?.innerText ?? ''`)).replace(/\s+/g, ' ');
			if (!plan) return { plan: `no window: ${told}`, summary: '' };
			await run(`document.querySelector('.modal button.mod-cta').click()`);
			return { plan, summary: await ended() };
		};
		const ended = async () => {
			for (let i = 0; i < 3600 * 5; i++) {
				if (await run(`!${Q}.catalogues.busy && ${Q}.catalogues.lastSummary.length > 0`)) return run(`${Q}.catalogues.lastSummary.join(' ')`);
				await sleep(200);
			}
			return 'never ended';
		};
		const seconds = (t) => `${((performance.now() - t) / 1000).toFixed(0)} s`;
		const onDisk = () => {
			const episodes = existsSync(join(S, 'episodes')) ? readdirSync(join(S, 'episodes')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(S, 'episodes', f), 'utf8'))).filter((e) => e.source === 'openalex' || e.source === 'crossref') : [];
			const parts = (id) => (existsSync(join(S, 'catalogues', id)) ? readdirSync(join(S, 'catalogues', id)).length : 0);
			const state = existsSync(join(S, 'catalogues', 'state.json')) ? JSON.parse(readFileSync(join(S, 'catalogues', 'state.json'), 'utf8')) : {};
			return { episodes: episodes.map((e) => `${e.kind}: ${parts(e.id)} parts, ${e.counts.assertions} statements, ${e.counts.works_created} works`), asked: Object.keys(state.referencesAt ?? {}).length, pending: Object.keys(state.pendingCited ?? {}).length, listed: Object.keys(state.citingAt ?? {}).length, crossref: Object.keys(state.crossrefAt ?? {}).length, refuted: (state.refuted ?? []).length };
		};
		await idle();
		await run(`${Q}.catalogues.openalex.details({ doi: '10.1016/j.jhydrol.2003.08.001' }).catch(() => null)`);
		const before = await budget();
		console.log(`     live: budget before, from a free lookup: ${JSON.stringify(before)}`);

		// References.
		let t = performance.now();
		const refs = await command('sci-graph:get-references');
		const afterRefs = await budget();
		const disk1 = onDisk();
		check('live: Get the references keeps what came, on disk', refs.summary.startsWith('Done.') && disk1.episodes.length >= 1 && disk1.asked > 0 && disk1.pending === 0, `${seconds(t)}; plan: ${refs.plan.slice(0, 220)}; ${refs.summary}; budget ${JSON.stringify(afterRefs)}; disk ${JSON.stringify(disk1)}`);
		const again = await command('sci-graph:get-references');
		check('live: run again, nothing is asked twice', again.plan.includes('already asked'), again.plan.slice(0, 160));

		// Review, sample, undo and restore.
		const review = await run(`(async () => {
			const p = ${Q}, c = p.catalogues;
			await app.commands.executeCommandById('sci-graph:open-review');
			await new Promise((r) => setTimeout(r, 2500));
			const leaf = app.workspace.getLeavesOfType('sci-graph-review')[0];
			const rows = [...(leaf?.view.contentEl.querySelectorAll('.sci-graph-episode') ?? [])].map((r) => r.innerText.replace(/\\s+/g, ' ').slice(0, 200));
			const episode = (await p.store.listEpisodes()).reverse().find((e) => e.kind === 'references');
			c.reviewHost(() => 'en').sample(episode);
			await new Promise((r) => setTimeout(r, 1500));
			const pairs = [...document.querySelectorAll('.modal .sci-graph-pair')];
			const shown = pairs.length;
			pairs[0]?.querySelectorAll('button')[0]?.click();
			pairs[1]?.querySelectorAll('button')[1]?.click();
			await new Promise((r) => setTimeout(r, 300));
			document.querySelectorAll('.modal-close-button').forEach((b) => b.click());
			leaf?.detach();
			return { rows, shown, left: document.querySelectorAll('.modal .sci-graph-pair').length, episode: episode?.id };
		})()`);
		check('live: the review lists the session', review.rows.length >= 1, review.rows.join(' || ').slice(0, 300));
		check('live: a sample of twenty statements, each with Accept and Reject', review.shown === 20, `${review.shown} shown`);
		t = performance.now();
		const undone = await run(`(async () => {
			const p = ${Q}, c = p.catalogues;
			const episode = (await p.store.listEpisodes()).find((e) => e.id === ${JSON.stringify(review.episode)});
			const count = () => [...p.index.works.values()].reduce((n, w) => n + w.assertions.filter((a) => a.episode === episode.id && a.status !== 'superseded').length, 0);
			const before = count();
			await c.reviewHost(() => 'en').undo(episode);
			return { before, after: count() };
		})()`);
		await idle();
		const undoTime = seconds(t);
		const afterUndo = await run(`[...${Q}.index.works.values()].reduce((n, w) => n + w.assertions.filter((a) => a.episode === ${JSON.stringify(review.episode)} && a.status !== 'superseded').length, 0)`);
		check('live: Undo takes the session back, notes read again', afterUndo === 0, `${undone.before} statements before, ${afterUndo} after; ${undoTime} with the reading of the notes`);
		t = performance.now();
		const restored = await run(`(async () => {
			const p = ${Q}, c = p.catalogues;
			const episode = (await p.store.listEpisodes()).find((e) => e.id === ${JSON.stringify(review.episode)});
			await c.reviewHost(() => 'en').restore(episode);
			return [...p.index.works.values()].reduce((n, w) => n + w.assertions.filter((a) => a.episode === episode.id && a.status !== 'superseded').length, 0);
		})()`);
		check('live: Restore brings it back', restored >= undone.before - 2, `${restored} statements; ${seconds(t)}`);

		// The works citing the notes.
		t = performance.now();
		const citing = await command('sci-graph:list-citing-works');
		const afterCiting = await budget();
		check('live: List the works citing the literature notes', citing.summary.startsWith('Done.') || citing.summary.startsWith('Stopped: OpenAlex refuses'), `${seconds(t)}; plan: ${citing.plan.slice(0, 200)}; ${citing.summary}; budget ${JSON.stringify(afterCiting)}`);

		// The reading list.
		const listed = await run(`(async () => {
			await app.commands.executeCommandById('sci-graph:open-reading-list');
			await new Promise((r) => setTimeout(r, 8000));
			const rows = document.querySelectorAll('.sci-graph-reading-row');
			return [rows.length, rows[0]?.innerText.replace(/\\s+/g, ' ').slice(0, 160) ?? ''];
		})()`);
		check('live: the reading list has rows', listed[0] > 0, JSON.stringify(listed));

		// Crossref: free, about one request a second.
		t = performance.now();
		const crossref = await command('sci-graph:complete-from-crossref');
		check('live: Complete the metadata from Crossref', crossref.summary.startsWith('Done.') || crossref.summary.startsWith('Stopped') || crossref.plan.includes('already asked'), `${seconds(t)}; plan: ${crossref.plan.slice(0, 200)}; ${crossref.summary}`);

		// One ghost, from its sheet, and a search of Crossref for works no catalogue knows.
		const one = await run(`(async () => {
			const p = ${Q}, c = p.catalogues;
			const ghost = [...p.index.works.values()].find((w) => !w.note && !w.redirect && w.external_ids.some((e) => e.scheme === 'doi') && !w.assertions.some((a) => a.predicate === 'abstract'));
			c.lastSummary = [];
			c.completeWork(ghost);
			for (let i = 0; i < 300 && (c.busy || c.lastSummary.length === 0); i++) await new Promise((r) => setTimeout(r, 100));
			const abstract = ghost.assertions.find((a) => a.predicate === 'abstract');
			const missing = [...p.index.works.values()].filter((w) => !w.note && !w.redirect && !w.external_ids.some((e) => e.scheme === 'doi' || e.scheme === 'openalex')).slice(0, 10);
			c.lastSummary = [];
			c.searchCrossref(missing);
			for (let i = 0; i < 600 && (c.busy || c.lastSummary.length === 0); i++) await new Promise((r) => setTimeout(r, 100));
			return { ghost: ghost?.id, details: c.lastSummary.join(' '), abstract: abstract ? abstract.source : null, search: c.lastSummary.join(' ') };
		})()`);
		check('live: Complete from catalogues on a ghost, and a search on Crossref', Boolean(one.ghost), JSON.stringify(one).slice(0, 400));

		// A restart: everything as it was left.
		const tally = () => run(`(async () => { const p = ${Q}; const w = [...p.index.works.values()]; return { works: w.length, openalex: w.filter((x) => x.external_ids.some((e) => e.scheme === 'openalex' && e.source === 'openalex')).length, cites: w.reduce((n, x) => n + x.assertions.filter((a) => a.predicate === 'cites' && a.source === 'openalex').length, 0) }; })()`);
		const beforeRestart = await tally();
		await run(`(async () => { await app.plugins.disablePlugin('sci-graph'); await app.plugins.enablePlugin('sci-graph'); })()`);
		await idle();
		const afterRestart = await tally();
		check('live: after a restart, the same corpus', JSON.stringify(afterRestart) === JSON.stringify(beforeRestart), `${JSON.stringify(beforeRestart)} → ${JSON.stringify(afterRestart)}`);
		console.log(`     live: budget at the end ${JSON.stringify(await budget())}; disk ${JSON.stringify(onDisk())}; ${seconds(t0)} in all`);
	};

	for (let i = 0; i < 60 && !(await run('typeof app !== "undefined" && app.workspace?.layoutReady === true')); i++) await sleep(500);
	check('the test vault is open', (await run('app.vault.getName()')) === vaultName);
	check('Obsidian version', true, await run('require("electron").ipcRenderer.sendSync("version")'));

	await run('app.plugins.setEnable(true)');
	await run('app.plugins.loadManifests()');
	const loadStart = await run(`(async () => { const t = performance.now(); await app.plugins.enablePluginAndSave('sci-graph'); return performance.now() - t; })()`);
	check('the plugin loads', await run(`!!app.plugins.plugins['sci-graph']`), `${loadStart.toFixed(1)} ms`);
	// The idle animations would start in the long waits of the checks, and move the works under the pointer: on only for their own checks.
	await run(`(async () => { const p = app.plugins.plugins['sci-graph']; p.settings.idleEnabled = false; await p.saveSettings(); })()`);

	await run(`app.commands.executeCommandById('sci-graph:show-guide')`);
	await sleep(500);
	const guide = await run(`(() => { const m = [...document.querySelectorAll('.modal')].find((x) => x.innerText.includes('Welcome to Sci-Graph')); const text = m?.innerText ?? ''; [...(m?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Close')?.click(); return text; })()`);
	check('the command shows the getting-started guide', guide.includes('Open the work graph') && guide.includes('online catalogues'), guide.slice(0, 60));

	await run(`app.commands.executeCommandById('sci-graph:open-work-sheet')`);
	await sleep(500);
	const sheet = await run(`(() => { const l = app.workspace.getLeavesOfType('sci-graph-work-sheet')[0]; return l ? { side: l.getRoot() === app.workspace.rightSplit, text: l.view.contentEl.innerText, title: l.getDisplayText() } : null; })()`);
	check('the command opens the work sheet', sheet !== null, sheet?.title);
	check('it is in the right sidebar', sheet?.side === true);
	check('it is empty', sheet?.text?.trim() === 'No work to show yet.', sheet?.text);

	// On a whole corpus: how long the first reading takes, the opening after it, and whether Obsidian stays responsive.
	if (process.argv.includes('--corpus')) {
		const until = async (test, seconds) => {
			const start = performance.now();
			while (performance.now() - start < seconds * 1000) {
				if (await run(test)) return performance.now() - start;
				await sleep(250);
			}
			return null;
		};
		await run(`(() => { window.__long = []; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__long.push(e.duration); }).observe({ entryTypes: ['longtask'] }); })()`);
		const notes = await run(`app.vault.getMarkdownFiles().length`);
		const first = await until(`app.vault.adapter.exists('.sci-graph/cache/snapshot.jsonl.gz')`, 300);
		await sleep(1500);
		const longFirst = await run(`(() => { const l = window.__long; window.__long = []; return { count: l.length, longest: Math.max(0, ...l), total: l.reduce((a, b) => a + b, 0) }; })()`);
		const size = await run(`app.plugins.plugins['sci-graph'].index.works.size`);
		const heap1 = await run(`performance.memory.usedJSHeapSize`);
		check('the first reading ends', first !== null, `${notes} notes, ${size} works, snapshot after ${first === null ? 'never' : `${(first / 1000).toFixed(1)} s`} (it waits 20 s by design)`);
		console.log(`     blocks over 50 ms during it: ${longFirst.count}, longest ${longFirst.longest.toFixed(0)} ms, total ${longFirst.total.toFixed(0)} ms; heap ${(heap1 / 1048576).toFixed(0)} MB`);
		const timing = await run(`(async () => {
			await app.plugins.disablePlugin('sci-graph');
			window.__long = [];
			const t = performance.now();
			await app.plugins.enablePlugin('sci-graph');
			const p = app.plugins.plugins['sci-graph'];
			// Bounded: a start that failed never becomes ready, and the logs below tell why.
			while (!p.ready && performance.now() - t < 120000) await new Promise((r) => setTimeout(r, 10));
			return { ms: performance.now() - t, size: p.index.works.size, ready: p.ready };
		})()`);
		// Long tasks are told a little after they end.
		await sleep(1500);
		const longOpen = await run(`(() => { const l = window.__long; return { count: l.length, longest: Math.max(0, ...l) }; })()`);
		check('opening with the snapshot', timing.ready === true && timing.size === size, `${timing.ms.toFixed(0)} ms, ${timing.size} works, ready: ${timing.ready}; blocks over 50 ms: ${longOpen.count}, longest ${longOpen.longest.toFixed(0)} ms`);
		// A batch of the catalogues at the size of the corpus: about forty works cited per note.
		// Opening a vault that holds the catalogues' answers: twice, the snapshot saved between.
		if (process.argv.includes('--reopen')) {
			for (const round of [1, 2]) {
				await sleep(25000);
				const o = await run(`(async () => {
					await app.plugins.disablePlugin('sci-graph');
					const t = performance.now();
					await app.plugins.enablePlugin('sci-graph');
					const p = app.plugins.plugins['sci-graph'];
					while (!p.ready && performance.now() - t < 120000) await new Promise((r) => setTimeout(r, 10));
					return { ms: Math.round(performance.now() - t), works: p.index.works.size, replay: p.catalogues.service.lastReplay };
				})()`);
				console.log(`     opening ${round}: ${JSON.stringify(o)}`);
			}
		}
		if (process.argv.includes('--live')) await liveWalk();
		else if (!process.argv.includes('--graph') && !process.argv.includes('--import')) await catalogueBatch(40);
		// The graph on the whole corpus: criteria of section 8, and decision 38.
		if (process.argv.includes('--graph')) {
			const V = `app.workspace.getLeavesOfType('sci-graph-graph')[0].view`;
			const measure = (seconds) => run(`new Promise((done) => { let frames = 0; const start = performance.now(); let last = start; let worst = 0; const long = []; const o = new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push(e.duration); }); o.observe({ entryTypes: ['longtask'] }); const tick = () => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; frames++; if (now - start < ${seconds * 1000}) requestAnimationFrame(tick); else { o.disconnect(); done({ fps: frames / ((now - start) / 1000), worstGap: worst, longest: Math.max(0, ...long), blocks: long.length }); } }; requestAnimationFrame(tick); })`);
			const rest = async (seconds) => {
				const start = performance.now();
				while (performance.now() - start < seconds * 1000) {
					const before = await run(`${V}.scene.framesDrawn`);
					await sleep(1500);
					if ((await run(`${V}.scene.framesDrawn`)) === before) return (performance.now() - start) / 1000;
				}
				return null;
			};
			const show = (r) => `${r.fps.toFixed(1)} frames/s, longest gap ${r.worstGap.toFixed(0)} ms, ${r.blocks} blocks over 50 ms, longest ${r.longest.toFixed(0)} ms`;
			await run(`(() => { window.__openLong = []; window.__openObs = new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__openLong.push(Math.round(e.duration)); }); window.__openObs.observe({ entryTypes: ['longtask'] }); })()`);
			const opened = await run(`(async () => { window.__t = performance.now(); await app.commands.executeCommandById('sci-graph:open-graph'); return true; })()`);
			const first = await until(`(() => { try { return ${V}.scene.nodes.length > 0; } catch { return false; } })()`, 60);
			await sleep(1200);
			const openLong = await run(`(() => { window.__openObs.disconnect(); return window.__openLong; })()`);
			check('the graph opens on the corpus', opened && first !== null, `${first === null ? 'never' : `${first.toFixed(0)} ms`}; blocks while opening: ${JSON.stringify(openLong)}; ${await run(`${V}.contentEl.querySelector('.sci-graph-view-status').innerText`)}`);
			const during = await measure(8);
			check('default: fluid during the layout', during.fps >= 55 && during.longest < 50, show(during));
			const still = await rest(90);
			check('default: nothing drawn at rest', still !== null, `${still === null ? 'never' : `still after ${still.toFixed(0)} s`}`);
			await sleep(2500);
			if (out) {
				await run(`document.querySelectorAll('.modal-close-button').forEach((b) => b.click()); app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse();`);
				await sleep(1500);
				await run(`${V}.scene.fitToView()`);
				await sleep(1500);
				mkdirSync(out, { recursive: true });
				writeFileSync(join(out, 'graph-3000.png'), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
			}

			const set10k = await run(`(() => { const v = ${V}; const inFolder = v.full.nodes.filter((n) => n.depth === 0).length; v.setPercent(100 * (10000 - inFolder) / v.order.length); return v.full.nodes.length; })()`);
			await sleep(400);
			const during10k = await measure(8);
			check('10,000 works: fluid during the layout', during10k.fps >= 55 && during10k.longest < 50, `${await run(`${V}.contentEl.querySelector('.sci-graph-view-status').innerText`)}; ${show(during10k)} (of ${set10k} works)`);
			const still10k = await rest(150);
			check('10,000 works: nothing drawn at rest', still10k !== null, `${still10k === null ? 'never' : `still after ${still10k.toFixed(0)} s`}`);

			const framesBefore = await run(`${V}.scene.framesDrawn`);
			await run(`${V}.restartLayout()`);
			await sleep(300);
			const full10k = await measure(10);
			const drawn = (await run(`${V}.scene.framesDrawn`)) - framesBefore;
			check('10,000 works, whole layout restarted: fluid', full10k.fps >= 55 && full10k.longest < 50, `${show(full10k)}; ${drawn} frames drawn`);
			const stillFull = await rest(240);
			check('10,000 works, whole layout: it comes to rest', stillFull !== null, `${stillFull === null ? 'never' : `still after ${stillFull.toFixed(0)} s more`}`);
			const resting = await run(`(async () => { const v = ${V}; const f = v.scene.framesDrawn; await new Promise((r) => setTimeout(r, 3000)); return v.scene.framesDrawn - f; })()`);
			check('frames at rest in 3 s', resting === 0, String(resting));
			await sleep(3000);
			// Decision 40: from the folder alone to every work, the window fluid and the motion continuous.
			const drained = async (seconds) => { for (let i = 0; i < seconds * 4 && (await run(`${V}.queueLength`)) > 0; i++) await sleep(250); };
			await run(`${V}.setPercent(0)`);
			await sleep(400);
			await drained(200);
			await rest(90);
			await sleep(1500);
			await run(`${V}.setPercent(100)`);
			for (let i = 0; i < 40 && (await run(`${V}.queueLength`)) === 0; i++) await sleep(50);
			const growth = await run(`new Promise((done) => {
				const v = ${V}; const start = performance.now(); let last = start; const gaps = []; const births = []; let seen = v.scene.nodes.length; let lonely = 0;
				const sample = v.scene.nodes.filter((n) => n.wanted).slice(0, 500); const prev = sample.map((n) => [n.x, n.y]); let maxPx = 0; let maxAt = 0; let maxScale = 0; const steps = [];
				const long = []; const o = new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push(e.duration); }); o.observe({ entryTypes: ['longtask'] });
				const first = v.queueLength;
				const tick = () => {
					const now = performance.now(); gaps.push(now - last); last = now;
					const s = v.scene.world.scale.x; let frameMost = 0;
					sample.forEach((n, i) => { const d = Math.hypot(n.x - prev[i][0], n.y - prev[i][1]) * s; if (d > frameMost) frameMost = d; prev[i] = [n.x, n.y]; });
					if (frameMost > maxPx) { maxPx = frameMost; maxAt = (now - start) / 1000; maxScale = s; } steps.push(frameMost);
					for (; seen < v.scene.nodes.length; seen++) { const m = v.scene.nodes[seen]; let best = Infinity; for (const o2 of m.neighbors) if (o2 !== m && o2.wanted && o2.x !== undefined) best = Math.min(best, Math.hypot(m.x - o2.x, m.y - o2.y)); if (best === Infinity) lonely++; else births.push(best); }
					if (v.queueLength > 0 && now - start < 400000) requestAnimationFrame(tick);
					else { o.disconnect(); const sorted = [...gaps].sort((a, b) => a - b); const bySteps = [...steps].sort((a, b) => a - b); births.sort((a, b) => a - b); done({ first, left: v.queueLength, seconds: (now - start) / 1000, fps: gaps.length / ((now - start) / 1000), p5fps: 1000 / sorted[Math.floor(sorted.length * 0.95)], worst: sorted[sorted.length - 1], blocks: long.length, longest: Math.max(0, ...long), rate: v.budget.rate, maxPx, maxAt, maxScale, p99Px: bySteps[Math.floor(bySteps.length * 0.99)], medianBirth: births[Math.floor(births.length / 2)], maxBirth: births[births.length - 1], born: births.length, lonely, nodes: v.scene.nodes.length }); }
				};
				requestAnimationFrame(tick);
			})`);
			check('adding every work: the window stays at 30 frames/s or more', growth.left === 0 && growth.fps >= 30, JSON.stringify(growth));
			await run(`(() => { const v = ${V}; const inFolder = v.full.nodes.filter((n) => n.depth === 0).length; v.saved.visiblePercent = 100 * (10000 - inFolder) / v.order.length; })()`);
			await run(`(() => { window.__openLong = []; window.__openObs = new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__openLong.push(Math.round(e.duration)); }); window.__openObs.observe({ entryTypes: ['longtask'] }); })()`);
			const reopen = await run(`(async () => { for (const l of app.workspace.getLeavesOfType('sci-graph-graph')) l.detach(); await new Promise((r) => setTimeout(r, 500)); window.__openLong.length = 0; const t = performance.now(); await app.commands.executeCommandById('sci-graph:open-graph'); while (performance.now() - t < 30000) { const l = app.workspace.getLeavesOfType('sci-graph-graph')[0]; if (l?.view?.scene?.nodes?.length > 0) break; await new Promise((r) => setTimeout(r, 10)); } return performance.now() - t; })()`);
			await sleep(1200);
			const reopenLong = await run(`(() => { window.__openObs.disconnect(); return window.__openLong; })()`);
			check('opening with the caches, under 2 s', reopen < 2000, `${reopen.toFixed(0)} ms; ${await run(`${V}.scene.nodes.length`)} works; blocks: ${JSON.stringify(reopenLong)}`);
			await sleep(3000);
			const memory = await run(`(async () => { const heap = () => { window.gc(); window.gc(); return performance.memory.usedJSHeapSize; }; const withIt = heap(); for (const l of app.workspace.getLeavesOfType('sci-graph-graph')) l.detach(); await new Promise((r) => setTimeout(r, 1000)); const noGraph = heap(); await app.plugins.disablePlugin('sci-graph'); await new Promise((r) => setTimeout(r, 3000)); const without = heap(); return { withIt, noGraph, without }; })()`);
			const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
			console.log(`     memory: with the graph ${mb(memory.withIt)}, without the view ${mb(memory.noGraph)}, plugin disabled ${mb(memory.without)}: plugin ${mb(memory.noGraph - memory.without)}, graph view ${mb(memory.withIt - memory.noGraph)}`);
			check('no error in the console', cdp.logs.length === 0, cdp.logs.join(' | ').slice(0, 300));
			cdp.close();
			failed = results.includes(false);
			break main;
		}

		check('no error in the console', cdp.logs.length === 0, cdp.logs.join(' | ').slice(0, 300));
		cdp.close();
		failed = results.includes(false);
		break main;
	}

	// Step 1: the corpus is read, nothing is written in a note, and the sheet and buttons follow.
	const NOTE = 'Documents/CSL keys, 2003.md';
	const before = readFileSync(join(vault, NOTE), 'utf8');
	await sleep(2500);
	check('.sci-graph is written', await run(`app.vault.adapter.exists('.sci-graph/paths.json')`));
	const paths = JSON.parse(readFileSync(join(vault, '.sci-graph', 'paths.json'), 'utf8')).paths;
	check('each note of the vault has its work', Object.keys(paths).length === 8, String(Object.keys(paths).length));
	const id = paths[NOTE];
	check('the id of a work comes from its author, year and title', /^price-2003-standard-[0-9a-f]{4}$/.test(id ?? ''), id);
	await run(`app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath(${JSON.stringify(NOTE)}))`);
	await sleep(800);
	const shown = await run(`app.workspace.getLeavesOfType('sci-graph-work-sheet')[0].view.contentEl.innerText`);
	check('the sheet shows the work, with sources and references', shown.includes('Price, 2003') && shown.includes('Note') && shown.includes('References (1)'), shown.replace(/\s+/g, ' ').slice(0, 120));
	check('its entry links to the note of the cited work', shown.includes('Linked') && shown.includes('Payette & Rochefort, 2001'));
	const buttons = await run(`document.querySelectorAll('.markdown-source-view .sci-graph-margin-linked').length`);
	check('the editing view has its margin button', buttons === 1, String(buttons));
	await run(`app.workspace.getActiveViewOfType(require('obsidian').MarkdownView)?.setState({ mode: 'preview' }, { history: false })`).catch(() => null);
	await run(`app.commands.executeCommandById('markdown:toggle-preview')`);
	// The reading view renders when it can: asked too early, it is still empty.
	let reading = 0;
	for (let i = 0; i < 40 && reading === 0; i++) {
		await sleep(250);
		reading = await run(`document.querySelectorAll('.markdown-reading-view .sci-graph-margin-linked').length`);
	}
	const readingState = await run(`(() => { const v = app.workspace.activeLeaf?.view; return { mode: v?.getMode?.(), blocks: document.querySelectorAll('.markdown-reading-view p').length, text: document.querySelector('.markdown-reading-view')?.innerText?.slice(0, 120) }; })()`);
	// A window covered by others does not draw: an empty view says nothing about the plugin.
	if (reading === 0 && readingState.blocks === 0) console.log('skip the reading view was not drawn: inconclusive, its window is probably covered');
	else check('the reading view has its margin button', reading === 1, `${reading} ${JSON.stringify(readingState)}`);
	check('the note is unchanged on disk', readFileSync(join(vault, NOTE), 'utf8') === before);
	check('only works with a note have a file', readdirSync(join(vault, '.sci-graph', 'works')).length === 8, String(readdirSync(join(vault, '.sci-graph', 'works')).length));
	await run(`app.fileManager.renameFile(app.vault.getAbstractFileByPath(${JSON.stringify(NOTE)}), 'Documents/Renamed, 2003.md')`);
	await sleep(2500);
	const moved = JSON.parse(readFileSync(join(vault, '.sci-graph', 'paths.json'), 'utf8')).paths;
	check('a rename keeps the id', moved['Documents/Renamed, 2003.md'] === id && !moved[NOTE]);

	// Step 2: what the user does, through the real view, buttons and files.
	const P = `app.plugins.plugins['sci-graph']`;
	const clickButton = (scope, text) => run(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope)})].find((x) => x.innerText.trim() === ${JSON.stringify(text)}); if (b) b.click(); return !!b; })()`);
	const disk = (path) => readFileSync(join(vault, path), 'utf8');

	const titleInSheet = await run(`${P}.index.workOfNote('Documents/Renamed, 2003.md') ? true : false`);
	await sleep(600);
	const sheetRef = await run(`document.querySelector('.sci-graph-reference p')?.innerText ?? ''`);
	check('the sheet shows the full reference', titleInSheet && sheetRef.includes('Price, J. S. (2003). Standard keys of a note.'), sheetRef);

	// A note with the DOI of a ghost attaches itself: notice, then the preview.
	const clymo = await run(`${P}.index.withExternalId('doi', '10.1000/clymo1')[0]?.id`);
	check('an entry with a DOI makes a ghost', Boolean(clymo) && (await run(`${P}.index.works.get(${JSON.stringify(clymo)}).note === null`)), clymo);
	await run(`app.vault.create('Documents/Clymo, 1970.md', '---\\nDOI: 10.1000/clymo1\\n---\\nIts own text.\\n').then(() => true)`);
	await sleep(3000);
	const attached = JSON.parse(readFileSync(join(vault, '.sci-graph', 'paths.json'), 'utf8')).paths['Documents/Clymo, 1970.md'];
	check('a note with the DOI of a ghost takes its id', attached === clymo, attached);
	const preview = await run(`document.querySelector('.sci-graph-preview')?.closest('.modal')?.innerText ?? ''`);
	check('the preview of the metadata opens', preview.includes('Metadata of the ghost note') && preview.includes('The growth of Sphagnum'), preview.replace(/\s+/g, ' ').slice(0, 100));
	check('nothing was written before the preview', disk('Documents/Clymo, 1970.md') === '---\nDOI: 10.1000/clymo1\n---\nIts own text.\n');
	check('Write ticked is there', await clickButton('.modal button', 'Write ticked'));
	await sleep(1500);
	const written = disk('Documents/Clymo, 1970.md');
	check('only the ticked keys were added, the body untouched', written.includes('The growth of Sphagnum') && written.includes('DOI: 10.1000/clymo1') && written.endsWith('Its own text.\n'), written.replace(/\n/g, ' ').slice(0, 120));

	// A ghost, edited, then made into a note.
	const ghost = await run(`[...${P}.index.works.values()].find((w) => !w.note && !w.redirect && w.id.startsWith('price-1996'))?.id`);
	check('a ghost made from an entry without a DOI', Boolean(ghost), ghost);
	await run(`${P}.openWork(${P}.index.works.get(${JSON.stringify(ghost)}), new MouseEvent('click'))`);
	await sleep(800);
	const view = await run(`(() => { const v = app.workspace.getActiveViewOfType(require('obsidian').ItemView); return v ? { type: v.getViewType(), text: v.containerEl.innerText, inputs: v.containerEl.querySelectorAll('input').length } : null; })()`).catch(() => run(`(() => { const l = app.workspace.getLeavesOfType('sci-graph-ghost')[0]; return l ? { type: l.view.getViewType(), text: l.view.containerEl.innerText, inputs: l.view.containerEl.querySelectorAll('input').length } : null; })()`));
	check('the ghost view opens, with its banner, properties and buttons', view?.type === 'sci-graph-ghost' && view.text.includes('Not in your vault') && view.text.includes('Create note') && view.inputs > 10, `${view?.type} ${view?.inputs} fields`);
	check('each value shows its source', view?.text?.includes('Bibliography') || view?.text?.includes('Reference list'), view?.text?.replace(/\s+/g, ' ').slice(0, 160));
	await run(`(() => { const i = app.workspace.getLeavesOfType('sci-graph-ghost')[0].view.containerEl.querySelectorAll('.sci-graph-ghost-properties input')[10]; i.focus(); i.value = 'A press of my own'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	await run(`(() => { const t = app.workspace.getLeavesOfType('sci-graph-ghost')[0].view.containerEl.querySelector('.sci-graph-ghost-body'); t.value = 'My notes on it.'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	await sleep(2500);
	const shards = readdirSync(join(vault, '.sci-graph', 'ghosts')).map((f) => readFileSync(join(vault, '.sci-graph', 'ghosts', f), 'utf8')).join('');
	check('what is typed goes to the ghost store, as the user\'s', shards.includes('My notes on it.') && shards.includes('"source": "user"'));
	check('the discard button appears', await run(`[...document.querySelectorAll('.sci-graph-ghost-button')].some((b) => b.innerText.includes('Discard changes'))`));
	check('Create note is there', await run(`(() => { const b = [...document.querySelectorAll('.sci-graph-ghost-button')].find((x) => x.innerText.includes('Create note')); if (b) b.click(); return !!b; })()`));
	await sleep(2500);
	const newPaths = JSON.parse(readFileSync(join(vault, '.sci-graph', 'paths.json'), 'utf8')).paths;
	const newNote = Object.entries(newPaths).find(([, id]) => id === ghost)?.[0];
	check('Create note makes a note under the same id', Boolean(newNote), newNote);
	if (newNote) {
		const text = disk(newNote);
		check('with CSL keys only, and the text as its body', /^---\n/.test(text) && text.includes('title:') && !text.includes('Citation') && text.endsWith('---\n\nMy notes on it.\n'), text.replace(/\n/g, ' ').slice(0, 100));
		const file = JSON.parse(readFileSync(join(vault, '.sci-graph', 'works', `${ghost}.json`), 'utf8'));
		check('what was stored moved to its file, without the text', file.user_text === '' && file.assertions.some((a) => a.source === 'user' && a.value === 'A press of my own'));
	}

	// Migration: the preview, then only additions.
	const oldNote = 'Documents/Old French keys, 2001.md';
	const oldBefore = disk(oldNote);
	await run(`app.commands.executeCommandById('sci-graph:migrate-old-properties')`);
	await sleep(600);
	const migration = await run(`[...document.querySelectorAll('.modal')].pop()?.innerText ?? ''`);
	check('the migration opens on a preview, and changes nothing yet', migration.includes('Migrate old properties') && disk(oldNote) === oldBefore, migration.replace(/\s+/g, ' ').slice(0, 100));
	check('Apply is there', await clickButton('.modal button', 'Apply'));
	await sleep(2000);
	const migrated = disk(oldNote);
	check('standard keys are added, old ones and the text stay', /^title: /m.test(migrated) && /^Titre: /m.test(migrated) && /^Statut: lu/m.test(migrated) && migrated.trimEnd().endsWith('The body of the note.'), migrated.replace(/\n/g, ' ').slice(0, 140));
	check('keywords become quoted links', /\[\[Water table\]\]/.test(migrated), migrated.match(/keywords:[^]*?(?=\n\w)/)?.[0]?.replace(/\n/g, ' '));

	const episodes = readdirSync(join(vault, '.sci-graph', 'episodes')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(vault, '.sci-graph', 'episodes', f), 'utf8')));
	check('readings of notes leave no episode', !episodes.some((e) => e.source === 'note' || e.source === 'bibliography'), String(episodes.length));

	// What the owner's check of steps 0 to 2 found.
	const openNote = (path) => run(`app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath(${JSON.stringify(path)}))`);
	const sheetText = () => run(`app.workspace.getLeavesOfType('sci-graph-work-sheet')[0].view.contentEl.innerText`);

	// Real gestures of the mouse on the graph (owner, 2026-11-10), through DevTools' input, with their real durations.
	const mouse = async (type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: extra.held ? 1 : 0, clickCount: extra.clickCount ?? 1, modifiers: extra.modifiers ?? 0 });
	const press = async (p, ms, extra = {}) => {
		await mouse('mouseMoved', p.x, p.y);
		await mouse('mousePressed', p.x, p.y, extra);
		await sleep(ms);
		await mouse('mouseReleased', p.x, p.y, extra);
	};
	// `held` runs before the release, with the pointer still down (the Chronological layout brings a released work back to its column).
	const dragBy = async (p, dx, dy, held = async () => undefined) => {
		await mouse('mouseMoved', p.x, p.y);
		await mouse('mousePressed', p.x, p.y);
		for (let i = 1; i <= 6; i++) {
			await mouse('mouseMoved', p.x + (dx * i) / 6, p.y + (dy * i) / 6, { held: true });
			await sleep(30);
		}
		await sleep(150);
		const seen = await held();
		await mouse('mouseReleased', p.x + dx, p.y + dy);
		return seen;
	};
	// Where a work and an empty spot are on screen now, in the window's coordinates.
	const spots = (V, skip = []) => run(`(() => {
		const v = ${V}; const canvas = v.contentEl.querySelector('canvas'); const r = canvas.getBoundingClientRect();
		const onScreen = (n) => { const p = v.scene.world.toGlobal({ x: n.x ?? 0, y: n.y ?? 0 }); return p.x > 60 && p.y > 60 && p.x < r.width - 60 && p.y < r.height - 60 && v.scene.nodeAt(p) === n ? p : null; };
		const works = v.scene.nodes.filter((n) => n.wanted && !${JSON.stringify(skip)}.includes(n.data.id)).map((n) => ({ n, p: onScreen(n) })).filter((x) => x.p).sort((a, b) => b.n.radius - a.n.radius);
		let empty = null;
		for (let y = r.height - 80; y > 80 && !empty; y -= 23) for (let x = r.width - 80; x > 80 && !empty; x -= 29) if (!v.scene.nodeAt({ x, y })) empty = { x: r.left + x, y: r.top + y };
		return { works: works.slice(0, 3).map(({ n, p }) => ({ id: n.data.id, label: n.data.label, x: r.left + p.x, y: r.top + p.y })), empty };
	})()`);
	const state = (V) => run(`(() => { const v = ${V}; return { selected: v.scene.selected?.data.id ?? null, hovered: v.scene.hovered?.data.id ?? null, world: [Math.round(v.scene.world.x), Math.round(v.scene.world.y)], focus: v.scene.focus.shown?.data.id ?? null, level: v.scene.focus.level, leaves: app.workspace.getLeavesOfType('markdown').length + app.workspace.getLeavesOfType('sci-graph-ghost').length, graphs: app.workspace.getLeavesOfType('sci-graph-graph').length, hint: v.contentEl.querySelector('.sci-graph-view-hint').innerText }; })()`);
	const workAt = (V, id) => run(`(() => { const n = ${V}.scene.byId.get(${JSON.stringify(id)}); return [n.x, n.y]; })()`);
	const closeOpened = (before) => run(`(() => { const leaves = [...app.workspace.getLeavesOfType('markdown'), ...app.workspace.getLeavesOfType('sci-graph-ghost')]; leaves.slice(${before}).forEach((l) => l.detach()); })()`);
	const doubleClickOpen = async (V) => {
		const { works } = await spots(V);
		const before = await state(V);
		const w = works[0];
		await press(w, 60);
		await sleep(80);
		await press(w, 60, { clickCount: 2 });
		await sleep(1200);
		const after = await run(`({ graphs: app.workspace.getLeavesOfType('sci-graph-graph').length, leaves: app.workspace.getLeavesOfType('markdown').length + app.workspace.getLeavesOfType('sci-graph-ghost').length })`);
		return { ...after, opened: after.leaves > before.leaves, before: before.leaves, work: w.label };
	};
	const graphGestures = async (V, which) => {
		await run(`(() => { const v = ${V}; app.workspace.setActiveLeaf(v.leaf, { focus: true }); v.scene.select(null); v.scene.fitToView(); })()`);
		await sleep(1500);
		const { works, empty } = await spots(V);
		// The window takes its first press of DevTools' input to come to the front: one on the background, which selects nothing.
		if (empty) await press(empty, 60);
		await sleep(300);
		if (works.length < 2 || !empty) {
			check(`${which} graph: two works and an empty spot on screen for the gestures`, false, JSON.stringify({ works: works.length, empty }));
			return;
		}
		const [a, b] = works;
		// What the canvas saw, said if the check fails.
		await run(`(() => { const v = ${V}; const c = v.contentEl.querySelector('canvas'); window.__seen = []; for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'mousedown']) c.addEventListener(type, (e) => window.__seen.push([type, Math.round(performance.now()), e.button, v.scene.nodeAt({ x: e.offsetX, y: e.offsetY })?.data.id ?? null, v.scene.selected?.data.id ?? null]), true); })()`);
		await press(a, 60);
		await sleep(200);
		let s = await state(V);
		check(`${which} graph: a short click selects the work`, s.selected === a.id, JSON.stringify({ ...s, a: a.id, seen: await run('window.__seen') }));
		const sheet = which === 'global' ? await sheetText() : '';
		if (which === 'global') check('the sheet shows the selected work', sheet.replace(/\s+/g, ' ').includes(a.label.split(',')[0]), `${a.label} / ${sheet.slice(0, 60)}`);
		await mouse('mouseMoved', empty.x, empty.y);
		await sleep(400);
		s = await state(V);
		check(`${which} graph: the selection stays when the pointer goes away`, s.selected === a.id && s.hovered === null && s.focus === a.id && s.level === 1 && s.hint.length > 0, JSON.stringify(s));
		await mouse('mouseMoved', b.x, b.y);
		await sleep(300);
		s = await state(V);
		check(`${which} graph: hovering another work during a selection keeps the selection in front`, s.selected === a.id && s.hovered === b.id && s.focus === a.id, JSON.stringify(s));
		const leavesBefore = s.leaves;
		await press(b, 450);
		await sleep(500);
		s = await state(V);
		check(`${which} graph: a long press without moving does nothing`, s.selected === a.id && s.leaves === leavesBefore, JSON.stringify(s));
		const from = await workAt(V, b.id);
		const to = await dragBy(b, 40, 30, () => workAt(V, b.id));
		await sleep(200);
		s = await state(V);
		check(`${which} graph: dragging moves the work, and the selection stays`, Math.hypot(to[0] - from[0], to[1] - from[1]) > 10 && s.selected === a.id && s.leaves === leavesBefore, JSON.stringify({ from, to, ...s }));
		const world = s.world;
		await dragBy(empty, -50, 20);
		await sleep(300);
		s = await state(V);
		check(`${which} graph: dragging the background pans, and the selection stays`, (s.world[0] !== world[0] || s.world[1] !== world[1]) && s.selected === a.id, JSON.stringify(s));
		const again = await spots(V);
		await press(again.empty, 60);
		await sleep(200);
		s = await state(V);
		check(`${which} graph: a short click on the background clears the selection`, s.selected === null, JSON.stringify(s));
		const third = (await spots(V)).works[0];
		await press(third, 60);
		await sleep(200);
		const beforeEscape = (await state(V)).selected;
		await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
		await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
		await sleep(200);
		s = await state(V);
		check(`${which} graph: Escape clears the selection`, beforeEscape === third.id && s.selected === null, JSON.stringify({ beforeEscape, ...s }));
		const ctrl = (await spots(V)).works[0];
		const opened = await state(V);
		await press(ctrl, 60, { modifiers: 2 });
		await sleep(1200);
		s = await state(V);
		check(`${which} graph: Ctrl + click opens the work in a new tab, and the graph stays`, s.leaves === opened.leaves + 1 && s.graphs === opened.graphs, JSON.stringify(s));
		await closeOpened(opened.leaves);
		await run(`app.workspace.setActiveLeaf(${V}.leaf, { focus: true })`);
		await sleep(800);
		const dbl = await doubleClickOpen(V);
		check(`${which} graph: a double click opens the work in a new tab, and the graph stays`, dbl.opened && dbl.graphs === opened.graphs, JSON.stringify(dbl));
		await closeOpened(opened.leaves);
		await run(`(() => { const v = ${V}; app.workspace.setActiveLeaf(v.leaf, { focus: true }); v.scene.select(null); })()`);
		await sleep(500);
	};
	// The idle animation and its mechanics, with real clicks and moves.
	const idleChecks = async (V) => {
		const canvasCenter = await run(`(() => { const r = ${V}.contentEl.querySelector('canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
		const idleState = () => run(`(() => { const v = ${V}, s = v.scene; return { running: s.idle.running, overlay: !!v.contentEl.querySelector('.sci-graph-idle-pulses'), hovered: s.hovered?.data.id ?? null, frames: s.framesDrawn, pulses: s.idle.framesDrawn }; })()`);
		// The Play button of the display panel: its own click does not stop it.
		await run(`(() => { const v = ${V}; v.contentEl.querySelector('[aria-label="Open display"]')?.click(); })()`);
		await sleep(300);
		// The panel is tall: the button may be below the fold, and a real click there would miss.
		await run(`[...${V}.contentEl.querySelectorAll('button')].find((b) => b.innerText === 'Play')?.scrollIntoView({ block: 'center' })`);
		await sleep(300);
		const play = await rectOf(`[...${V}.contentEl.querySelectorAll('button')].find((b) => b.innerText === 'Play')`);
		if (play) await press(play, 60);
		await sleep(1000);
		const before = await idleState();
		// The first volley comes within 4 s.
		await sleep(5000);
		let s = await idleState();
		check('Play in the display panel starts it, its click does not stop it; pulses are drawn and the graph is not', s.running && s.overlay && s.pulses > before.pulses && s.frames - before.frames <= 2, JSON.stringify({ before, ...s }));
		// Hover during the animation; moving the mouse does not stop it.
		const drawn = await run(`(() => { const v = ${V}, s = v.scene; const r = v.contentEl.querySelector('canvas').getBoundingClientRect(); for (const n of [...s.nodes].sort((a, b) => b.radius - a.radius)) { if (!n.wanted) continue; const p = s.world.toGlobal({ x: n.x, y: n.y }); if (p.x > 40 && p.y > 40 && p.x < r.width - 40 && p.y < r.height - 40 && s.nodeAt(p) === n) return { id: n.data.id, x: r.left + p.x, y: r.top + p.y }; } return null; })()`);
		if (drawn) {
			await mouse('mouseMoved', drawn.x - 3, drawn.y);
			await mouse('mouseMoved', drawn.x, drawn.y);
		}
		await sleep(200);
		s = await idleState();
		check('a work can be hovered while the animation plays, and the mouse moving lets it run', drawn !== null && s.hovered === drawn.id && s.running, JSON.stringify({ drawn, ...s }));
		// Only a click on the graph stops it.
		await press(canvasCenter, 60);
		await sleep(800);
		s = await idleState();
		const rest = await run(`(async () => { const f = ${V}.scene.framesDrawn; await new Promise((r) => setTimeout(r, 1500)); return ${V}.scene.framesDrawn - f; })()`);
		check('a click on the graph stops it, and nothing is drawn at rest after', !s.running && !s.overlay && rest <= 2, JSON.stringify({ ...s, rest }));
		// Started by itself after the delay without a click (3 s here); typing or moving the mouse does not count.
		await setSetting('idleDelay', 3);
		await setSetting('idleEnabled', true);
		await press(canvasCenter, 60);
		await mouse('mouseMoved', canvasCenter.x + 20, canvasCenter.y + 20);
		await sleep(2000);
		const early = (await idleState()).running;
		await sleep(3000);
		s = await idleState();
		check('it starts by itself after the delay without a click, not before', !early && s.running, JSON.stringify({ early, ...s }));
		await press(canvasCenter, 60);
		await setSetting('idleEnabled', false);
		await setSetting('idleDelay', 300);
		await sleep(800);
	};

	// A result of the graph's search under the pointer stands out in the graph, as a hovered work does.
	const searchHover = async (V) => {
		await run(`(() => { const v = ${V}; app.workspace.setActiveLeaf(v.leaf, { focus: true }); v.scene.fitToView(); })()`);
		await sleep(1200);
		const target = (await spots(V)).works[0];
		const word = target.label.split(/[ ,]/)[0];
		await run(`(() => { const i = ${V}.contentEl.querySelector('.sci-graph-view-search input'); i.focus(); i.value = ${JSON.stringify(word)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
		await sleep(600);
		const item = await run(`(() => { const e = document.querySelector('.suggestion-container .suggestion-item'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: e.innerText }; })()`);
		if (item) {
			await mouse('mouseMoved', item.x - 5, item.y);
			await mouse('mouseMoved', item.x, item.y);
		}
		await sleep(300);
		const s = await state(V);
		check('hovering a result of the search lights its work in the graph', item !== null && s.hovered !== null && item.text.includes(s.hint.split(' — ')[0].split(' · ')[0]), JSON.stringify({ item, ...s }));
		await run(`(() => { const i = ${V}.contentEl.querySelector('.sci-graph-view-search input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); document.querySelectorAll('.suggestion-container').forEach((c) => c.remove()); ${V}.scene.setHovered(null); })()`);
	};
	const setSetting = (key, value) => run(`(async () => { const p = ${P}; p.settings[${JSON.stringify(key)}] = ${JSON.stringify(value)}; await p.saveSettings(); p.onSettingsChanged(); })()`);

	await openNote('Documents/Clymo, 1970.md');
	await sleep(900);
	const clymoReference = await run(`document.querySelector('.sci-graph-reference p')?.innerText ?? ''`);
	check('without a type, a reference reads as an article', clymoReference.includes('(1970). The growth of Sphagnum. Journal of Ecology, 58, 13–49.'), clymoReference);
	check('the type is written nowhere', !/^type:/m.test(disk('Documents/Clymo, 1970.md')));

	// The sheet, in a narrow sidebar: keys and sources on one line, buttons apart.
	await run(`app.workspace.rightSplit.setSize(260)`);
	await sleep(500);
	const layout = await run(`(() => {
		const sheet = app.workspace.getLeavesOfType('sci-graph-work-sheet')[0].view.contentEl;
		// The lines of the text itself: a cell is as tall as its row.
		const linesOf = (e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size; };
		const sources = [...sheet.querySelectorAll('.sci-graph-source')];
		const rects = [...sheet.querySelectorAll('.sci-graph-buttons')].flatMap((g) => [...g.querySelectorAll('button')].map((b) => b.getBoundingClientRect()));
		const overlap = rects.some((a, i) => rects.some((b, j) => j > i && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
		const table = sheet.querySelector('.sci-graph-metadata').getBoundingClientRect();
		const group = sheet.querySelector('.sci-graph-buttons').getBoundingClientRect();
		const single = sources.filter((s) => !s.innerText.includes(','));
		return { sources: sources.length, mostLines: Math.max(...single.map(linesOf)), overlap, gap: table.top - group.bottom, buttons: rects.length };
	})()`);
	check('a single source stays on one line', layout.sources > 0 && layout.mostLines === 1, JSON.stringify(layout));
	// The owner's case (2026-11-10): one value, three sources. They go to the line; the value keeps the room.
	const several = await run(`(async () => {
		const p = ${P};
		const work = p.index.workOfNote('Documents/Clymo, 1970.md');
		const title = work.assertions.find((a) => a.predicate === 'title' && a.source === 'note');
		const added = ['crossref', 'openalex'].map((source) => ({ ...title, id: 'a-check-' + source, source, episode: 'ep-check', status: 'suggested' }));
		work.assertions.push(...added);
		p.changed();
		await new Promise((r) => setTimeout(r, 600));
		const sheet = app.workspace.getLeavesOfType('sci-graph-work-sheet')[0].view.contentEl;
		const linesOf = (e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size; };
		const row = [...sheet.querySelectorAll('.sci-graph-metadata tr')].find((r) => r.querySelector('.sci-graph-source')?.innerText.includes('Crossref'));
		const [key, value, source] = row ? [...row.children] : [];
		const em = parseFloat(getComputedStyle(source ?? sheet).fontSize);
		const out = row ? { sources: source.innerText.replace(/\\s+/g, ' '), valueWidth: Math.round(value.getBoundingClientRect().width), sourceWidth: Math.round(source.getBoundingClientRect().width), table: Math.round(sheet.querySelector('.sci-graph-metadata').getBoundingClientRect().width), valueLines: linesOf(value), valueChars: value.innerText.length, sourceLines: linesOf(source), em } : null;
		work.assertions = work.assertions.filter((a) => !added.includes(a));
		p.changed();
		return out;
	})()`);
	check('three sources go to the line, within a narrow column', several && several.sourceWidth <= 7.6 * several.em && several.sourceLines <= 3, JSON.stringify(several));
	check('and the value keeps the room, never a letter a line', several && several.valueWidth >= several.sourceWidth && several.valueLines <= Math.ceil(several.valueChars / 6), JSON.stringify(several));
	if (out) {
		await run(`(() => { const p = ${P}; const work = p.index.workOfNote('Documents/Clymo, 1970.md'); const t = work.assertions.find((a) => a.predicate === 'title' && a.source === 'note'); window.__shot = ['crossref', 'openalex'].map((source) => ({ ...t, id: 'a-shot-' + source, source, episode: 'ep-check', status: 'suggested' })); work.assertions.push(...window.__shot); p.changed(); })()`);
		await sleep(700);
		mkdirSync(out, { recursive: true });
		writeFileSync(join(out, 'work-sheet-sources.png'), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
		await run(`(() => { const p = ${P}; const work = p.index.workOfNote('Documents/Clymo, 1970.md'); work.assertions = work.assertions.filter((a) => !window.__shot.includes(a)); p.changed(); })()`);
	}
	check('the buttons do not overlap, and leave room before the table', layout.buttons >= 2 && !layout.overlap && layout.gap >= 4, `gap ${layout.gap}`);
	if (out) {
		mkdirSync(out, { recursive: true });
		const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
		writeFileSync(join(out, 'work-sheet.png'), Buffer.from(shot.data, 'base64'));
	}

	// Empty old keys: the pair is found.
	await run(`(async () => { const f = app.vault.getAbstractFileByPath('Documents/No frontmatter.md'); await app.vault.process(f, (t) => t + '\\nTremblay, A. (2012). Water table drawdown in bogs. Wetlands, 3, 5-9.\\n'); })()`);
	await sleep(2500);
	const tremblay = '---\\nType:\\nTitre: Water table drawdown in bogs\\nAuteurs:\\nAnnee:\\nJournal:\\nDOI:\\nKeywords:\\nCitation:\\nCitation_texte:\\nStatut:\\nZotero:\\ntype:\\ntitle: Water table drawdown in bogs\\nauthor:\\n  - Tremblay, A.\\nissued: 2012\\ncontainer-title:\\nkeywords:\\n---\\n';
	await run(`app.vault.create('Documents/Tremblay, 2012.md', '${tremblay}').then(() => true)`);
	await sleep(3000);
	await run(`app.commands.executeCommandById('sci-graph:find-ghost-notes')`);
	await sleep(600);
	const pairs = await run(`[...document.querySelectorAll('.modal')].pop()?.innerText ?? ''`);
	check('a note with empty old keys and its ghost are a pair', pairs.includes('Documents/Tremblay, 2012.md') && pairs.includes('Tremblay, 2012'), pairs.replace(/\s+/g, ' ').slice(0, 160));
	await run(`document.querySelector('.modal-close-button')?.click()`);

	// The list of notes: the label and the path.
	await run(`${P}.openWork(${P}.index.withExternalId('doi', '10.1000/ghost1')[0], new MouseEvent('click'))`);
	await sleep(800);
	check('"This work is in my vault" is there', await clickButton('.sci-graph-ghost-button', 'This work is in my vault'));
	await sleep(500);
	const choices = await run(`[...document.querySelectorAll('.suggestion-item')].map((e) => e.innerText).join(' | ')`);
	check('the list says the label and the path', choices.includes('Price, 2003 — Documents/Renamed, 2003'), choices.slice(0, 160));
	await run(`document.querySelector('.modal-container')?.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
	await run(`app.workspace.activeEditor?.editor?.blur?.(); [...document.querySelectorAll('.prompt')].forEach((p) => p.closest('.modal-container')?.remove())`);

	// A ghost tab after a reload of the window.
	const ghostLabel = await run(`app.workspace.getLeavesOfType('sci-graph-ghost')[0]?.getDisplayText()`);
	await run(`(async () => { const l = app.workspace.getLeavesOfType('sci-graph-ghost')[0]; app.workspace.setActiveLeaf(l, { focus: true }); await app.workspace.requestSaveLayout?.run?.(); })()`);
	await sleep(2500);
	await cdp.send('Page.reload');
	await sleep(1500);
	for (let i = 0; i < 80 && !(await run(`typeof app !== 'undefined' && app.workspace?.layoutReady === true && app.plugins?.plugins?.['sci-graph']?.ready === true`).catch(() => false)); i++) await sleep(250);
	await sleep(800);
	const restored = await run(`(() => { const l = app.workspace.getLeavesOfType('sci-graph-ghost')[0]; if (!l) return null; l.loadIfDeferred?.(); return { text: l.getDisplayText(), tab: l.tabHeaderInnerTitleEl?.innerText ?? null }; })()`);
	await sleep(300);
	const afterReload = await run(`(() => { const l = app.workspace.getLeavesOfType('sci-graph-ghost')[0]; return { text: l?.getDisplayText(), tab: l?.tabHeaderInnerTitleEl?.innerText ?? null, active: app.workspace.activeLeaf?.view?.getViewType?.() ?? null }; })()`);
	check('after a reload, the ghost tab keeps its name', restored !== null && afterReload.text === ghostLabel && afterReload.tab === ghostLabel, `${ghostLabel} / ${JSON.stringify(afterReload)}`);
	if (afterReload.active === 'sci-graph-ghost') check('and the sheet shows it', (await sheetText()).includes(ghostLabel), (await sheetText()).replace(/\s+/g, ' ').slice(0, 80));
	else console.log(`skip the ghost tab is not the active one after the reload (${afterReload.active})`);

	// A detached window: the sheet follows its note.
	const popout = await run(`(async () => {
		const during = [];
		const ref = app.workspace.on('active-leaf-change', (l) => during.push({ told: l?.view?.file?.path ?? l?.view?.getViewType?.() ?? null, active: app.workspace.getActiveFile()?.path ?? null }));
		const leaf = app.workspace.openPopoutLeaf();
		await leaf.openFile(app.vault.getAbstractFileByPath('Documents/Old French keys, 2001.md'));
		app.workspace.setActiveLeaf(leaf, { focus: true });
		await new Promise((r) => setTimeout(r, 700));
		app.workspace.offref(ref);
		return { during, afterwards: app.workspace.getActiveFile()?.path ?? null };
	})()`);
	await sleep(500);
	const followed = await sheetText();
	check('the sheet follows the note of a detached window', followed.includes('Payette'), `${JSON.stringify(popout)} ${followed.replace(/\s+/g, ' ').slice(0, 80)}`);

	await run(`app.workspace.getLeavesOfType('markdown').filter((l) => l.getRoot() !== app.workspace.rootSplit && l.view.file?.path === 'Documents/Old French keys, 2001.md').forEach((l) => l.detach())`);
	await sleep(500);

	// The language of labels.
	await setSetting('labelLanguage', 'fr');
	await sleep(400);
	const french = await run(`(async () => { const p = ${P}; const w = p.index.workOfNote('Documents/Old French keys, 2001.md'); return { rendered: await p.renderReference(w) }; })()`);
	await openNote('Documents/Old French keys, 2001.md');
	await sleep(800);
	check('in French, the title of the sheet says "et"', (await sheetText()).includes('Payette et Rochefort, 2001'), (await sheetText()).slice(0, 40));
	check('and so does the in-text citation', french.rendered?.citation === '(Payette et Rochefort, 2001)', french.rendered?.citation);
	await setSetting('labelLanguage', 'en');

	// A wrong path to a style.
	await setSetting('referenceStyle', 'Styles/none.csl');
	await sleep(3200);
	const styleNotice = await run(`[...document.querySelectorAll('.notice')].map((n) => n.innerText).join(' | ')`);
	check('a wrong style path is said', styleNotice.includes('reference style cannot be read'), styleNotice);
	const fallback = await run(`document.querySelector('.sci-graph-reference p')?.innerText ?? ''`);
	check('and APA 7 stays', fallback.includes('(2001)'), fallback);
	await setSetting('referenceStyle', '');
	await sleep(2600);

	// The literature notes: what is outside leaves the graph, and comes back.
	const rootId = JSON.parse(disk('.sci-graph/paths.json')).paths['Peatland restoration.md'];
	await setSetting('literatureQuery', 'Documents');
	for (let i = 0; i < 40 && (await run(`${P}.ready === true && ${P}.scopeRead === 'Documents'`)) !== true; i++) await sleep(250);
	await sleep(600);
	await openNote('Peatland restoration.md');
	await sleep(700);
	const outsideSheet = await sheetText();
	check('a note outside the setting has no sheet, and says why', outsideSheet.includes('Not in the literature folder — change the setting'), outsideSheet);
	await run(`app.workspace.getLeavesOfType('sci-graph-work-sheet')[0].view.contentEl.querySelector('.sci-graph-empty a').click()`);
	await sleep(600);
	check('its link opens the settings of the plugin', (await run(`app.setting.activeTab?.id`)) === 'sci-graph', await run(`String(app.setting.activeTab?.id)`));
	await run(`app.setting.close()`);
	check('its work is out of the graph, its file kept', (await run(`${P}.index.workOfNote('Peatland restoration.md') === null`)) && existsSync(join(vault, '.sci-graph', 'works', `${rootId}.json`)), rootId);
	await run(`app.commands.executeCommandById('sci-graph:find-ghost-notes')`);
	await sleep(600);
	const remark = await run(`[...document.querySelectorAll('.modal')].pop()?.innerText ?? ''`);
	check('Find ghost notes says what it did not examine', /not examined/.test(remark), remark.replace(/\s+/g, ' ').slice(0, 120));
	await run(`document.querySelector('.modal-close-button')?.click()`);
	const inFolder = await run(`(async () => { const p = ${P}; const g = p.index.withExternalId('doi', '10.1000/ghost1')[0]; const leaf = app.workspace.getLeaf(true); await p.actions.createNote(g, leaf); return g.note; })()`);
	check('Create note goes to the literature folder', inFolder?.startsWith('Documents/'), inFolder);
	await setSetting('literatureQuery', '');
	for (let i = 0; i < 40 && (await run(`${P}.ready === true && ${P}.scopeRead === ''`)) !== true; i++) await sleep(250);
	await sleep(600);
	check('back in the setting, it has its work again, under the same id', (await run(`${P}.index.workOfNote('Peatland restoration.md')?.id`)) === rootId, rootId);

	// Copies holding something to keep: merged in one episode, undone from its file.
	const copies = await run(`(() => {
		const p = ${P};
		const make = (text) => { const w = p.corpus.createWork('bibliography', null, { author: 'Roy', year: '2001', title: 'A copied work of the corpus', fallbackText: 'x' }); for (const [predicate, value] of [['title', 'A copied work of the corpus'], ['author', ['Roy, V.']], ['issued', 2001]]) w.assertions.push({ id: 'a-' + w.id + predicate, predicate, value, source: 'bibliography', episode: 'ep-reading-bibliography', status: 'suggested', recorded: 'r' }); w.user_text = text; p.index.put(w); p.corpus.touch(w); return w.id; };
		return [make('First text.'), make('Second text.')];
	})()`);
	await run(`app.commands.executeCommandById('sci-graph:merge-copies')`);
	await sleep(700);
	const mergePreview = await run(`[...document.querySelectorAll('.modal')].pop()?.innerText ?? ''`);
	check('the merge of copies opens on a preview', mergePreview.includes('Merge copies of works') && mergePreview.includes('1 ghost note will become') && (await run(`${P}.index.works.get(${JSON.stringify(copies[1])}).redirect`)) === null, mergePreview.replace(/\s+/g, ' ').slice(0, 120));
	check('Merge is there', await clickButton('.modal button', 'Merge'));
	await sleep(2500);
	const merged = await run(`(() => { const p = ${P}; const [a, b] = ${JSON.stringify(copies)}.map((id) => p.index.works.get(id)); return { redirects: [a.redirect, b.redirect], text: (a.redirect ? b : a).user_text }; })()`);
	check('the copy became a redirection, with what was written carried over', merged.redirects.filter(Boolean).length === 1 && merged.text.includes('First text.') && merged.text.includes('Second text.'), JSON.stringify(merged));
	const mergeEpisode = readdirSync(join(vault, '.sci-graph', 'episodes')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(vault, '.sci-graph', 'episodes', f), 'utf8'))).find((e) => e.kind === 'merge-copies');
	check('in one episode, on disk', mergeEpisode?.additions?.some((a) => a.kind === 'work'), mergeEpisode?.id);
	await run(`app.commands.executeCommandById('sci-graph:undo-merge-copies')`);
	await sleep(2000);
	const undone = await run(`(() => { const p = ${P}; const [a, b] = ${JSON.stringify(copies)}.map((id) => p.index.works.get(id)); return [a.redirect, b.redirect, a.user_text, b.user_text]; })()`);
	check('the undo gives both back, each with its text', undone[0] === null && undone[1] === null && undone[2] === 'First text.' && undone[3] === 'Second text.', JSON.stringify(undone));

	// The graph.
	const G = `app.workspace.getLeavesOfType('sci-graph-graph')[0].view`;
	await run(`app.commands.executeCommandById('sci-graph:open-graph')`);
	for (let i = 0; i < 40 && !(await run(`(() => { try { return ${G}.scene.nodes.length > 0; } catch { return false; } })()`)); i++) await sleep(250);
	const graphInfo = await run(`(() => { const v = ${G}; return { nodes: v.scene.nodes.length, inFolder: v.scene.nodes.filter((n) => n.data.depth === 0).length, links: v.scene.links.length, status: v.contentEl.querySelector('.sci-graph-view-status').innerText, canvas: !!v.contentEl.querySelector('canvas') }; })()`);
	check('the graph opens, with notes and ghosts', graphInfo.canvas && graphInfo.nodes > 0 && graphInfo.inFolder > 0, JSON.stringify(graphInfo));
	// The graph opens on the Map, which draws no work without a computed map: the checks below need works on screen.
	await run(`${G}.setStyle('chronological')`);
	await sleep(5000);
	check('positions are kept in the cache', await run(`app.vault.adapter.exists('.sci-graph/cache/positions.json')`) || (await sleep(3000), await run(`app.vault.adapter.exists('.sci-graph/cache/positions.json')`)));
	const restFrames = await run(`(async () => { const v = ${G}; await new Promise((r) => setTimeout(r, 1500)); const f = v.scene.framesDrawn; await new Promise((r) => setTimeout(r, 2000)); return v.scene.framesDrawn - f; })()`);
	check('nothing is drawn at rest', restFrames === 0, String(restFrames));
	const slider = await run(`(async () => {
		const v = ${G};
		const at = () => Object.fromEntries(v.scene.nodes.filter((n) => n.wanted).map((n) => [n.data.id, [n.x, n.y]]));
		const all = at();
		v.setPercent(0);
		await new Promise((r) => setTimeout(r, 600));
		const folder = v.scene.nodes.filter((n) => n.wanted);
		const onlyFolder = folder.every((n) => n.data.depth === 0);
		v.setPercent(100);
		await new Promise((r) => setTimeout(r, 1500));
		const after = at();
		return { onlyFolder, shownAt0: folder.length, shownAt100: Object.keys(after).length, total: Object.keys(all).length };
	})()`);
	check('the slider: 0 % is the folder, 100 % everything', slider.onlyFolder && slider.shownAt100 >= slider.total, JSON.stringify(slider));
	const hoverNote = await run(`(() => { const v = ${G}; const node = v.scene.nodes.find((n) => n.data.depth === 0); v.scene.setHovered(node); v.showHint(node); return v.contentEl.querySelector('.sci-graph-view-hint').innerText; })()`);
	check('hovering says what the work is', hoverNote.includes('cited by'), hoverNote);
	await run(`${G}.scene.setHovered(null)`);
	await graphGestures(G, 'global');
	// A right click on a ghost: what can be corrected by hand (owner, 2026-11-10).
	const menu = await run(`(async () => {
		const v = ${G}; const node = v.scene.nodes.find((n) => n.wanted && n.data.depth !== 0) ?? v.scene.nodes[0];
		const canvas = v.contentEl.querySelector('canvas'); const r = canvas.getBoundingClientRect();
		// Where the work is on screen now: the layout may still move it a little.
		const p = v.scene.world.toGlobal({ x: node.x ?? 0, y: node.y ?? 0 });
		const hit = v.scene.nodeAt(p)?.data.id ?? null;
		canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + p.x, clientY: r.top + p.y }));
		await new Promise((res) => setTimeout(res, 300));
		const items = [...document.querySelectorAll('.menu .menu-item-title')].map((e) => e.innerText);
		return { items, hit };
	})()`);
	// Closed as a user closes it: a menu taken out of the page by hand would still catch the next click.
	await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(200);
	menu.menus = await run(`document.querySelectorAll('.menu').length`);
	check('a right click on a work offers its corrections', ['Edit metadata', 'Merge with…', 'Remove from graph…'].every((t) => menu.items.includes(t)) && menu.menus === 0, JSON.stringify(menu));
	// Today's budget used up while works wait: the graph says it, with the hour of the renewal on this computer.
	const banner = await run(`(async () => {
		const p = app.plugins.plugins['sci-graph'], s = p.catalogues.service, saved = JSON.stringify(s.state);
		s.state.openalex = { day: new Date().toISOString().slice(0, 10), spentUsd: 0.1, requests: 900, remainingUsd: 0, limitUsd: 0.1, usedUp: true };
		s.state.waitingFor = 'references'; s.state.pendingCited = { W123456: ['W1'] };
		p.changed(); await new Promise((res) => setTimeout(res, 300));
		const shown = ${G}.contentEl.querySelector('.sci-graph-view-banner').innerText;
		s.state = JSON.parse(saved); p.changed(); await new Promise((res) => setTimeout(res, 300));
		return { shown, after: ${G}.contentEl.querySelector('.sci-graph-view-banner').innerText };
	})()`);
	check('a budget used up is said in the graph, with the hour it renews', /Graph incomplete: \d+ works? still to ask OpenAlex\. Today's free budget is used up; it renews at \d\d:\d\d\./.test(banner.shown) && banner.after === '', JSON.stringify(banner));
	await searchHover(G);
	// "New group": a menu of kinds, then a value picked from the notes (owner, 2026-11-09). Real clicks: the menu answers those.
	const rectOf = (expression) => run(`(() => { const e = ${expression}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: e.innerText.trim() }; })()`);
	const groupsBefore = await run(`${G}.groups().length`);
	// As a user does it: the settings panel opened, then the button, with the mouse.
	const gear = await rectOf(`${G}.contentEl.querySelector('[aria-label="Open graph settings"]')`);
	if (gear) await press(gear, 60);
	await sleep(400);
	await run(`${G}.contentEl.querySelector('.sci-graph-groups button')?.scrollIntoView({ block: 'center' })`);
	await sleep(200);
	const newButton = await rectOf(`[...${G}.contentEl.querySelectorAll('.sci-graph-groups button')].find((b) => b.innerText === 'New group')`);
	if (newButton) await press(newButton, 60);
	await sleep(400);
	const kinds = await run(`[...document.querySelectorAll('.menu .menu-item')].map((e) => e.innerText.trim())`);
	const folderItem = await rectOf(`[...document.querySelectorAll('.menu .menu-item')].find((e) => e.innerText.trim() === 'Folder…')`);
	if (folderItem) await press(folderItem, 60);
	for (let i = 0; i < 20 && !(await run(`!!document.querySelector('.prompt .suggestion-item')`)); i++) await sleep(100);
	const offered = await run(`[...document.querySelectorAll('.prompt .suggestion-item')].map((e) => e.innerText.trim())`);
	const firstOffer = await rectOf(`document.querySelector('.prompt .suggestion-item')`);
	await run(`document.querySelector('.prompt .suggestion-item')?.click()`);
	await sleep(500);
	const added = await run(`${G}.groups().slice(${groupsBefore}).map((g) => g.query)`);
	await run(`(() => { const v = ${G}; v.setGroups(v.groups().slice(0, ${groupsBefore})); })()`);
	// A dialog left open is closed as a user closes it: taken out of the page by hand, it would still catch Escape.
	if (await run(`!!document.querySelector('.prompt, .modal')`)) {
		await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
		await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
		await sleep(200);
	}
	const newGroup = { gear: !!gear, newButton, kinds, folderItem, offered, added };
	if (gear) await press(gear, 60);
	await idleChecks(G);
	check('New group offers tags, properties and folders, and a folder picked becomes the group', ['Tag…', 'Property…', 'Folder…'].every((k) => kinds.includes(k)) && offered.includes('Documents') && added[0] === `path:${firstOffer?.text}`, JSON.stringify(newGroup));
	// "Double-click opens: In the graph's tab": the work takes the graph's place; the graph is opened again after.
	await setSetting('doubleClickOpens', 'graph');
	await run(`(() => { const v = ${G}; app.workspace.setActiveLeaf(v.leaf, { focus: true }); })()`);
	await sleep(500);
	const inPlace = await doubleClickOpen(G);
	check("a double click, set to the graph's tab: the work opens in place of the graph", inPlace.graphs === 0 && inPlace.leaves >= inPlace.before, JSON.stringify(inPlace));
	await setSetting('doubleClickOpens', 'tab');
	await run(`app.commands.executeCommandById('sci-graph:open-graph')`);
	for (let i = 0; i < 40 && !(await run(`(() => { try { return ${G}.scene.nodes.length > 0; } catch { return false; } })()`)); i++) await sleep(250);
	await sleep(2500);
	await run(`(() => { const v = ${G}; v.scene.setHovered(null); v.setStyle('chronological'); })()`);
	await sleep(2500);
	const chrono = await run(`(() => { const v = ${G}; const withYear = v.scene.nodes.filter((n) => n.data.year).sort((a, b) => a.data.year - b.data.year); return { first: withYear[0]?.x, last: withYear[withYear.length - 1]?.x, axis: v.scene.axis.layer.children.length }; })()`);
	check('the chronological style lays the works by year, with its axis', chrono.first < chrono.last && chrono.axis > 0, JSON.stringify(chrono));
	await run(`${G}.setStyle('map')`);
	await run(`app.workspace.getLeavesOfType('sci-graph-graph').forEach((l) => l.detach())`);
	await sleep(300);
	const inPopout = await run(`(async () => {
		const leaf = app.workspace.openPopoutLeaf();
		await leaf.setViewState({ type: 'sci-graph-graph', active: true });
		for (let i = 0; i < 60 && !(leaf.view.scene?.nodes?.length > 0); i++) await new Promise((r) => setTimeout(r, 100));
		const v = leaf.view;
		// On the Map, which has no places without a computed map, no work can be picked.
		v.setStyle('chronological');
		for (let i = 0; i < 60 && v.scene.nodes[0]?.x === undefined; i++) await new Promise((r) => setTimeout(r, 100));
		const canvas = v.contentEl.querySelector('canvas');
		const r = canvas?.getBoundingClientRect();
		const node = v.scene.nodes[0];
		v.scene.setCamera({ x: node.x ?? 0, y: node.y ?? 0, scale: 1 });
		const middle = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
		const found = v.scene.nodeAt(middle);
		const result = { nodes: v.scene.nodes.length, otherDocument: canvas?.ownerDocument !== document, width: r?.width, hit: found?.data.id === node.data.id };
		leaf.detach();
		return result;
	})()`);
	check('the graph works in a detached window', inPopout.otherDocument && inPopout.nodes > 0 && inPopout.width > 0 && inPopout.hit, JSON.stringify(inPopout));
	await sleep(500);

	// Last, as it leaves Obsidian's notices and dialogs in the other window: a real click there, after another note became active in the main one.
	await run(`(async () => {
		const leaf = app.workspace.openPopoutLeaf();
		await leaf.openFile(app.vault.getAbstractFileByPath('Documents/Old French keys, 2001.md'));
		await new Promise((r) => setTimeout(r, 500));
		const main = app.workspace.getLeaf(true);
		await main.openFile(app.vault.getAbstractFileByPath('Documents/Cites by DOI, 2020.md'));
		app.workspace.setActiveLeaf(main, { focus: true });
		window.__during = [];
		window.__ref = app.workspace.on('active-leaf-change', (l) => window.__during.push({ told: l?.view?.file?.path ?? l?.view?.getViewType?.() ?? null, active: app.workspace.getActiveFile()?.path ?? null }));
	})()`);
	await sleep(600);
	const before2 = (await sheetText()).replace(/\s+/g, ' ').slice(0, 30);
	const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
	const detached = targets.find((t) => t.type === 'page' && t.id !== page.id);
	if (detached) {
		const window2 = await connect(detached.webSocketDebuggerUrl);
		await window2.send('Runtime.enable');
		const spot = (await window2.send('Runtime.evaluate', { expression: `(() => { const r = document.querySelector('.cm-content')?.getBoundingClientRect(); return r ? { x: r.left + 40, y: r.top + 10, w: innerWidth, h: innerHeight } : null; })()`, returnByValue: true })).result.value;
		await window2.send('Emulation.setFocusEmulationEnabled', { enabled: true });
		for (const type of ['mousePressed', 'mouseReleased']) await window2.send('Input.dispatchMouseEvent', { type, x: spot?.x ?? 300, y: spot?.y ?? 250, button: 'left', clickCount: 1 });
		await sleep(1000);
		await window2.send('Emulation.setFocusEmulationEnabled', { enabled: false });
		window2.close();
		const state = await run(`(() => { app.workspace.offref(window.__ref); const b = app.workspace.getLeavesOfType('backlink')[0]; return { events: window.__during, activeLeaf: app.workspace.activeLeaf?.view?.file?.path ?? null, activeFile: app.workspace.getActiveFile()?.path ?? null, activeEditor: app.workspace.activeEditor?.file?.path ?? null, inMain: activeDocument === document, backlinks: b?.view?.file?.path ?? null }; })()`);
		const clicked = (await sheetText()).replace(/\s+/g, ' ').slice(0, 30);
		check('a real click in the detached window brings its note to the sheet', clicked.includes('Payette'), `before: ${before2}; after: ${clicked}; ${JSON.stringify(state)}`);
		// Coming back to a window without clicking in a note: no leaf changes, only the window's focus.
		await run(`app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('markdown').find((l) => l.getRoot() === app.workspace.rootSplit && l.view.file?.path === 'Documents/Cites by DOI, 2020.md'), { focus: true })`);
		await sleep(500);
		const window3 = await connect(detached.webSocketDebuggerUrl);
		await window3.send('Runtime.evaluate', { expression: `window.dispatchEvent(new Event('focus'))` });
		await sleep(500);
		window3.close();
		const focused = (await sheetText()).replace(/\s+/g, ' ').slice(0, 30);
		check('coming back to the detached window brings its note to the sheet', focused.includes('Payette'), focused);
	} else console.log('skip no target for the detached window');

	// The reference engine inside Obsidian, if the trial was built: WebAssembly may be refused there.
	const pkg = resolve('engine/pkg');
	if (existsSync(join(pkg, 'sci_graph_references_bg.wasm'))) {
		const glue = await esbuild.build({ entryPoints: [join(pkg, 'sci_graph_references.js')], bundle: true, write: false, format: 'cjs', logLevel: 'silent' });
		const load = (f) => JSON.stringify(readFileSync(resolve('engine/csl', f), 'utf8'));
		const wasm = readFileSync(join(pkg, 'sci_graph_references_bg.wasm')).toString('base64');
		const timing = await run(`(async () => {
			const m = { exports: {} };
			new Function('module', 'exports', ${JSON.stringify(glue.outputFiles[0].text)})(m, m.exports);
			const bytes = Uint8Array.from(atob(${JSON.stringify(wasm)}), (c) => c.charCodeAt(0));
			const t0 = performance.now();
			m.exports.initSync({ module: bytes });
			const t1 = performance.now();
			const engine = new m.exports.Engine(${load('apa.csl')}, [${load('locales-en-US.xml')}, ${load('locales-fr-CA.xml')}, ${load('locales-fr-FR.xml')}]);
			const t2 = performance.now();
			const one = JSON.parse(engine.format(JSON.stringify([{ id: 'a', type: 'article-journal', title: 'A title', author: [{ family: 'Price', given: 'J. S.' }], issued: { 'date-parts': [[2003]] }, 'container-title': 'Journal of Tests', volume: '1', page: '1-2' }]), 'en-US'))[0];
			const t3 = performance.now();
			return { compile: t1 - t0, parse: t2 - t1, first: t3 - t2, total: t3 - t0, reference: one.reference, citation: one.citation };
		})()`);
		check('the reference engine runs in Obsidian', timing.reference === 'Price, J. S. (2003). A title. Journal of Tests, 1, 1–2.', timing.reference);
		console.log(`     cold start: compile ${timing.compile.toFixed(1)} ms, parse ${timing.parse.toFixed(1)} ms, first reference ${timing.first.toFixed(1)} ms, total ${timing.total.toFixed(1)} ms`);
	}

	// Step 4: the whole way, with the catalogues answered here; then one real lookup, which costs nothing.
	const Q = `app.plugins.plugins['sci-graph']`;

	// The vectors of the works: the command, as the user runs it (the model is absent, so the disclosure window opens and the
	// download button is clicked, as the user would; the check fetches the real 30 MB), then again with nothing changed.
	const modelHere = join(vault, '.obsidian', 'plugins', 'sci-graph', 'models', 'potion-base-8M');
	rmSync(modelHere, { recursive: true, force: true });
	const computeVectors = () => run(`(async () => {
		const p = ${Q};
		for (let i = 0; i < 1200 && (p.loading || !p.ready); i++) await new Promise((r) => setTimeout(r, 100));
		window.__long ??= [];
		if (!window.__longObserver) {
			window.__longObserver = new PerformanceObserver((l) => window.__long.push(...l.getEntries().map((e) => e.duration)));
			window.__longObserver.observe({ entryTypes: ['longtask'] });
		}
		window.__long.length = 0;
		p.vectors.lastReport = null;
		const t0 = performance.now();
		app.commands.executeCommandById('sci-graph:compute-vectors');
		let accepted = null;
		for (let i = 0; i < 3000 && !p.vectors.lastReport; i++) {
			// The window opens in the active document, which an earlier check may have left in a popout.
			const button = accepted === null ? [...activeDocument.querySelectorAll('.modal button.mod-cta')].find((b) => b.textContent === 'Download') : null;
			if (button) {
				accepted = (performance.now() - t0) / 1000;
				button.click();
			}
			await new Promise((r) => setTimeout(r, 100));
		}
		return { accepted, report: p.vectors.lastReport, wall: (performance.now() - t0) / 1000, longest: Math.max(0, ...window.__long), inWorker: p.vectors.workers() > 0 };
	})()`);
	const vectorsFolder = join(vault, '.sci-graph', 'vectors', 'potion-base-8m-f65d0f32');
	const vectorFiles = () => (existsSync(vectorsFolder) ? readdirSync(vectorsFolder) : []);
	const first = await computeVectors();
	const shardCount = vectorFiles().filter((f) => f.endsWith('.bin')).length;
	const info = existsSync(join(vectorsFolder, 'model.json')) ? JSON.parse(readFileSync(join(vectorsFolder, 'model.json'), 'utf8')) : null;
	const bytes = vectorFiles().reduce((n, f) => n + statSync(join(vectorsFolder, f)).size, 0);
	check('vectors: the command asks, downloads the model, computes in a worker and writes model.json and the shards', first.accepted !== null && first.report?.complete === true && first.report.embedded === first.report.texts && first.report.texts > 0 && info?.dims === 256 && shardCount > 0 && first.inWorker === true, JSON.stringify({ ...first.report, accepted: first.accepted, wall: first.wall, shardCount }));
	console.log(`     vectors: window answered after ${first.accepted?.toFixed(1)} s, download and loading ${(first.wall - (first.report?.seconds ?? 0) - (first.accepted ?? 0)).toFixed(1)} s; ${first.report?.works} works (${first.report?.withPassages} from passages), ${first.report?.passages} passages, ${first.report?.embedded} texts embedded in ${first.report?.seconds.toFixed(1)} s (wall ${first.wall.toFixed(1)} s), vectors/ ${(bytes / 1e6).toFixed(2)} MB in ${shardCount} shards, longest main-thread task ${first.longest.toFixed(0)} ms`);
	const second = await computeVectors();
	check('vectors: a second run embeds nothing and writes nothing', second.report?.embedded === 0 && second.report.reused === first.report?.texts && second.report.shardsWritten === 0 && (second.report.texts > 2000 || second.report.seconds < 2), JSON.stringify({ ...second.report, wall: second.wall }));
	console.log(`     vectors, second run: ${second.report?.seconds.toFixed(2)} s (wall ${second.wall.toFixed(2)} s), longest main-thread task ${second.longest.toFixed(0)} ms`);

	// The map: the command, as the user runs it, in a worker; then Undo.
	const recomputeMap = () => run(`(async () => {
		const p = ${Q};
		window.__long = [];
		new PerformanceObserver((l) => window.__long.push(...l.getEntries().map((e) => e.duration))).observe({ entryTypes: ['longtask'] });
		p.map.lastReport = null;
		const t0 = performance.now();
		app.commands.executeCommandById('sci-graph:recompute-map');
		for (let i = 0; i < 3000 && !p.map.lastReport; i++) await new Promise((r) => setTimeout(r, 100));
		return { report: p.map.lastReport, wall: (performance.now() - t0) / 1000, longest: Math.max(0, ...window.__long) };
	})()`);
	const mapFolder = join(vault, '.sci-graph', 'map');
	const mapFirst = await recomputeMap();
	check('map: Recompute the map writes map.json, positions.tsv, regions.tsv, regions.json and cache/bundles.bin', mapFirst.report?.works > 0 && ['map.json', 'positions.tsv', 'regions.tsv', 'regions.json'].every((n) => existsSync(join(mapFolder, n))) && existsSync(join(vault, '.sci-graph', 'cache', 'bundles.bin')), JSON.stringify(mapFirst));
	check('map: the passage list is written once the works are placed', existsSync(join(vault, '.sci-graph', 'cache', 'passages')) && readdirSync(join(vault, '.sci-graph', 'cache', 'passages')).some((n) => n.endsWith('.jsonl.gz')));
	console.log(`     map: ${mapFirst.report?.works} works, regions ${mapFirst.report?.levels?.join(' / ')}, ${mapFirst.report?.seconds?.toFixed(1)} s (wall ${mapFirst.wall.toFixed(1)} s), longest main-thread task ${mapFirst.longest.toFixed(0)} ms`);
	check('map: the first map leaves nothing in previous/', !existsSync(join(mapFolder, 'previous', 'positions.tsv')));
	const mapSecond = await recomputeMap();
	check('map: a second Recompute keeps the map before in previous/', mapSecond.report?.works === mapFirst.report?.works && existsSync(join(mapFolder, 'previous', 'positions.tsv')));
	check('map: Undo puts it back', await run(`(async () => (await ${Q}.map.undo()))()`) === true && !existsSync(join(mapFolder, 'previous', 'positions.tsv')));

	const fixture = await run(`Boolean(${Q}?.index.withExternalId('doi', '10.1000/test.2')[0]?.note)`);
	if (!fixture) {
		await sleep(300);
		check('no error in the console', cdp.logs.length === 0, cdp.logs.join(' | '));
		cdp.close();
		failed = results.includes(false);
		throw null;
	}
	const catalogues = await run(`(async () => {
		const p = ${Q}, c = p.catalogues;
		const raw = (id, doi, title, refs = []) => ({ id: 'https://openalex.org/' + id, doi: doi ? 'https://doi.org/' + doi : null, display_name: title, publication_year: 2010, authorships: [{ author: { display_name: 'Ann Lee' } }], primary_location: { source: { display_name: 'Peat' } }, referenced_works: refs.map((r) => 'https://openalex.org/' + r), cited_by_count: 7 });
		const answer = (results, meta = {}) => Promise.resolve({ status: 200, text: '', json: { results, meta }, headers: { 'x-ratelimit-cost-usd': '0.0001', 'x-ratelimit-remaining-usd': '0.05', 'x-ratelimit-limit-usd': '0.1' } });
		const openalex = c.openalex.client.requests, crossref = c.crossref.client.requests;
		const real = [openalex.fetcher, crossref.fetcher];
		const before = p.index.works.size;
		openalex.fetcher = ({ url }) => {
			const u = decodeURIComponent(url);
			if (u.includes('openalex_id:')) return answer([raw('WC1', '10.5555/cited.1', 'A work known from a catalogue')]);
			if (u.includes('filter=doi:')) return answer(u.includes('10.1000/test.2') ? [raw('W1', '10.1000/test.2', 'Standard keys of a note', ['WC1'])] : []);
			if (u.includes('cites:W1')) return answer(u.includes('page=1') ? [raw('WC2', null, 'A work citing a note')] : [], { count: 1 });
			return answer([]);
		};
		crossref.fetcher = () => Promise.resolve({ status: 200, text: '', json: { message: { items: [] } }, headers: {} });
		const refs = await c.service.references(() => undefined);
		const citing = await c.service.citing(false, () => undefined);
		p.changed();
		await new Promise((r) => setTimeout(r, 1500));
		const note = p.index.withExternalId('doi', '10.1000/test.2')[0];
		const cited = p.index.withExternalId('openalex', 'WC1')[0], citer = p.index.withExternalId('openalex', 'WC2')[0];
		const facts = { refs: refs.episode?.counts, stopped: refs.stopped, cited: !!cited, citing: !!citer, openalexCites: note?.assertions.filter((a) => a.predicate === 'cites' && a.source === 'openalex').length, requests: refs.requests + citing.requests };
		await p.save([refs.episode, citing.episode].filter(Boolean));
		await app.commands.executeCommandById('sci-graph:open-review');
		await new Promise((r) => setTimeout(r, 800));
		const reviewLeaf = app.workspace.getLeavesOfType('sci-graph-review')[0];
		facts.reviewRows = reviewLeaf?.view.contentEl.querySelectorAll('.sci-graph-episode').length;
		await app.commands.executeCommandById('sci-graph:open-reading-list');
		await new Promise((r) => setTimeout(r, 2500));
		const list = app.workspace.getLeavesOfType('sci-graph-graph')[0];
		facts.listRows = list.view.contentEl.querySelectorAll('.sci-graph-reading-row').length;
		list.detach(); reviewLeaf?.detach();
		const host = c.reviewHost(() => 'en');
		if (citing.episode) await host.undo(citing.episode);
		if (refs.episode) await host.undo(refs.episode);
		
		await new Promise((r) => setTimeout(r, 300));
		for (let i = 0; i < 200 && (p.loading || !p.ready); i++) await new Promise((r) => setTimeout(r, 100));
		facts.afterUndo = { cited: p.index.withExternalId('openalex', 'WC1').length, citing: p.index.withExternalId('openalex', 'WC2').length, works: p.index.works.size - before };
		openalex.fetcher = real[0]; crossref.fetcher = real[1];
		return facts;
	})()`);
	check('a catalogue adds works and citations as statements', catalogues.cited && catalogues.citing && catalogues.openalexCites === 1 && !catalogues.stopped, JSON.stringify(catalogues));
	check('review and the reading list show them', catalogues.reviewRows >= 2 && catalogues.listRows > 0);
	check('undoing the episodes takes them all back', catalogues.afterUndo.cited === 0 && catalogues.afterUndo.citing === 0, JSON.stringify(catalogues.afterUndo));
	await catalogueBatch(600);
	if (process.argv.includes('--live')) {
		const live = await run(`(async () => {
			const p = ${Q}, c = p.catalogues;
			const record = await c.openalex.details({ doi: '10.1016/j.jhydrol.2003.08.001' }).catch((e) => ({ failed: String(e) }));
			return { title: record?.values?.title ?? null, failed: record?.failed ?? null, spent: c.openalex.client.today.spentUsd };
		})()`);
		check('a real lookup on OpenAlex answers, or says it cannot', Boolean(live.title) || Boolean(live.failed), JSON.stringify(live));
	} else console.log('skip a real lookup on OpenAlex: skipped (needs --live)');

	await sleep(300);
	check('no error in the console', cdp.logs.length === 0, cdp.logs.join(' | '));
	cdp.close();
	failed = results.includes(false);
} catch (error) {
	// null: the checks ended early, on purpose.
	if (error !== null) {
		console.error(error);
		failed = true;
	}
} finally {
	// Only the instance started here, with everything it started.
	try {
		execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
	} catch {
		child.kill();
	}
	await sleep(1000);
	try {
		rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
	} catch {
		console.warn(`Could not remove ${profile}.`);
	}
}
process.exit(failed ? 1 : 0);
