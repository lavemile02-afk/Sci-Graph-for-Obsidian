// Starts a separate instance of Obsidian on a vault, with a temporary profile, and drives it
// through the DevTools protocol. The profile is removed at close, whatever happens.
//
//   const app = await launch({ vault, port: 9335 });
//   await app.run('1 + 1');  await app.cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });  await app.close();
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EXE = process.env.OBSIDIAN_EXE ?? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Obsidian', 'Obsidian.exe');

function connect(url) {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		const waiting = new Map();
		let id = 0;
		socket.onmessage = (event) => {
			const m = JSON.parse(event.data);
			if (m.id && waiting.has(m.id)) {
				const { res, rej } = waiting.get(m.id);
				waiting.delete(m.id);
				if (m.error) rej(new Error(m.error.message));
				else res(m.result);
			}
		};
		const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; waiting.set(n, { res, rej }); socket.send(JSON.stringify({ id: n, method, params })); });
		socket.onopen = () => resolve({ send, close: () => socket.close() });
		socket.onerror = () => reject(new Error('DevTools connection failed'));
	});
}

async function pageTarget(port) {
	for (let i = 0; i < 120; i++) {
		await sleep(500);
		try {
			const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
			const page = list.find((t) => t.type === 'page' && t.url.startsWith('app://obsidian.md/index.html'));
			if (page) return page;
		} catch {
			// Not listening yet.
		}
	}
	throw new Error('No Obsidian window after 60 s.');
}

/** `vault`: the folder of the vault. Returns { cdp, run, until, close }. */
export async function launch({ vault, port, flags = [] }) {
	const profile = mkdtempSync(join(tmpdir(), 'sg-obsidian-profile-'));
	writeFileSync(join(profile, 'obsidian.json'), JSON.stringify({ vaults: { sgdriven: { path: vault, ts: Date.now(), open: true } } }));
	const child = spawn(EXE, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--remote-allow-origins=*', '--js-flags=--expose-gc', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling', ...flags], { stdio: 'ignore' });
	const close = async () => {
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
	};
	try {
		const cdp = await connect((await pageTarget(port)).webSocketDebuggerUrl);
		await cdp.send('Runtime.enable');
		await cdp.send('Page.enable');
		const run = async (expression) => {
			const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
			if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
			return r.result.value;
		};
		const until = async (test, seconds) => {
			const start = Date.now();
			while (Date.now() - start < seconds * 1000) {
				if (await run(test).catch(() => false)) return (Date.now() - start) / 1000;
				await sleep(500);
			}
			throw new Error(`Timed out after ${seconds} s: ${test}`);
		};
		// Quit as a user would first, so that the plugin's quit tasks (the snapshot) run; killed after 60 s at most.
		const quit = async () => {
			const exited = new Promise((resolve) => child.once('exit', resolve));
			await run(`setTimeout(() => window.close(), 0); true`).catch(() => undefined);
			cdp.close();
			await Promise.race([exited, sleep(60000)]);
			await close();
		};
		return { cdp, run, until, close: quit };
	} catch (error) {
		await close();
		throw error;
	}
}
