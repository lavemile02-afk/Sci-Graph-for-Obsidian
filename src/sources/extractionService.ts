import { breather } from '../core/cooperative';
import { refusalFile, validateExtractionText, type ExtractionContext } from '../core/extraction';
import type { GraphIndex } from '../core/graphIndex';
import { hashText } from '../core/indexFiles';
import { EXTRACTION_KIND, fillEpisode, followRedirects, inboxRefusal, startEpisode, storesNothing, unsupportedKind } from '../core/inbox';
import { randomToken } from '../core/ids';
import type { SentenceRange } from '../core/sentences';
import { acceptProposal } from '../core/conceptProposals';
import { counts, SCHEMA_VERSION, type EpisodeFile } from '../core/model';
import { decideValue, extractionSummary, markReviewed, restoreSheetEpisode, tallyValues, undoSheetEpisode, valuesOfEpisode, type UndoneValue } from '../core/sheetReview';
import { groupValues, sampleOf, type WorkRows } from '../core/sheetViews';
import { acceptEpisode, applyExtraction, proposedConcepts, reanchor, rejectEpisode, type ConceptProposal, type Sheet, type WorkText } from '../core/sheets';
import type { SciGraphStore } from '../core/store';
import { NoteCuts, type NoteSource } from '../ingest/noteCuts';
import { passagesOf } from '../ingest/passages';
import { sectionsOf } from '../ingest/sections';
import type { EpisodeTally } from './episodeReview';

/**
 * The extraction sheets and what feeds them (extraction spec 3 to 5): the files agents leave in the inbox are
 * checked against the current sections of the notes and stored as one episode, the sheets are kept in
 * `sheets/<work>.json`, reviewed by episode, and re-anchored when a note changes. No Obsidian here: the plugin
 * gives the notes through `NoteSource` and decides when to look at the inbox.
 */

export interface ExtractionHost {
	index: GraphIndex;
	notes: NoteSource;
	/** The Trust setting of a source. */
	trusted(source: string): boolean;
	/** The passage size of the map's model: anchors name the passage that holds their quote. */
	passageWords(): Promise<number>;
	now(): Date;
	random(): number;
	/** The views show it again. */
	changed(): void;
}

