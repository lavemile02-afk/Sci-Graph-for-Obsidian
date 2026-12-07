import { FACETS, ROLES, type Facet, type Role } from './extraction';
import type { Status } from './model';
import { findQuote, foldTypography } from './quoteMatch';
import type { PlacedValue } from './sheetReview';
import { deriveWorkSheet, live, orderedSections, type Sheet, type SheetValue, type Slot, type ValueAnchor } from './sheets';

/**
 * What the views of the extraction sheets show (extraction spec 3.5, 5.2, 5.4, 6), worked out from the sheets:
 * the values of an episode grouped for review, the panel of a work, where a reference is cited, and the line a
 * section gives under a search result. Pure: the views only draw it.
 */

// --- Review of an episode ------------------------------------------------------------------------------------

/** A quote in the passage it comes from: the words before, the quote itself, the words after. */
export interface QuoteContext {
	before: string;
	hit: string;
	after: string;
}

/** The words kept on each side of a quote: a passage can be long. */
const CONTEXT_CHARS = 160;

export function quoteInPassage(passage: string, quote: string): QuoteContext {
	const found = findQuote(passage, quote);
	if (!found) return { before: '', hit: quote, after: '' };
	const from = Math.max(0, found.start - CONTEXT_CHARS);
	const to = Math.min(passage.length, found.end + CONTEXT_CHARS);
	return {
		before: `${from > 0 ? '…' : ''}${passage.slice(from, found.start)}`,
		hit: passage.slice(found.start, found.end),
		after: `${passage.slice(found.end, to)}${to < passage.length ? '…' : ''}`,
	};
}

export interface ValueRow {
	id: string;
	work: string;
	slot: string;
	text: string;
	quote: string | null;
	context: QuoteContext | null;
	anchor: ValueAnchor | null;
	status: Status;
	stale: boolean;
}

export interface SectionRows {
	/** The section's id; null for the values of the work as a whole. */
	section: string | null;
	path: string;
	rows: ValueRow[];
}

export interface WorkRows {
	work: string;
	label: string;
	sections: SectionRows[];
}

/** What the rows need from the notes and the corpus; the caller reads them. */
export interface RowLookups {
	workLabel(work: string): string;
	/** The path of a section of the work's sheet ("Methods > Study site"). */
	sectionPath(work: string, section: string): string;
	/** The text of a reference of the end list of the work's note, as written; null when it is not found. */
	referenceText(work: string, reference: string): string | null;
	/** The text of a passage of the work's note; null when the note changed. */
	passageText(work: string, passage: string): string | null;
}

const SLOT_ORDER: Slot[] = ['role', 'summary', 'entity', 'citation', 'study_type', 'question', 'limit'];

const SLOT_NAMES: Record<Slot, string> = { role: 'Role', summary: 'Summary', entity: 'Entity', citation: 'Citation', study_type: 'Study type', question: 'Question', limit: 'Limit' };

/** What a value says, as one line. */
export function describeValue(value: SheetValue, referenceText: (reference: string) => string | null): string {
	if (value.slot === 'entity') return `${value.label ?? ''} (${value.facet ?? 'other'})${value.link ? ` → ${value.link}` : ''}`;
	if (value.slot === 'citation') return `${value.marker ?? ''} → ${(value.reference ? referenceText(value.reference) : null) ?? value.reference ?? ''}`;
	return value.value ?? '';
}

const WHOLE_WORK = 'The work as a whole';

const rowOf = (item: PlacedValue, lookups: RowLookups): ValueRow => {
	const { value } = item;
	const passage = value.anchor?.passage ? lookups.passageText(item.work, value.anchor.passage) : null;
	return {
		id: value.id,
		work: item.work,
		slot: SLOT_NAMES[value.slot],
		text: describeValue(value, (reference) => lookups.referenceText(item.work, reference)),
		quote: value.quote ?? null,
		context: value.quote && passage ? quoteInPassage(passage, value.quote) : null,
		anchor: value.anchor ?? null,
		status: value.status,
		stale: value.stale === true,
	};
};

/** The values of an episode, by work then section, each section's values in the order of the slots. */
export function groupValues(placed: readonly PlacedValue[], lookups: RowLookups): WorkRows[] {
	const works = new Map<string, Map<string | null, PlacedValue[]>>();
	for (const item of placed) {
		const sections = works.get(item.work) ?? new Map<string | null, PlacedValue[]>();
		sections.set(item.section, [...(sections.get(item.section) ?? []), item]);
		works.set(item.work, sections);
	}
	return [...works].map(([work, sections]) => ({
		work,
		label: lookups.workLabel(work),
		sections: [...sections].map(([section, items]) => ({
			section,
			path: section ? lookups.sectionPath(work, section) : WHOLE_WORK,
			rows: items.sort((a, b) => SLOT_ORDER.indexOf(a.value.slot) - SLOT_ORDER.indexOf(b.value.slot)).map((item) => rowOf(item, lookups)),
		})),
	}));
}
/**
 * A sample for review: the suggested values of up to `count` sections drawn at random, each section whole (a
 * summary is read with its entities and its citations). The values of the work as a whole count as one section.
 */
