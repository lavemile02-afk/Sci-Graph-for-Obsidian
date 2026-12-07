import { terms } from '../analysis/searchText';
import type { Passage } from '../ingest/passages';
import type { Section } from '../ingest/sections';
import { locateAnchor, type Range } from './anchors';
import { FACETS, ROLES, type AcceptedSection, type AcceptedWork, type Facet, type Role } from './extraction';
import { counts, SCHEMA_VERSION, timestamp, type Status } from './model';
import { anchorOf, foldTypography, quoteFinder } from './quoteMatch';

/**
 * The sheet of a work (extraction spec 5): what accepted extractions said of its sections, kept in
 * `.sci-graph/sheets/<work>.json`, durable, since an agent's work is not recomputed. Each value is a small
 * assertion with its quote, the place of the quote in the note and its status. Pure: the caller reads and
 * writes the files and gives the text of the notes. No Obsidian here.
 */

export type Slot = 'role' | 'summary' | 'entity' | 'citation' | 'study_type' | 'question' | 'limit';

export interface ValueAnchor {
	exact: string;
	prefix: string;
	/** The passage that holds the start of the quote; null when none does (a thin block the passages leave out). */
	passage: string | null;
}

export interface SheetValue {
	id: string;
	slot: Slot;
	/** The role, the summary, the study type, the question or the limit. */
	value?: string;
	label?: string;
	facet?: Facet;
	link?: string;
	marker?: string;
	reference?: string;
	/** Absent for a role: the summary's quote justifies it. */
	quote?: string;
	anchor?: ValueAnchor;
	episode: string;
	status: Status;
	/**
	 * Set when the quote is no longer in the note (spec 5.3): kept and shown as out of date, out of search and of
	 * the files for agents. A flag and not a status, so that what the user decided is not lost with it.
	 */
	stale?: true;
	recorded: string;
}

export interface SectionSheet {
	path: string;
	part: [number, number] | null;
	values: SheetValue[];
	/**
	 * The section took values from an older text of itself that also left stale ones: it is to fill again
	 * (spec 5.3, owner 2026-11-22). Cleared when an extraction fills it.
	 */
	refill?: true;
}

export interface Sheet {
	schema_version: number;
	work: string;
	sections: Record<string, SectionSheet>;
	work_values: SheetValue[];
}

export const emptySheet = (work: string): Sheet => ({ schema_version: SCHEMA_VERSION, work, sections: {}, work_values: [] });

/** What a work's note gives: its body, its current sections, and its passages (of the map's model). */
export interface WorkText {
	body: string;
	sections: readonly Section[];
	passages: readonly Passage[];
}

export interface SheetContext {
	workText: (work: string) => WorkText | undefined;
	/** The Trust setting of the source `agent`: when set, values arrive established. */
	trusted: (source: string) => boolean;
	now: () => Date;
	/** A new value id ("x-4kq2m7"); asked again when it is already in the sheet. */
	newId: () => string;
}

// --- Anchors -----------------------------------------------------------------------------------------------

/** Where each passage starts in its body, found like any anchor (exact line, then its context). */
const starts = new WeakMap<readonly Passage[], number[]>();
function passageStarts(text: WorkText): number[] {
	let found = starts.get(text.passages);
	if (!found) {
		found = text.passages.map((p) => locateAnchor(text.body, { type: 'TextQuoteSelector', exact: p.exact, prefix: p.prefix, suffix: '' })?.start ?? -1);
		starts.set(text.passages, found);
	}
	return found;
}

/** The passage that holds an offset: the last one starting at or before it, in the section when it is known. */
function passageAt(text: WorkText, offset: number, section: Section | undefined, quote: string): string | null {
	const at = passageStarts(text);
	let best = -1;
	for (const s of at) if (s >= 0 && s <= offset && s > best) best = s;
	if (best < 0) return null;
	const tied = text.passages.filter((_, i) => at[i] === best && (!section || section.members.includes((text.passages[i] as Passage).section)));
	// Passages cut out of one long paragraph share their start: the one that holds the words of the quote wins.
	const head = foldTypography(quote).slice(0, 40);
	return (tied.find((p) => foldTypography(p.text).includes(head)) ?? tied[0])?.id ?? null;
}

