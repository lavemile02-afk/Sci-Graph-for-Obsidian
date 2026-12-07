import { FACETS, ROLES, STUDY_TYPES } from './extraction';
import { counts, SCHEMA_VERSION, timestamp, type AssertionValue, type WorkFile } from './model';
import { foldTypography } from './quoteMatch';
import { emptySheet, findInWork, live, reanchor,type Sheet, type SheetValue, type WorkText } from './sheets';
import { CATALOGUE_SOURCES } from './vocabulary';
import type { ModelInfo } from '../analysis/vectorStore';

/**
 * A package of works (`docs/spec/send-v1.md`): what it holds, what of a work goes into it, and what is checked
 * of one that comes from outside. Pure: the caller reads and writes the files. No Obsidian here.
 */

export const PACKAGE_FORMAT = 'sci-graph-works';
export const PACKAGE_VERSION = 1;

const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
export const isImage = (path: string): boolean => IMAGE.test(path);

export interface PackageFile {
	/** Where it goes: beside the note (relative to its folder) or from the vault's root. */
	path: string;
	/** As the note writes it. */
	link: string;
	from: 'beside' | 'vault';
}

export interface PackageWork {
	id: string;
	title: string;
	/** The note's file name, without its folder. */
	note: string;
	files: PackageFile[];
	extraction: boolean;
}

export interface Manifest {
	format: typeof PACKAGE_FORMAT;
	version: number;
	created: string;
	plugin: string;
	/** The vector folders the package brings vectors of, with their `model.json`. */
	models: { key: string; info: ModelInfo }[];
	works: PackageWork[];
}

export const entryNames = (id: string) => ({
	note: `works/${id}/note.md`,
	work: `works/${id}/work.json`,
	file: (path: string) => `works/${id}/files/${path}`,
	vectors: (model: string) => `works/${id}/vectors/${model}.bin`,
	extraction: `works/${id}/extraction.json`,
});

/**
 * Whether a path of a package may be written or read: relative, with `/`, no `..`, nothing hidden (so nothing in
 * `.obsidian/` or `.sci-graph/`), and no character a file system refuses.
 */
