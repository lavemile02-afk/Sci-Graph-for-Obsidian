// Downloads the CSL files of the trial, at fixed revisions, into engine/csl
// (git-ignored). They are data under CC BY-SA 3.0, from the Citation Style Language project.
import { mkdirSync, writeFileSync } from 'node:fs';

const STYLES = 'https://raw.githubusercontent.com/citation-style-language/styles';
const LOCALES = 'https://raw.githubusercontent.com/citation-style-language/locales';
const revision = async (repo) => {
	const response = await fetch(`https://api.github.com/repos/citation-style-language/${repo}/commits/master`, { headers: { Accept: 'application/vnd.github.sha' } });
	if (!response.ok) throw new Error(`${repo}: ${response.status}`);
	return (await response.text()).trim();
};
const styleRev = process.argv[2] ?? (await revision('styles'));
const localeRev = process.argv[3] ?? (await revision('locales'));
const files = {
	'apa.csl': `${STYLES}/${styleRev}/apa.csl`,
	'locales-en-US.xml': `${LOCALES}/${localeRev}/locales-en-US.xml`,
	'locales-fr-CA.xml': `${LOCALES}/${localeRev}/locales-fr-CA.xml`,
	'locales-fr-FR.xml': `${LOCALES}/${localeRev}/locales-fr-FR.xml`,
};
mkdirSync('engine/csl', { recursive: true });
for (const [name, url] of Object.entries(files)) {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url}: ${response.status}`);
	writeFileSync(`engine/csl/${name}`, await response.text());
}
writeFileSync('engine/csl/REVISIONS.json', JSON.stringify({ styles: styleRev, locales: localeRev }, null, '\t'));
console.log(`styles ${styleRev}\nlocales ${localeRev}`);
