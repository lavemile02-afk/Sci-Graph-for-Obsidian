import { counts, EpisodeFile, WorkFile } from '../core/model';
import { usableDoi } from '../core/identifiers';
import { displayedText, ranked } from '../core/priority';
import type { CatalogueRecord } from './catalogue';
import type { FreeLinks } from './catalogueApply';
import type { BudgetDay } from './catalogueHttp';
import type { WaitingAction } from './catalogueStatus';

/** What the catalogue actions keep and report: the saved state, the files, a session's progress, outcome and plan, and the DOI a work is asked by. No Obsidian here. */

export interface CatalogueState {
	/** DOI → OpenAlex id; null: OpenAlex does not know this DOI; '': it answered under a DOI written otherwise. */
	dois: Record<string, string | null>;
	/** OpenAlex ids it no longer has (merged, or removed). */
	missing: Record<string, true>;
	/** DOI of a literature note → when its references were asked for. */
	referencesAt: Record<string, number>;
	/** OpenAlex id of a work the notes cite, not asked for yet → the OpenAlex ids of the notes citing it. */
	pendingCited: Record<string, string[]>;
	/** OpenAlex id of a literature note → when the works citing it were listed. */
	citingAt: Record<string, number>;
	/** DOI → when Crossref was asked for it. */
	crossrefAt: Record<string, number>;
	/** DOIs no catalogue knows: damaged by a conversion. */
	refuted: string[];
	openalex?: BudgetDay;
	/** OpenAlex id, or `doi:` and a DOI → when one work's details were asked for ("Complete from catalogues"). */
	detailsAt?: Record<string, number>;
	/** OpenAlex id → when its abstract was asked for ("Get the abstracts"), answered or not. */
	abstractsAt?: Record<string, number>;
	/** DOI → when Semantic Scholar was asked for its abstract ("Get the abstracts from Semantic Scholar"), answered or not. */
	s2AbstractsAt?: Record<string, number>;
	/** OpenAlex id → when its type and topics were asked for ("Get the document types and topics"), answered or not. */
	typesAt?: Record<string, number>;
	/** The action today's budget stopped before its end, until it ends. */
	waitingFor?: WaitingAction;
}

export const emptyState = (): CatalogueState => ({ dois: {}, missing: {}, referencesAt: {}, pendingCited: {}, citingAt: {}, crossrefAt: {}, refuted: [] });

/**
 * A state written before the answers were kept by parts (until 2026-11-09) may say asked what
 * was never kept: of it, only what was learnt with nothing to keep stays, and the rest is asked again.
 */
export function upToDateState(state: Partial<CatalogueState> | null): CatalogueState | null {
	if (!state) return null;
	if (state.pendingCited) return { ...emptyState(), ...state };
	return { ...emptyState(), missing: state.missing ?? {}, refuted: state.refuted ?? [], ...(state.openalex ? { openalex: state.openalex } : {}) };
}

/** The writes throw when they fail: a session stops then, and says so; it never goes on as if kept. */
export interface CatalogueFiles {
	readState(): Promise<CatalogueState | null>;
	writeState(state: CatalogueState): Promise<void>;
	/** One part of an episode's answers, numbered from 0. */
	writePart(episode: string, part: number, records: CatalogueRecord[], pause: () => Promise<void>): Promise<void>;
	writeEpisode(episode: EpisodeFile): Promise<void>;
	/** The records of the parts from `from` on; null when there are none. */
	readRecords(episode: string, pause: () => Promise<void>, from?: number): Promise<CatalogueRecord[] | null>;
	/** How many parts an episode has on disk. */
	partsOf(episode: string): Promise<number>;
	/** The parts of an episode that brought nothing. */
	dropParts(episode: string): Promise<void>;
	listEpisodes(): Promise<EpisodeFile[]>;
	/** The reference lists of the citing works kept so far (spec 10). */
	readCitingReferences(pause: () => Promise<void>): Promise<Map<string, string[]>>;
	/** One episode's lists, written whole. */
	writeCitingReferences(episode: string, lists: ReadonlyMap<string, string[] | null>, pause: () => Promise<void>): Promise<void>;
}

export type Progress = (text: string) => void;

export interface Outcome {
	episode: EpisodeFile | null;
	/** Why it stopped before the end, if it did: a refusal, the network, Stop. What came stays. */
	stopped: string | null;
	/** What went wrong, if something did (a file that could not be written): the session stopped there. */
	failed: string | null;
	requests: number;
	costUsd: number;
	limitUsd: number | null;
	/** Requests sent to Semantic Scholar, when the action asked it (it has no budget: only the count). */
	semanticScholarRequests?: number;
	/** Records received and kept on disk. */
	records: number;
	works: number;
	links: Record<string, FreeLinks>;
	/** Reference lists of citing works kept, if any (spec 10). */
	referenceLists?: number;
}

export interface Plan {
	works: number;
	/** Works an earlier session did not get to, asked first. */
	pending: number;
	requests: number;
	costUsd: number;
	/** What is left of today's free budget, as far as is known. */
	remainingUsd: number | null;
	/** The day's whole free budget, as OpenAlex says it; null until it said. */
	limitUsd: number | null;
}

/** What the service lends the commands that walk through the works in their own module. */
export interface LentSession {
	state: CatalogueState;
	now(): number;
	cancelled(): boolean;
	keep(records: CatalogueRecord[]): Promise<void>;
	/** Keeps reference lists of citing works, apart from every record. */
	keepReferences(lists: ReadonlyMap<string, string[] | null>): Promise<void>;
	/** Writes the state: only once what it says asked is on disk. */
	commit(): Promise<void>;
}

/** A session under way: what was kept of it so far. */
export interface Run {
	episode: EpisodeFile;
	at: Date;
	/** OpenAlex's requests and spending of the day when it started. */
	before: { requests: number; spent: number; semanticScholar: number };
	parts: number;
	records: number;
	/** Whether its file was written: only once it brought something. */
	written: boolean;
	touched: number;
	links: Record<string, FreeLinks>;
	/** The reference lists of citing works this session kept. */
	lists: Map<string, string[] | null>;
}

/**
 * The DOI a catalogue is asked about: the one shown (the user's, when they corrected it).
 * Another DOI the work still holds only matches entries that write it (owner, 2026-11-10).
 */
export function doiOf(work: WorkFile): string | null {
	const shown = usableDoi(displayedText(work.assertions, 'DOI'));
	if (shown && work.external_ids.some((e) => e.scheme === 'doi' && e.value === shown && counts(e))) return shown;
	return work.external_ids.find((e) => e.scheme === 'doi' && counts(e))?.value ?? null;
}

/** The user typed the DOI shown: what a catalogue said under another DOI is not asked by. */
export const correctedDoi = (work: WorkFile): boolean => ranked(work.assertions, 'DOI')[0]?.source === 'user';