export function sampleOf(placed: readonly PlacedValue[], count: number, random: () => number): PlacedValue[] {
	const groups = new Map<string, PlacedValue[]>();
	for (const item of placed) {
		if (item.value.status !== 'suggested') continue;
		const key = `${item.work}\u0000${item.section ?? ''}`;
		groups.set(key, [...(groups.get(key) ?? []), item]);
	}
	const keys = [...groups.keys()];
	for (let i = keys.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[keys[i], keys[j]] = [keys[j] as string, keys[i] as string];
	}
	const chosen = new Set(keys.slice(0, count));
	return placed.filter((item) => chosen.has(`${item.work}\u0000${item.section ?? ''}`) && item.value.status === 'suggested');
}

// --- The panel of a work -------------------------------------------------------------------------------------

export interface MarkedValue {
	id: string;
	text: string;
	quote: string | null;
	anchor: ValueAnchor | null;
	/** Established by the user (or by Trust); else suggested. */
	established: boolean;
}

export interface SheetPanel {
	studyType: MarkedValue | null;
	questions: MarkedValue[];
	limits: MarkedValue[];
	/** Summaries by role, in the order of the note. */
	summaries: { role: Role; items: (MarkedValue & { path: string })[] }[];
	/** Entities by facet; one line per label, established only when every value of the label is. */
	entities: { facet: Facet; items: MarkedValue[] }[];
	/** Where each reference of the end list is cited, by its id (`r-12`). */
	citedIn: Map<string, { path: string; count: number }[]>;
}

const marked = (v: SheetValue, text: string): MarkedValue => ({ id: v.id, text, quote: v.quote ?? null, anchor: v.anchor ?? null, established: v.status === 'established' });

/**
 * The derived sheet of a work (extraction spec 3.5) with what the view needs of each value; null for a work with
 * nothing that counts. `order` lists the ids of the current sections, to read them in the order of the note.
 */
export function sheetPanel(sheet: Sheet, order: readonly string[]): SheetPanel | null {
	const ids = orderedSections(sheet, order);
	const summaries = new Map<Role, (MarkedValue & { path: string })[]>();
	const entities = new Map<Facet, Map<string, { item: MarkedValue; all: boolean }>>();
	let any = false;
	for (const id of ids) {
		const entry = sheet.sections[id];
		const values = (entry?.values ?? []).filter(live);
		if (!entry || values.length === 0) continue;
		any = true;
		const summary = values.find((v) => v.slot === 'summary');
		if (summary) {
			const role = (values.find((v) => v.slot === 'role')?.value ?? 'other') as Role;
			summaries.set(role, [...(summaries.get(role) ?? []), { ...marked(summary, summary.value ?? ''), path: entry.path }]);
		}
		for (const v of values) {
			if (v.slot !== 'entity' || !v.label || !v.facet) continue;
			const group = entities.get(v.facet) ?? new Map<string, { item: MarkedValue; all: boolean }>();
			const key = foldTypography(v.label).toLowerCase();
			const seen = group.get(key);
			if (seen) seen.all = seen.all && v.status === 'established';
			else group.set(key, { item: marked(v, v.link ? `${v.label} → ${v.link}` : v.label), all: v.status === 'established' });
			entities.set(v.facet, group);
		}
	}
	const own = sheet.work_values.filter(live);
	if (own.length > 0) any = true;
	if (!any) return null;
	const citedIn = new Map(deriveWorkSheet(sheet, order).citations.map((c) => [c.reference, c.places.map((p) => ({ path: p.path, count: p.count }))]));
	const texts = (slot: Slot): MarkedValue[] => own.filter((v) => v.slot === slot).map((v) => marked(v, v.value ?? ''));
	const study = own.find((v) => v.slot === 'study_type');
	return {
		studyType: study ? marked(study, study.value ?? '') : null,
		questions: texts('question'),
		limits: texts('limit'),
		summaries: ROLES.filter((r) => summaries.has(r)).map((role) => ({ role, items: summaries.get(role) ?? [] })),
		entities: FACETS.filter((f) => entities.has(f)).map((facet) => ({ facet, items: [...(entities.get(facet)?.values() ?? [])].map((g) => ({ ...g.item, established: g.all })) })),
		citedIn,
	};
}

/** "cited in Results > Water table (3 times), Methods (1 time)": what the list of references says of an entry. */
export function citedInText(places: readonly { path: string; count: number }[]): string {
	return `cited in ${places.map((p) => `${p.path || 'the note'} (${p.count} ${p.count === 1 ? 'time' : 'times'})`).join(', ')}`;
}

// --- Search, small to big --------------------------------------------------------------------------------------

export interface SectionLine {
	role: string;
	summary: string;
}

/** The role and the summary of a section that has a value that counts; null otherwise. */
export function sectionLine(sheet: Sheet, section: string): SectionLine | null {
	const values = (sheet.sections[section]?.values ?? []).filter(live);
	const summary = values.find((v) => v.slot === 'summary')?.value;
	if (!summary) return null;
	return { role: values.find((v) => v.slot === 'role')?.value ?? 'other', summary };
}
