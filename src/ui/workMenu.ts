import { App, Menu, Notice } from 'obsidian';
import { breather } from '../core/cooperative';
import type { EpisodeFile, WorkFile } from '../core/model';
import { undoMerge } from '../core/merge';
import { workChoice, workLabel } from '../format/labels';
import { undoCopies } from '../ingest/copies';
import type { Corpus } from '../ingest/corpus';
import { Citation, citationsOf, markNotAWork, mergesInto, rejectCitations, separateEntry, Undo, undoCorrection } from '../ingest/corrections';
import { linkNotice } from './linkNotice';
import { PairRow, PairsModal } from './modals';
import { counted } from '../format/plural';
import type { WorkActions } from './workActions';

/** What the menu needs of the plugin. */
export interface WorkMenuHost {
	language(): string;
	openWork(work: WorkFile, event: MouseEvent): void;
	/** Something changed: shown again, and saved, with these episodes. */
	changed(episodes?: EpisodeFile[]): void;
	episode(id: string): Promise<EpisodeFile | null>;
}

/**
 * The right click on a point of the graph (owner, 2026-11-10): what the plugin decided alone
 * about a work can be corrected there in a few clicks, each with its Undo. Every correction is
 * a decision of the user, kept in `works/` or `ghosts/`.
 */
export class WorkMenu {
	constructor(private readonly app: App, private readonly corpus: Corpus, private readonly actions: WorkActions, private readonly host: WorkMenuHost) {}

	private label = (work: WorkFile): string => workLabel(work, this.host.language());

	show(work: WorkFile, event: MouseEvent): void {
		const menu = new Menu();
		menu.addItem((i) => i.setTitle('Edit metadata').setIcon('pencil').onClick(() => this.host.openWork(work, event)));
		menu.addItem((i) => i.setTitle('Merge with…').setIcon('merge').onClick(() => this.actions.pickAnyMerge(work)));
		menu.addItem((i) => i.setTitle('Remove from graph…').setIcon('x-circle').onClick(() => this.remove(work)));
		const merges = mergesInto(this.corpus, work);
		const entries = citationsOf(this.corpus, work).filter((c) => c.reference);
		if (merges.length > 0 || entries.length > 1) menu.addItem((i) => i.setTitle('Split…').setIcon('split').onClick(() => this.split(work)));
		menu.showAtMouseEvent(event);
	}

	/** Said done, with Undo: the correction is taken back exactly. */
	private done(text: string, undo: () => void): void {
		this.host.changed(this.corpus.finishEpisodes());
		linkNotice(text, 'Undo', () => {
			undo();
			this.host.changed(this.corpus.finishEpisodes());
		});
	}

	private citationText(citation: Citation): string {
		const by = workChoice(citation.from, this.host.language());
		if (citation.reference) return `${by}: "${citation.reference.anchor.exact.slice(0, 160)}"`;
		return `${by}, according to ${citation.assertion.source}`;
	}

	/** Not a real work (an entry misread), or a citation that is wrong: the user chooses. */
	private remove(work: WorkFile): void {
		const citations = citationsOf(this.corpus, work);
		const rows: PairRow[] = [];
		if (!work.note) {
			rows.push({
				title: 'This is not a work',
				detail: `An entry misread, a heading, a fragment: every citation of it is rejected (${counted(citations.length, 'citation')}), and it leaves the graph for good.`,
				actions: [{ label: 'Not a work', run: () => this.notAWork(work) }],
			});
		}
		if (citations.length > 1) {
			rows.push({ title: 'Reject all its citations', detail: 'It stays a work, cited by nothing; a ghost note cited by nothing leaves the graph.', actions: [{ label: 'Reject all', run: () => this.reject(work, citations) }] });
		}
		for (const citation of citations) {
			rows.push({ title: 'This citation is wrong', detail: this.citationText(citation), actions: [{ label: 'Reject', run: () => this.reject(work, [citation]) }] });
		}
		new PairsModal(this.app, `Remove ${this.label(work)} from the graph`, rows, citations.length === 0 ? 'Nothing cites this work.' : '').open();
	}

	private notAWork(work: WorkFile): void {
		const undo = markNotAWork(this.corpus, work);
		this.done(`${this.label(work)} is not a work any more.`, () => undoCorrection(this.corpus, undo));
	}

	private reject(work: WorkFile, citations: Citation[]): void {
		const undo: Undo = rejectCitations(this.corpus, citations);
		this.done(`${counted(citations.length, 'citation')} of ${this.label(work)} rejected.`, () => undoCorrection(this.corpus, undo));
	}

	/** A merge made by mistake, by the user or by the plugin, taken back. */
	private split(work: WorkFile): void {
		const rows: PairRow[] = [];
		for (const { copy, episode, label } of mergesInto(this.corpus, work)) {
			rows.push({
				title: workChoice(copy, this.host.language()),
				detail: label === 'copy' ? 'Merged as a copy of this work.' : 'Merged into this work by hand.',
				actions: [{ label: 'Split', run: () => void this.splitMerge(work, copy, episode, label) }],
			});
		}
		const entries = citationsOf(this.corpus, work).filter((c) => c.reference);
		if (entries.length > 1) {
			for (const citation of entries) {
				rows.push({ title: 'This entry is another work', detail: this.citationText(citation), actions: [{ label: 'Separate', run: () => this.separate(work, citation) }] });
			}
		}
		new PairsModal(this.app, `Split ${this.label(work)}`, rows, 'Each split is kept: the works are never merged again, whatever is read again.').open();
	}

	private async splitMerge(work: WorkFile, copy: WorkFile, episodeId: string | null, label: 'copy' | 'merge'): Promise<void> {
		const episode = episodeId && label === 'copy' ? await this.host.episode(episodeId) : null;
		if (episode) {
			await undoCopies(this.corpus, episode, new Date(), breather(), copy.id);
			this.host.changed([episode, ...this.corpus.finishEpisodes()]);
		} else {
			undoMerge(copy, work);
			for (const w of [copy, work]) {
				this.corpus.index.put(w);
				this.corpus.touch(w);
			}
			this.host.changed(this.corpus.finishEpisodes());
		}
		new Notice(`${this.label(copy)} is a work of its own again.`);
	}

	private separate(work: WorkFile, citation: Citation): void {
		const result = separateEntry(this.corpus, work, citation);
		if (!result) return;
		this.done(`The entry is now ${this.label(result.ghost)}.`, () => undoCorrection(this.corpus, result.undo));
	}
}
