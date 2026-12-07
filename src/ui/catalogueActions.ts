import { App, Events, Modal, Notice, Plugin, requestUrl, WorkspaceLeaf } from 'obsidian';
import { breather } from '../core/cooperative';
import { EpisodeFile, WorkFile } from '../core/model';
import { displayedText } from '../core/priority';
import { COPIES_EPISODE, undoCopies } from '../ingest/copies';
import type { Corpus } from '../ingest/corpus';
import { catalogues, CrossrefCatalogue, OpenAlexCatalogue } from '../sources/catalogue';
import { CATALOGUE_SOURCES } from '../core/vocabulary';
import type { FreeLinks } from '../sources/catalogueApply';
import { CatalogueRecord } from '../sources/catalogue';
import { readCitingReferences, writeCitingReferences } from '../sources/citingReferences';
import { CatalogueService } from '../sources/catalogueService';
import { CatalogueFiles, CatalogueState, Outcome, Plan, upToDateState } from '../sources/catalogueState';
import { CatalogueStatus, shareOfBudget, shareText } from '../sources/catalogueStatus';
import { decide, restoreKept, reviewEpisode, Statement, statementsOf, tallyEpisodes, undoEpisode } from '../sources/episodeReview';
import type { SciGraphStore } from '../core/store';
import { workLabel } from '../format/labels';
import { REVIEW_VIEW, ReviewHost } from '../views/review/reviewView';
import { counted } from '../format/plural';
import type { SciGraphSettings } from './settingsRegistry';
import { vaultFiles } from './vaultFiles';

export interface CatalogueHost {
	settings(): SciGraphSettings;
	changed(episodes?: EpisodeFile[]): void;
	addLinks(links: Record<string, FreeLinks>): void;
	dropLinks(): void;
	/** The works the graph shows now. */
	graphWorks(): Promise<WorkFile[]>;
	/** Every note read again, from nothing kept in the snapshot. */
	readAgain(): void;
	/** New reference lists of citing works are on disk. */
	referencesChanged(): Promise<void>;
}

const BETTER_CITATIONS_READY = 'better-citations:api-ready';

interface BetterCitationsApi {
	setDoiTitleProvider(provider: ((doi: string) => Promise<string | null>) | null): void;
}

/** The sentence-case rule of the interface lints would lowercase a brand name written in a literal. */
const SEMANTIC_SCHOLAR = 'Semantic Scholar';
const SAMPLE = 20;
const STATE_FILE = 'state.json';
/** Never an amount of money (owner, 2026-11-10): a share of the day's free budget. */
const share = (usd: number, limitUsd: number | null): string => shareText(shareOfBudget(usd, limitUsd));