const finders = new WeakMap<WorkText, ReturnType<typeof quoteFinder>>();

/** Where a quote is in a stretch of a work's text; each stretch is folded once, for as long as the work's text is kept. */
export function findInWork(work: WorkText, stretch: string, quote: string): Range | null {
	let find = finders.get(work);
	if (!find) finders.set(work, (find = quoteFinder()));
	return find(stretch, quote);
}

/** The anchor of a quote:its first place in the section's stretch of the body, else anywhere in the body. */
function anchorFor(text: WorkText, section: Section | undefined, quote: string): ValueAnchor {
	let found: Range | null = null;
	if (section) {
		const inside = findInWork(text, text.body.slice(section.start, section.end), quote);
		if (inside) found = { start: inside.start + section.start, end: inside.end + section.start };
	}
	// A quote across two joined sections is not one stretch of the body; it is found, if at all, in the whole body.
	found ??= findInWork(text, text.body, quote);
	if (!found) return { exact: quote, prefix: '', passage: null };
	return { ...anchorOf(text.body, found.start, found.end), passage: passageAt(text, found.start, section, quote) };
}

// --- Laying an extraction in the sheets --------------------------------------------------------------------

/**
 * Lays the accepted part of an inbox file in the sheets of its works (created when missing), as values of the
 * episode: suggested, or established when Trust is set for agents. Values whose section or work has no text
 * (the note changed meanwhile) are left out.
 */
export function applyExtraction(sheets: Map<string, Sheet>, accepted: { sections: AcceptedSection[]; works: AcceptedWork[] }, episode: string, ctx: SheetContext): void {
	const recorded = timestamp(ctx.now());
	const sheetOf = (work: string): Sheet => {
		let sheet = sheets.get(work);
		if (!sheet) sheets.set(work, (sheet = emptySheet(work)));
		return sheet;
	};
	const taken = new Set<string>();
	for (const sheet of sheets.values()) {
		for (const v of sheet.work_values) taken.add(v.id);
		for (const s of Object.values(sheet.sections)) for (const v of s.values) taken.add(v.id);
	}
	const make = (fields: Omit<SheetValue, 'id' | 'episode' | 'status' | 'recorded'>): SheetValue => {
		let id = ctx.newId();
		while (taken.has(id)) id = ctx.newId();
		taken.add(id);
		return { id, ...fields, episode, status: 'suggested', recorded };
	};

	for (const item of accepted.sections) {
		const text = ctx.workText(item.work);
		const section = text?.sections.find((s) => s.id === item.section);
		if (!text || !section) continue;
		const at = (quote: string): ValueAnchor => anchorFor(text, section, quote);
		const sheet = sheetOf(item.work);
		const entry = (sheet.sections[item.section] ??= { path: section.path, part: section.part, values: [] });
		delete entry.refill;
		entry.values.push(
			...(item.role ? [make({ slot: 'role', value: item.role })] : []),
			...(item.summary ? [make({ slot: 'summary', value: item.summary.text, quote: item.summary.quote, anchor: at(item.summary.quote) })] : []),
			...item.entities.map((e) => make({ slot: 'entity', label: e.label, facet: e.facet, ...(e.link ? { link: e.link } : {}), quote: e.quote, anchor: at(e.quote) })),
			...item.citations.map((c) => make({ slot: 'citation', marker: c.marker, reference: c.reference, quote: c.quote, anchor: at(c.quote) })),
		);
	}
	for (const item of accepted.works) {
		const text = ctx.workText(item.work);
		if (!text) continue;
		const at = (quote: string): ValueAnchor => anchorFor(text, undefined, quote);
		const values = sheetOf(item.work).work_values;
		if (item.study_type) values.push(make({ slot: 'study_type', value: item.study_type.value, quote: item.study_type.quote, anchor: at(item.study_type.quote) }));
		for (const q of item.questions) values.push(make({ slot: 'question', value: q.text, quote: q.quote, anchor: at(q.quote) }));
		for (const l of item.limits) values.push(make({ slot: 'limit', value: l.text, quote: l.quote, anchor: at(l.quote) }));
	}
	if (ctx.trusted('agent')) acceptEpisode(sheets.values(), episode);
}

