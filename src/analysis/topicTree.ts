/**
 * OpenAlex's classification reduced to names: domain > field > subfield > topic, each with its id and name, read from
 * `generated/topic-tree.json.gz` (see `scripts/build-topic-tree.mjs`). The full taxonomy (`taxonomy.ts`) is too big
 * to bundle just to name a work's topics. No Obsidian, no Pixi.
 */

import { topicsOf } from '../core/classification';
import type { Assertion } from '../core/model';

export interface Named {
	id: string;
	name: string;
}

/** A work's topic with the levels above it. */
export interface TopicPath {
	topic: Named;
	subfield: Named;
	field: Named;
	domain: Named;
}

/** [number, name, index of the parent in the level above]; the domains have no parent. */
type Row = [number, string, number?];
interface Raw {
	domains: Row[];
	fields: Row[];
	subfields: Row[];
	topics: Row[];
}

export class TopicTree {
	readonly domains: Named[];
	/** The fields in the order of the file, each with the id of its domain: what the colours are laid on. */
	readonly fields: (Named & { domain: string })[];
	private readonly subfields: (Named & { field: number })[];
	private readonly topics = new Map<string, Named & { subfield: number }>();

	constructor(raw: Raw) {
		this.domains = raw.domains.map(([n, name]) => ({ id: String(n), name }));
		this.fields = raw.fields.map(([n, name, d]) => ({ id: String(n), name, domain: this.domains[d ?? -1]?.id ?? '' }));
		this.subfields = raw.subfields.map(([n, name, f]) => ({ id: String(n), name, field: f ?? -1 }));
		for (const [n, name, s] of raw.topics) this.topics.set(`T${n}`, { id: `T${n}`, name, subfield: s ?? -1 });
	}

	/** The path of a topic by its OpenAlex id ("T12091", with or without the `topic:` of an assertion's object); null if unknown. */
	lookup(topicId: string): TopicPath | null {
		const t = this.topics.get(topicId.replace(/^topic:/, ''));
		const subfield = t && this.subfields[t.subfield];
		const field = subfield && this.fields[subfield.field];
		const domain = field && this.domains.find((d) => d.id === field.domain);
		if (!t || !subfield || !field || !domain) return null;
		return { topic: { id: t.id, name: t.name }, subfield: { id: subfield.id, name: subfield.name }, field: { id: field.id, name: field.name }, domain };
	}
}

/** The field of a work's best topic that the tree knows; null for a work without one. */
export function mainField(tree: TopicTree, assertions: readonly Assertion[]): Named | null {
	for (const { id } of topicsOf(assertions, Infinity)) {
		const path = tree.lookup(id);
		if (path) return path.field;
	}
	return null;
}

export function parseTopicTree(json: string): TopicTree {
	return new TopicTree(JSON.parse(json) as Raw);
}
