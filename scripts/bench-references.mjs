// The benchmarks of step 1: reference-list reading, parser and matching. Writes its section
// of bench/REPORT.md (aggregates only) and, for checking by hand, bench/references-private/.
//
//   npm run bench:references
//   npm run bench:references -- --checked "..."     what the hand check of the sample found
import esbuild from 'esbuild';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rename, mkdir, readFile, rm, writeFile, readdir, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = (name, fallback) => {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : fallback;
};
const outdir = '.bench-build';
rmSync(outdir, { recursive: true, force: true });
await esbuild.build({ entryPoints: { references: 'src/bench/references.ts' }, outdir, bundle: true, platform: 'node', format: 'esm', outExtension: { '.js': '.mjs' }, logLevel: 'warning' });
const bench = await import(pathToFileURL(resolve(outdir, 'references.mjs')).href);
rmSync(outdir, { recursive: true, force: true });

const dir = 'vault-copy/Documents';
if (!existsSync(dir)) throw new Error('vault-copy/Documents is missing.');
const files = readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => ({ path: `Documents/${f}`, text: readFileSync(join(dir, f), 'utf8') }));
const cache = JSON.parse(readFileSync('data/openalex-cache-benchmark.json', 'utf8'));

// A fixed sequence: the same run gives the same sample.
let state = 20261105;
const random = () => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return state / 4294967296;
};
const m = bench.measure(files, { doiToId: cache.doiToId, works: cache.works }, random);

const shuffled = [...m.titleSample].sort(() => random() - 0.5);
const privateDir = 'bench/references-private';
mkdirSync(privateDir, { recursive: true });
writeFileSync(join(privateDir, 'title-sample.json'), JSON.stringify(shuffled.slice(0, 60), null, 1));
writeFileSync(join(privateDir, 'gained-lost.json'), JSON.stringify({ gained: m.gained, lost: m.lost }, null, 1));
writeFileSync(join(privateDir, 'parser-misses.json'), JSON.stringify(m.parser.misses, null, 1));

const report = 'bench/REPORT.md';
const section = bench.reportSection(m, arg('checked', 'not checked yet.'));
const before = readFileSync(report, 'utf8').replace(/\r\n/g, '\n');
const title = '## Reference lists: reading, parser and matching';
const start = before.indexOf(title);
const end = start < 0 ? -1 : before.indexOf('\n## ', start + 5);
writeFileSync(report, start < 0 ? `${before.trimEnd()}\n\n${section}` : `${before.slice(0, start)}${section}${end < 0 ? '' : before.slice(end + 1)}`);
console.log(section);

// The store on a real disk, in a folder of its own, removed after.
const base = join(tmpdir(), 'sg-store-bench');
rmSync(base, { recursive: true, force: true });
mkdirSync(base, { recursive: true });
const at = (p) => join(base, p);
const fs = {
	exists: (p) => access(at(p)).then(() => true, () => false),
	read: (p) => readFile(at(p), 'utf8'),
	write: (p, d) => writeFile(at(p), d),
	readBinary: async (p) => { const b = await readFile(at(p)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); },
	writeBinary: (p, d) => writeFile(at(p), d),
	replace: (a, b) => rename(at(a), at(b)),
	remove: (p) => rm(at(p), { force: true }),
	mkdir: (p) => mkdir(at(p), { recursive: true }),
	list: async (p) => (await readdir(at(p))).map((f) => `${p}/${f}`),
};
const sizeOf = (sub) => {
	const path = join(base, '.sci-graph', sub);
	if (!existsSync(path)) return 0;
	const stat = statSync(path);
	if (stat.isFile()) return stat.size;
	return readdirSync(path).reduce((sum, f) => sum + statSync(join(path, f)).size, 0);
};
const stamp = (path) => { const s = statSync(join('vault-copy', path)); return [Math.round(s.mtimeMs), s.size]; };
const measured = await bench.measureStore(files, fs, sizeOf, random, stamp);
rmSync(base, { recursive: true, force: true });
const integration = bench.measureIntegration(files, random);
writeFileSync(join(privateDir, 'integration.json'), JSON.stringify({ wrong: integration.wrong, missed: integration.missedDetail, duplicates: integration.duplicates }, null, 1));
const integrationText = bench.integrationSection(integration, arg('duplicates', 'Not read by hand yet.'));
const beforeIntegration = readFileSync(report, 'utf8');
const title3 = '## Ghost integration and duplicates';
const s3 = beforeIntegration.indexOf(title3);
const e3 = s3 < 0 ? -1 : beforeIntegration.indexOf('\n## ', s3 + 5);
writeFileSync(report, s3 < 0 ? `${beforeIntegration.trimEnd()}\n\n${integrationText}` : `${beforeIntegration.slice(0, s3)}${integrationText}${e3 < 0 ? '' : beforeIntegration.slice(e3 + 1)}`);
console.log(integrationText);
const storeText = bench.storeSection(measured);
const now = readFileSync(report, 'utf8');
const title2 = '## Ghost store and snapshot';
const s2 = now.indexOf(title2);
const e2 = s2 < 0 ? -1 : now.indexOf('\n## ', s2 + 5);
writeFileSync(report, s2 < 0 ? `${now.trimEnd()}\n\n${storeText}` : `${now.slice(0, s2)}${storeText}${e2 < 0 ? '' : now.slice(e2 + 1)}`);
console.log(storeText);