export class ExtractionService {
	readonly sheets = new Map<string, Sheet>();
	readonly cuts: NoteCuts;
	private readonly dirty = new Set<string>();
	private readonly gone = new Set<string>();
	private readonly seen = new Map<string, string>();
	private readonly listeners: (() => void)[] = [];
	private proposed: ConceptProposal[] | null = null;
	private refused = new Set<string>();
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly store: SciGraphStore, private readonly host: ExtractionHost, private readonly pause: () => Promise<void> = breather(25)) {
		this.cuts = new NoteCuts(host.notes, pause);
	}

	/** Called when the sheets changed: the files of `index/` and the proposals follow. */
	onSheetsChanged(listener: () => void): void {
		this.listeners.push(listener);
	}

	async load(): Promise<void> {
		this.sheets.clear();
		for (const sheet of await this.store.loadSheets()) this.sheets.set(sheet.work, sheet);
		this.refused = new Set(await this.store.loadConceptRefusals());
		this.proposed = null;
	}

	/** Concepts the free labels of the sheets call for (extraction spec 3.4); the review of them is in the review view. */
	proposals(): ConceptProposal[] {
		this.proposed ??= proposedConcepts(this.sheets.values(), [...this.host.index.entities.concept.values()].map((c) => c.label), this.refused);
		return this.proposed;
	}

	private touch(works: Iterable<string>): void {
		for (const work of works) {
			if (this.sheets.has(work)) {
				this.dirty.add(work);
				this.gone.delete(work);
			} else {
				this.gone.add(work);
				this.dirty.delete(work);
			}
		}
		this.proposed = null;
		for (const listener of this.listeners) listener();
	}

	/** Writes the sheets that changed, and removes those that left; false if one could not be written (it waits for the next saving). */
	async saveSheets(): Promise<boolean> {
		const writing = [...this.dirty];
		const removing = [...this.gone];
		this.dirty.clear();
		this.gone.clear();
		let saved = true;
		for (const work of writing) {
			const sheet = this.sheets.get(work);
			if (sheet && !(await this.store.saveSheet(sheet))) {
				this.dirty.add(work);
				saved = false;
			}
			await this.pause();
		}
		for (const work of removing) await this.store.removeSheet(work);
		return saved;
	}

	// ----- The inbox -----

	/** One pass over the inbox: each new or changed file is checked and stored or refused. Passes follow each other. */
	pollInbox(): Promise<number> {
		const run = this.queue.then(() => this.pass());
		this.queue = run.catch(() => undefined);
		return run;
	}

	private async pass(): Promise<number> {
		const names = await this.store.inboxFiles();
		let done = 0;
		for (const name of [...this.seen.keys()]) if (!names.includes(name)) this.seen.delete(name);
		for (const name of names) {
			const signature = (await this.store.inboxSignature(name)) ?? hashText(await this.store.readInboxText(name));
			if (this.seen.get(name) === signature) continue;
			try {
				await this.processFile(name);
			} catch (error) {
				console.error(`Sci-Graph: could not read ${name} from the inbox`, error);
			}
			this.seen.set(name, (await this.store.inboxSignature(name)) ?? signature);
			done++;
		}
		return done;
	}

	/** What a file is checked against: the sections of the notes as they are, and what the corpus knows. */
	private async context(): Promise<ExtractionContext> {
		const { index } = this.host;
		const sections = new Map<string, { work: string; text: string; sentences: SentenceRange[] }>();
		const current = new Map<string, Set<string>>();
		for (const note of this.host.notes.notes()) {
			const ids = current.get(note.work) ?? new Set<string>();
			for (const s of await this.cuts.sections(note)) {
				sections.set(s.id, { work: note.work, text: s.text, sentences: s.sentences });
				ids.add(s.id);
			}
			current.set(note.work, ids);
		}
		const staleSections = new Map<string, ReadonlySet<string>>();
		for (const [work, sheet] of this.sheets) {
			const stale = Object.keys(sheet.sections).filter((id) => !current.get(work)?.has(id));
			if (stale.length > 0) staleSections.set(work, new Set(stale));
		}
		const references = new Map<string, ReadonlySet<string>>();
		for (const work of current.keys()) references.set(work, new Set((index.works.get(work)?.references ?? []).filter((r) => !r.orphaned).map((r) => r.id)));
		const topics = new Set<string>();
		for (const work of index.works.values()) for (const a of work.assertions) if (a.predicate === 'about' && counts(a) && a.object?.startsWith('topic:')) topics.add(a.object.slice(6));
		return { sections, staleSections, works: new Set(current.keys()), references, concepts: new Set(index.entities.concept.keys()), topics };
	}

	/** The text of the works an extraction is laid on: the body now, the sections and passages cut from it. */
	private async textsOf(works: Set<string>): Promise<Map<string, WorkText>> {
		const words = await this.host.passageWords();
		const out = new Map<string, WorkText>();
		const notes = new Map(this.host.notes.notes().map((n) => [n.work, n]));
		for (const work of works) {
			const note = notes.get(work);
			const body = note ? await this.host.notes.body(note.path) : null;
			if (body !== null) out.set(work, { body, sections: sectionsOf(body), passages: passagesOf(body, words) });
			await this.pause();
		}
		return out;
	}

	private async processFile(name: string): Promise<void> {
		const raw = await this.store.readInboxText(name);
		const now = this.host.now();
		const wrong = unsupportedKind(raw);
		if (wrong) {
			await this.store.writeRefusal(name, inboxRefusal(name, [wrong], now));
			return;
		}
		const result = validateExtractionText(followRedirects(raw, (id) => this.host.index.resolve(id)?.id ?? id), await this.context());
		if (result.refusedWholeFile || storesNothing(result)) {
			await this.store.writeRefusal(name, { ...refusalFile(name, result, now), whole_file: true });
			return;
		}
		// A file already laid is still here because a sheet could not be written (or the window closed): it is laid
		// again under the same episode, only on the works whose sheet holds none of its values.
		const hash = hashText(raw);
		const earlier = (await this.store.loadEpisodesOfKind(EXTRACTION_KIND)).find((e) => e.file_hash === hash && e.review?.state !== 'undone');
		const episode = earlier ?? startEpisode(now, () => this.host.random());
		const laid = new Set(valuesOfEpisode(this.sheets.values(), episode.id).map((p) => p.work));
		const missing = { sections: result.accepted.sections.filter((s) => !laid.has(s.work)), works: result.accepted.works.filter((w) => !laid.has(w.work)) };
		const texts = await this.textsOf(new Set([...missing.sections.map((s) => s.work), ...missing.works.map((w) => w.work)]));
		const taken = (): string => `x-${randomToken(6, () => this.host.random())}`;
		applyExtraction(this.sheets, missing, episode.id, { workText: (work) => texts.get(work), trusted: (source) => this.host.trusted(source), now: () => this.host.now(), newId: taken });
		const stored = fillEpisode(episode, this.sheets.values(), raw, now);
		if (stored.additions.length === 0) {
			// The notes changed between the check and the laying: nothing was stored, so there is no episode.
			const error = { code: 'stale-section' as const, path: 'sections', message: 'The notes changed while the file was read: nothing was stored.' };
			await this.store.writeRefusal(name, inboxRefusal(name, [error], now));
			return;
		}
		this.touch(stored.additions.map((a) => a.work));
		// The sheets and the episode are written before the file leaves the inbox: a failure leaves the file to be read again.
		const saved = await this.saveSheets();
		await this.store.saveEpisodeOrThrow(stored);
		if (saved) await this.store.removeInboxFile(name);
		const refusal = refusalFile(name, result, now);
		// A second failure is said next to the file: the first may have been a passing lock.
		if (earlier && !saved) refusal.errors.push(...[...this.dirty].map((work) => ({ code: 'unwritable-sheet' as const, path: `sheets/${work}.json`, message: 'The sheet cannot be written: the file stays in the inbox until it is.' })));
		if (refusal.errors.length > 0 || result.warnings.length > 0) await this.store.writeRefusal(name, refusal);
		else await this.store.removeRefusal(name);
		this.host.changed();
	}

	// ----- Received works -----

	/** The sheets a package of works filled (send spec 3.4): kept like an agent's, to be reviewed by their episode. */
	async receive(sheets: readonly Sheet[], episode: EpisodeFile): Promise<void> {
		for (const sheet of sheets) this.sheets.set(sheet.work, sheet);
		const stored = fillEpisode(episode, sheets, '', this.host.now());
		this.touch(sheets.map((s) => s.work));
		await this.saveSheets();
		await this.store.saveEpisodeOrThrow(stored);
		this.host.changed();
	}

	// ----- A note changed -----

	/** A literature note was read again: its sheet follows the new sections (extraction spec 5.3). */
	/** True when the sheet of the work changed with its note. */
	async noteRead(work: string, body: string): Promise<boolean> {
		const sheet = this.sheets.get(work);
		if (!sheet) return false;
		const next = reanchor(sheet, { body, sections: sectionsOf(body), passages: passagesOf(body, await this.host.passageWords()) }).sheet;
		if (JSON.stringify(next) === JSON.stringify(sheet)) return false;
		this.sheets.set(work, next);
		this.touch([work]);
		await this.saveSheets();
		return true;
	}

	// ----- Review -----

	isExtraction = (episode: EpisodeFile): boolean => episode.kind === 'extraction';

	tallies(into: Map<string, EpisodeTally>): Map<string, EpisodeTally> {
		for (const [episode, tally] of tallyValues(this.sheets.values())) into.set(episode, tally);
		return into;
	}

	summary(episode: EpisodeFile): string {
		return extractionSummary(this.sheets.values(), episode);
	}

	async review(episode: EpisodeFile, verdict: 'accepted' | 'rejected'): Promise<void> {
		const sheets = [...this.sheets.values()];
		if (verdict === 'accepted') acceptEpisode(sheets, episode.id);
		else rejectEpisode(sheets, episode.id);
		markReviewed(episode, verdict, this.host.now());
		this.touch(valuesOfEpisode(sheets, episode.id).map((p) => p.work));
		await this.finish(episode);
	}

	/** Takes the values out; they stay in the episode's `undone`, so that restoring is possible. */
	async undo(episode: EpisodeFile): Promise<void> {
		const undone = undoSheetEpisode(this.sheets, episode.id, this.host.trusted('agent'));
		episode.undone = undone;
		markReviewed(episode, 'undone', this.host.now());
		this.touch(undone.map((u) => u.work));
		await this.finish(episode);
	}

	async restore(episode: EpisodeFile): Promise<void> {
		this.touch(restoreSheetEpisode(this.sheets, (episode.undone ?? []) as UndoneValue[]));
		episode.undone = null;
		episode.review = null;
		await this.finish(episode);
	}

	/** The values of an episode for the review, with their quotes in their passages: all of them, or a sample of sections still to decide. */
	async rows(episode: EpisodeFile, sample: { count: number; random: () => number } | null, workLabel: (work: string) => string): Promise<WorkRows[]> {
		const placed = valuesOfEpisode(this.sheets.values(), episode.id);
		const chosen = sample ? sampleOf(placed, sample.count, sample.random) : placed;
		const passages = new Map<string, Map<string, string>>();
		const words = await this.host.passageWords();
		const notes = new Map(this.host.notes.notes().map((n) => [n.work, n]));
		for (const work of new Set(chosen.map((p) => p.work))) {
			const note = notes.get(work);
			passages.set(work, new Map(note ? (await this.cuts.passages(note, words)).map((p) => [p.id, p.text]) : []));
		}
		return groupValues(chosen, {
			workLabel,
			sectionPath: (work, section) => this.sheets.get(work)?.sections[section]?.path ?? '',
			referenceText: (work, reference) => this.host.index.works.get(work)?.references.find((r) => r.id === reference)?.anchor.exact ?? null,
			passageText: (work, passage) => passages.get(work)?.get(passage) ?? null,
		});
	}

	/** One value accepted or rejected on its own (format spec 6.2). */
	async decide(id: string, status: 'established' | 'rejected'): Promise<void> {
		const work = decideValue(this.sheets.values(), id, status);
		if (work === null) return;
		this.touch([work]);
		await this.saveSheets();
		this.host.changed();
	}

	// ----- Proposed concepts -----

	/** Makes the concept, without a note, and links the entities that carried its label (extraction spec 3.4). */
	async acceptProposal(key: string): Promise<void> {
		const proposal = this.proposals().find((p) => p.key === key);
		if (!proposal) return;
		const accepted = acceptProposal(this.sheets, proposal);
		const concepts = this.host.index.entities.concept;
		if (!concepts.has(accepted.id)) concepts.set(accepted.id, accepted.entity);
		await this.store.saveEntities({ schema_version: SCHEMA_VERSION, kind: 'concept', entities: Object.fromEntries(concepts) });
		this.touch(accepted.works);
		await this.saveSheets();
		this.host.changed();
	}

	/** A refused proposal does not come back, even when more works carry the label. */
	async refuseProposal(key: string): Promise<void> {
		this.refused.add(key);
		this.proposed = null;
		await this.store.saveConceptRefusals([...this.refused]);
		this.host.changed();
	}

	private async finish(episode: EpisodeFile): Promise<void> {
		await this.saveSheets();
		await this.store.saveEpisodeOrThrow(episode);
		this.host.changed();
	}
}
