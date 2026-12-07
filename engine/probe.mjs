// Runs a few hand-written CSL-JSON cases through the engine, to look at the output.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HERE = 'engine';
const { initSync, Engine } = await import(pathToFileURL(`${HERE}/pkg/sci_graph_references.js`).href);
initSync({ module: readFileSync(`${HERE}/pkg/sci_graph_references_bg.wasm`) });
const read = (f) => readFileSync(`${HERE}/csl/${f}`, 'utf8');
const engine = new Engine(read('apa.csl'), [read('locales-en-US.xml'), read('locales-fr-CA.xml')]);

const year = (y) => ({ 'date-parts': [[y]] });
const cases = [
	{ id: 'initials-spaced', type: 'article-journal', title: 'Initials with spaces', author: [{ family: 'Chapman', given: 'P. J.' }], issued: year(2004), 'container-title': 'Journal of Tests', volume: '1', page: '1-2' },
	{ id: 'initials-tight', type: 'article-journal', title: 'Initials without spaces', author: [{ family: 'Holden', given: 'J.C.' }], issued: year(2004), 'container-title': 'Journal of Tests', volume: '1', page: '1-2' },
	{ id: 'initials-names', type: 'article-journal', title: 'Full given names', author: [{ family: 'Price', given: 'Jonathan Scott' }], issued: year(2004), 'container-title': 'Journal of Tests', volume: '1', issue: '2', page: '10-20', DOI: '10.1000/abc' },
	{ id: 'hyphen', type: 'article-journal', title: 'A hyphenated given name', author: [{ family: 'Lavoie', given: 'Jean-Marc' }], issued: year(2010), 'container-title': 'Journal of Tests', volume: '1', page: 'e14015' },
	{ id: 'two', type: 'article-journal', title: 'Two authors', author: [{ family: 'Quinty', given: 'F.' }, { family: 'Rochefort', given: 'L.' }], issued: year(2003), 'container-title': 'Journal of Tests', volume: '1', page: '1-2' },
	{ id: 'book', type: 'book', title: 'A book', author: [{ family: 'Rydin', given: 'H.' }, { family: 'Jeglum', given: 'J. K.' }], issued: year(2013), publisher: 'Oxford University Press', edition: '2' },
	{ id: 'edited', type: 'book', title: 'An edited book', editor: [{ family: 'Batzer', given: 'D. P.' }, { family: 'Baldwin', given: 'A. H.' }], issued: year(2012), publisher: 'University of California Press' },
	{ id: 'chapter', type: 'chapter', title: 'A chapter', author: [{ family: 'Craft', given: 'C.' }], editor: [{ family: 'Mitsch', given: 'W. J.' }], issued: year(2022), 'container-title': 'Wetlands', publisher: 'Wiley', page: '11-20' },
	{ id: 'thesis', type: 'thesis', title: 'A thesis', author: [{ family: 'Howie', given: 'S. A.' }], issued: year(2013), genre: 'Doctoral dissertation', publisher: 'University of British Columbia' },
	{ id: 'report', type: 'report', title: 'A report', author: [{ literal: 'International Peatland Society' }], issued: year(2020), publisher: 'IPS', number: '12', genre: 'Technical report' },
	{ id: 'no-date', type: 'webpage', title: 'A page without date', author: [{ family: 'Roy', given: 'V.' }], URL: 'https://example.org/page' },
	{ id: 'particle', type: 'article-journal', title: 'A particle', author: [{ family: 'Brink', given: 'Paul J.', 'non-dropping-particle': 'van den' }], issued: year(1999), 'container-title': 'Journal of Tests', volume: '1' },
	{ id: 'many', type: 'article-journal', title: 'Twenty-one authors', author: Array.from({ length: 21 }, (_, i) => ({ family: `Name${i + 1}`, given: 'A.' })), issued: year(2026), 'container-title': 'Journal of Tests', volume: '34', issue: 'S2', page: 'e70441' },
	{ id: 'a2001', type: 'article-journal', title: 'First of the year', author: [{ family: 'Roy', given: 'V.' }], issued: year(2001), 'container-title': 'Journal of Tests', volume: '1' },
	{ id: 'b2001', type: 'article-journal', title: 'Second of the year', author: [{ family: 'Roy', given: 'V.' }], issued: year(2001), 'container-title': 'Journal of Tests', volume: '2' },
];
for (const locale of ['en-US', 'fr-CA']) {
	console.log(`\n===== ${locale}`);
	for (const r of JSON.parse(engine.format(JSON.stringify(cases), locale))) console.log(`${r.citation}\n    ${r.reference}`);
}
