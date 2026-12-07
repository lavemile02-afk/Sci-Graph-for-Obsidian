import { findQuote, foldTypography } from './quoteMatch';
import { sentenceAround, sentenceRanges, type SentenceRange } from './sentences';
import { SCHEMA_VERSION, timestamp } from './model';

/**
 * Validation of an inbox file of kind `extraction` (extraction spec 3 and 4): what an agent read in sections and
 * wrote back as slots with quotes. A value whose quote is not in the text is refused: the plugin trusts nothing
 * it cannot find again. A faulty value is refused alone and the rest of its section is stored; a fault of the
 * section itself (unknown, given twice) refuses the section; a fault of the file, or too many faulty values,
 * refuses the whole file. No Obsidian here, no file access: the caller gives the context.
 */

export const ROLES = ['context', 'objective', 'method', 'site-data', 'result', 'interpretation', 'limitation', 'recommendation', 'other'] as const;
export const FACETS = ['object', 'place', 'period', 'process', 'property', 'method', 'concept', 'other'] as const;
export const STUDY_TYPES = ['field-study', 'experiment', 'modelling', 'review', 'meta-analysis', 'method-development', 'monitoring', 'case-study', 'other'] as const;
export type Role = (typeof ROLES)[number];
export type Facet = (typeof FACETS)[number];
export type StudyType = (typeof STUDY_TYPES)[number];

export const LIMITS = { summaryWords: 40, workTextWords: 60, quoteWords: 3, sentences: 3, entities: 30, citations: 100, questions: 10, limits: 20, fileBytes: 20 * 1024 * 1024 };
/** More than this share of faulty values refuses the file. */
export const REFUSED_SHARE = 0.2;

export type ExtractionCode =
	| 'invalid-json' | 'unsupported-version' | 'bad-source' | 'missing-model' | 'bad-kind' | 'forbidden-field' | 'unknown-work'
	| 'unknown-section' | 'stale-section' | 'duplicate-section' | 'bad-role' | 'bad-facet' | 'bad-study-type' | 'missing-quote'
	| 'quote-not-found' | 'quote-too-short' | 'too-long' | 'marker-not-in-quote' | 'unknown-reference' | 'unknown-link'
	// A citation quoted by its marker alone, when the marker is more than once in the section: which sentence is meant is unknown.
	| 'ambiguous-marker'
	// A value cited by sentence number (spec 9): a number that names no sentence; a name not in its sentence.
	| 'unknown-sentence' | 'label-not-in-sentence'
	// Not in the spec's list: a value that is not of the shape asked (a missing text, label, marker or reference; an item that is not an object).
	| 'invalid-value'
	// Of the inbox, not of the validation: only extractions are stored there for now (the generic additions of format spec 7 are not built yet).
	| 'unsupported-kind'
	// Of the inbox too: a sheet the file filled cannot be written, so the file stays.
	| 'unwritable-sheet';

export interface ExtractionError {
	code: ExtractionCode;
	path: string;
	message: string;
}

export interface ExtractionContext {
	/** The current sections by id, with their work and text (`index/sections.jsonl`). */
	sections: ReadonlyMap<string, { work: string; text: string; sentences?: readonly SentenceRange[] }>;
	/** Per work, the ids of sections whose text has changed since (kept by the sheets, spec 5.3). */
	staleSections: ReadonlyMap<string, ReadonlySet<string>>;
	/** The ids of works that exist; a redirected id is resolved by the caller before it is given. */
	works: ReadonlySet<string>;
	/** Per work, the ids (`r-12`) of the entries of its reference list. */
	references: ReadonlyMap<string, ReadonlySet<string>>;
	/** Ids without the `concept:` and `topic:` prefixes. */
	concepts: ReadonlySet<string>;
	topics: ReadonlySet<string>;
}

export interface Quoted {
	text: string;
	quote: string;
}
export interface AcceptedEntity {
	label: string;
	facet: Facet;
	quote: string;
	link?: string;
}
export interface AcceptedCitation {
	marker: string;
	quote: string;
	reference: string;
}
export interface AcceptedSection {
	section: string;
	work: string;
	/** Absent when refused; a role is refused with its summary, whose quote justifies it. */
	role?: Role;
	summary?: Quoted;
	entities: AcceptedEntity[];
	citations: AcceptedCitation[];
}
export interface AcceptedWork {
	work: string;
	study_type?: { value: StudyType; quote: string };
	questions: Quoted[];
	limits: Quoted[];
}

