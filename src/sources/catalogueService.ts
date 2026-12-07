import { breather } from '../core/cooperative';
import { EpisodeFile, openalexIdOf, timestamp, WorkFile } from '../core/model';
import { displayedText } from '../core/priority';
import { CATALOGUE_SOURCES } from '../core/vocabulary';
import { consolidateGhosts } from '../ingest/copies';
import type { Corpus } from '../ingest/corpus';
import { CatalogueRecord, CrossrefCatalogue, inBatches, listCost, OpenAlexCatalogue, STOPPED } from './catalogue';
import { abstractIds, askAbstracts } from './catalogueAbstracts';
import { askCitingReferences, citingIds } from './catalogueCitingReferences';
import { askSemanticScholar, semanticScholarDois } from './catalogueSemanticScholar';
import { applyRecords, FreeLinks } from './catalogueApply';
import { askTypes, typeIds } from './catalogueTypes';
import { referenceText, certainly } from './catalogueSearch';
import { CatalogueState, emptyState, CatalogueFiles, Progress, Outcome, Plan, Run, LentSession, doiOf, correctedDoi } from './catalogueState';
import { catalogueStatus, CatalogueStatus } from './catalogueStatus';
import { S2_BATCH, type SemanticScholarClient } from './semanticScholarClient';

/**
 * What the user asks of the catalogues, each action one episode (decision 18). Nothing here
 * runs by itself. What was answered is written as it comes, part after part, then laid over
 * the works; only then does the state say it was asked. An interrupted action goes on where
 * it stopped, without asking again what was answered. No Obsidian here.
 */

