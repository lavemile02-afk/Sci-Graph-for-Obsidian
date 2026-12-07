// Downloads OpenAlex's classification (domains, fields, subfields, topics; CC0) and writes the small form of it that
// main.js embeds, `data/topic-tree.json.gz`: only what names a work's classification, as ids, names and the index of
// each parent. Run it when OpenAlex's classification changes, on a computer that can reach api.openalex.org:
//
//   node scripts/topic-tree.mjs
//
// Optional environment variables: OPENALEX_API_KEY (free key), OPENALEX_EMAIL (contact address sent as `mailto`).
// About 30 list requests of 200 items; no Node packages needed. The output is deterministic: sorted, fixed gzip header.
// esbuild embeds the file as base64 (loader "base64"); src/analysis/topicTreeData.ts decompresses it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { gzipSync } from 'node:zlib';

const OUT = 'data/topic-tree.json.gz';
const API = 'https://api.openalex.org';
const KEY = process.env.OPENALEX_API_KEY ?? '';
const EMAIL = process.env.OPENALEX_EMAIL ?? '';
const PAUSE_MS = 150;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** "domains/3" gives 3; "T10346" gives 10346. */
const numberOf = (id) => Number(String(id).replace(/^.*?(\d+)$/, '$1'));

/** Each level as [id, name, index of the parent in the level above]; the domains have no parent. */
export function buildTree(raw) {
	const byNumber = (a, b) => numberOf(a.id) - numberOf(b.id);
	const level = (list, parentOf, parents) => {
		const at = new Map(parents?.map((p, i) => [p[0], i]));
		return [...list].sort(byNumber).map((e) => [numberOf(e.id), e.display_name, ...(parents ? [at.get(numberOf(parentOf(e).id))] : [])]);
	};
	const domains = level(raw.domains);
	const fields = level(raw.fields, (f) => f.domain, domains);
	const subfields = level(raw.subfields, (s) => s.field, fields);
	const topics = level(raw.topics, (t) => t.subfield, subfields);
	return { domains, fields, subfields, topics };
}

async function get(url) {
	const u = new URL(url);
	if (KEY) u.searchParams.set('api_key', KEY);
	if (EMAIL) u.searchParams.set('mailto', EMAIL);
	for (let attempt = 1; ; attempt++) {
		await sleep(PAUSE_MS);
		let res;
		try {
			res = await fetch(u);
		} catch (err) {
			if (attempt >= 5) throw err;
			await sleep(2000 * attempt);
			continue;
		}
		if (res.ok) return res.json();
		if (res.status >= 500 && attempt < 5) {
			await sleep(2000 * attempt);
			continue;
		}
		throw new Error(`HTTP ${res.status} for ${u.pathname}${u.search.replace(/api_key=[^&]*/, 'api_key=***')}`);
	}
}

/** What each list gives: the parent of an entity is the level above it. */
const SELECT = { domains: 'id,display_name', fields: 'id,display_name,domain', subfields: 'id,display_name,field', topics: 'id,display_name,subfield' };

/** Every entity of a list endpoint, by numbered pages (the largest list, the topics, has about 4,500). */
async function all(entity) {
	const items = [];
	for (let n = 1; ; n++) {
		const page = await get(`${API}/${entity}?per_page=200&page=${n}&select=${SELECT[entity]}`);
		items.push(...(page.results ?? []));
		if (!page.results?.length || items.length >= (page.meta?.count ?? 0)) return items;
	}
}

async function main() {
	const raw = {};
	for (const kind of ['domains', 'fields', 'subfields', 'topics']) {
		raw[kind] = await all(kind);
		console.log(`${kind}: ${raw[kind].length}`);
	}
	const gz = gzipSync(Buffer.from(JSON.stringify(buildTree(raw))), { level: 9 });
	// mtime 0 in the gzip header: the same data, the same bytes.
	gz.writeUInt32LE(0, 4);
	mkdirSync(dirname(OUT), { recursive: true });
	writeFileSync(OUT, gz);
	console.log(`${OUT}: ${gz.length} bytes.`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
	main().catch((err) => {
		console.error('Failed:', err.message);
		process.exit(1);
	});
}
