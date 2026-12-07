import { ItemView, setIcon, ViewStateResult, WorkspaceLeaf } from 'obsidian';
import type { GraphIndex } from '../../core/graphIndex';
import type { WorkFile } from '../../core/model';
import { displayed, ranked } from '../../core/priority';
import { sourceLabel } from '../../core/vocabulary';
import { workLabel } from '../../format/labels';
import { hasChanges, linksFit, shownLink, shownValue } from '../../ingest/ghostActions';
import { WRITTEN_KEYS } from '../../ingest/integration';
import { CatalogueBannerHost, renderCatalogueBanner } from '../catalogueBanner';

export const GHOST_VIEW = 'sci-graph-ghost';

/** Keys shown as properties; the abstract has its own field, below them. */
const PROPERTY_KEYS = WRITTEN_KEYS.filter((k) => k !== 'abstract');

/** How long typing must stop before a value is kept. */
const KEEP_AFTER = 500;

export interface GhostHost extends CatalogueBannerHost {
	index: GraphIndex;
	language(): string;
	folderLabel(): string;
	setValue(work: WorkFile, key: string, text: string): void;
	setText(work: WorkFile, text: string): void;
	discard(work: WorkFile): void;
	createNote(work: WorkFile, leaf: WorkspaceLeaf): Promise<void>;
	inMyVault(work: WorkFile): void;
	freeLinks(work: WorkFile): { pdf: string | null; openAccess: string | null; doi?: string } | undefined;
	download(work: WorkFile, url: string): Promise<void>;
	shown(work: WorkFile | null): void;
	/** Its DOI was not asked of any catalogue yet. */
	waitsForCatalogue(work: WorkFile): boolean;
}

/**
 * The "ghost note" of a work that is not in the vault:
 * it looks like its note-to-be, but it is not a file. What is written in it goes to
 * the ghost store, over what its sources say; only "Create note" makes a note.
 */
export class GhostView extends ItemView {
	private id: string | null = null;
	private creating = false;
	private buttons: HTMLElement | null = null;
	private discardShown = false;
	private readonly timers = new Map<string, { timer: number; flush: () => void }>();

	constructor(leaf: WorkspaceLeaf, private readonly host: GhostHost) {
		super(leaf);
	}

	private get work(): WorkFile | null {
		return this.id ? this.host.index.resolve(this.id) : null;
	}

	getViewType(): string {
		return GHOST_VIEW;
	}

	getDisplayText(): string {
		const work = this.work;
		return work ? workLabel(work, this.host.language()) : 'Work outside the vault';
	}

	getIcon(): string {
		return 'ghost';
	}

	getState(): Record<string, unknown> {
		return { id: this.id };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		this.flush();
		this.id = (state as { id?: string | null } | null)?.id ?? null;
		await super.setState(state, result);
		this.render();
		this.updateTitle();
		this.host.shown(this.work);
	}

	/** The tab and the view's header follow the work. */
	private updateTitle(): void {
		(this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
		this.containerEl.querySelector('.view-header-title')?.setText(this.getDisplayText());
	}

	async onClose(): Promise<void> {
		this.flush();
	}

	/** What a ghost view shows, for the sheet to follow it. */
	get workShown(): WorkFile | null {
		return this.work;
	}

	/** Something changed elsewhere: shown again, unless the user is typing here. */
	refresh(): void {
		this.updateTitle();
		if (!this.contentEl.contains(activeDocument.activeElement)) this.render();
	}

	private addButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): void {
		const button = parent.createEl('button', { cls: 'sci-graph-ghost-button' });
		setIcon(button.createSpan(), icon);
		button.createSpan({ text: label });
		button.addEventListener('click', onClick);
	}

	private keepSoon(key: string, keep: () => void): void {
		const before = this.timers.get(key);
		if (before) window.clearTimeout(before.timer);
		const flush = () => {
			this.timers.delete(key);
			keep();
			this.showDiscard();
		};
		this.timers.set(key, { timer: window.setTimeout(flush, KEEP_AFTER), flush });
	}

	/** The first change brings the button, while the user is still typing. */
	private showDiscard(): void {
		const work = this.work;
		if (!work || !this.buttons || !hasChanges(work) || this.discardShown) return;
		this.discardShown = true;
		this.addButton(this.buttons, 'rotate-ccw', 'Discard changes', () => {
			for (const { timer } of this.timers.values()) window.clearTimeout(timer);
			this.timers.clear();
			this.host.discard(work);
			this.render();
		});
	}

	private flush(): void {
		for (const { timer, flush } of [...this.timers.values()]) {
			window.clearTimeout(timer);
			flush();
		}
	}

