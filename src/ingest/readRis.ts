import type { ImportRecord } from '../core/model';
import { clean, doiOf, emptyRecord, finish, isbnsOf, personOf, yearIn } from './importRecord';

/**
 * RIS, as Zotero, ResearchRabbit and the publishers write it: "TY  - JOUR" lines, a record
 * ending at "ER  -". Tolerant: one or two spaces before the hyphen, Windows line ends, a
 * line without a tag continues the field above (a wrapped abstract). No Obsidian here.
 */

const TAG = /^([A-Z][A-Z0-9])\s{1,2}-(?: (.*))?$/;

const TYPES: Record<string, string> = {
	JOUR: 'article-journal', JFULL: 'article-journal', EJOUR: 'article-journal', ABST: 'article-journal', INPR: 'article-journal',
	MGZN: 'article-magazine', NEWS: 'article-newspaper', BOOK: 'book', EBOOK: 'book', EDBOOK: 'book', CHAP: 'chapter', ECHAP: 'chapter',
	THES: 'thesis', RPRT: 'report', CONF: 'paper-conference', CPAPER: 'paper-conference', ELEC: 'webpage', WEB: 'webpage',
	DATA: 'dataset', UNPB: 'manuscript', UNPD: 'manuscript', MANSCPT: 'manuscript', GEN: 'document', STAT: 'legislation', BILL: 'bill', PAT: 'patent', COMP: 'software', MAP: 'map',
};

type Fields = Map<string, string[]>;

/** The fields of each record, in the order of the file; a record not closed by "ER" still counts. */
function recordsOf(text: string): Fields[] {
	const out: Fields[] = [];
	let fields: Fields | null = null;
	let last: string[] | null = null;
	for (const raw of text.replace(/^\s+/, '').split(/\r?\n/)) {
		const line = raw.replace(/\s+$/, '');
		const tagged = TAG.exec(line);
		if (!tagged) {
			// The rest of a wrapped field.
			if (last && line.trim()) last[last.length - 1] = `${last[last.length - 1] ?? ''} ${line.trim()}`;
			continue;
		}
		const tag = tagged[1] ?? '';
		const value = tagged[2] ?? '';
		if (tag === 'TY') {
			if (fields) out.push(fields);
			fields = new Map();
		}
		if (tag === 'ER') {
			if (fields) out.push(fields);
			fields = null;
			last = null;
			continue;
		}
		if (!fields) continue;
		const values = fields.get(tag) ?? [];
		values.push(value);
		fields.set(tag, values);
		last = values;
	}
	if (fields) out.push(fields);
	return out;
}

const first = (fields: Fields, ...tags: string[]): string | null => {
	for (const tag of tags) {
		const value = clean(fields.get(tag)?.find((v) => clean(v)));
		if (value) return value;
	}
	return null;
};

const all = (fields: Fields, ...tags: string[]): string[] => tags.flatMap((tag) => fields.get(tag) ?? []).map((v) => clean(v)).filter((v): v is string => v !== null);

function pages(fields: Fields): string | null {
	const start = first(fields, 'SP');
	const end = first(fields, 'EP');
	if (start && end && start !== end && !start.includes('-')) return `${start}-${end}`;
	return start?.replace(/[–—]/g, '-') ?? null;
}

function recordOf(fields: Fields): ImportRecord {
	const type = first(fields, 'TY') ?? '';
	const urls = all(fields, 'UR', 'L2');
	const doi = doiOf(first(fields, 'DO')) ?? urls.map(doiOf).find(Boolean) ?? null;
	// T2 is a chapter's book or an article's journal; JO, JF and JA name only journals.
	const journal = first(fields, 'T2', 'JO', 'JF', 'J2', 'JA', 'BT');
	return finish({
		...emptyRecord(),
		type: TYPES[type] ?? null,
		title: first(fields, 'TI', 'T1', 'CT'),
		authors: all(fields, 'AU', 'A1').map(personOf).filter((p): p is string => p !== null),
		// Not Y2: Zotero writes there the date the item was accessed.
		year: yearIn(first(fields, 'PY', 'Y1', 'DA')),
		doi,
		journal,
		volume: first(fields, 'VL'),
		issue: first(fields, 'IS'),
		page: pages(fields),
		publisher: first(fields, 'PB'),
		abstract: first(fields, 'AB', 'N2'),
		url: urls.find((u) => !doiOf(u)) ?? urls[0] ?? null,
		isbn: all(fields, 'SN', 'BN').flatMap(isbnsOf),
		language: first(fields, 'LA'),
		keywords: all(fields, 'KW').flatMap((k) => k.split(/;/)).map((k) => k.trim()).filter(Boolean),
		citationKey: first(fields, 'ID'),
	});
}

export function readRis(text: string): ImportRecord[] {
	return recordsOf(text).map(recordOf).filter((r) => r.title || r.doi);
}
