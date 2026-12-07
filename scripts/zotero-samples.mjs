// Fetches Zotero group libraries (READ ONLY) and Zotero's own APA output for a seeded sample,
// into bench/references-private/ (git-ignored). Node 22, no dependency.
//
//   node scripts/zotero-samples.mjs --groups <id>,<id> [--size 100] [--seed 20261110]
//
// The key, if the libraries refuse anonymous access (403), comes from the environment variable
// ZOTERO_API_KEY only; it is never written anywhere.
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const API = 'https://api.zotero.org';
const OUT = 'bench/references-private';
const arg = (name, fallback) => {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : fallback;
};
const GROUPS = (arg('groups', '') ?? '').split(',').map((g) => g.trim()).filter((g) => /^\d+$/.test(g)).map(Number);
if (GROUPS.length === 0) {
	console.error('Give the Zotero group ids: --groups <id>,<id>');
	process.exit(1);
}
const SIZE = Number(arg('size', '100'));
const SEED = Number(arg('seed', '20261110'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
let useKey = false;
let blocked = null;

async function get(path) {
	for (let attempt = 0; attempt < 6; attempt++) {
		const wait = 1100 - (Date.now() - last);
		if (wait > 0) await sleep(wait);
		last = Date.now();
		const headers = { 'Zotero-API-Version': '3' };
		if (useKey) headers['Zotero-API-Key'] = process.env.ZOTERO_API_KEY;
		const res = await fetch(API + path, { headers });
		const backoff = Number(res.headers.get('Backoff') ?? 0);
		const retry = Number(res.headers.get('Retry-After') ?? 0);
		if (backoff || retry) await sleep(Math.max(backoff, retry) * 1000);
		if (res.status === 403 && !useKey) {
			if (!process.env.ZOTERO_API_KEY) {
				blocked = '403 without a key, and ZOTERO_API_KEY is not set';
				throw new Error(blocked);
			}
			useKey = true;
			continue;
		}
		if (res.status === 429 || res.status >= 500) {
			await sleep(5000 * (attempt + 1));
			continue;
		}
		if (!res.ok) throw new Error(`${res.status} on ${path.replace(/key=[^&]*/, '')}`);
		return { res, text: await res.text() };
	}
	throw new Error(`Gave up on ${path}`);
}

mkdirSync(OUT, { recursive: true });

// Step 1: the items of each group, as CSL-JSON.
const all = {};
for (const group of GROUPS) {
	const file = join(OUT, `csl-${group}.json`);
	if (existsSync(file) && !process.argv.includes('--refetch')) {
		all[group] = JSON.parse(readFileSync(file, 'utf8'));
		console.log(`group ${group}: ${all[group].length} items, kept from an earlier run (--refetch to fetch again)`);
		continue;
	}
	const items = [];
	for (let start = 0; ; start += 100) {
		const { res, text } = await get(`/groups/${group}/items?format=csljson&limit=100&start=${start}&itemType=${encodeURIComponent('-note || attachment')}`);
		const page = JSON.parse(text).items ?? [];
		items.push(...page);
		const total = Number(res.headers.get('Total-Results') ?? 0);
		console.log(`group ${group}: ${items.length} / ${total}`);
		if (page.length === 0 || start + 100 >= total) break;
	}
	all[group] = items;
	writeFileSync(join(OUT, `csl-${group}.json`), JSON.stringify(items, null, 1));
}

// Step 2: a seeded sample, stratified by type, then Zotero's APA for it.
let state = SEED;
const random = () => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return state / 4294967296;
};
const shuffle = (list) => {
	const a = [...list];
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[a[i], a[j]] = [a[j], a[i]];
	}
	return a;
};
const pool = GROUPS.flatMap((g) => all[g].map((item) => ({ group: g, item })));
const kindOf = (t) => (t === 'article-journal' ? 'article' : t === 'book' ? 'book' : t === 'chapter' ? 'chapter' : t === 'thesis' ? 'thesis' : t === 'report' ? 'report' : 'other');
const wanted = { article: 0.4, book: 0.15, chapter: 0.15, thesis: 0.1, report: 0.1, other: 0.1 };
const pick = [];
const taken = new Set();
const flagged = (e) => [Boolean(e.item.DOI), /[\u00C0-\u024F]/.test(JSON.stringify(e.item.author ?? [])), (e.item.author ?? []).some((a) => /^(de|du|van|von|der|la|le|d')\b/i.test(a.family ?? '') || a['non-dropping-particle'] || a['dropping-particle']), /^fr/i.test(e.item.language ?? '')];
for (const [kind, share] of Object.entries(wanted)) {
	const n = Math.round(SIZE * share);
	const candidates = shuffle(pool.filter((e) => kindOf(e.item.type) === kind));
	// Within a type, favour variety: first fill the DOI / accent / particle / French cases, then the rest.
	const chosen = [];
	for (let slot = 0; slot < 4 && chosen.length < n; slot++) {
		for (const c of candidates) {
			if (chosen.length >= Math.ceil((n * (slot + 1)) / 4)) break;
			if (!taken.has(c.item.id) && flagged(c)[slot]) {
				chosen.push(c);
				taken.add(c.item.id);
			}
		}
	}
	for (const c of candidates) {
		if (chosen.length >= n) break;
		if (!taken.has(c.item.id)) {
			chosen.push(c);
			taken.add(c.item.id);
		}
	}
	pick.push(...chosen);
}
// Types the libraries hold too few of leave a shortfall: filled at random.
for (const c of shuffle(pool)) {
	if (pick.length >= SIZE) break;
	if (!taken.has(c.item.id)) {
		pick.push(c);
		taken.add(c.item.id);
	}
}
// The item key is the tail of the csljson id ("http://zotero.org/groups/123/items/KEY").
const keyOf = (item) => String(item.id).split('/').pop();
const sample = pick.map(({ group, item }) => ({ group, key: keyOf(item), type: item.type }));
writeFileSync(join(OUT, 'sample-keys.json'), JSON.stringify({ seed: SEED, size: sample.length, selection: 'stratified by type (article 40, book 15, chapter 15, thesis 10, report 10, other 10 %), within a type first DOI, accents, particles, French, then the rest, then random to fill the shortfall; LCG seed', items: sample }, null, 1));

const bib = [];
for (const group of GROUPS) {
	const keys = sample.filter((s) => s.group === group).map((s) => s.key);
	for (let i = 0; i < keys.length; i += 50) {
		const chunk = keys.slice(i, i + 50);
		for (const linkwrap of [1, 0]) {
			const { text } = await get(`/groups/${group}/items?itemKey=${chunk.join(',')}&format=bib&style=apa&linkwrap=${linkwrap}`);
			if (linkwrap === 1) writeFileSync(join(OUT, `apa-${group}-${i / 50}.html`), text);
			else writeFileSync(join(OUT, `apa-${group}-${i / 50}-nolinkwrap.html`), text);
		}
	}
}
// A bib request gives the entries sorted, without keys: the entries are therefore fetched one by one to pair them with their item.
for (const s of sample) {
	const { text } = await get(`/groups/${s.group}/items/${s.key}?format=bib&style=apa&linkwrap=0`);
	const entry = /<div class="csl-entry">([\s\S]*?)<\/div>/.exec(text)?.[1] ?? '';
	bib.push({ ...s, html: entry });
}
writeFileSync(join(OUT, 'zotero-apa.json'), JSON.stringify(bib, null, 1));
console.log(`sample: ${sample.length}, bibliography entries: ${bib.filter((b) => b.html).length}`);

