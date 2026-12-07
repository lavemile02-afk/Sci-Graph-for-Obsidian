import { nameKey, norm } from '../core/ids';
import { readyCslItem, type CslItem } from './csl';

/**
 * Rendering references with the engine, and what its raw output needs to be right
 * (measured against citeproc-js, see `bench/REPORT.md`). No Obsidian here.
 */

/** The compiled engine: CSL-JSON in, `[{ id, citation, reference }]` out. */
export interface RawEngine {
	format(items: string, locale?: string): string;
}

export interface Rendered {
	id: string;
	/** "Price et al., 2003". */
	label: string;
	/** "(Price et al., 2003)", as the style writes it. */
	citation: string;
	reference: string;
}

interface Raw {
	id: string;
	citation: string;
	reference: string;
}

/**
 * What the engine leaves: straight apostrophes, a period after a title's own mark ("?.", "!.",
 * and ":." of a title ending with a colon), and "(2016,)" where a year-only date of a
 * `document` or `webpage` keeps the comma meant for its month and day (measured on the
 * Zotero sample, `bench/REPORT.md`).
 */
export function polish(text: string): string {
	return (
		text
			.replace(/(?<=[\p{L}\p{N}.])'/gu, '’')
			// An opening quote only when its closing one follows in the same few words ("‘word’");
			// otherwise an apostrophe of a name ("Van ’T Hoff").
			.replace(/'(?=[\p{L}\p{N}][^'‘’.,;:()]{0,60}’)/gu, '‘')
			.replace(/'/g, '’')
			.replace(/([?!:])\.(?=\s|$)/gu, '$1')
			.replace(/\((\d{4}[a-z]?),\)/g, '($1)')
	);
}

const labelOf = (citation: string): string => citation.replace(/^\(|\)$/g, '');

/** APA writes "&" between names in every language; the language of labels says "et" in French. */
const inTextOf = (citation: string, locale: string | undefined): string => (locale?.startsWith('fr') ? citation.replace(/ & /g, ' et ') : citation);

const yearOf = (item: CslItem): string => String(item.issued?.['date-parts'][0]?.[0] ?? '');

/** Works that may need telling apart: the same first name and year. */
function groupKey(item: CslItem): string {
	const name = item.author?.[0] ?? item.editor?.[0];
	return `${nameKey(`${name?.['non-dropping-particle'] ?? ''}${name?.family ?? name?.literal ?? ''}`)}|${yearOf(item)}`;
}

const render = (engine: RawEngine, items: CslItem[], locale?: string): Raw[] => JSON.parse(engine.format(JSON.stringify(items), locale)) as Raw[];

const LETTER = /\(\d{4}([a-z])[,)]/;

/**
 * Works alike are rendered together, for their year letters and in-text forms; each
 * reference comes from its work rendered alone, since the engine lets the names it
 * adds to tell works apart in the text ("Bourgeois, González, et al.") into the list.
 * Rendering by group also gives the hand back between groups.
 */
async function renderGroup(engine: RawEngine, group: CslItem[], locale: string | undefined): Promise<Rendered[]> {
	const finish = (raw: Raw): Rendered => {
		const citation = polish(inTextOf(raw.citation, locale));
		return { id: raw.id, label: labelOf(citation), citation, reference: polish(raw.reference) };
	};
	const [only] = group;
	if (only && group.length === 1) return render(engine, group, locale).map(finish);
	// The engine gives letters in the order of citation; a list wants them in its own, by title.
	const titleOf = (item: CslItem): string => norm(typeof item.title === 'string' ? item.title : '');
	const ordered = [...group].sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
	const together = new Map(render(engine, ordered, locale).map((r) => [r.id, r]));
	// The same label twice with no letter: the engine took them for one work. They are two.
	const byCitation = new Map<string, string[]>();
	for (const item of group) {
		const raw = together.get(item.id);
		if (raw && !LETTER.test(raw.reference)) byCitation.set(raw.citation, [...(byCitation.get(raw.citation) ?? []), item.id]);
	}
	const added = new Map<string, string>();
	for (const ids of byCitation.values()) {
		if (ids.length > 1) ids.forEach((id, i) => added.set(id, String.fromCharCode(97 + i)));
	}
	return group.flatMap((item) => {
		const raw = together.get(item.id);
		const [alone] = render(engine, [item], locale);
		if (!raw || !alone) return [];
		const year = yearOf(item);
		const letter = added.get(item.id) ?? LETTER.exec(raw.reference)?.[1] ?? '';
		const citation = added.has(item.id) ? raw.citation.replace(new RegExp(`${year}(?=\\)?$)`), `${year}${letter}`) : raw.citation;
		return [finish({ id: item.id, citation, reference: letter ? alone.reference.replace(`(${year})`, `(${year}${letter})`) : alone.reference })];
	});
}

/** The references of these works, in the order given. */
export async function renderReferences(engine: RawEngine, given: CslItem[], locale?: string, pause: () => Promise<void> = () => Promise.resolve()): Promise<Rendered[]> {
	const items = given.map(readyCslItem);
	const groups = new Map<string, CslItem[]>();
	for (const item of items) groups.set(groupKey(item), [...(groups.get(groupKey(item)) ?? []), item]);
	const out = new Map<string, Rendered>();
	for (const group of groups.values()) {
		for (const rendered of await renderGroup(engine, group, locale)) out.set(rendered.id, rendered);
		await pause();
	}
	return items.flatMap((item) => out.get(item.id) ?? []);
}