/** What an action brought and cost, for the notice that stays until clicked. */
export function outcomeText(outcome: Outcome): string[] {
	const lines: string[] = [];
	if (outcome.failed) lines.push(`Stopped by an error: ${outcome.failed} What came before it is kept.`);
	else if (outcome.stopped) lines.push(`Stopped: ${outcome.stopped} What came is kept; run the command again to go on.`);
	else lines.push('Done.');
	const counts = outcome.episode?.counts;
	lines.push(counts ? `${counted(outcome.records, 'record')} kept: ${counted(counts.assertions, 'statement')}, ${counted(counts.external_ids, 'identifier')}, ${counted(counts.works_created, 'new work')}.` : outcome.records > 0 ? `${counted(outcome.records, 'record')}, nothing new.` : 'Nothing new.');
	if (outcome.referenceLists) lines.push(`Reference lists of ${counted(outcome.referenceLists, 'citing work')} kept, to draw on the map.`);
	if (outcome.semanticScholarRequests !== undefined) lines.push(`${counted(outcome.semanticScholarRequests, 'Semantic Scholar request')}. Abstracts from Semantic Scholar (semanticscholar.org).`);
	else lines.push(`${counted(outcome.requests, 'OpenAlex request')}${outcome.costUsd > 0 ? `, ${share(outcome.costUsd, outcome.limitUsd)} of today's free OpenAlex budget` : ''}.`);
	return lines;
}

/** What an action will ask for, before it asks. */
class PlanModal extends Modal {
	/** The free note says why the action is free; unless told otherwise, it is OpenAlex's daily budget. */
	constructor(app: App, private readonly heading: string, private readonly what: string, private readonly plan: Plan, private readonly start: () => void, private readonly freeNote = 'This is free: the budget is what OpenAlex allows each day without a key, and no payment is ever asked.') {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle(this.heading);
		contentEl.createEl('p', { text: this.what });
		const { requests, costUsd, remainingUsd, limitUsd } = this.plan;
		const left = remainingUsd === null ? '' : ` Left today: ${shareText(shareOfBudget(remainingUsd, limitUsd)).replace(/^about /, '')}.`;
		contentEl.createEl('p', { text: `About ${counted(requests, 'request')}, ${costUsd > 0 ? `${share(costUsd, limitUsd)} of today's free OpenAlex budget` : 'free'}.${left}`, cls: 'sci-graph-muted' });
		// Said once, here: a share of a budget could read as a price.
		contentEl.createEl('p', { text: this.freeNote, cls: 'sci-graph-muted' });
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Start', cls: 'mod-cta' }).addEventListener('click', () => {
			this.close();
			this.start();
		});
		buttons.createEl('button', { text: 'Not now' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Statements of an episode drawn at random, to judge the whole from a part. */
class StatementsModal extends Modal {
	constructor(app: App, private readonly rows: Statement[], private readonly language: string, private readonly judge: (row: Statement, status: 'established' | 'rejected') => void) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle('A sample of this session');
		const list = contentEl.createDiv({ cls: 'sci-graph-pairs' });
		for (const row of this.rows) {
			const box = list.createDiv({ cls: 'sci-graph-pair' });
			const { assertion, work } = row;
			box.createDiv({ text: workLabel(work, this.language) });
			box.createDiv({ text: `${assertion.predicate}: ${String(assertion.value ?? assertion.object ?? '').slice(0, 200)}`, cls: 'sci-graph-muted' });
			const buttons = box.createDiv({ cls: 'sci-graph-buttons' });
			const choice = (text: string, status: 'established' | 'rejected') => buttons.createEl('button', { text }).addEventListener('click', () => {
				this.judge(row, status);
				box.remove();
			});
			choice('Accept', 'established');
			choice('Reject', 'rejected');
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** The commands, notices and views of the catalogues: Obsidian's side of `sources/`. */
export class CatalogueActions {
	readonly service: CatalogueService;
	private readonly openalex: OpenAlexCatalogue;
	private readonly crossref: CrossrefCatalogue;
	private busy = false;

	constructor(private readonly app: App, private readonly corpus: Corpus, private readonly store: SciGraphStore, private readonly host: CatalogueHost) {
		const made = catalogues(
			(request) => requestUrl(request),
			() => {
				const { contactEmail, openalexSecret } = this.host.settings();
				return { email: contactEmail, apiKey: openalexSecret ? (this.app.secretStorage.getSecret(openalexSecret) ?? '') : '' };
			},
		);
		this.openalex = made.openalex;
		this.crossref = made.crossref;
		const files: CatalogueFiles = {
			readState: async () => upToDateState(await this.store.readCatalogueJson<Partial<CatalogueState>>(STATE_FILE)),
			writeState: (state) => this.store.writeCatalogueTextOrThrow(STATE_FILE, JSON.stringify(state)),
			writePart: (episode, part, records, pause) => this.store.writeResponsePart(episode, part, records, pause),
			writeEpisode: (episode) => this.store.saveEpisodeOrThrow(episode),
			readRecords: (episode, pause, from) => this.store.readResponses<CatalogueRecord>(episode, pause, from),
			partsOf: async (episode) => (await this.store.responseParts(episode)).length,
			dropParts: (episode) => this.store.removeResponses(episode),
			listEpisodes: () => this.store.listEpisodes(),
			readCitingReferences: (pause) => readCitingReferences(vaultFiles(app), pause),
			writeCitingReferences: (episode, lists, pause) => writeCitingReferences(vaultFiles(app), episode, lists, pause),
		};
		this.service = new CatalogueService(corpus, this.openalex, this.crossref, made.semanticScholar, files);
	}

	register(plugin: Plugin): void {
		plugin.addCommand({ id: 'get-references', name: 'Get the references of the literature notes', callback: () => this.askReferences() });
		plugin.addCommand({ id: 'list-citing-works', name: 'List the works citing the literature notes', callback: () => this.askCiting(false) });
		plugin.addCommand({ id: 'get-citing-references', name: 'Get the reference lists of the citing works', callback: () => void this.askCitingReferences() });
		plugin.addCommand({ id: 'get-abstracts', name: 'Get the abstracts', callback: () => this.askAbstracts() });
		plugin.addCommand({ id: 'get-abstracts-semantic-scholar', name: `Get the abstracts from ${SEMANTIC_SCHOLAR}`, callback: () => this.askSemanticScholar() });
		plugin.addCommand({ id: 'get-types-topics', name: 'Get the document types and topics of the works', callback: () => void this.askTypes() });
		plugin.addCommand({ id: 'complete-from-crossref', name: 'Complete the metadata of works from a catalogue', callback: () => this.askCrossref() });
		plugin.addCommand({ id: 'open-review', name: 'Review what sources added', callback: () => void this.open(REVIEW_VIEW) });
		const connect = () => this.betterCitations()?.setDoiTitleProvider((doi) => this.titleOfDoi(doi));
		this.app.workspace.onLayoutReady(connect);
		plugin.registerEvent((this.app.workspace as Events).on(BETTER_CITATIONS_READY, connect));
	}

	/** Not in Obsidian's published API, but how Better Citations offers itself to other plugins. */
	private betterCitations(): BetterCitationsApi | null {
		const { plugins } = this.app as App & { plugins?: { plugins?: Record<string, { api?: Partial<BetterCitationsApi> } | undefined> } };
		const api = plugins?.plugins?.['better-citations']?.api;
		return typeof api?.setDoiTitleProvider === 'function' ? (api as BetterCitationsApi) : null;
	}

	disconnect(): void {
		this.betterCitations()?.setDoiTitleProvider(null);
	}

	/** Better Citations asks for the title of works cited by DOI: what is known, or a lookup that costs nothing. */
	async titleOfDoi(doi: string): Promise<string | null> {
		const [work] = this.corpus.index.withExternalId('doi', doi);
		const known = work ? displayedText(work.assertions, 'title') : '';
		if (known) return known;
		try {
			const record = await this.openalex.details({ doi });
			return typeof record?.values.title === 'string' ? record.values.title : null;
		} catch {
			return null;
		}
	}

	private async open(type: string): Promise<void> {
		const { workspace } = this.app;
		const leaf: WorkspaceLeaf = workspace.getLeavesOfType(type)[0] ?? workspace.getLeaf('tab');
		await leaf.setViewState({ type, active: true });
		await workspace.revealLeaf(leaf);
	}

	askReferences(): void {
		const plan = this.service.planReferences();
		if (plan.works === 0 && plan.pending === 0) {
			new Notice('No literature note with a DOI is left to ask about.');
			return;
		}
		const rest = plan.pending > 0 ? ` First, ${counted(plan.pending, 'cited work or DOI')} an earlier session did not get to.` : '';
		new PlanModal(this.app, 'Get the references', `${counted(plan.works, 'literature note')} with a DOI, their reference lists and the works these cite, from OpenAlex.${rest}`, plan, () => void this.run((p) => this.service.references(p))).open();
	}

	askCiting(refresh: boolean): void {
		const plan = this.service.planCiting(refresh);
		if (plan.works === 0) {
			new Notice('No literature note is known to OpenAlex yet. Get their references first.');
			return;
		}
		new PlanModal(this.app, 'List the works citing your notes', `Every work citing ${counted(plan.works, 'literature note')}, from OpenAlex.`, plan, () => void this.run((p) => this.service.citing(refresh, p))).open();
	}

	private async askCitingReferences(): Promise<void> {
		const plan = await this.service.planCitingReferences();
		if (plan.works === 0) {
			new Notice('No work citing your notes still waits for its reference list. List the citing works first if none is listed yet.');
			return;
		}
		new PlanModal(this.app, 'Get the reference lists of the citing works', `What ${counted(plan.works, 'work')} citing your notes ${plan.works === 1 ? 'cites' : 'cite'}, from OpenAlex. The map draws their links to the works it shows; they are never counted. A stopped run goes on where it stopped when you run the command again.`, plan, () => void this.run((p) => this.service.citingReferences(p))).open();
	}

	private askAbstracts(): void {
		const plan = this.service.planAbstracts();
		if (plan.works === 0) {
			const next = this.service.planSemanticScholar().works;
			new Notice(`Every work known to OpenAlex either shows an abstract or was already asked for it.${next > 0 ? ` ${counted(next, 'work')} with a DOI can still be asked of Semantic Scholar: run Get the abstracts from Semantic Scholar.` : ''}`);
			return;
		}
		new PlanModal(this.app, 'Get the abstracts', `The abstracts of ${counted(plan.works, 'work')} listed in your corpus that show none, from OpenAlex.`, plan, () => void this.run((p) => this.service.abstracts(p))).open();
	}

	private askSemanticScholar(): void {
		const plan = this.service.planSemanticScholar();
		if (plan.works === 0) {
			new Notice(`Every work with a DOI either shows an abstract, still waits for OpenAlex to be asked (run Get the abstracts first), or was already asked of ${SEMANTIC_SCHOLAR}.`);
			return;
		}
		const minutes = Math.ceil((plan.requests * 2) / 60);
		new PlanModal(this.app, 'Get the abstracts from Semantic Scholar', `Abstracts from Semantic Scholar (semanticscholar.org), for ${counted(plan.works, 'work')} with a DOI that show none after OpenAlex. Only DOIs are sent. It answers 500 DOIs a request, one request every two seconds (about ${counted(minutes, 'minute')} at least); if it is busy, the command waits and then stops, and running it again goes on where it stopped.`, plan, () => void this.run((p) => this.service.semanticScholarAbstracts(p)), 'This is free: Semantic Scholar has no budget here, and no key or payment is asked.').open();
	}

	private async askTypes(): Promise<void> {
		const works = await this.host.graphWorks();
		const plan = this.service.planTypes(works);
		if (plan.works === 0) {
			new Notice('Every work of the graph known to OpenAlex either shows its type or was already asked for it.');
			return;
		}
		new PlanModal(this.app, 'Get the document types and topics', `The document type and the topics of ${counted(plan.works, 'work')} of the graph, from OpenAlex. The map then leaves out what is not a publication (peer reviews, errata...). A stopped run goes on where it stopped when you run the command again.`, plan, () => void this.run((p) => this.service.types(works, p))).open();
	}

	private askCrossref(): void {
		const plan = this.service.planCrossref();
		if (plan.works === 0) {
			new Notice('Every work with a DOI was already asked about.');
			return;
		}
		new PlanModal(this.app, 'Complete the metadata', `${counted(plan.works, 'work')} with a DOI, from Crossref. It answers about one request a second.`, plan, () => void this.run((p) => this.service.completeFromCrossref(p))).open();
	}

	// ----- The budget -----

	private renewalTimer: number | null = null;

	/** What the views say of the budget; read from the one module that decides it. */
	status = (): CatalogueStatus => this.service.status();

	/** The views are told again when the budget renews: their line then offers to go on. */
	watchRenewal(): void {
		if (this.renewalTimer !== null) window.clearTimeout(this.renewalTimer);
		this.renewalTimer = null;
		const { renewsAt } = this.status();
		if (renewsAt === null) return;
		this.renewalTimer = window.setTimeout(() => {
			this.renewalTimer = null;
			this.host.changed();
		}, Math.max(1000, renewsAt - Date.now() + 1000));
	}

	stopWatching(): void {
		if (this.renewalTimer !== null) window.clearTimeout(this.renewalTimer);
	}

	/** The banner's Continue: the share was on the button, so no other question. */
	continueWaiting(): void {
		const { action } = this.status();
		if (action === 'references') void this.run((p) => this.service.references(p));
		else if (action === 'citing') void this.run((p) => this.service.citing(false, p));
		else if (action === 'abstracts') void this.run((p) => this.service.abstracts(p));
	}

	/** One work, from its sheet: lookups, without a question. */
	completeWork(work: WorkFile): void {
		void this.run(() => this.service.completeWork(work));
	}

	searchCrossref(works: WorkFile[]): void {
		void this.run((p) => this.service.searchCrossref(works, p));
	}

	private async run(action: (progress: (text: string) => void) => Promise<Outcome>): Promise<void> {
		if (this.busy) {
			new Notice('A catalogue is already being asked.');
			return;
		}
		this.busy = true;
		const message = createFragment();
		const text = message.createSpan({ text: 'Asking the catalogues…' });
		message.appendText(' ');
		message.createEl('a', { text: 'Stop', href: '#' }).addEventListener('click', (event) => {
			event.preventDefault();
			// Not the notice's own click, which would hide it while the action goes on.
			event.stopPropagation();
			this.service.cancel();
			text.setText('Stopping after the request under way…');
		});
		const notice = new Notice(message, 0);
		let lines: string[];
		try {
			const outcome = await action((line) => text.setText(line));
			this.host.addLinks(outcome.links);
			if (outcome.referenceLists) await this.host.referencesChanged();
			if (outcome.failed) console.error('Sci-Graph: a catalogue session stopped on an error:', outcome.failed);
			lines = outcomeText(outcome);
		} catch (error) {
			console.error('Sci-Graph: a catalogue session failed', error);
			lines = [`The session failed: ${error instanceof Error ? error.message : String(error)}`];
		} finally {
			notice.hide();
			this.busy = false;
			this.watchRenewal();
			// The episode's file is written already: what is saved here is what it changed in the works, and the views say where the budget stands.
			this.host.changed();
		}
		// Until a click: a session can end while no one is looking.
		const summary = createFragment();
		for (const line of lines) summary.createDiv({ text: line });
		new Notice(summary, 0);
		this.lastSummary = lines;
	}

	/** The summary of the last session, for the checks. */
	lastSummary: string[] = [];

	// ----- What the views ask -----

	reviewHost(language: () => string): ReviewHost {
		return {
			language,
			episodes: () => this.store.listEpisodes(),
			tallies: (pause) => tallyEpisodes(this.corpus, pause),
			review: async (episode, verdict) => {
				await reviewEpisode(this.corpus, episode, verdict, new Date(), breather());
				this.host.changed([episode]);
			},
			sample: (episode) => void this.openSample(episode, language()),
			undo: async (episode) => {
				if (episode.kind === COPIES_EPISODE) await undoCopies(this.corpus, episode, new Date(), breather());
				else await undoEpisode(this.corpus, episode, new Date(), breather());
				this.host.dropLinks();
				this.host.changed([episode]);
				// Copies its identifiers had shown to be one work are no longer known to be: the notes say again.
				if (episode.source && CATALOGUE_SOURCES.includes(episode.source)) this.host.readAgain();
			},
			restore: async (episode) => {
				restoreKept(this.corpus, episode);
				await this.service.restore(episode);
				this.host.changed([episode]);
			},
		};
	}

	private async openSample(episode: EpisodeFile, language: string): Promise<void> {
		const all = (await statementsOf(this.corpus, episode.id, breather())).filter((s) => s.assertion.status === 'suggested');
		for (let i = all.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[all[i], all[j]] = [all[j] as Statement, all[i] as Statement];
		}
		new StatementsModal(this.app, all.slice(0, SAMPLE), language, (row, status) => {
			decide(this.corpus, row, status);
			this.host.changed();
		}).open();
	}
}
