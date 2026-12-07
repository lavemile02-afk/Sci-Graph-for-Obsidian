import { counts, Entity, EntityKind, WorkFile } from './model';
import { familyOfPerson, nameKey } from './ids';
import { displayedList, displayedText } from './priority';

/**
 * The graph in memory, built from the files of `works/`. Views read this, never
 * a source's cache. Keys are kept per work, so that updating one work never
 * walks the whole graph.
 */

export const WORK_PREFIX = 'work:';

/** A citation of a work, seen from the cited side. */
export interface Citer {
	from: string;
	assertion: string;
}

/** "price|2003": what a work is first looked up by, without an external id. */
export function authorYearKey(work: Pick<WorkFile, 'assertions'>): string | null {
	const first = displayedList(work.assertions, 'author')[0];
	const year = displayedText(work.assertions, 'issued').slice(0, 4);
	const key = first ? nameKey(familyOfPerson(first)) : '';
	return key && /^\d{4}$/.test(year) ? `${key}|${year}` : null;
}

export class GraphIndex {
	readonly works = new Map<string, WorkFile>();
	readonly entities: Record<EntityKind, Map<string, Entity>> = { person: new Map(), venue: new Map(), concept: new Map(), keyword: new Map() };
	private readonly byExternal = new Map<string, Set<string>>();
	private readonly byAuthorYear = new Map<string, Set<string>>();
	private readonly byNote = new Map<string, string>();
	private readonly citers = new Map<string, Map<string, Citer>>();
	private readonly keysOf = new Map<string, { external: string[]; authorYear: string[]; note: string | null; cites: string[] }>();

	private static add<T>(map: Map<string, Set<T>>, key: string, value: T): void {
		const set = map.get(key);
		if (set) set.add(value);
		else map.set(key, new Set([value]));
	}

	private static drop<T>(map: Map<string, Set<T>>, key: string, value: T): void {
		const set = map.get(key);
		if (!set) return;
		set.delete(value);
		if (set.size === 0) map.delete(key);
	}

	/** Adds a work, or takes a changed work into account. */
	put(work: WorkFile): void {
		this.forget(work.id);
		this.works.set(work.id, work);
		const external = work.external_ids.filter(counts).map((e) => `${e.scheme}:${e.value}`);
		for (const key of external) GraphIndex.add(this.byExternal, key, work.id);
		// A ghost the user corrected must still be found by the entries that cite it as they do.
		const authorYear = [authorYearKey(work), work.note ? null : authorYearKey({ assertions: work.assertions.filter((a) => a.source !== 'user') })].filter((k): k is string => k !== null);
		for (const key of new Set(authorYear)) GraphIndex.add(this.byAuthorYear, key, work.id);
		if (work.note) this.byNote.set(work.note, work.id);
		const cites = work.assertions.filter((a) => a.predicate === 'cites' && counts(a) && a.object?.startsWith(WORK_PREFIX));
		for (const a of cites) {
			const target = (a.object ?? '').slice(WORK_PREFIX.length);
			const map = this.citers.get(target) ?? new Map<string, Citer>();
			map.set(`${work.id}\u0000${a.id}`, { from: work.id, assertion: a.id });
			this.citers.set(target, map);
		}
		this.keysOf.set(work.id, { external, authorYear, note: work.note, cites: cites.map((a) => `${(a.object ?? '').slice(WORK_PREFIX.length)}\u0000${work.id}\u0000${a.id}`) });
	}

	private forget(id: string): void {
		const keys = this.keysOf.get(id);
		if (!keys) return;
		for (const key of keys.external) GraphIndex.drop(this.byExternal, key, id);
		for (const key of keys.authorYear) GraphIndex.drop(this.byAuthorYear, key, id);
		if (keys.note && this.byNote.get(keys.note) === id) this.byNote.delete(keys.note);
		for (const key of keys.cites) {
			const at = key.indexOf('\u0000');
			const target = key.slice(0, at);
			const map = this.citers.get(target);
			map?.delete(key.slice(at + 1));
			if (map?.size === 0) this.citers.delete(target);
		}
		this.keysOf.delete(id);
	}

	remove(id: string): void {
		this.forget(id);
		this.works.delete(id);
	}

	/** Empty, before everything is read again. */
	clear(): void {
		for (const id of [...this.works.keys()]) this.remove(id);
		for (const entities of Object.values(this.entities)) entities.clear();
	}

	/** Follows redirects to the end. A cycle is logged by the caller's data, and the work is read under its own id. */
	resolve(id: string): WorkFile | null {
		let at = this.works.get(id) ?? null;
		// Nearly every work: this runs for each citation of the corpus, so nothing is made for it.
		if (!at?.redirect) return at;
		const seen = new Set<string>();
		while (at?.redirect) {
			if (seen.has(at.id)) return this.works.get(id) ?? null;
			seen.add(at.id);
			const next = this.works.get(at.redirect);
			if (!next) return at;
			at = next;
		}
		return at;
	}

	/** The works with an external id, redirects followed. */
	withExternalId(scheme: string, value: string): WorkFile[] {
		const found = new Map<string, WorkFile>();
		for (const id of this.byExternal.get(`${scheme}:${value}`) ?? []) {
			const work = this.resolve(id);
			if (work) found.set(work.id, work);
		}
		return [...found.values()];
	}

	withAuthorYear(key: string): WorkFile[] {
		const found = new Map<string, WorkFile>();
		for (const id of this.byAuthorYear.get(key) ?? []) {
			const work = this.resolve(id);
			if (work) found.set(work.id, work);
		}
		return [...found.values()];
	}

	/** The same, without following redirects: a copy merged into another work still says what entries it is. */
	withAuthorYearOwn(key: string): WorkFile[] {
		return [...(this.byAuthorYear.get(key) ?? [])].flatMap((id) => this.works.get(id) ?? []);
	}

	workOfNote(path: string): WorkFile | null {
		const id = this.byNote.get(path);
		return id ? this.resolve(id) : null;
	}

	notePaths(): string[] {
		return [...this.byNote.keys()];
	}

	/** The works citing this one, by the assertions that say so. */
	citersOf(id: string): Citer[] {
		return [...(this.citers.get(id)?.values() ?? [])];
	}
}
