// Builds SG-Test-Vault in the system's temporary folder: a few notes with the
// cases the plugin must handle, and the built plugin in its plugin folder.
//
//   npm run build && npm run test-vault
//   npm run test-vault -- --from vault-copy    the notes of the copy of the vault instead
//
// SG_TEST_VAULT names another folder, to leave alone a test vault that is open.
// Only this folder is ever deleted or written. The vault is opened and driven
// through Obsidian's CLI: see CHECKLIST.md.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const vault = join(tmpdir(), process.env.SG_TEST_VAULT ?? 'SG-Test-Vault');
const fromAt = process.argv.indexOf('--from');
const from = fromAt >= 0 ? process.argv[fromAt + 1] : null;

for (const file of ['main.js', 'manifest.json', 'styles.css']) {
	if (!existsSync(file)) {
		console.error(`${file} is missing: run npm run build first.`);
		process.exit(1);
	}
}

rmSync(vault, { recursive: true, force: true });
mkdirSync(vault, { recursive: true });

const NOTES = {
	'Documents/No frontmatter.md': 'A note without properties.\n\n## References\n\nPrice, J. S. (1996). Hydrology and microclimate of a partly restored cutover bog, Quebec. Hydrological Processes, 10(10), 1263-1272.\n',
	'Documents/Old French keys, 2001.md':
		'---\nType: Article\nTitre: Old keys of the literature notes\nAuteurs: Payette, S., Rochefort, L.\nAnnee: 2001\nJournal: Journal of Tests\nDOI: 10.1000/test.1\nKeywords: [Peatland, Water table]\nCitation: "Payette, S., & Rochefort, L. (2001). Old keys."\nCitation_texte: "Payette et Rochefort, 2001"\nStatut: lu\nZotero: x\n---\nThe body of the note.\n',
	'Documents/CSL keys, 2003.md':
		'---\ntype: article-journal\ntitle: Standard keys of a note\nauthor: ["Price, J. S."]\nissued: 2003\ncontainer-title: Journal of Tests\nDOI: 10.1000/test.2\nkeywords: ["[[Peatland restoration]]", "[[Water table]]"]\n---\nThe body.\n\n## References\n\nPayette, S., & Rochefort, L. (2001). Old keys of the literature notes. Journal of Tests, 1, 1-2.\n',
	'Documents/Property as a string, 2010.md': '---\nauthor: Roy, V.\nissued: "2010"\n---\nA property written as a string.\n',
	'Documents/Damaged DOI, 2015.md': 'See https://doi.org/10.1000/test.3.pdf at the top.\n\n# Bibliography\n\nRoy, V. (2010). Property as a string. doi:10.1000/\\(97\\)test\n',
	'Peatland restoration.md': 'A concept note.\n',
	'Documents/Cites a lone work, 2021.md': '---\ntype: article-journal\ntitle: A note citing a lone work\nauthor: ["Lone, B."]\nissued: 2021\n---\nBody.\n\n## References\n\nGhost, A. (1999). A work no note holds. https://doi.org/10.1000/ghost1\n',
	'Documents/Cites by DOI, 2020.md': '---\ntype: article-journal\ntitle: A note citing by DOI\nauthor: ["Citing, A."]\nissued: 2020\n---\nBody.\n\n## References\n\nClymo, R. S. (1970). The growth of Sphagnum. Journal of Ecology, 58, 13-49. https://doi.org/10.1000/clymo1\n',
};
for (const [path, text] of Object.entries(NOTES)) {
	const target = join(vault, path);
	mkdirSync(join(target, '..'), { recursive: true });
	writeFileSync(target, text);
}
// Notes only: the images of a corpus say nothing to the plugin.
if (from) cpSync(from, join(vault, 'Corpus'), { recursive: true, filter: (source) => !/\.\w{2,5}$/.test(source) || source.endsWith('.md') });

const plugin = join(vault, '.obsidian', 'plugins', 'sci-graph');
mkdirSync(plugin, { recursive: true });
for (const file of ['main.js', 'manifest.json', 'styles.css']) cpSync(file, join(plugin, file));
// Saved settings, so the guide of a first install does not cover what the checks click.
writeFileSync(join(plugin, 'data.json'), '{}');
console.log(vault);
