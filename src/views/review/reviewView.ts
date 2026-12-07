import { ItemView, WorkspaceLeaf } from 'obsidian';
import { breather } from '../../core/cooperative';
import type { EpisodeFile } from '../../core/model';
import { sourceLabel } from '../../core/vocabulary';
import type { ValueRow, WorkRows } from '../../core/sheetViews';
import { EpisodeTally } from '../../sources/episodeReview';
import { renderGroups, renderProposals, type ProposalLine } from './valueRows';

export const REVIEW_VIEW = 'sci-graph-review';

/** What the review asks of the plugin. */
export interface ReviewHost {
	language(): string;
	episodes(): Promise<EpisodeFile[]>;
	tallies(pause: () => Promise<void>): Promise<Map<string, EpisodeTally>>;
	review(episode: EpisodeFile, verdict: 'accepted' | 'rejected'): Promise<void>;
	sample(episode: EpisodeFile): void;
	undo(episode: EpisodeFile): Promise<void>;
	restore(episode: EpisodeFile): Promise<void>;
	/** What a kind of episode says of itself beyond its counts, and what more can be done with it. */
	extra?(episode: EpisodeFile): EpisodeExtra | null;
	/** The values of an extraction, all of them or a sample of what is still to decide, with their quotes in their passages. */
	values?(episode: EpisodeFile, sample: boolean): Promise<WorkRows[]>;
	decideValue?(row: ValueRow, status: 'established' | 'rejected'): Promise<void>;
	openQuote?(row: ValueRow, event: MouseEvent): void;
	/** The concepts the free labels of the sheets call for, and their decision. */
	proposals?(): ProposalLine[];
	decideProposal?(key: string, verdict: 'accepted' | 'rejected'): Promise<void>;
}

export interface EpisodeExtra {
	lines: string[];
	actions: { label: string; run: () => Promise<void> | void }[];
}

const NAMES: Record<string, string> = {
	references: 'References of the literature notes',
	citing: 'Works citing the literature notes',
	metadata: 'Metadata of works',
	details: 'Details of one work',
	search: 'Search for works without a DOI',
	'merge-copies': 'Merge of copies',
	'import-bibliography-file': 'Import of a bibliography file',
	extraction: 'Extraction of sections by an agent',
	received: 'Received works',
};

const EMPTY: EpisodeTally = { suggested: 0, established: 0, rejected: 0, superseded: 0 };

/** Sessions of the sources, the latest first, each reviewed or undone as a whole (decision 18). */
export class ReviewView extends ItemView {
	private token = 0;
	/** The values open under an episode: kept across renders, so that a sample does not change under a decision. */
	private readonly shown = new Map<string, { mode: 'sample' | 'all'; groups: WorkRows[] }>();

	constructor(leaf: WorkspaceLeaf, private readonly host: ReviewHost) {
		super(leaf);
	}

	getViewType(): string {
		return REVIEW_VIEW;
	}

	getDisplayText(): string {
		return 'Review of sources';
	}

	getIcon(): string {
		return 'list-checks';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('sci-graph-review');
		await this.render();
	}

	/** Reviewed by the whole: only what a source added and nothing the user wrote can be judged. */
	private reviewable = (episode: EpisodeFile): boolean => episode.source !== null && episode.source !== 'user' && episode.review?.state !== 'undone';

	async render(): Promise<void> {
		const token = ++this.token;
		const episodes = (await this.host.episodes()).reverse();
		const tallies = await this.host.tallies(breather());
		if (token !== this.token) return;
		const el = this.contentEl;
		el.empty();
		el.createEl('h4', { text: 'Review of sources' });
		if (episodes.length === 0) {
			el.createEl('p', { text: 'Nothing was added by a source yet.', cls: 'sci-graph-empty' });
			return;
		}
		if (this.host.decideProposal) renderProposals(el, this.host.proposals?.() ?? [], (key, verdict) => this.host.decideProposal?.(key, verdict) ?? Promise.resolve());
		for (const episode of episodes) this.renderEpisode(el, episode, tallies.get(episode.id) ?? EMPTY);
	}

	private renderEpisode(el: HTMLElement, episode: EpisodeFile, tally: EpisodeTally): void {
		const box = el.createDiv({ cls: 'sci-graph-episode' });
		const name = NAMES[episode.kind ?? ''] ?? (episode.source ? sourceLabel(episode.source, this.host.language()) : (episode.kind ?? 'Session'));
		box.createDiv({ text: name, cls: 'sci-graph-episode-name' });
		const source = episode.source ? sourceLabel(episode.source, this.host.language()) : 'Several sources';
		box.createDiv({ text: `${source} · ${new Date(episode.ended).toLocaleString()}`, cls: 'sci-graph-muted' });
		const { assertions, external_ids: ids, works_created: created, skipped_duplicates: repeated, skipped_rejected: refused } = episode.counts;
		if (episode.kind !== 'extraction') box.createDiv({ text: `${assertions} statements, ${ids} identifiers, ${created} new works; ${repeated} already known, ${refused} refused earlier.`, cls: 'sci-graph-muted' });
		box.createDiv({ text: `Now: ${tally.suggested} suggested, ${tally.established} established, ${tally.rejected} rejected.`, cls: 'sci-graph-muted' });
		const extra = this.host.extra?.(episode);
		for (const line of extra?.lines ?? []) box.createDiv({ text: line, cls: 'sci-graph-muted' });
		if (episode.review) box.createDiv({ text: `${episode.review.state[0]?.toUpperCase() ?? ''}${episode.review.state.slice(1)} on ${new Date(episode.review.at).toLocaleDateString()}.` });
		const values = this.host.values !== undefined && episode.kind === 'extraction';
		const buttons = box.createDiv({ cls: 'sci-graph-buttons' });
		const action = (text: string, run: () => Promise<void> | void) => {
			const button = buttons.createEl('button', { text });
			button.addEventListener('click', () => {
				button.disabled = true;
				void Promise.resolve(run()).finally(() => this.render());
			});
		};
		if (this.reviewable(episode)) {
			if (tally.suggested > 0) {
				action('Accept all', () => this.host.review(episode, 'accepted'));
				action('Reject all', () => this.host.review(episode, 'rejected'));
				action('Review a sample', () => (values ? this.toggle(episode, 'sample') : this.host.sample(episode)));
			}
			action('Undo', () => this.host.undo(episode));
		} else if (episode.review?.state === 'undone') action('Restore', () => this.host.restore(episode));
		if (values) action(this.shown.get(episode.id)?.mode === 'all' ? 'Hide the values' : 'Show the values', () => this.toggle(episode, 'all'));
		for (const { label, run } of extra?.actions ?? []) action(label, run);
		const open = this.shown.get(episode.id);
		if (open) {
			renderGroups(box, open.groups, {
				decide: (row, status) => {
					row.status = status;
					void this.host.decideValue?.(row, status);
				},
				open: (row, event) => this.host.openQuote?.(row, event),
			});
		}
	}

	/** Opens the values of an episode under it, or closes them when they are open in that way already. */
	private async toggle(episode: EpisodeFile, mode: 'sample' | 'all'): Promise<void> {
		if (this.shown.get(episode.id)?.mode === mode) this.shown.delete(episode.id);
		else this.shown.set(episode.id, { mode, groups: (await this.host.values?.(episode, mode === 'sample')) ?? [] });
	}
}