export interface Refused {
	/** Position in the file's `sections` or `works` list, so that the agent can find it again. */
	index: number;
	section?: string;
	work?: string;
	/** True when the section or work itself is refused; otherwise only the values in `values` are. */
	whole: boolean;
	/** Paths of the refused values (`sections[2].entities[4]`); empty when `whole`. */
	values: string[];
	errors: ExtractionError[];
}

export interface ExtractionResult {
	fileErrors: ExtractionError[];
	refused: Refused[];
	/** Sections whose text changed since they were read: left out, neither stored nor counted as refused. */
	warnings: (ExtractionError & { section: string })[];
	accepted: { sections: AcceptedSection[]; works: AcceptedWork[] };
	refusedWholeFile: boolean;
	/** Values given, and those refused (all the values of a refused section count). */
	values: number;
	faultyValues: number;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const wordCount = (s: string): number => s.split(/\s+/).filter((w) => w).length;
/** The plugin gives these; an agent that writes them is refused (format spec 7.3). */
const FORBIDDEN = ['id', 'status', 'episode', 'recorded', 'source'];

/** A quote that is the citation's marker and nothing else but brackets and punctuation: "(Price et al., 2003)". */
function callOnly(quote: string, marker: string): boolean {
	const q = foldTypography(quote);
	const m = foldTypography(marker);
	return m.length > 0 && q.includes(m) && /^[\s()[\]{},;.:]*$/.test(q.replace(m, ''));
}

/** How many times a folded needle is in a folded text. */
function occurrences(haystack: string, needle: string): number {
	let n = 0;
	for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) n++;
	return n;
}

/** Collects the errors of one section or work, value by value. */
class Check {
	errors: ExtractionError[] = [];
	values = 0;
	faulty: string[] = [];
	constructor(
		private readonly folded: (texts: string[]) => string[],
		readonly texts: string[],
		/** The section an `at` names (`null` when it names none), with its sentences. */
		private readonly sectionAt: (id: string | null) => { text: string; sentences: readonly SentenceRange[] } | null = () => null,
	) {}

	add(code: ExtractionCode, path: string, message: string): void {
		this.errors.push({ code, path, message });
	}

	/** Counts one value at `path`, checked since the error count was `before`: true when it added no error. */
	count(path: string, before: number): boolean {
		this.values++;
		if (this.errors.length === before) return true;
		this.faulty.push(path);
		return false;
	}

	/** Checks one value at `path` with `run`: see `count`. */
	value(path: string, run: () => void): boolean {
		const before = this.errors.length;
		run();
		return this.count(path, before);
	}

	forbidden(value: Json, path: string): void {
		for (const key of FORBIDDEN) if (key in value) this.add('forbidden-field', `${path}.${key}`, `'${key}' is given by the plugin, not by the agent.`);
	}

	/** A quote of at least 3 words found in one of the texts (an entity may quote only its own label). */
	quote(value: unknown, path: string, label?: string): void {
		const quote = text(value);
		if (!quote) return this.add('missing-quote', path, 'A value needs its quote, a non-empty string.');
		const wanted = foldTypography(quote);
		if (wordCount(wanted) < LIMITS.quoteWords && !(label !== undefined && wanted === foldTypography(label))) {
			this.add('quote-too-short', path, `A quote has at least ${LIMITS.quoteWords} words, unless it is the label of its entity.`);
		}
		if (!this.folded(this.texts).some((t) => t.includes(wanted))) this.add('quote-not-found', path, 'The quote is not in the text, after typography is reduced on both sides.');
	}

	/**
	 * A citation quoted by its marker alone gets the whole sentence that holds the marker, when the marker is once
	 * in the text; null when it is not there (an error is added) or the quote is more than the marker.
	 */
	sentenceOfCall(quote: string, marker: string, path: string): string | null {
		if (!callOnly(quote, marker)) return null;
		const [only] = this.texts;
		if (only === undefined) return null;
		const count = occurrences((this.folded([only])[0] as string), foldTypography(marker));
		if (count === 0) {
			this.add('quote-not-found', path, 'The marker is not in the text, after typography is reduced on both sides.');
			return null;
		}
		if (count > 1) {
			this.add('ambiguous-marker', path, 'The quote is the marker alone, and the marker is more than once in the section: quote the sentence that cites.');
			return null;
		}
		const at = findQuote(only, marker);
		if (!at) return null;
		const s = sentenceAround(only, at.start, at.end);
		return only.slice(s.start, s.end);
	}