// --- Review (as episodeReview.ts does for assertions) --------------------------------------------------------

/**
 * Accepts the suggested values of an episode: established. In each section the episode filled, and for each
 * work slot it filled, the values of an earlier episode that still count are superseded (spec 5.2: the same
 * source says it again; format spec 3.3). An episode older than a value never supersedes it.
 */
export function acceptEpisode(sheets: Iterable<Sheet>, episode: string): number {
	let changed = 0;
	const lists = (sheet: Sheet): SheetValue[][] => [...Object.values(sheet.sections).map((s) => s.values), sheet.work_values];
	for (const sheet of sheets) {
		for (const [i, values] of lists(sheet).entries()) {
			const mine = values.filter((v) => v.episode === episode && v.status === 'suggested');
			if (mine.length === 0) continue;
			supersedeEarlier(values, mine, i === Object.keys(sheet.sections).length);
			for (const v of mine) v.status = 'established';
			changed += mine.length;
		}
	}
	return changed;
}

/**
 * Supersedes, in one list of values (a section's, or the work's own when `isWork`), what an earlier episode said
 * and that still counts: the values of `mine` say it again. For the work's list, only the slots `mine` fills.
 */
export function supersedeEarlier(values: SheetValue[], mine: SheetValue[], isWork: boolean): void {
	const episode = mine[0]?.episode;
	const since = mine.reduce((min, v) => (v.recorded < min ? v.recorded : min), mine[0]?.recorded as string);
	const slots = new Set(mine.map((v) => v.slot));
	for (const v of values) {
		if (v.episode !== episode && counts(v) && v.recorded < since && (!isWork || slots.has(v.slot))) v.status = 'superseded';
	}
}

/** Rejects the suggested values of an episode; what was decided one by one stays as decided. */
export function rejectEpisode(sheets: Iterable<Sheet>, episode: string): number {
	let changed = 0;
	for (const sheet of sheets) {
		const lists = [...Object.values(sheet.sections).map((s) => s.values), sheet.work_values];
		for (const v of lists.flat()) {
			if (v.episode === episode && v.status === 'suggested') {
				v.status = 'rejected';
				changed++;
			}
		}
	}
	return changed;
}

// --- A note changed -----------------------------------------------------------------------------------------

/**
 * Re-anchors a sheet on the current text of its work (spec 5.3). A value whose quote is found again in a current
 * section goes there (a role follows the summary of its episode); the others are marked stale and stay where they
 * were. Nothing is deleted. `toFill` lists the current sections to read again: those with no live value, and
 * those that took values from an older text which also left stale ones. A section whose values all found their
 * quotes again (a typo fixed outside them) keeps its sheet and is not to fill.
 */
