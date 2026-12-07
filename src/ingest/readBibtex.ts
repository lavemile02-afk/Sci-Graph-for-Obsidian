import type { ImportRecord } from '../core/model';
import { clean, doiOf, emptyRecord, finish, isbnsOf, keywordsOf, personOf, yearIn } from './importRecord';

/**
 * BibTeX and BibLaTeX, as Zotero and Better BibTeX write them: values in braces (nested, over
 * several lines) or quotes, `#` joins, `@string` macros, LaTeX accents ("{\'e}", "\"{o}") and
 * the braces that keep capitals ("{{Title}}"), authors joined by "and". No Obsidian here.
 */

const TYPES: Record<string, string> = {
	article: 'article-journal', book: 'book', inbook: 'chapter', incollection: 'chapter', inproceedings: 'paper-conference', conference: 'paper-conference',
	phdthesis: 'thesis', mastersthesis: 'thesis', thesis: 'thesis', techreport: 'report', report: 'report', unpublished: 'manuscript',
	online: 'webpage', misc: 'document', dataset: 'dataset', software: 'software', patent: 'patent', proceedings: 'book', collection: 'book', manual: 'report',
};

/** Combining marks of LaTeX's accent commands, by code point: invisible characters are not left in the source. */
const ACCENTS: Record<string, number> = {
	"'": 0x301, '`': 0x300, '^': 0x302, '"': 0x308, '~': 0x303, '=': 0x304, '.': 0x307,
	c: 0x327, v: 0x30c, u: 0x306, H: 0x30b, k: 0x328, r: 0x30a, d: 0x323, b: 0x331,
};

