// Writes engine/csl/apa-sci-graph.csl from engine/csl/apa.csl: the bundled style.
// Titles of journals are left as they are written: Hayagriva's title case rewrites what
// is already capitalized ("of The", "Et"), and those titles come capitalized from sources.
// A derived work of the APA style, under the same license (CC BY-SA 3.0).
import { readFileSync, writeFileSync } from 'node:fs';

const source = readFileSync('engine/csl/apa.csl', 'utf8');
const derived = source
	.replace(/<text text-case="title" variable="container-title"\/>/g, '<text variable="container-title"/>')
	.replace('<title>APA Style 7th edition</title>', '<title>APA Style 7th edition (Sci-Graph: titles of journals as written)</title>')
	.replace('<id>http://www.zotero.org/styles/apa</id>', '<id>https://github.com/lavemile02-afk/sci-graph/styles/apa</id>');
if (derived === source) throw new Error('The style did not change: its text is not the expected one.');
writeFileSync('engine/csl/apa-sci-graph.csl', derived);