/** Pages of the works citing one work, on average, measured on a real cache. */
const PAGES_PER_WORK = 1.7;
/** Ids or DOIs asked between two looks at Stop, and kept as one part: five list requests. */
const CHUNK = 250;
/** Works citing the notes kept as one part, at most. */
const CITING_PART = 2000;
/** Bibliographic searches kept as one part. */
const SEARCH_PART = 20;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class CatalogueService {
	state: CatalogueState = emptyState();
	/** Parts laid in memory, by episode: the snapshot says how many it holds. */
	applied: Record<string, number> = {};
	private cancelled = false;

	constructor(
		private readonly corpus: Corpus,
		private readonly openalex: OpenAlexCatalogue,
		private readonly crossref: CrossrefCatalogue,
		private readonly semanticScholar: SemanticScholarClient,
		private readonly files: CatalogueFiles,
		private readonly now: () => Date = () => new Date(),
		private readonly pause: () => Promise<void> = breather(),
	) {}

	cancel(): void {
		this.cancelled = true;
	}

	async load(): Promise<void> {
		this.state = { ...emptyState(), ...(await this.files.readState()) };
		this.openalex.client.restore(this.state.openalex);
		for (const doi of this.state.refuted) this.corpus.refutedDois.add(doi);
	}

	private notes(): WorkFile[] {
		return [...this.corpus.index.works.values()].filter((w) => w.note && !w.redirect);
	}

	private get remaining(): number | null {
		return this.openalex.client.today.remainingUsd;
	}

	private get limit(): number | null {
		return this.openalex.client.today.limitUsd ?? this.state.openalex?.limitUsd ?? null;
	}

	private withoutReferences = (): string[] => this.notes().flatMap((w) => {
		const doi = doiOf(w);
		return doi && !this.state.referencesAt[doi] ? [doi] : [];
	});

	private toList = (refresh: boolean): string[] => this.notes().flatMap((w) => {
		const id = openalexIdOf(w);
		return id && (refresh || !this.state.citingAt[id]) ? [id] : [];
	});

	/** Works with a DOI Crossref was not asked about: the notes first, then the ghosts with the least known. */
	private forCrossref(): string[] {
		const works = [...this.corpus.index.works.values()].filter((w) => !w.redirect);
		const rank = (w: WorkFile): number => (w.note ? 0 : displayedText(w.assertions, 'title') ? 2 : 1);
		return works.flatMap((w) => {
			const doi = doiOf(w);
			return doi && this.state.crossrefAt[doi] === undefined && !this.state.refuted.includes(doi) ? [{ doi, r: rank(w) }] : [];
		}).sort((a, b) => a.r - b.r).map((x) => x.doi);
	}

	planReferences(): Plan {
		const dois = this.withoutReferences();
		// What an earlier session did not get to: cited works, then DOIs of the reference lists to check.
		const pending = Object.keys(this.state.pendingCited).length + (dois.length === 0 ? this.ghostDois().length + this.unknownToCrossref().length : 0);
		// About forty new works per note, in lists of fifty: what the owner's corpus shows.
		const cost = listCost(dois.length + dois.length * 40 + Object.keys(this.state.pendingCited).length + this.ghostDois().length);
		return { works: dois.length, pending, ...cost, remainingUsd: this.remaining, limitUsd: this.limit };
	}

	/** DOIs OpenAlex does not know, not yet asked of Crossref. */
	private unknownToCrossref = (): string[] => Object.entries(this.state.dois).flatMap(([doi, id]) => (id === null && this.state.crossrefAt[doi] === undefined ? [doi] : []));

	planCiting(refresh: boolean): Plan {
		const ids = this.toList(refresh);
		const requests = Math.ceil(ids.length * PAGES_PER_WORK);
		return { works: ids.length, pending: 0, requests, costUsd: listCost(requests, 1).costUsd, remainingUsd: this.remaining, limitUsd: this.limit };
	}

	planCrossref(): Plan {
		const dois = this.forCrossref();
		return { works: dois.length, pending: 0, requests: listCost(dois.length).requests, costUsd: 0, remainingUsd: null, limitUsd: null };
	}

	/** Semantic Scholar answers 500 DOIs a request, about one request in two seconds, and has no budget to spend. */
	planSemanticScholar(): Plan {
		const works = semanticScholarDois(this.corpus, this.state).length;
		return { works, pending: 0, requests: Math.ceil(works / S2_BATCH), costUsd: 0, remainingUsd: null, limitUsd: null };
	}

	planAbstracts(): Plan {
		const works = abstractIds(this.corpus, this.state.abstractsAt).length;
		return { works, pending: 0, ...listCost(works), remainingUsd: this.remaining, limitUsd: this.limit };
	}

	/** The works given are those of the graph, which the caller knows; the service only asks what is missing. */
	planTypes(works: WorkFile[]): Plan {
		const count = typeIds(works, this.state.typesAt).length;
		return { works: count, pending: 0, ...listCost(count), remainingUsd: this.remaining, limitUsd: this.limit };
	}

	/** Where the catalogues stand, from the state on disk: what every view says of the budget. */
	status(): CatalogueStatus {
		const action = this.state.waitingFor ?? null;
		let waiting = 0;
		let costUsd = 0;
		if (action === 'references') {
			waiting = this.withoutReferences().length + Object.keys(this.state.pendingCited).length + this.ghostDois().length;
			costUsd = this.planReferences().costUsd;
		} else if (action === 'citing' || action === 'abstracts') {
			const plan = action === 'citing' ? this.planCiting(false) : this.planAbstracts();
			waiting = plan.works;
			costUsd = plan.costUsd;
		}
		return catalogueStatus({ day: this.state.openalex, action, waiting, costUsd, now: this.now().getTime() });
	}

	/** A ghost whose DOI no catalogue was asked about yet: it waits for its information. */
	waitsForCatalogue(work: WorkFile): boolean {
		if (work.note || work.redirect) return false;
		const doi = doiOf(work);
		return doi !== null && this.state.dois[doi] === undefined && !this.state.refuted.includes(doi) && openalexIdOf(work) === null;
	}

	/** When the works citing the literature notes were last all listed; null if some never were. */
	citingListedAt(): number | null {
		const times = this.notes().flatMap((w) => {
			const id = openalexIdOf(w);
			return id ? [this.state.citingAt[id] ?? 0] : [];
		});
		return times.length > 0 && times.every(Boolean) ? Math.min(...times) : null;
	}

	/**
	 * Keeps what came: written as one part, laid over the works, then told in the episode's file.
	 * Thrown if a file cannot be written; what is in memory is then no more than what is on disk.
	 */
	private async keep(run: Run, records: CatalogueRecord[]): Promise<void> {
		if (records.length === 0) return;
		await this.files.writePart(run.episode.id, run.parts, records, this.pause);
		run.parts++;
		run.records += records.length;
		const applied = await applyRecords(this.corpus, records, run.episode, run.at, this.pause);
		this.applied[run.episode.id] = run.parts;
		Object.assign(run.links, applied.links);
		run.touched += applied.touched;
		if (run.written || this.brought(run.episode)) await this.writeEpisode(run);
	}

	private async keepReferences(run: Run, lists: ReadonlyMap<string, string[] | null>): Promise<void> {
		if (lists.size === 0) return;
		for (const [id, refs] of lists) run.lists.set(id, refs);
		await this.files.writeCitingReferences(run.episode.id, run.lists, this.pause);
		// The episode keeps the trace of the request, even when it adds nothing to any work.
		await this.writeEpisode(run);
	}

	private brought = (episode: EpisodeFile): boolean => episode.counts.assertions + episode.counts.external_ids + episode.counts.works_created > 0;

	private async writeEpisode(run: Run): Promise<void> {
		const today = this.openalex.client.today;
		run.episode.ended = timestamp(this.now());
		run.episode.instructions = run.episode.source === 'semanticscholar' ? `${run.records} records in ${run.parts} parts; ${this.semanticScholar.requests - run.before.semanticScholar} Semantic Scholar requests.` : `${run.records} records in ${run.parts} parts; ${today.requests - run.before.requests} OpenAlex requests, ${(today.spentUsd - run.before.spent).toFixed(4)} USD.`;
		await this.files.writeEpisode(run.episode);
		run.written = true;
	}

	/** The state, once what it says was asked is on disk. Thrown if it cannot be written. */
	private async commit(): Promise<void> {
		this.state.openalex = { ...this.openalex.client.today };
		await this.files.writeState(this.state);
	}

	/** Runs an action as one episode: what came before a refusal, Stop or a failure is kept, and the same action later goes on. */
	private async session(kind: string, source: 'openalex' | 'crossref' | 'semanticscholar', collect: (run: Run) => Promise<string | null>): Promise<Outcome> {
		this.cancelled = false;
		const budget = this.openalex.client.today;
		const before = { requests: budget.requests, spent: budget.spentUsd, semanticScholar: this.semanticScholar.requests };
		const run: Run = { episode: this.corpus.newEpisode(kind, source), at: this.now(), before, parts: 0, records: 0, written: false, touched: 0, links: {}, lists: new Map() };
		let stopped: string | null = null;
		let failed: string | null = null;
		try {
			stopped = await collect(run);
		} catch (error) {
			failed = messageOf(error);
		}
		// What the budget stopped is offered again once it renews; what ended is not.
		if (kind === 'references' || kind === 'citing' || kind === 'abstracts') {
			if (this.openalex.client.today.usedUp && stopped !== null) this.state.waitingFor = kind;
			else if (stopped === null && failed === null && this.state.waitingFor === kind) delete this.state.waitingFor;
		}
		try {
			if (run.episode.counts.works_created > 0) await consolidateGhosts(this.corpus, this.pause);
			await this.commit();
			if (run.written) await this.writeEpisode(run);
			else if (run.parts > 0) {
				delete this.applied[run.episode.id];
				await this.files.dropParts(run.episode.id);
			}
		} catch (error) {
			failed ??= messageOf(error);
		}
		const today = this.openalex.client.today;
		return {
			episode: run.written ? run.episode : null,
			stopped,
			failed,
			requests: today.requests - before.requests,
			costUsd: today.spentUsd - before.spent,
			limitUsd: today.limitUsd,
			records: run.records,
			works: run.touched,
			links: run.links,
			...(run.lists.size > 0 ? { referenceLists: run.lists.size } : {}),
			...(source === 'semanticscholar' ? { semanticScholarRequests: this.semanticScholar.requests - before.semanticScholar } : {}),
		};
	}

	/** The reference lists of the literature notes, and the works they name (decision 23, depth 1). */
	references(progress: Progress): Promise<Outcome> {
		return this.session('references', 'openalex', async (run) => {
			// The notes: their records name the works they cite, laid as citations once those works are known.
			const dois = this.withoutReferences();
			const looked = await this.openalex.byDois(dois, (done, total) => progress(`Asking for the references of the literature notes: ${done} of ${total}…`));
			await this.keep(run, looked.records);
			const at = this.now().getTime();
			// By the DOI asked: OpenAlex may write a work's DOI otherwise than the note does.
			for (const doi of looked.asked ?? []) this.state.referencesAt[doi] = at;
			for (const record of looked.records) {
				if (record.doi) this.state.dois[record.doi] = record.openalex ?? null;
				for (const id of record.references ?? []) {
					if (!record.openalex || this.state.missing[id] || this.corpus.index.withExternalId('openalex', id).length > 0) continue;
					const citers = (this.state.pendingCited[id] ??= []);
					if (!citers.includes(record.openalex)) citers.push(record.openalex);
				}
			}
			for (const doi of looked.unknown) {
				this.state.dois[doi] = null;
				this.state.referencesAt[doi] = at;
			}
			await this.commit();
			if (looked.stopped) return looked.stopped.message;

			const cited = await this.askCited(run, progress);
			if (cited) return cited;
			// A DOI found damaged may uncover another writing of the same work's DOI: checked as well, once.
			for (let round = 0; round < 2 && this.ghostDois().length + this.unknownToCrossref().length > 0; round++) {
				const stopped = await this.checkEntries(run, progress);
				if (stopped) return stopped;
			}
			return null;
		});
	}

	/** The DOIs that only entries give, and that no list above named: the damaged ones are among them. */
	private async checkEntries(run: Run, progress: Progress): Promise<string | null> {
		const entries = this.ghostDois();
		for (const [i, chunk] of inBatches(entries, CHUNK).entries()) {
			if (this.cancelled) return STOPPED;
			const checked = await this.openalex.byDois(chunk, (done) => progress(`Checking the DOIs of the reference lists: ${i * CHUNK + done} of ${entries.length}…`));
			await this.keep(run, checked.records.map(({ references: _unused, ...withoutReferences }) => withoutReferences));
			for (const record of checked.records) if (record.doi) this.state.dois[record.doi] = record.openalex ?? null;
			for (const doi of checked.unknown) this.state.dois[doi] = null;
			// Answered under a DOI written otherwise: asked all the same ('' is neither an id nor unknown).
			for (const doi of checked.asked ?? []) if (this.state.dois[doi] === undefined) this.state.dois[doi] = '';
			await this.commit();
			if (checked.stopped) return checked.stopped.message;
		}
		// A DOI OpenAlex does not know may still be Crossref's; one neither knows was damaged by a conversion.
		const unknown = this.unknownToCrossref();
		for (const [i, chunk] of inBatches(unknown, CHUNK).entries()) {
			if (this.cancelled) return STOPPED;
			const looked = await this.crossref.byDois(chunk, (done) => progress(`Checking the DOIs OpenAlex does not know: ${i * CHUNK + done} of ${unknown.length}…`));
			await this.keep(run, looked.records);
			this.noteCrossref(looked.records.flatMap((r) => (r.doi ? [r.doi] : [])), looked.unknown);
			this.refute(looked.unknown);
			await this.commit();
			if (looked.stopped) return looked.stopped.message;
		}
		return null;
	}

	/**
	 * The works the notes cite, by parts: each part holds the works, then what cites them, so that
	 * laid again in order it gives the same citations. What was asked leaves `pendingCited`.
	 */
	private async askCited(run: Run, progress: Progress): Promise<string | null> {
		const wanted = Object.keys(this.state.pendingCited);
		for (const [i, chunk] of inBatches(wanted, CHUNK).entries()) {
			if (this.cancelled) return STOPPED;
			const cited = await this.openalex.byIds(chunk, (done) => progress(`Asking for the works they cite: ${i * CHUNK + done} of ${wanted.length}…`));
			const found = new Set(cited.records.flatMap((r) => (r.openalex ? [r.openalex] : [])));
			const byCiter = new Map<string, string[]>();
			for (const id of found) for (const citer of this.state.pendingCited[id] ?? []) byCiter.set(citer, [...(byCiter.get(citer) ?? []), id]);
			const citations = [...byCiter].map(([citer, references]): CatalogueRecord => ({ source: 'openalex', openalex: citer, values: {}, references }));
			await this.keep(run, [...cited.records, ...citations]);
			for (const id of [...found, ...cited.missing]) delete this.state.pendingCited[id];
			for (const id of cited.missing) this.state.missing[id] = true;
			await this.commit();
			if (cited.stopped) return cited.stopped.message;
		}
		return null;
	}

	/** DOIs of works without a note that no catalogue was asked about yet. */
	private ghostDois(): string[] {
		return [...this.corpus.index.works.values()].flatMap((w) => {
			if (w.note || w.redirect) return [];
			const doi = doiOf(w);
			return doi && this.state.dois[doi] === undefined && openalexIdOf(w) === null ? [doi] : [];
		});
	}

	private noteCrossref(known: string[], unknown: string[]): void {
		const at = this.now().getTime();
		for (const doi of [...known, ...unknown]) this.state.crossrefAt[doi] = at;
	}

	/** Entries that held such a DOI are entries without a DOI now. What said it was read from them, and is read again. */
	private refute(dois: string[]): void {
		for (const doi of dois) {
			if (this.corpus.refutedDois.has(doi)) continue;
			this.corpus.refutedDois.add(doi);
			this.state.refuted.push(doi);
			for (const ghost of this.corpus.index.withExternalId('doi', doi)) {
				if (ghost.note) continue;
				for (const { from, assertion } of this.corpus.index.citersOf(ghost.id)) {
					const citer = this.corpus.index.works.get(from);
					const reference = citer?.references.find((r) => r.id === citer.assertions.find((a) => a.id === assertion)?.reference);
					if (reference?.parsed.DOI === doi) delete reference.parsed.DOI;
				}
				this.corpus.rederive(ghost);
			}
		}
	}

	/**
	 * The works citing the literature notes (`refresh`: all of them again, to find what is new).
	 * A note whose listing was cut is listed again from its first page.
	 */
	citing(refresh: boolean, progress: Progress): Promise<Outcome> {
		return this.session('citing', 'openalex', async (run) => {
			const ids = this.toList(refresh);
			let known = new Map<string, CatalogueRecord>();
			let listed: string[] = [];
			let lists = new Map<string, string[]>();
			const flush = async (): Promise<void> => {
				await this.keep(run, [...known.values()]);
				await this.keepReferences(run, lists);
				const at = this.now().getTime();
				for (const id of listed) this.state.citingAt[id] = at;
				await this.commit();
				known = new Map();
				listed = [];
				lists = new Map();
			};
			for (const [i, id] of ids.entries()) {
				if (this.cancelled) {
					await flush();
					return STOPPED;
				}
				progress(`Listing the works citing the literature notes: ${i} of ${ids.length}…`);
				const page = await this.openalex.citing(id);
				for (const [citing, refs] of page.references) lists.set(citing, refs);
				// One work citing several notes is one record.
				for (const record of page.records) {
					const key = record.openalex ?? '';
					const earlier = known.get(key);
					if (earlier) earlier.references = [...(earlier.references ?? []), id];
					else known.set(key, record);
				}
				if (page.stopped) {
					await flush();
					return page.stopped.message;
				}
				listed.push(id);
				if (known.size >= CITING_PART) await flush();
			}
			await flush();
			return null;
		});
	}

	/** Bibliographic metadata of the works with a DOI: free, and first in the order of sources for these keys. */
	completeFromCrossref(progress: Progress): Promise<Outcome> {
		return this.session('metadata', 'crossref', async (run) => {
			const dois = this.forCrossref();
			for (const [i, chunk] of inBatches(dois, CHUNK).entries()) {
				if (this.cancelled) return STOPPED;
				const looked = await this.crossref.byDois(chunk, (done) => progress(`Asking Crossref: ${i * CHUNK + done} of ${dois.length}…`));
				await this.keep(run, looked.records);
				this.noteCrossref(looked.records.flatMap((r) => (r.doi ? [r.doi] : [])), looked.unknown);
				await this.commit();
				if (looked.stopped) return looked.stopped.message;
			}
			return null;
		});
	}

	/** A session whose walk is written in the command's own module. */
	private lend(kind: string, source: 'openalex' | 'semanticscholar', collect: (lent: LentSession) => Promise<string | null>): Promise<Outcome> {
		return this.session(kind, source, (run) => collect({ state: this.state, now: () => this.now().getTime(), cancelled: () => this.cancelled, keep: (records) => this.keep(run, records), keepReferences: (lists) => this.keepReferences(run, lists), commit: () => this.commit() }));
	}

	/** The abstracts of the works already listed ("Get the abstracts"); a work asked once is not asked again. */
	abstracts(progress: Progress): Promise<Outcome> {
		return this.lend('abstracts', 'openalex', (lent) => askAbstracts(this.openalex, this.corpus, lent, progress));
	}

	/** The abstracts OpenAlex left, by DOI, asked of Semantic Scholar: the second step of the cascade; a DOI asked once is not asked again. */
	semanticScholarAbstracts(progress: Progress): Promise<Outcome> {
		return this.lend('abstracts-semantic-scholar', 'semanticscholar', (lent) => askSemanticScholar(this.semanticScholar, this.corpus, lent, progress));
	}

	/** The works citing the notes whose reference lists were not asked for yet. */
	private async withoutLists(): Promise<string[]> {
		const asked = await this.files.readCitingReferences(this.pause);
		return citingIds(this.corpus).filter((id) => !asked.has(id));
	}

	async planCitingReferences(): Promise<Plan> {
		const works = (await this.withoutLists()).length;
		return { works, pending: 0, ...listCost(works), remainingUsd: this.remaining, limitUsd: this.limit };
	}

	/** "Get the reference lists of the citing works" (spec 10). */
	citingReferences(progress: Progress): Promise<Outcome> {
		return this.lend('citing-references', 'openalex', async (lent) => askCitingReferences(this.openalex, await this.withoutLists(), lent, progress));
	}

	/** The type and topics of the graph's works ("Get the document types and topics"); a work asked once is not asked again. */
	types(works: WorkFile[], progress: Progress): Promise<Outcome> {
		return this.lend('types', 'openalex', (lent) => askTypes(this.openalex, works, lent, progress));
	}

	/** What the catalogues say of one work, with its free versions: lookups, which cost nothing. */
	completeWork(work: WorkFile): Promise<Outcome> {
		return this.session('details', 'openalex', async (run) => {
			const doi = doiOf(work);
			// A DOI the user corrected is asked as such: the OpenAlex id came with the other one.
			const openalex = doi && correctedDoi(work) ? null : openalexIdOf(work);
			const key = openalex ?? (doi ? `doi:${doi}` : null);
			// Asked once (owner, 2026-11-10): what came is kept in `catalogues/`.
			const askOpenAlex = key !== null && this.state.detailsAt?.[key] === undefined;
			const askCrossref = doi !== null && this.state.crossrefAt[doi] === undefined;
			if (!askOpenAlex && !askCrossref) return 'Already asked: what the catalogues said of this work is kept.';
			const records: CatalogueRecord[] = [];
			let stopped: string | null = null;
			let answered = false;
			if (askOpenAlex) {
				try {
					const details = await this.openalex.details({ ...(openalex ? { openalex } : {}), ...(doi ? { doi } : {}) });
					if (details) records.push({ ...details, target: work.id });
					answered = true;
				} catch (error) {
					stopped = messageOf(error);
				}
			}
			// Said asked once what answered is on disk.
			const told = async (): Promise<void> => {
				if (answered && key) (this.state.detailsAt ??= {})[key] = this.now().getTime();
				await this.commit();
			};
			if (askCrossref && doi && !stopped) {
				const looked = await this.crossref.byDois([doi]);
				records.push(...looked.records);
				await this.keep(run, records);
				this.noteCrossref(looked.records.flatMap((r) => (r.doi ? [r.doi] : [])), looked.unknown);
				await told();
				return looked.stopped?.message ?? null;
			}
			await this.keep(run, records);
			await told();
			return stopped;
		});
	}

	/** Searches Crossref for works without a DOI; only a certain answer counts: same first author, year and title. */
	searchCrossref(works: WorkFile[], progress: Progress): Promise<Outcome> {
		return this.session('search', 'crossref', async (run) => {
			let found: CatalogueRecord[] = [];
			const flush = async (): Promise<void> => {
				await this.keep(run, found);
				found = [];
			};
			for (const [i, work] of works.entries()) {
				if (this.cancelled) {
					await flush();
					return STOPPED;
				}
				progress(`Searching Crossref: ${i} of ${works.length}…`);
				const text = referenceText(this.corpus, work);
				if (!text) continue;
				try {
					const answer = (await this.crossref.search(text)).find((candidate) => certainly(work, candidate));
					if (answer) found.push({ ...answer, target: work.id });
				} catch (error) {
					await flush();
					return messageOf(error);
				}
				if (found.length >= SEARCH_PART) await flush();
			}
			await flush();
			return null;
		});
	}

	/**
	 * What the catalogues said that the corpus in memory does not hold yet, laid again in order:
	 * every part after a rebuild without snapshot (`held` empty), or only those the snapshot did not
	 * hold (an action cut before the snapshot was saved).
	 */
	async replay(held: Record<string, number> | 'all' = {}): Promise<Record<string, FreeLinks>> {
		const links: Record<string, FreeLinks> = {};
		const start = Date.now();
		this.applied = {};
		this.lastReplay = { parts: 0, ms: 0 };
		let laid = false;
		for (const episode of await this.files.listEpisodes()) {
			if (!episode.source || !CATALOGUE_SOURCES.includes(episode.source)) continue;
			if (episode.review?.state === 'undone') continue;
			const parts = await this.files.partsOf(episode.id);
			// A snapshot older than the parts held everything that was then on disk.
			const from = held === 'all' ? parts : Math.min(held[episode.id] ?? 0, parts);
			this.applied[episode.id] = parts;
			if (from >= parts) continue;
			const records = await this.files.readRecords(episode.id, this.pause, from);
			if (records) Object.assign(links, (await applyRecords(this.corpus, records, episode, new Date(episode.ended), this.pause)).links);
			this.lastReplay.parts += parts - from;
			laid = true;
		}
		if (laid) await consolidateGhosts(this.corpus, this.pause);
		this.lastReplay.ms = Date.now() - start;
		return links;
	}

	/** What the last opening laid again, and how long it took: for the checks. */
	lastReplay = { parts: 0, ms: 0 };

	/** An undone episode restored: what it said is laid again. */
	async restore(episode: EpisodeFile): Promise<void> {
		const records = await this.files.readRecords(episode.id, this.pause);
		// Laid under its id, but its counts stay those of the session: nothing new is added.
		if (records) await applyRecords(this.corpus, records, { ...episode, counts: { ...episode.counts } }, new Date(episode.ended), this.pause);
		this.applied[episode.id] = await this.files.partsOf(episode.id);
	}
}

