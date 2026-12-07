import { derivedId } from '../core/ghosts';
import { WORK_PREFIX } from '../core/graphIndex';
import { familyOfPerson, nameKey, norm } from '../core/ids';
import { Assertion, AssertionValue, counts, EpisodeFile, ExternalId, timestamp, WorkFile } from '../core/model';
import type { Corpus } from '../ingest/corpus';
import { shownValue } from '../ingest/ghostActions';
import { differentDois, doisOf, titlesOf } from '../ingest/matching';
import type { CatalogueRecord } from './catalogue';

/**
 * Lays what a catalogue answered over the works, as its own statements (decision 17: a source
 * only adds, and never touches what another said). Everything here can be run again from the
 * records kept in `catalogues/`, with the same result. No Obsidian here.
 */

/** Predicates with several values: another value of the same source is not a correction. */
const SEVERAL = new Set(['cites', 'about', 'mentions', 'authored-by']);

/** The predicate of how many works cite a work in all, according to a catalogue. */
export const CITED_BY_COUNT = 'cited-by-count';

export interface FreeLinks {
	pdf: string | null;
	openAccess: string | null;
	/** The DOI of the record that gave them. */
	doi?: string;
}

export interface ApplyResult {
	/** The free versions the records gave, by work. */
	links: Record<string, FreeLinks>;
	touched: number;
}

const noPause = (): Promise<void> => Promise.resolve();

function holders(corpus: Corpus, record: CatalogueRecord): WorkFile[] {
	const found = new Map<string, WorkFile>();
	const add = (works: WorkFile[]) => works.forEach((w) => found.set(w.id, w));
	if (record.openalex) add(corpus.index.withExternalId('openalex', record.openalex));
	if (record.doi) add(corpus.index.withExternalId('doi', record.doi));
	return [...found.values()].sort((a, b) => Number(Boolean(b.note)) - Number(Boolean(a.note)) || a.id.localeCompare(b.id));
}

/**
 * The work of a record: by its identifiers, or by the same first author, year and normalized
 * title (decision 49), when only one work fits. Anything less certain is not a match.
 */
export function workOfRecord(corpus: Corpus, record: CatalogueRecord): WorkFile | null {
	const named = record.target ? corpus.index.resolve(record.target) : null;
	if (named) return named;
	const [held] = holders(corpus, record);
	if (held) return held;
	const authors = Array.isArray(record.values.author) ? record.values.author : [];
	const title = record.values.title;
	const year = record.values.issued;
	if (!authors[0] || typeof title !== 'string' || !year) return null;
	const wanted = norm(title);
	const dois = record.doi ? [record.doi] : [];
	const same = corpus.index.withAuthorYear(`${nameKey(familyOfPerson(authors[0]))}|${String(year)}`).filter((w) => !differentDois(dois, doisOf(w)) && titlesOf(w).some((t) => norm(t) === wanted));
	return same.length === 1 ? (same[0] ?? null) : null;
}

function bornOf(corpus: Corpus, record: CatalogueRecord, episode: EpisodeFile): WorkFile {
	const authors = Array.isArray(record.values.author) ? record.values.author : [];
	const year = record.values.issued;
	return corpus.createWork(
		record.source,
		null,
		{
			author: familyOfPerson(authors[0] ?? ''),
			year: typeof year === 'number' ? year : null,
			title: typeof record.values.title === 'string' ? record.values.title : null,
			fallbackText: record.doi ?? record.openalex ?? '',
		},
		episode,
	);
}

class Laying {
	readonly recorded: string;
	readonly status: Assertion['status'];
	private readonly ids: Set<string>;
	changed = false;

	constructor(private readonly corpus: Corpus, private readonly work: WorkFile, private readonly source: CatalogueRecord['source'], private readonly episode: EpisodeFile, at: Date) {
		this.recorded = timestamp(at);
		this.status = corpus.trusted(source) ? 'established' : 'suggested';
		this.ids = new Set(work.assertions.map((a) => a.id));
	}

	/** Under the rules of specification 3.5: nothing twice, nothing refused, a source correcting only itself. */
	state(predicate: string, value: AssertionValue | undefined, object: string | undefined, score?: number): void {
		const { work, source, episode } = this;
		const fields = { predicate, source, ...(value === undefined ? {} : { value }), ...(object === undefined ? {} : { object }) };
		const id = derivedId(fields);
		if (this.ids.has(id)) {
			episode.counts.skipped_duplicates++;
			return;
		}
		const shown = shownValue(value);
		const same = (a: Assertion) => a.predicate === predicate && a.object === object && shownValue(a.value) === shown;
		if (work.assertions.some((a) => a.status === 'rejected' && same(a))) {
			episode.counts.skipped_rejected++;
			return;
		}
		if (!SEVERAL.has(predicate)) {
			for (const a of work.assertions) if (a.source === source && a.predicate === predicate && counts(a)) a.status = 'superseded';
		}
		work.assertions.push({ id, ...fields, ...(score === undefined ? {} : { score }), episode: episode.id, status: this.status, recorded: this.recorded });
		this.ids.add(id);
		episode.counts.assertions++;
		this.changed = true;
	}

	identify(scheme: string, value: string): void {
		const { work, source, episode } = this;
		if (work.external_ids.some((e) => e.scheme === scheme && e.value === value && e.source === source && e.status !== 'superseded')) return;
		const id: ExternalId = { scheme, value, source, episode: episode.id, status: this.status, recorded: this.recorded };
		work.external_ids.push(id);
		episode.counts.external_ids++;
		this.changed = true;
	}
}

/**
 * Lays records in order. A record can only name as cited a work that an earlier record or
 * the corpus holds: the works cited come first in the list.
 */
export async function applyRecords(corpus: Corpus, records: CatalogueRecord[], episode: EpisodeFile, at: Date = new Date(), pause: () => Promise<void> = noPause): Promise<ApplyResult> {
	const out: ApplyResult = { links: {}, touched: 0 };
	for (const record of records) {
		await pause();
		let work = workOfRecord(corpus, record);
		if (!work && record.create && (record.values.title || record.doi)) work = bornOf(corpus, record, episode);
		if (!work) continue;
		const laying = new Laying(corpus, work, record.source, episode, at);
		if (record.openalex) laying.identify('openalex', record.openalex);
		// Semantic Scholar's record is keyed by the DOI the work already has, and says nothing of it: only the abstract is written.
		if (record.doi && record.source !== 'semanticscholar') laying.identify('doi', record.doi);
		for (const [predicate, value] of Object.entries(record.values)) laying.state(predicate, value, undefined);
		if (record.citedByCount !== undefined) laying.state(CITED_BY_COUNT, record.citedByCount, undefined);
		// The classification: one `about` statement per topic, with OpenAlex's score.
		for (const [topic, score] of record.topics ?? []) laying.state('about', undefined, `topic:${topic}`, score);
		for (const id of record.references ?? []) {
			const [target] = corpus.index.withExternalId('openalex', id);
			if (target && target.id !== work.id) laying.state('cites', undefined, `${WORK_PREFIX}${target.id}`);
		}
		// With the DOI they came under: a DOI the user corrects later is not theirs.
		if (record.pdf || record.openAccess) out.links[work.id] = { pdf: record.pdf ?? null, openAccess: record.openAccess ?? null, ...(record.doi ? { doi: record.doi } : {}) };
		if (laying.changed) {
			corpus.index.put(work);
			corpus.snapshotStale = true;
			out.touched++;
		}
	}
	return out;
}