	/**
	 * What a value cites: its `quote`, checked, or its `at` (spec 9), the exact text of the sentences it names;
	 * null when it is faulty (the error is added).
	 */
	cited(value: Json, path: string, label?: string): string | null {
		const before = this.errors.length;
		if (value.at !== undefined && value.quote !== undefined) this.add('invalid-value', path, 'A value has a quote or an at, not both.');
		else if (value.at !== undefined) return this.sentences(value.at, `${path}.at`);
		else this.quote(value.quote, `${path}.quote`, label);
		return this.errors.length === before && typeof value.quote === 'string' ? value.quote : null;
	}

	/** "P4", "P4-P6" (at most 3 sentences), or "s-…#P4" for the slots of a work: the text of those sentences. */
	sentences(at: unknown, path: string): string | null {
		const m = typeof at === 'string' ? /^(?:(s-[0-9a-f]{12})#)?P(\d+)(?:-P(\d+))?$/.exec(at.trim()) : null;
		const where = m ? this.sectionAt(m[1] ?? null) : null;
		const first = Number(m?.[2] ?? 0);
		const last = m?.[3] ? Number(m[3]) : first;
		const from = where?.sentences[first - 1];
		const to = where?.sentences[last - 1];
		if (!where || !from || !to || last < first || last - first >= LIMITS.sentences) {
			this.add('unknown-sentence', path, `Expected "P4", or "P4-P6" for at most ${LIMITS.sentences} sentences that follow each other, numbered as in the section's numbered text (a work's slot names the section: "s-…#P4").`);
			return null;
		}
		return where.text.slice(from.start, to.end);
	}

	/** A `{text, quote}` value with a word limit. */
	quoted(value: unknown, path: string, maxWords: number): Quoted | null {
		if (!isObject(value)) {
			this.add('invalid-value', path, 'Expected an object with a text and a quote.');
			return null;
		}
		this.forbidden(value, path);
		const t = text(value.text);
		if (!t) this.add('invalid-value', `${path}.text`, 'A text is a non-empty string.');
		else if (wordCount(t) > maxWords) this.add('too-long', `${path}.text`, `At most ${maxWords} words.`);
		const quote = this.cited(value, path);
		return t && quote !== null ? { text: t, quote } : null;
	}

	/** The items of a list slot; items past the limit are refused one by one. */
	list(value: unknown, path: string, max: number, each: (item: unknown, at: string) => void): void {
		if (value === undefined) return;
		if (!Array.isArray(value)) {
			this.value(path, () => this.add('invalid-value', path, 'Expected a list.'));
			return;
		}
		value.forEach((item, j) => {
			const at = `${path}[${j}]`;
			this.value(at, () => (j < max ? each(item, at) : this.add('too-long', at, `At most ${max} items.`)));
		});
	}
}

/** The values an entry holds, for the count of a section or work refused whole: at least one. */
function valuesIn(entry: unknown, kind: 'section' | 'work'): number {
	if (!isObject(entry)) return 1;
	const length = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
	const n = kind === 'section' ? 2 + length(entry.entities) + length(entry.citations) : (entry.study_type !== undefined ? 1 : 0) + length(entry.questions) + length(entry.limits);
	return Math.max(1, n);
}

interface Checked<T> {
	id?: string;
	accepted?: T;
	/** The entry's own fault: nothing of it is stored. */
	whole?: ExtractionError[];
	check?: Check;
	stale?: boolean;
}

function validateSection(entry: unknown, i: number, ctx: ExtractionContext, folded: (texts: string[]) => string[]): Checked<AcceptedSection> {
	const at = `sections[${i}]`;
	if (!isObject(entry)) return { whole: [{ code: 'invalid-value', path: at, message: 'Expected an object.' }] };
	const id = text(entry.section);
	const info = id ? ctx.sections.get(id) : undefined;
	if (!id || !info) {
		const stale = id !== null && [...ctx.staleSections.values()].some((ids) => ids.has(id));
		if (stale) return { id, stale: true };
		return { ...(id ? { id } : {}), whole: [{ code: 'unknown-section', path: `${at}.section`, message: `No current section has the id '${id ?? ''}'.` }] };
	}
	const own = new Check(folded, [info.text]);
	own.forbidden(entry, at);
	if (own.errors.length > 0) return { id, whole: own.errors };

	const ownSentences = info.sentences ?? sentenceRanges(info.text);
	const c = new Check(folded, [info.text], (named) => (named === null || named === id ? { text: info.text, sentences: ownSentences } : null));
	const before = c.errors.length;
	const summary = c.quoted(entry.summary, `${at}.summary`, LIMITS.summaryWords);
	const summaryOk = c.count(`${at}.summary`, before);
	const roleOk = c.value(`${at}.role`, () => {
		if (!(ROLES as readonly unknown[]).includes(entry.role)) c.add('bad-role', `${at}.role`, `The role is one of: ${ROLES.join(', ')}.`);
		else if (!summaryOk) c.add('missing-quote', `${at}.role`, "A role is justified by its summary's quote, and the summary is refused.");
	});

	const entities: AcceptedEntity[] = [];
	c.list(entry.entities, `${at}.entities`, LIMITS.entities, (e, p) => {
		if (!isObject(e)) return c.add('invalid-value', p, 'Expected an object.');
		const before = c.errors.length;
		c.forbidden(e, p);
		const label = text(e.label);
		if (!label) c.add('invalid-value', `${p}.label`, 'A label is a non-empty string.');
		const facet = (FACETS as readonly unknown[]).includes(e.facet) ? (e.facet as Facet) : null;
		if (!facet) c.add('bad-facet', `${p}.facet`, `The facet is one of: ${FACETS.join(', ')}.`);
		let quote = c.cited(e, p, label ?? undefined);
		// Cited by sentence: the name is to be in it, and the anchor goes on the name as the note writes it.
		if (quote !== null && e.at !== undefined && label) {
			const place = findQuote(quote, label);
			if (place) quote = quote.slice(place.start, place.end);
			else {
				c.add('label-not-in-sentence', `${p}.label`, 'The label is not in the sentence named by at.');
				quote = null;
			}
		}
		let link: string | undefined;
		if (e.link !== undefined) {
			const known = typeof e.link === 'string' && (e.link.startsWith('concept:') ? ctx.concepts.has(e.link.slice(8)) : e.link.startsWith('topic:') && ctx.topics.has(e.link.slice(6)));
			if (known) link = e.link as string;
			else c.add('unknown-link', `${p}.link`, `No concept or topic is called '${typeof e.link === 'string' ? e.link : 'not a string'}'.`);
		}
		if (c.errors.length === before && label && facet && quote !== null) entities.push({ label, facet, quote, ...(link ? { link } : {}) });
	});

	const citations: AcceptedCitation[] = [];
	c.list(entry.citations, `${at}.citations`, LIMITS.citations, (k, p) => {
		if (!isObject(k)) return c.add('invalid-value', p, 'Expected an object.');
		const before = c.errors.length;
		c.forbidden(k, p);
		const marker = text(k.marker);
		const reference = text(k.reference);
		if (!marker) c.add('invalid-value', `${p}.marker`, 'A marker is a non-empty string.');
		let quote: string | null = null;
		if (k.at !== undefined) quote = c.cited(k, p);
		else {
			// The marker alone: the plugin anchors the sentence itself (owner, 2026-11-22), or refuses it when it cannot tell which.
			const sentence = marker && typeof k.quote === 'string' ? c.sentenceOfCall(k.quote, marker, `${p}.quote`) : null;
			if (sentence !== null) quote = sentence;
			else if (c.errors.length === before) quote = c.cited(k, p);
		}
		if (marker && quote !== null && !foldTypography(quote).includes(foldTypography(marker))) c.add('marker-not-in-quote', `${p}.marker`, 'The marker is not in its quote.');
		if (!reference) c.add('invalid-value', `${p}.reference`, 'A reference is the id of an entry of the reference list.');
		else if (!ctx.references.get(info.work)?.has(reference)) c.add('unknown-reference', `${p}.reference`, `The note has no reference list entry '${reference}'.`);
		if (c.errors.length === before && marker && reference && quote !== null) citations.push({ marker, quote, reference });
	});

	const kept: AcceptedSection = { section: id, work: info.work, entities, citations };
	if (roleOk) kept.role = entry.role as Role;
	if (summaryOk && summary) kept.summary = summary;
	const any = kept.role !== undefined || kept.summary !== undefined || entities.length + citations.length > 0;
	return { id, check: c, ...(any ? { accepted: kept } : {}) };
}

function validateWork(entry: unknown, i: number, ctx: ExtractionContext, folded: (texts: string[]) => string[]): Checked<AcceptedWork> {
	const at = `works[${i}]`;
	if (!isObject(entry)) return { whole: [{ code: 'invalid-value', path: at, message: 'Expected an object.' }] };
	const id = text(entry.work);
	if (!id || !ctx.works.has(id)) return { ...(id ? { id } : {}), whole: [{ code: 'unknown-work', path: `${at}.work`, message: `No work has the id '${id ?? ''}'.` }] };
	// The quotes of a work's own slots are searched in all of its current sections (spec 3.5).
	const texts = [...ctx.sections.values()].filter((s) => s.work === id).map((s) => s.text);
	const own = new Check(folded, texts);
	own.forbidden(entry, at);
	if (own.errors.length > 0) return { id, whole: own.errors };
	const sectionOf = (named: string | null): { text: string; sentences: readonly SentenceRange[] } | null => {
		const s = named === null ? undefined : ctx.sections.get(named);
		return s && s.work === id ? { text: s.text, sentences: s.sentences ?? sentenceRanges(s.text) } : null;
	};
	const c = new Check(folded, texts, sectionOf);

	let studyType: AcceptedWork['study_type'];
	if (entry.study_type !== undefined) {
		const p = `${at}.study_type`;
		const s = entry.study_type;
		const before = c.errors.length;
		let quote: string | null = null;
		if (!isObject(s)) c.add('invalid-value', p, 'Expected an object with a value and a quote.');
		else {
			c.forbidden(s, p);
			if (!(STUDY_TYPES as readonly unknown[]).includes(s.value)) c.add('bad-study-type', `${p}.value`, `The study type is one of: ${STUDY_TYPES.join(', ')}.`);
			quote = c.cited(s, p);
		}
		if (c.count(p, before) && isObject(s) && quote !== null) studyType = { value: s.value as StudyType, quote };
	}
	const listOf = (key: 'questions' | 'limits'): Quoted[] => {
		const out: Quoted[] = [];
		c.list(entry[key], `${at}.${key}`, LIMITS[key], (item, p) => {
			const before = c.errors.length;
			const q = c.quoted(item, p, LIMITS.workTextWords);
			if (q && c.errors.length === before) out.push(q);
		});
		return out;
	};
	const questions = listOf('questions');
	const limits = listOf('limits');
	const any = studyType !== undefined || questions.length + limits.length > 0;
	return { id, check: c, ...(any ? { accepted: { work: id, ...(studyType ? { study_type: studyType } : {}), questions, limits } } : {}) };
}

const empty = (): ExtractionResult['accepted'] => ({ sections: [], works: [] });

/** Validates a parsed inbox file. */
export function validateExtraction(json: unknown, ctx: ExtractionContext): ExtractionResult {
	const fileErrors: ExtractionError[] = [];
	const fail = (code: ExtractionCode, path: string, message: string): void => void fileErrors.push({ code, path, message });
	const whole = (): ExtractionResult => ({ fileErrors, refused: [], warnings: [], accepted: empty(), refusedWholeFile: true, values: 0, faultyValues: 0 });

	if (!isObject(json)) {
		fail('invalid-json', '', 'The file holds a JSON object.');
		return whole();
	}
	if (json.schema_version !== SCHEMA_VERSION) fail('unsupported-version', 'schema_version', `The schema version is ${SCHEMA_VERSION}.`);
	if (json.source !== 'agent') fail('bad-source', 'source', "An agent's file has the source 'agent'.");
	if (!text(json.model)) fail('missing-model', 'model', 'The model is a non-empty string.');
	if (json.kind !== 'extraction') fail('bad-kind', 'kind', "The kind is 'extraction'.");
	if ('additions' in json) fail('bad-kind', 'additions', 'An extraction has sections and works, not additions.');
	for (const key of ['sections', 'works']) if (json[key] !== undefined && !Array.isArray(json[key])) fail('bad-kind', key, `'${key}' is a list.`);
	const sections = Array.isArray(json.sections) ? (json.sections as unknown[]) : [];
	const works = Array.isArray(json.works) ? (json.works as unknown[]) : [];
	if (fileErrors.length === 0 && sections.length + works.length === 0) fail('bad-kind', 'sections', 'At least one of sections and works is not empty.');
	if (fileErrors.length > 0) return whole();

	// A section's text is folded once, however many quotes are checked against it.
	const cache = new Map<string, string>();
	const folded = (texts: string[]): string[] => texts.map((t) => cache.get(t) ?? (cache.set(t, foldTypography(t)), cache.get(t) as string));

	const accepted = empty();
	const refused: Refused[] = [];
	const warnings: ExtractionResult['warnings'] = [];
	const seen = new Set<string>();
	let values = 0;
	let faultyValues = 0;
	const settle = <T>(r: Checked<T>, i: number, entry: unknown, kind: 'section' | 'work', keep: (t: T) => void): void => {
		const name = kind === 'section' ? (r.id ? { section: r.id } : {}) : r.id ? { work: r.id } : {};
		if (r.whole) {
			const n = valuesIn(entry, kind);
			values += n;
			faultyValues += n;
			refused.push({ index: i, ...name, whole: true, values: [], errors: r.whole });
			return;
		}
		const c = r.check as Check;
		values += c.values;
		faultyValues += c.faulty.length;
		if (c.errors.length > 0) refused.push({ index: i, ...name, whole: false, values: c.faulty, errors: c.errors });
		if (r.accepted) keep(r.accepted);
	};
	sections.forEach((entry, i) => {
		const r = validateSection(entry, i, ctx, folded);
		if (r.stale) {
			warnings.push({ code: 'stale-section', path: `sections[${i}].section`, message: `The text of section '${r.id as string}' has changed since it was read: not stored.`, section: r.id as string });
			return;
		}
		if (r.id && seen.has(r.id) && !r.whole) {
			delete r.accepted;
			r.whole = [{ code: 'duplicate-section', path: `sections[${i}].section`, message: `Section '${r.id}' is already given above.` }];
		}
		if (r.id) seen.add(r.id);
		settle(r, i, entry, 'section', (s) => accepted.sections.push(s));
	});
	works.forEach((entry, i) => settle(validateWork(entry, i, ctx, folded), i, entry, 'work', (w) => accepted.works.push(w)));

	const refusedWholeFile = values > 0 && faultyValues / values > REFUSED_SHARE;
	return { fileErrors, refused, warnings, accepted: refusedWholeFile ? empty() : accepted, refusedWholeFile, values, faultyValues };
}

/** Validates the text of an inbox file: its size, its JSON, then `validateExtraction`. */
export function validateExtractionText(raw: string, ctx: ExtractionContext): ExtractionResult {
	let json: unknown;
	const tooBig = raw.length > LIMITS.fileBytes / 4 && new TextEncoder().encode(raw).length > LIMITS.fileBytes;
	try {
		if (!tooBig) json = JSON.parse(raw);
	} catch {
		json = undefined;
	}
	return validateExtraction(json, ctx);
}

/** `<name>.refused.json` (format spec 7.3): what is refused and why, so that the agent can resume those values alone. */
export interface RefusalFile {
	schema_version: number;
	file: string;
	refused_at: string;
	/** True when nothing was stored; false when the rest was stored and the file left the inbox. */
	whole_file: boolean;
	errors: ExtractionError[];
	/** Which sections and works to give again: whole, or only the values named. */
	refused: { index: number; section?: string; work?: string; values?: string[] }[];
	warnings: ExtractionResult['warnings'];
}

export function refusalFile(file: string, result: ExtractionResult, now: Date): RefusalFile {
	return {
		schema_version: SCHEMA_VERSION,
		file,
		refused_at: timestamp(now),
		whole_file: result.refusedWholeFile,
		errors: [...result.fileErrors, ...result.refused.flatMap((r) => r.errors)],
		refused: result.refused.map(({ index, section, work, whole, values }) => ({ index, ...(section ? { section } : {}), ...(work ? { work } : {}), ...(whole ? {} : { values }) })),
		warnings: result.warnings,
	};
}