export function reanchor(sheet: Sheet, text: WorkText): { sheet: Sheet; toFill: string[] } {
	const copy = JSON.parse(JSON.stringify(sheet)) as Sheet;
	const current = new Map(text.sections.map((s) => [s.id, s]));
	const sections: Record<string, SectionSheet> = {};
	const entryOf = (section: Section): SectionSheet => (sections[section.id] ??= { path: section.path, part: section.part, values: [] });
	const holder = (quote: string): Section | undefined => text.sections.find((s) => findInWork(text, s.text, quote) !== null);
	const settle = (v: SheetValue, section: Section | undefined): void => {
		if (section && v.quote) v.anchor = anchorFor(text, section, v.quote);
		delete v.stale;
	};

	for (const [id, old] of Object.entries(copy.sections)) {
		const here = current.get(id);
		if (here) {
			for (const v of old.values) {
				settle(v, here);
				entryOf(here).values.push(v);
			}
			continue;
		}
		// A role has no quote: it goes where the summary of its own episode goes.
		const home = new Map<string, Section | undefined>();
		for (const v of old.values) if (v.slot === 'summary' && v.quote) home.set(v.episode, holder(v.quote));
		const kept: SheetValue[] = [];
		const receivers = new Set<Section>();
		for (const v of old.values) {
			const to = v.quote ? holder(v.quote) : home.get(v.episode);
			if (to) {
				settle(v, to);
				entryOf(to).values.push(v);
				receivers.add(to);
			} else {
				v.stale = true;
				kept.push(v);
			}
		}
		// A value lost in the change: the section that took the others is to read again (a stale value of an earlier change counts too).
		if (kept.length > 0 || old.refill) for (const to of receivers) entryOf(to).refill = true;
		if (kept.length > 0) sections[id] = { path: old.path, part: old.part, values: [...(sections[id]?.values ?? []), ...kept] };
	}
	for (const v of copy.work_values) {
		const found = v.quote ? holder(v.quote) : undefined;
		if (found) {
			v.anchor = anchorFor(text, undefined, v.quote as string);
			delete v.stale;
		} else v.stale = true;
	}
	const toFill = text.sections.filter((s) => sections[s.id]?.refill || !sections[s.id]?.values.some((v) => !v.stale)).map((s) => s.id);
	return { sheet: { ...copy, sections }, toFill };
}

// --- Derived sheet of the work -------------------------------------------------------------------------------

/** A value that counts: suggested or established, and still found in the note. */
export const live = (v: SheetValue): boolean => counts(v) && !v.stale;

export interface DerivedSheet {
	work: string;
	summaries: { role: Role; items: { section: string; path: string; text: string }[] }[];
	entities: { facet: Facet; items: { label: string; link?: string; sections: string[] }[] }[];
	citations: { reference: string; markers: string[]; count: number; places: { section: string; path: string; count: number }[] }[];
	study_type: string | null;
	questions: string[];
	limits: string[];
}

const labelKey = (label: string): string => foldTypography(label).toLowerCase();

/** The ids of a sheet's sections in the order of the note (`order`: current section ids; others after). */
export function orderedSections(sheet: Sheet, order: readonly string[]): string[] {
	const rank = (id: string): number => {
		const i = order.indexOf(id);
		return i < 0 ? order.length : i;
	};
	return Object.keys(sheet.sections).sort((a, b) => rank(a) - rank(b));
}

/**
 * The work-level sheet (spec 3.5), computed from the sections and never stored: summaries by role in the order of
 * the note (`order`: current section ids; others after), entities by facet then label, citations by reference.
 */
