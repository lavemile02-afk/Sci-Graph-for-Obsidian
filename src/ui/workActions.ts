import { App, Notice, normalizePath, requestUrl, stringifyYaml, TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import { breather } from '../core/cooperative';
import { WORK_PREFIX } from '../core/graphIndex';
import { mergeWorks, undoMerge } from '../core/merge';
import { EpisodeFile, timestamp, WorkFile } from '../core/model';
import { SciGraphStore } from '../core/store';
import { workChoice, workLabel } from '../format/labels';
import type { Corpus } from '../ingest/corpus';
import { COPIES_EPISODE, CopyGroup, findCopiesSoftly, findProbableCopies, keepFirst, mergeCopies, mostReadWord, undoCopies } from '../ingest/copies';
import { findDuplicates } from '../ingest/duplicates';
import { confirmCitations, isNotAWork } from '../ingest/corrections';
import { fileNameOf, firstFolderOf, holdersOfDoi, newNoteText, noteFrontmatter, setUserText } from '../ingest/ghostActions';
import { findAuthorlessLikes } from '../ingest/likeWorks';
import { attachGhostTo, Attachment, ghostCandidates, undoAttachment } from '../ingest/integration';
import { applyMigration, planIsEmpty, planMigration } from '../ingest/keyMigration';
import { vaultWorkOf } from '../ingest/matching';
import { applyTransfer, transferPlan, TransferRow } from '../ingest/transfer';
import { linkNotice } from './linkNotice';
import { ConfirmModal, CopiesModal, MigrationModal, NotePlan, PairRow, PairsModal, TransferModal } from './modals';
import type { FreeLinks } from '../sources/catalogueApply';
import { counted } from '../format/plural';
import type { SciGraphSettings } from './settingsRegistry';
import { WorkPicker } from './workPicker';

export interface ActionsHost {
	settings(): SciGraphSettings;
	/** Something changed: shown again, and saved. */
	changed(episodes?: EpisodeFile[]): void;
	/** A note read again, after an attachment was taken back. */
	readAgain(path: string): void;
	notesInScope(): TFile[];
}


/** A list this long is read from its start: the likeliest come first. */
const SHOWN_PROPOSALS = 300;

/** What the user does to works: Obsidian's side of the integration, import and migration. */
export class WorkActions {
	/** Attachments whose metadata were not transferred yet: the sheet offers them. */
	readonly pendingTransfers = new Map<string, Attachment>();
	private links: Record<string, FreeLinks> = {};

	constructor(
		private readonly app: App,
		private readonly corpus: Corpus,
		private readonly store: SciGraphStore,
		private readonly host: ActionsHost,
	) {}

	private get language(): string {
		return this.host.settings().labelLanguage;
	}

	private label(work: WorkFile): string {
		return workLabel(work, this.language);
	}

	// ----- Notes -----

	private fileOf(path: string): TFile | null {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? file : null;
	}

	/** The literature folder; for a query, the first folder holding its notes; otherwise where Obsidian puts new notes. */
	private targetFolder(): string {
		const setting = this.host.settings().literatureQuery.trim().replace(/\/+$/, '');
		if (setting && this.app.vault.getAbstractFileByPath(setting) instanceof TFolder) return setting;
		const first = setting ? firstFolderOf(this.host.notesInScope().map((f) => f.path)) : '';
		if (first) return first;
		const parent = this.app.fileManager.getNewFileParent('').path;
		return parent === '/' ? '' : parent;
	}

	folderLabel(): string {
		return this.targetFolder() || 'the vault';
	}

	async createNote(work: WorkFile, leaf: WorkspaceLeaf): Promise<void> {
		try {
			const folder = this.targetFolder();
			const base = fileNameOf(this.label(work)) || 'Untitled work';
			const at = (suffix: string) => normalizePath(`${folder ? `${folder}/` : ''}${base}${suffix}.md`);
			let path = at('');
			for (let n = 2; this.app.vault.getAbstractFileByPath(path); n++) path = at(` (${n})`);
			const file = await this.app.vault.create(path, newNoteText(stringifyYaml(noteFrontmatter(work)), work.user_text));
			this.corpus.attach(work, file.path);
			// Its body has it now: kept in both, it would be two texts to keep alike.
			setUserText(this.corpus, work, '');
			this.host.changed();
			await leaf.openFile(file, { active: true });
			new Notice(`Created "${file.basename}".`);
		} catch (error) {
			new Notice(`The note could not be created: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Downloads a free PDF in the vault; a link that is not one opens in the browser. */
	async download(work: WorkFile, url: string): Promise<void> {
		try {
			const response = await requestUrl({ url, throw: false });
			const start = String.fromCharCode(...new Uint8Array(response.arrayBuffer.slice(0, 5)));
			if (response.status >= 400 || start !== '%PDF-') {
				window.open(url);
				new Notice('This free version is a web page, not a PDF: it was opened in your browser.');
				return;
			}
			const name = `${fileNameOf(this.label(work)) || 'work'}.pdf`;
			const file = await this.app.vault.createBinary(await this.app.fileManager.getAvailablePathForAttachment(name), response.arrayBuffer);
			new Notice(`PDF saved: ${file.path}`);
		} catch (error) {
			new Notice(`The PDF could not be downloaded: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	// ----- Attaching a ghost to its note -----

	/** Ghosts attached automatically while notes were read: Undo, and the transfer. */
	offerAttachments(): void {
		const attachments = this.corpus.attachments.splice(0);
		for (const attachment of attachments) {
			this.pendingTransfers.set(attachment.path, attachment);
			this.notifyAttached(attachment);
		}
		// A preview for each of many notes would stop the user: they stay on the sheet.
		const [only] = attachments;
		if (only && attachments.length === 1) this.openTransfer(only.path);
	}

	private notifyAttached(attachment: Attachment): void {
		linkNotice('Attached to its ghost note.', 'Undo', () => this.undo(attachment));
	}

	private undo(attachment: Attachment): void {
		this.pendingTransfers.delete(attachment.path);
		undoAttachment(this.corpus, attachment);
		this.host.changed();
		this.host.readAgain(attachment.path);
	}

	openTransfer(path: string): void {
		const attachment = this.pendingTransfers.get(path);
		const file = this.fileOf(path);
		if (!attachment || !file) return;
		const rows = transferPlan(attachment.values, this.app.metadataCache.getFileCache(file)?.frontmatter ?? null);
		if (rows.length === 0) {
			this.pendingTransfers.delete(path);
			this.host.changed();
			return;
		}
		new TransferModal(this.app, file.basename, rows, (chosen) => void this.writeTransfer(file, chosen)).open();
	}

	/** Only by this user's action, and only what the preview says. */
	private async writeTransfer(file: TFile, rows: TransferRow[]): Promise<void> {
		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => applyTransfer(frontmatter, rows));
		this.pendingTransfers.delete(file.path);
		this.host.changed();
	}

	attach(note: WorkFile, ghost: WorkFile): void {
		const attachment = attachGhostTo(this.corpus, note, ghost);
		if (!attachment) return;
		this.pendingTransfers.set(attachment.path, attachment);
		this.notifyAttached(attachment);
		this.host.changed();
		this.openTransfer(attachment.path);
	}

	refuse(note: WorkFile, ghost: WorkFile): void {
		if (note.note) this.corpus.refuseGhost(note.note, ghost.id);
		this.host.changed();
	}

	candidatesOf = (note: WorkFile) => ghostCandidates(this.corpus.index, note);

	/** The ghost view's "This work is in my vault". */
	pickNoteFor(ghost: WorkFile): void {
		const notes = [...this.corpus.index.works.values()].filter((w) => w.note && !w.redirect);
		new WorkPicker(this.app, notes, this.language, (note) => this.attach(note, ghost)).open();
	}

	/** The work sheet's "Attach a ghost note". */
	pickGhostFor(note: WorkFile): void {
		const ghosts = [...this.corpus.index.works.values()].filter((w) => !w.note && !w.redirect);
		new WorkPicker(this.app, ghosts, this.language, (ghost) => this.attach(note, ghost)).open();
	}

	findGhostNotes(): void {
		const rows: PairRow[] = [];
		for (const note of this.corpus.index.works.values()) {
			if (!note.note || note.redirect) continue;
			for (const { ghost, score, reasons } of this.candidatesOf(note)) {
				rows.push({
					title: `${note.note} ← ${this.label(ghost)}`,
					detail: `${score.toFixed(2)}: ${reasons.join(', ')}`,
					actions: [
						{ label: 'Attach', run: () => this.attach(note, ghost) },
						{ label: 'Not the same work', run: () => this.refuse(note, ghost) },
					],
				});
			}
		}
		const outside = this.app.vault.getMarkdownFiles().length - this.host.notesInScope().length;
		new PairsModal(this.app, 'Ghost notes of works in the vault', rows, outside > 0 ? `${counted(outside, 'note')} outside the literature notes chosen in the settings ${outside === 1 ? 'was' : 'were'} not examined.` : '').open();
	}

	// ----- Merging -----

	private merge(from: WorkFile, into: WorkFile): void {
		const episode = this.corpus.userEpisode();
		mergeWorks(from, into, { episode: episode.id, recorded: timestamp(new Date()) });
		const sameAs = from.assertions[from.assertions.length - 1];
		if (sameAs) episode.additions.push({ work: from.id, kind: 'assertion', id: sameAs.id });
		this.touched(from, into);
		linkNotice(`Merged into ${this.label(into)}.`, 'Undo', () => {
			undoMerge(from, into);
			this.touched(from, into);
			if (from.note) this.host.readAgain(from.note);
			if (into.note) this.host.readAgain(into.note);
		});
	}

	private touched(...works: WorkFile[]): void {
		for (const work of works) {
			this.corpus.index.put(work);
			this.corpus.touch(work);
		}
		this.host.changed(this.corpus.finishEpisodes());
	}

	pickMerge(work: WorkFile): void {
		const others = [...this.corpus.index.works.values()].filter((w) => w.note && !w.redirect && w.id !== work.id);
		new WorkPicker(this.app, others, this.language, (other) => this.merge(work, other)).open();
	}

	/** "Merge with…" from the graph: any other work, found by title, author or year, then a preview. */
	pickAnyMerge(work: WorkFile): void {
		const others = [...this.corpus.index.works.values()].filter((w) => !w.redirect && w.id !== work.id && !isNotAWork(w));
		const picker = new WorkPicker(this.app, others, this.language, (other) => this.previewMerge(work, other));
		picker.setPlaceholder('Merge with: title, author or year');
		picker.open();
	}

	/** Which is kept, and what follows: nothing is merged before the user says so. */
	previewMerge(a: WorkFile, b: WorkFile): void {
		const [keep, copy] = a.note && b.note ? [a, b] : a.note || (!b.note && keepFirst(a, b, mostReadWord(this.corpus.index, [a, b])) <= 0) ? [a, b] : [b, a];
		const describe = (w: WorkFile): string => `${workChoice(w, this.language)} (${w.note ? 'note' : 'ghost note'}, cited by ${counted(this.corpus.index.citersOf(w.id).length, 'work')})`;
		const kept = keep.note ? 'The note stays as it is; its body is never changed.' : 'Its id stays, with everything that points to it.';
		new ConfirmModal(this.app, 'Merge two works', [`Kept: ${describe(keep)}. ${kept}`, `Merged into it: ${describe(copy)}. Its citations and what you wrote go to the work kept; it stays as a redirection, and can be split again.`], 'Merge', () => this.mergePair(keep, copy)).open();
	}

	/** The right way for each pair, each with its Undo: copies of a ghost, a note and its ghost, two notes. */
	mergePair(keep: WorkFile, copy: WorkFile): void {
		if (!keep.note && !copy.note) void this.runMergeCopies([{ keep, copies: [copy], reasons: [] }]);
		else if (keep.note && !copy.note) {
			// The ghost's id stays, now the note's: its entries' links are kept as the user's, or a note without authors would lose them.
			this.attach(keep, copy);
			confirmCitations(this.corpus, copy);
			this.host.changed(this.corpus.finishEpisodes());
		} else this.merge(copy, keep);
	}

	/** The DOI typed on a ghost is already another work's: said at once, with the merge offered. */
	warnTakenDoi(work: WorkFile, text: string): void {
		const [other] = holdersOfDoi(this.corpus, work, text);
		if (!other) return;
		linkNotice(`This DOI is already the DOI of ${this.label(other)}.`, 'Merge the two works…', () => this.previewMerge(other, work), 15000);
	}

	findDuplicates(): void {
		const notes = [...this.corpus.index.works.values()].filter((w): w is WorkFile & { note: string } => Boolean(w.note) && !w.redirect);
		const byPath = new Map(notes.map((w) => [w.note, w]));
		const rows: PairRow[] = [];
		for (const group of findDuplicates(notes.map((w) => ({ path: w.note, work: vaultWorkOf(w) })))) {
			const [keep, ...others] = group.paths.flatMap((p) => byPath.get(p) ?? []);
			if (!keep) continue;
			for (const other of others) {
				const object = `${WORK_PREFIX}${other.id}`;
				if (keep.assertions.some((a) => a.predicate === 'same-as' && a.object === object && a.status === 'rejected')) continue;
				rows.push({
					title: `${keep.note} = ${other.note}`,
					detail: group.reason === 'doi' ? 'Same DOI' : 'Same author, year and title',
					actions: [
						{ label: 'Merge works', run: () => this.merge(other, keep) },
						{ label: 'Not the same work', run: () => this.notSame(keep, other) },
					],
				});
			}
		}
		const probable = findProbableCopies(this.corpus.index);
		for (const { a, b, score } of probable.slice(0, SHOWN_PROPOSALS)) {
			rows.push({
				title: `${workChoice(a, this.language)} = ${workChoice(b, this.language)}`,
				detail: `Ghost notes, title ${score.toFixed(2)}, same author and year`,
				actions: [
					{ label: 'Merge works', run: () => void this.runMergeCopies([this.groupOf(a, b)]) },
					{ label: 'Not the same work', run: () => this.notSame(a, b) },
				],
			});
		}
		// One of the two without an author: no rule above could compare them (the "Baird, 2009" case).
		const authorless = findAuthorlessLikes(this.corpus.index);
		for (const { a, b, score } of authorless.slice(0, SHOWN_PROPOSALS)) {
			rows.push({
				title: `${workChoice(a, this.language)} = ${workChoice(b, this.language)}`,
				detail: `Same year, title ${score.toFixed(2)}, one without an author`,
				actions: [
					{ label: 'Merge works', run: () => this.previewMerge(a, b) },
					{ label: 'Not the same work', run: () => this.notSame(a, b) },
				],
			});
		}
		new PairsModal(this.app, 'Duplicate works', rows, probable.length > SHOWN_PROPOSALS ? `The first ${SHOWN_PROPOSALS} of ${probable.length} ghost notes alike, the likeliest first.` : '').open();
	}

	/** "Not the same work": the user's refusal, kept on the first of the two. */
	private notSame(a: WorkFile, b: WorkFile): void {
		this.corpus.assert(a, 'user', { predicate: 'same-as', object: `${WORK_PREFIX}${b.id}`, status: 'rejected' });
		this.touched(a);
	}

	// ----- Copies of a work among ghost notes -----

	private groupOf(a: WorkFile, b: WorkFile): CopyGroup {
		const [keep, copy] = keepFirst(a, b, mostReadWord(this.corpus.index, [a, b])) <= 0 ? [a, b] : [b, a];
		return { keep, copies: [copy], reasons: [] };
	}

	async offerMergeCopies(): Promise<void> {
		const groups = await findCopiesSoftly(this.corpus.index, breather());
		if (groups.length === 0) {
			new Notice('No certain copies of a work to merge.');
			return;
		}
		const rows = groups.map((g) => ({ title: workChoice(g.keep, this.language), detail: `${counted(g.copies.length, 'copy', 'copies')}: ${g.reasons.join(', ')}` }));
		new CopiesModal(this.app, rows, groups.reduce((sum, g) => sum + g.copies.length, 0), () => void this.runMergeCopies(groups)).open();
	}

	private async runMergeCopies(groups: CopyGroup[]): Promise<void> {
		const episode = await mergeCopies(this.corpus, groups, new Date(), breather());
		this.host.changed([episode]);
		const count = groups.reduce((sum, g) => sum + g.copies.length, 0);
		linkNotice(`Merged ${counted(count, 'copy', 'copies')} of ${counted(groups.length, 'work')}.`, 'Undo', () => void this.undoEpisode(episode));
	}

	private async undoEpisode(episode: EpisodeFile): Promise<void> {
		await undoCopies(this.corpus, episode, new Date(), breather());
		this.host.changed([episode]);
		new Notice('The merge was undone.');
	}

	/** From the file of its episode: it may be undone after a restart. */
	async undoLastMerge(): Promise<void> {
		const episode = (await this.store.loadEpisodesOfKind(COPIES_EPISODE)).find((e) => !e.review);
		if (episode) await this.undoEpisode(episode);
		else new Notice('No merge of copies to undo.');
	}

	// ----- Free versions of works -----

	freeLinks = (work: WorkFile): FreeLinks | undefined => this.links[work.id];

	async loadLinks(): Promise<void> {
		const known = await this.store.readCatalogueJson<{ links?: Record<string, FreeLinks> }>('openalex-links.json');
		this.links = known?.links ?? {};
	}

	/** Free versions a catalogue just gave. */
	addLinks(links: Record<string, FreeLinks>): void {
		if (Object.keys(links).length === 0) return;
		Object.assign(this.links, links);
		void this.saveLinks();
	}

	/** Free versions of works no catalogue says anything of any more: what told them was undone. */
	dropLinks(): void {
		for (const id of Object.keys(this.links)) {
			if (!this.corpus.index.works.get(id)?.external_ids.some((e) => e.scheme === 'openalex')) delete this.links[id];
		}
		void this.saveLinks();
	}

	private saveLinks(): Promise<boolean> {
		return this.store.writeCatalogueText('openalex-links.json', JSON.stringify({ links: this.links }));
	}

	// ----- Old keys -----

	migrateKeys(): void {
		const none = { removeOldKeys: true, removeConfirmedKeys: true };
		const plans: NotePlan[] = this.host.notesInScope().flatMap((file) => {
			const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
			if (!frontmatter) return [];
			const plan = planMigration(frontmatter);
			return planIsEmpty(plan, none) ? [] : [{ path: file.path, plan, include: true }];
		});
		if (plans.length === 0) {
			new Notice('No note has old properties to migrate.');
			return;
		}
		new MigrationModal(this.app, plans, (chosen, choices) => void this.applyMigrations(chosen, choices)).open();
	}

	private async applyMigrations(plans: NotePlan[], choices: Parameters<typeof applyMigration>[2]): Promise<void> {
		const pause = breather();
		let done = 0;
		for (const { path, plan } of plans) {
			const file = this.fileOf(path);
			if (!file) continue;
			try {
				await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => applyMigration(frontmatter, plan, choices));
				done++;
			} catch (error) {
				console.error(`Sci-Graph: could not migrate ${path}`, error);
			}
			await pause();
		}
		new Notice(`Migrated ${done} of ${counted(plans.length, 'note')}.`);
	}
}