	render(): void {
		const work = this.work;
		const el = this.contentEl;
		el.empty();
		el.addClass('sci-graph-ghost-view');
		if (!work) {
			el.createDiv({ cls: 'sci-graph-ghost-status', text: 'This work is no longer a ghost note.' });
			return;
		}
		if (work.note) {
			el.createDiv({ cls: 'sci-graph-ghost-status', text: 'This work now has its note in the vault.' });
			return;
		}
		const label = workLabel(work, this.host.language());
		const banner = el.createDiv({ cls: 'sci-graph-ghost-banner' });
		banner.createDiv({ text: `Not in your vault. What you write here is kept with Sci-Graph; "Create note" makes it "${label}" in ${this.host.folderLabel()}.` });
		const buttons = banner.createDiv({ cls: 'sci-graph-ghost-buttons' });
		this.addButton(buttons, 'file-plus', 'Create note', () => void this.create(work));
		this.addButton(buttons, 'link', 'This work is in my vault', () => {
			this.flush();
			this.host.inMyVault(work);
		});
		this.buttons = buttons;
		this.discardShown = false;
		this.showDiscard();
		// Always the value shown, read at the click: a DOI or URL typed a moment ago, never one it replaced.
		const shown = (key: 'DOI' | 'URL'): string => shownLink(work, key);
		const doi = shown('DOI');
		if (doi) this.addButton(buttons, 'external-link', 'Open DOI', () => {
			const now = shown('DOI');
			if (now) window.open(`https://doi.org/${now}`);
		});
		if (shown('URL')) this.addButton(buttons, 'globe', 'Open URL', () => {
			const now = shown('URL');
			if (now) window.open(now);
		});
		// Free versions a catalogue gave under another DOI are not this work's any more.
		const links = this.host.freeLinks(work);
		const theirs = links && linksFit(work, links);
		if (theirs && links.pdf) {
			const url = links.pdf;
			this.addButton(buttons, 'download', 'Download PDF', () => void this.host.download(work, url));
		} else if (theirs && links.openAccess) {
			const url = links.openAccess;
			this.addButton(buttons, 'book-open', 'Read for free', () => window.open(url));
		}
		if (this.host.waitsForCatalogue(work)) {
			const line = el.createDiv({ cls: 'sci-graph-catalogue-banner' });
			renderCatalogueBanner(line, this.host, 'This work waits for its information.');
		}

		el.createEl('h1', { cls: 'sci-graph-ghost-title', text: label });
		const table = el.createDiv({ cls: 'sci-graph-ghost-properties' });
		for (const key of PROPERTY_KEYS) this.renderProperty(table, work, key);

		el.createEl('h5', { text: 'Abstract' });
		const abstract = el.createEl('textarea', { cls: 'sci-graph-ghost-abstract' });
		abstract.value = shownValue(displayed(work.assertions, 'abstract'));
		abstract.placeholder = 'No abstract known.';
		abstract.addEventListener('input', () => this.keepSoon('abstract', () => this.host.setValue(work, 'abstract', abstract.value)));

		const body = el.createEl('textarea', { cls: 'sci-graph-ghost-body' });
		body.value = work.user_text;
		body.placeholder = 'Write here: your notes on this work.';
		body.addEventListener('input', () => this.keepSoon('body', () => this.host.setText(work, body.value)));
	}

	private renderProperty(table: HTMLElement, work: WorkFile, key: string): void {
		const statements = ranked(work.assertions, key);
		table.createDiv({ cls: 'sci-graph-ghost-key', text: key });
		const input = table.createEl('input', { type: 'text', value: shownValue(statements[0]?.value) });
		if (key === 'author' || key === 'editor') input.placeholder = 'Persons separated by semicolons';
		const source = table.createDiv({ cls: 'sci-graph-ghost-source' });
		const showSource = () => {
			const [first] = ranked(work.assertions, key);
			source.setText(first ? sourceLabel(first.source, this.host.language()) : '');
			source.setAttribute('title', ranked(work.assertions, key).map((a) => `${sourceLabel(a.source, this.host.language())}: ${shownValue(a.value)}`).join('\n'));
		};
		showSource();
		input.addEventListener('input', () => this.keepSoon(key, () => {
			this.host.setValue(work, key, input.value);
			showSource();
		}));
	}

	/** Creates the note once, in place of this view. */
	private async create(work: WorkFile): Promise<void> {
		if (this.creating) return;
		this.creating = true;
		this.flush();
		try {
			await this.host.createNote(work, this.leaf);
		} finally {
			this.creating = false;
		}
	}
}
