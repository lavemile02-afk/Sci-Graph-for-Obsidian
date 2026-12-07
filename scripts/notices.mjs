// Writes THIRD-PARTY-NOTICES.md with the license of every runtime dependency
// (the libraries bundled into main.js). Run it with `npm run notices` after
// changing dependencies.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const tree = JSON.parse(execSync('npm ls --omit=dev --all --json', { encoding: 'utf8' }));
const packages = new Map();
const walk = (deps = {}) => {
	for (const [name, info] of Object.entries(deps)) {
		if (!packages.has(name)) packages.set(name, info.version);
		walk(info.dependencies);
	}
};
walk(tree.dependencies);

// Packages whose package.json names another license than their code and
// LICENSE file: the license of the code wins.
const LICENSE_FIXES = {
	'umap-js': 'Apache-2.0 (its source files and LICENSE file; its package.json says MIT)',
};

let out = '# Third-party notices\n\nSci-Graph bundles code from the following packages into `main.js`.\n';
for (const [name, version] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
	const dir = join('node_modules', name);
	const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	const licenseFile = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
	out += `\n## ${name} ${version}\n\nLicense: ${LICENSE_FIXES[name] ?? pkg.license ?? 'see below'}\n`;
	if (licenseFile && existsSync(join(dir, licenseFile))) {
		out += `\n\`\`\`\n${readFileSync(join(dir, licenseFile), 'utf8').trim()}\n\`\`\`\n`;
	}
}
// The Rust crates compiled into the reference engine: only what reaches the WebAssembly.
// Identical license texts are written once, with the crates under them.
const metadata = JSON.parse(execSync('cargo metadata --format-version 1 --offline --filter-platform wasm32-unknown-unknown --manifest-path engine/Cargo.toml', { encoding: 'utf8', maxBuffer: 1 << 28 }));
const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
const crates = new Map(metadata.packages.map((p) => [p.id, p]));
const reached = new Set();
const visit = (id) => {
	if (reached.has(id)) return;
	reached.add(id);
	for (const dep of nodes.get(id)?.deps ?? []) if (dep.dep_kinds.some((k) => k.kind === null)) visit(dep.pkg);
};
visit(metadata.resolve.root);
reached.delete(metadata.resolve.root);
const texts = new Map();
for (const id of reached) {
	const crate = crates.get(id);
	const dir = dirname(crate.manifest_path);
	const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).sort();
	const text = files.map((f) => `${f}\n\n${readFileSync(join(dir, f), 'utf8').trim()}`).join('\n\n') || `No license file in the crate; its manifest says ${crate.license}.`;
	texts.set(text, [...(texts.get(text) ?? []), `${crate.name} ${crate.version} (${crate.license})`]);
}
out += `\n# Rust crates of the reference engine\n\nThe WebAssembly in \`main.js\` is compiled from these crates (\`engine/\`).\n`;
for (const [text, names] of [...texts].sort(([, a], [, b]) => a[0].localeCompare(b[0]))) {
	out += `\n## ${names.sort().join(', ')}\n\n\`\`\`\n${text}\n\`\`\`\n`;
}
out += `\n# Citation styles and locales\n\nThe APA 7 style and the en-US, fr-CA and fr-FR locales in \`main.js\` come from the Citation Style Language project (https://citationstyles.org), under the Creative Commons Attribution-ShareAlike 3.0 License, as separate data. \`engine/csl/apa-sci-graph.csl\` is a derived work of its APA style, under the same license: titles of journals are written as they are given.\n`;
writeFileSync('THIRD-PARTY-NOTICES.md', out);
console.log(`THIRD-PARTY-NOTICES.md: ${packages.size} packages, ${reached.size} crates, ${texts.size} license texts`);
