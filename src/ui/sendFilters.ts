/** The filters of "Send works…" (send spec 2): all of them must hold. No Obsidian here. */

export interface SendRow {
	id: string;
	title: string;
	authors: string;
	year: number | null;
	/** The note's frontmatter. */
	properties: Record<string, unknown>;
	collections: string[];
}

export interface PropertyFilter {
	key: string;
	/** Contained, whatever the case; empty: the property is there. */
	value: string;
}

export interface SendFilter {
	text: string;
	from: number | null;
	to: number | null;
	collection: string;
	properties: PropertyFilter[];
}

function holds(property: unknown, wanted: string): boolean {
	if (property === undefined) return false;
	if (!wanted) return true;
	if (Array.isArray(property)) return property.some((item) => holds(item, wanted));
	return (typeof property === 'string' || typeof property === 'number' || typeof property === 'boolean') && String(property).toLowerCase().includes(wanted);
}

export function filterRows(rows: readonly SendRow[], filter: SendFilter): SendRow[] {
	const text = filter.text.trim().toLowerCase();
	return rows.filter(
		(row) =>
			(!text || `${row.title} ${row.authors}`.toLowerCase().includes(text)) &&
			// A work without a year is in no range of years.
			(filter.from === null || (row.year !== null && row.year >= filter.from)) &&
			(filter.to === null || (row.year !== null && row.year <= filter.to)) &&
			(!filter.collection || row.collections.includes(filter.collection)) &&
			filter.properties.every((p) => holds(row.properties[p.key], p.value.trim().toLowerCase())),
	);
}