export function deriveWorkSheet(sheet: Sheet, order: readonly string[] = []): DerivedSheet {
	const ids = orderedSections(sheet, order);
	const summaries = new Map<Role, { section: string; path: string; text: string }[]>();
	type EntityItem = { label: string; link?: string; sections: string[] };
	type CitationItem = { markers: string[]; count: number; places: Map<string, { section: string; path: string; count: number }> };
	const entities = new Map<Facet, Map<string, EntityItem>>();
	const citations = new Map<string, CitationItem>();

	for (const id of ids) {
		const entry = sheet.sections[id] as SectionSheet;
		const values = entry.values.filter(live);
		const summary = values.find((v) => v.slot === 'summary');
		if (summary) {
			const role = (values.find((v) => v.slot === 'role')?.value ?? 'other') as Role;
			summaries.set(role, [...(summaries.get(role) ?? []), { section: id, path: entry.path, text: summary.value as string }]);
		}
		for (const v of values) {
			if (v.slot === 'entity' && v.label && v.facet) {
				const group = entities.get(v.facet) ?? new Map<string, EntityItem>();
				const item: EntityItem = group.get(labelKey(v.label)) ?? { label: v.label, ...(v.link ? { link: v.link } : {}), sections: [] };
				if (!item.sections.includes(id)) item.sections.push(id);
				group.set(labelKey(v.label), item);
				entities.set(v.facet, group);
			} else if (v.slot === 'citation' && v.reference && v.marker) {
				const item: CitationItem = citations.get(v.reference) ?? { markers: [], count: 0, places: new Map() };
				if (!item.markers.includes(v.marker)) item.markers.push(v.marker);
				item.count++;
				const place = item.places.get(id) ?? { section: id, path: entry.path, count: 0 };
				place.count++;
				item.places.set(id, place);
				citations.set(v.reference, item);
			}
		}
	}
	const own = sheet.work_values.filter(live);
	return {
		work: sheet.work,
		summaries: ROLES.filter((r) => summaries.has(r)).map((role) => ({ role, items: summaries.get(role) ?? [] })),
		entities: FACETS.filter((f) => entities.has(f)).map((facet) => ({ facet, items: [...(entities.get(facet) ?? new Map()).values()] })),
		citations: [...citations.entries()].map(([reference, c]) => ({ reference, markers: c.markers, count: c.count, places: [...c.places.values()] })),
		study_type: own.find((v) => v.slot === 'study_type')?.value ?? null,
		questions: own.filter((v) => v.slot === 'question').map((v) => v.value as string),
		limits: own.filter((v) => v.slot === 'limit').map((v) => v.value as string),
	};
}

// --- Concepts proposed from free labels ----------------------------------------------------------------------

/** A free label seen in this many works becomes a proposed concept (spec 3.4). */
export const CONCEPT_MIN_WORKS = 3;

export interface ConceptProposal {
	/** The label folded as the search folds words (`terms`): what the entities were grouped by. */
	key: string;
	/** The spelling seen most often. */
	label: string;
	works: string[];
	/** The entities that accepting the proposal would link to the new concept. */
	entities: { work: string; section: string; id: string }[];
}

/**
 * Free labels (entities without a link) that return in at least three different works and are not a concept yet.
 * `known` holds the labels of the existing concepts, `refused` the keys of the proposals the user turned down. Values
 * that no longer count (stale, rejected, superseded) are left out.
 */
export function proposedConcepts(sheets: Iterable<Sheet>, known: Iterable<string> = [], refused: Iterable<string> = []): ConceptProposal[] {
	const keyOf = (label: string): string => terms(label).join(' ');
	const existing = new Set([...known].map(keyOf));
	const turnedDown = new Set(refused);
	interface Group {
		spellings: Map<string, number>;
		works: Set<string>;
		entities: ConceptProposal['entities'];
	}
	const groups = new Map<string, Group>();
	for (const sheet of sheets) {
		for (const [section, entry] of Object.entries(sheet.sections)) {
			for (const v of entry.values) {
				if (v.slot !== 'entity' || v.link || !v.label || !live(v)) continue;
				const key = keyOf(v.label);
				if (!key || existing.has(key) || turnedDown.has(key)) continue;
				const group: Group = groups.get(key) ?? { spellings: new Map<string, number>(), works: new Set<string>(), entities: [] };
				group.spellings.set(v.label, (group.spellings.get(v.label) ?? 0) + 1);
				group.works.add(sheet.work);
				group.entities.push({ work: sheet.work, section, id: v.id });
				groups.set(key, group);
			}
		}
	}
	return [...groups.entries()]
		.filter(([, g]) => g.works.size >= CONCEPT_MIN_WORKS)
		.map(([key, g]) => ({ key, label: [...g.spellings.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? key, works: [...g.works].sort(), entities: g.entities }))
		.sort((a, b) => b.works.length - a.works.length || a.key.localeCompare(b.key));
}