const LETTERS: Record<string, string> = { aa: 'å', AA: 'Å', o: 'ø', O: 'Ø', ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ', dh: 'ð', th: 'þ' };

const combining = (mark: string): string => (mark in ACCENTS ? String.fromCharCode(ACCENTS[mark] ?? 0) : '');

/** LaTeX to plain text: accents to letters, protecting braces gone, `--` to a dash. */
export function fromLatex(text: string): string {
	let out = text
		// \'{e}, \'e, {\'e}, \c{c}, \v c: the mark goes after its letter, then the letter is composed.
		.replace(/\\(['`^"~=.])\s*\{?\s*(\\?[A-Za-z])\s*\}?/g, (_, mark: string, letter: string) => `${letter.replace(/^\\/, '')}${combining(mark)}`)
		.replace(/\\([cvuHkrdb])(?:\s*\{\s*(\\?[A-Za-z])\s*\}|\s+([A-Za-z]))/g, (_, mark: string, braced?: string, bare?: string) => `${(braced ?? bare ?? '').replace(/^\\/, '')}${combining(mark)}`)
		.replace(/\\(aa|AA|ss|ae|AE|oe|OE|dh|th|o|O|l|L|i|j)(?![A-Za-z])\s*/g, (_, name: string) => LETTERS[name] ?? name)
		.replace(/\\(?:textit|textbf|emph|textsc|textrm|textsf|texttt|mathrm|mathit|textsuperscript|textsubscript|mkbibquote|enquote)\s*\{/g, '{')
		.replace(/\\([&%$#_{}])/g, '$1')
		.replace(/\\textendash\b\s*|--/g, '–')
		.replace(/\\textemdash\b\s*/g, '—')
		.replace(/(?<!\\)~/g, ' ')
		.replace(/\$([^$]*)\$/g, '$1');
	// Any other command (\relax, \url) leaves its text.
	out = out.replace(/\\[A-Za-z]+\s*/g, '').replace(/[{}]/g, '');
	return out.normalize('NFC');
}

interface Entry {
	type: string;
	key: string;
	fields: Map<string, string>;
}

/** The text of a value from `at`, with where it ends: a braced or quoted part, or a word (a number, a macro). */
function valueAt(text: string, at: number, macros: Map<string, string>): { value: string; end: number } {
	const parts: string[] = [];
	let i = at;
	for (;;) {
		while (/\s/.test(text[i] ?? '')) i++;
		const open = text[i];
		if (open === '{' || open === '"') {
			const close = open === '{' ? '}' : '"';
			let depth = 0;
			let j = i + 1;
			for (; j < text.length; j++) {
				const c = text[j];
				if (c === '\\') {
					j++;
					continue;
				}
				if (c === '{') depth++;
				else if (c === '}' && depth > 0) depth--;
				else if (c === close && depth === 0) break;
			}
			parts.push(text.slice(i + 1, j));
			i = j + 1;
		} else {
			const word = /^[^\s,#})]+/.exec(text.slice(i))?.[0] ?? '';
			parts.push(macros.get(word.toLowerCase()) ?? word);
			i += word.length;
		}
		while (/\s/.test(text[i] ?? '')) i++;
		if (text[i] !== '#') return { value: parts.join(''), end: i };
		i++;
	}
}

/** The `name = value` pairs from `at` up to the closing brace of the entry. */
function fieldsAt(text: string, at: number, macros: Map<string, string>): { fields: Map<string, string>; end: number } {
	const fields = new Map<string, string>();
	let i = at;
	while (i < text.length) {
		while (/[\s,]/.test(text[i] ?? '')) i++;
		if (text[i] === '}' || text[i] === ')' || i >= text.length) return { fields, end: i + 1 };
		const name = /^[^\s=,{}]+/.exec(text.slice(i))?.[0];
		if (!name) return { fields, end: i + 1 };
		i += name.length;
		while (/\s/.test(text[i] ?? '')) i++;
		if (text[i] !== '=') continue;
		const { value, end } = valueAt(text, i + 1, macros);
		fields.set(name.toLowerCase(), value);
		i = end;
	}
	return { fields, end: i };
}

function entriesOf(text: string): Entry[] {
	const out: Entry[] = [];
	const macros = new Map<string, string>();
	const start = /@\s*([A-Za-z]+)\s*[{(]/g;
	for (let found = start.exec(text); found; found = start.exec(text)) {
		const type = (found[1] ?? '').toLowerCase();
		const at = found.index + found[0].length;
		if (type === 'comment' || type === 'preamble') continue;
		if (type === 'string') {
			const { fields, end } = fieldsAt(text, at, macros);
			for (const [name, value] of fields) macros.set(name, value);
			start.lastIndex = end;
			continue;
		}
		const comma = text.indexOf(',', at);
		if (comma < 0) break;
		const key = text.slice(at, comma).trim();
		const { fields, end } = fieldsAt(text, comma + 1, macros);
		out.push({ type, key, fields });
		start.lastIndex = end;
	}
	return out;
}

/** "and" at the top level of the braces: "{Barnes and Noble}" is one name. */
function splitNames(text: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let from = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '{') depth++;
		else if (text[i] === '}') depth--;
		else if (depth === 0 && /^\sand\s/i.test(text.slice(i, i + 5))) {
			out.push(text.slice(from, i));
			from = i + 5;
			i += 4;
		}
	}
	out.push(text.slice(from));
	return out.map((n) => n.trim()).filter((n) => n && n.toLowerCase() !== 'others');
}

/** A name in braces is an organization, kept whole; otherwise "Family, Given" or "Given Family". */
function personOfBibtex(raw: string): string | null {
	const whole = /^\{([^{}]*)\}$/.exec(raw.trim());
	if (whole) return clean(fromLatex(whole[1] ?? ''));
	return personOf(fromLatex(raw));
}

function recordOf(entry: Entry): ImportRecord {
	const field = (...names: string[]): string | null => {
		for (const name of names) {
			const value = entry.fields.get(name);
			const text = value === undefined ? null : clean(fromLatex(value));
			if (text) return text;
		}
		return null;
	};
	const raw = (name: string): string | null => clean(entry.fields.get(name));
	const container = entry.type === 'incollection' || entry.type === 'inbook' || entry.type === 'inproceedings' ? field('booktitle', 'journaltitle', 'journal') : field('journaltitle', 'journal', 'booktitle');
	return finish({
		...emptyRecord(),
		type: TYPES[entry.type] ?? null,
		title: field('title'),
		authors: splitNames(entry.fields.get('author') ?? '').map(personOfBibtex).filter((p): p is string => p !== null),
		year: yearIn(raw('year') ?? raw('date')),
		doi: doiOf(raw('doi')?.replace(/\\_/g, '_')) ?? doiOf(raw('url')),
		journal: container,
		volume: field('volume'),
		issue: field('number', 'issue'),
		page: field('pages')?.replace(/[–—]/g, '-') ?? null,
		publisher: field('publisher', 'institution', 'school'),
		abstract: field('abstract'),
		url: raw('url'),
		isbn: isbnsOf(raw('isbn')),
		language: field('langid', 'language'),
		keywords: keywordsOf(field('keywords')),
		citationKey: entry.key || null,
	});
}

export function readBibtex(text: string): ImportRecord[] {
	return entriesOf(text).map(recordOf).filter((r) => r.title || r.doi);
}