export function safePath(path: string): boolean {
	if (!path || path.length > 400 || /[\\<>:"|?*]/.test(path) || [...path].some((c) => c.charCodeAt(0) < 32)) return false;
	return path.split('/').every((part) => part !== '' && !part.startsWith('.') && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));
}

/**
 * Where an image a note shows is to be put again (spec 1.2). `link` as written (decoded), `target` the file it
 * resolves to in the sender's vault, `folder` the note's folder ('' at the root). Null: it cannot go.
 */
export function placeImage(link: string, target: string, folder: string): PackageFile | null {
	if (!isImage(target) || link.split('/').includes('..')) return null;
	const plain = link.replace(/^(\.\/|\/)+/, '');
	const prefix = folder ? `${folder}/` : '';
	const under = target.startsWith(prefix) ? target.slice(prefix.length) : null;
	let placed: PackageFile;
	if (!plain.includes('/')) placed = { path: under ?? target.slice(target.lastIndexOf('/') + 1), link, from: 'beside' };
	else if (under === plain) placed = { path: under, link, from: 'beside' };
	else if (target === plain) placed = { path: plain, link, from: 'vault' };
	else placed = { path: plain, link, from: 'beside' };
	return safePath(placed.path) ? placed : null;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 5000): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const refuse = (what: string): never => {
	throw new Error(`The package is refused: ${what}.`);
};

/** The manifest, checked whole: anything odd refuses the package (spec 4). */
export function parseManifest(raw: string): Manifest {
	let json: unknown;
	try {
		json = JSON.parse(raw);
	} catch {
		return refuse('its manifest cannot be read');
	}
	if (!isObject(json) || json.format !== PACKAGE_FORMAT) return refuse('it is not a package of Sci-Graph works');
	if (typeof json.version !== 'number' || json.version > PACKAGE_VERSION) refuse('it was made by a later version of Sci-Graph');
	if (!Array.isArray(json.works) || !Array.isArray(json.models)) refuse('its manifest is incomplete');
	for (const model of json.models as unknown[]) {
		if (!isObject(model) || !text(model.key, 100) || !/^[a-z0-9][a-z0-9.-]*$/.test(model.key) || !isObject(model.info)) refuse('a model of its manifest is not readable');
	}
	const ids = new Set<string>();
	for (const work of json.works as unknown[]) {
		if (!isObject(work) || !text(work.id, 100) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(work.id) || ids.has(work.id)) return refuse('a work of its manifest has no usable id');
		ids.add(work.id);
		if (!text(work.note, 250) || work.note.includes('/') || !/\.md$/i.test(work.note) || !safePath(work.note)) refuse(`the name of the note of ${work.id} cannot be written`);
		if (!Array.isArray(work.files)) refuse(`the files of ${work.id} are not listed`);
		for (const file of work.files as unknown[]) {
			if (!isObject(file) || !text(file.path, 400) || !safePath(file.path) || !isImage(file.path) || !text(file.link, 400) || (file.from !== 'beside' && file.from !== 'vault')) refuse(`a file of ${work.id} may not be written in a vault`);
		}
	}
	return json as unknown as Manifest;
}

// ----- What goes of a work -----

export interface PackagedAssertion {
	predicate: string;
	source: string;
	value?: AssertionValue;
	/** `about` only: `topic:…` or `keyword:…`. */
	object?: string;
	/** The keyword's name. */
	label?: string;
	score?: number;
}

export interface PackagedWork {
	external_ids: { scheme: string; value: string; source: string }[];
	assertions: PackagedAssertion[];
}

/** Read again from the note or its list, or computed from them: the receiver has them (spec 1.3). */
const REREAD = new Set(['note', 'bibliography', 'local-estimate']);
/** Relations of the work to other works or notes: the sender's. */
const PRIVATE = new Set(['cites', 'mentions', 'related-to', 'same-as', 'authored-by', 'published-in', 'part-of']);

/** What describes the work itself and cannot be read from its note. */
export function packagedWork(work: WorkFile, withCatalogueAbstracts: boolean, keywordLabel: (id: string) => string | undefined): PackagedWork {
	const assertions: PackagedAssertion[] = [];
	for (const a of work.assertions) {
		if (!counts(a) || REREAD.has(a.source) || PRIVATE.has(a.predicate)) continue;
		if (a.predicate === 'abstract' && !withCatalogueAbstracts && CATALOGUE_SOURCES.includes(a.source)) continue;
		const score = a.score === undefined ? {} : { score: a.score };
		if (a.value !== undefined) assertions.push({ predicate: a.predicate, source: a.source, value: a.value, ...score });
		else if (a.predicate === 'about' && a.object?.startsWith('topic:')) assertions.push({ predicate: 'about', source: a.source, object: a.object, ...score });
		else if (a.predicate === 'about' && a.object?.startsWith('keyword:')) {
			const label = keywordLabel(a.object.slice(8));
			if (label) assertions.push({ predicate: 'about', source: a.source, object: a.object, label, ...score });
		}
	}
	const external_ids = work.external_ids.filter((e) => counts(e) && !REREAD.has(e.source)).map(({ scheme, value, source }) => ({ scheme, value, source }));
	return { external_ids, assertions };
}

const KNOWN_SOURCES = new Set([...CATALOGUE_SOURCES, 'agent', 'import']);
/** The sender's own words must not pass for the receiver's (E4); a source unknown here is an import too. */
const received = (source: unknown): string | null => (typeof source !== 'string' || REREAD.has(source) ? null : KNOWN_SOURCES.has(source) ? source : 'import');

const isValue = (v: unknown): v is AssertionValue => text(v, 100000) || (typeof v === 'number' && Number.isFinite(v)) || (Array.isArray(v) && v.length <= 5000 && v.every((x) => typeof x === 'string'));

/** `work.json` of a package: what is not of the shape is left out. */
export function parsePackagedWork(raw: string): PackagedWork {
	const json = JSON.parse(raw) as unknown;
	const out: PackagedWork = { external_ids: [], assertions: [] };
	if (!isObject(json)) return out;
	for (const e of Array.isArray(json.external_ids) ? (json.external_ids as unknown[]) : []) {
		if (!isObject(e) || !text(e.scheme, 20) || !text(e.value, 500)) continue;
		const source = received(e.source);
		if (source) out.external_ids.push({ scheme: e.scheme, value: e.value, source });
	}
	for (const a of Array.isArray(json.assertions) ? (json.assertions as unknown[]) : []) {
		if (!isObject(a) || !text(a.predicate, 60) || PRIVATE.has(a.predicate)) continue;
		const source = received(a.source);
		if (!source) continue;
		const base = { predicate: a.predicate, source, ...(typeof a.score === 'number' ? { score: a.score } : {}) };
		if (isValue(a.value)) out.assertions.push({ ...base, value: a.value });
		else if (a.predicate === 'about' && text(a.object, 200) && /^topic:[\w/]+$/.test(a.object)) out.assertions.push({ ...base, object: a.object });
		else if (a.predicate === 'about' && text(a.label, 200)) out.assertions.push({ ...base, object: 'keyword:', label: a.label });
	}
	return out;
}

// ----- Extraction -----

/** The values that count of a sheet, without the links to the sender's concept notes; null when none is left. */
export function packagedSheet(sheet: Sheet): Sheet | null {
	const kept = (values: SheetValue[]): SheetValue[] =>
		values.filter(live).map(({ anchor: _anchor, link, ...v }) => (link && !link.startsWith('concept:') ? { ...v, link } : v));
	const sections = Object.fromEntries(
		Object.entries(sheet.sections)
			.map(([id, s]) => [id, { path: s.path, part: s.part, values: kept(s.values) }] as const)
			.filter(([, s]) => s.values.length > 0),
	);
	const work_values = kept(sheet.work_values);
	return Object.keys(sections).length === 0 && work_values.length === 0 ? null : { schema_version: SCHEMA_VERSION, work: sheet.work, sections, work_values };
}

const among = (list: readonly string[], v: unknown): boolean => typeof v === 'string' && list.includes(v);

/** A value of a package, rebuilt from the fields its slot takes; null when it is not one. */
function incomingValue(v: unknown): SheetValue | null {
	if (!isObject(v)) return null;
	const base = { id: '', episode: typeof v.episode === 'string' ? v.episode : '', status: 'suggested' as const, recorded: '' };
	const quote = text(v.quote, 3000) ? v.quote : null;
	if (v.slot === 'role') return among(ROLES, v.value) ? { ...base, slot: 'role', value: v.value as string } : null;
	if (!quote) return null;
	switch (v.slot) {
		case 'summary':
		case 'question':
		case 'limit':
			return text(v.value, 1000) ? { ...base, slot: v.slot, value: v.value, quote } : null;
		case 'study_type':
			return among(STUDY_TYPES, v.value) ? { ...base, slot: 'study_type', value: v.value as string, quote } : null;
		case 'entity':
			return text(v.label, 200) && among(FACETS, v.facet)
				? { ...base, slot: 'entity', label: v.label, facet: v.facet as SheetValue['facet'], ...(text(v.link, 200) && v.link.startsWith('topic:') ? { link: v.link } : {}), quote }
				: null;
		case 'citation':
			return text(v.marker, 300) && text(v.reference, 60) ? { ...base, slot: 'citation', marker: v.marker, reference: v.reference, quote } : null;
		default:
			return null;
	}
}

/** `extraction.json` of a package, and how many of its values are not of the shape. */
export function parsePackagedSheet(raw: string): { sheet: Sheet; refused: number } {
	const json = JSON.parse(raw) as unknown;
	const sheet = emptySheet('');
	let refused = 0;
	const read = (values: unknown): SheetValue[] =>
		(Array.isArray(values) ? (values as unknown[]) : []).flatMap((v) => {
			const value = incomingValue(v);
			if (!value) refused++;
			return value ? [value] : [];
		});
	if (isObject(json) && isObject(json.sections)) {
		for (const [id, s] of Object.entries(json.sections)) {
			if (!/^s-[0-9a-f]{12}$/.test(id) || !isObject(s)) continue;
			sheet.sections[id] = { path: typeof s.path === 'string' ? s.path : '', part: null, values: read(s.values) };
		}
	}
	if (isObject(json)) sheet.work_values = read(json.work_values);
	return { sheet, refused };
}

const sameValue = (a: SheetValue, b: SheetValue): boolean =>
	a.slot === b.slot && a.value === b.value && a.label === b.label && a.facet === b.facet && a.marker === b.marker && a.reference === b.reference && foldTypography(a.quote ?? '') === foldTypography(b.quote ?? '');

export interface Incoming {
	episode: string;
	now: Date;
	newId: () => string;
	/** The ids of the entries of the receiver's reference list. */
	references: ReadonlySet<string>;
}

/**
 * Lays a received sheet in the receiver's (spec 3.4): each quote is looked for in the receiver's note and anchored
 * there, what is not found is left out, what is already said is not said twice. Everything arrives suggested.
 */
export function receiveSheet(mine: Sheet, theirs: Sheet, note: WorkText, incoming: Incoming): { added: number; left: number } {
	let added = 0;
	let left = 0;
	const recorded = timestamp(incoming.now);
	const settled = reanchor(theirs, note).sheet;
	const sections = new Map(note.sections.map((s) => [s.id, s]));
	const lay = (into: SheetValue[], values: SheetValue[], found: (v: SheetValue) => boolean): void => {
		for (const v of values) {
			if (v.stale || !found(v) || (v.slot === 'citation' && !incoming.references.has(v.reference as string))) {
				left++;
				continue;
			}
			if (into.some((m) => m.status !== 'superseded' && sameValue(m, v))) continue;
			into.push({ ...v, id: incoming.newId(), episode: incoming.episode, status: 'suggested', recorded });
			added++;
		}
	};
	for (const [id, entry] of Object.entries(settled.sections)) {
		const section = sections.get(id);
		const here = (v: SheetValue): boolean => !!section && !!v.quote && findInWork(note, section.text, v.quote) !== null;
		// A role has no quote of its own: it follows the summary of its extraction.
		const justified = new Set(entry.values.filter((v) => v.slot === 'summary' && !v.stale && here(v)).map((v) => v.episode));
		const target = mine.sections[id] ?? { path: section?.path ?? entry.path, part: section?.part ?? null, values: [] };
		lay(target.values, entry.values, (v) => (v.slot === 'role' ? justified.has(v.episode) : here(v)));
		if (target.values.length > 0) mine.sections[id] = target;
	}
	lay(mine.work_values, settled.work_values, (v) => !!v.quote && note.sections.some((s) => findInWork(note, s.text, v.quote as string) !== null));
	return { added, left };
}
