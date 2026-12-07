import { App, Modal } from 'obsidian';
import type { AssertionValue } from '../core/model';
import { shownValue } from '../ingest/ghostActions';
import { MigrationChoices, MigrationPlan, planIsEmpty } from '../ingest/keyMigration';
import type { TransferRow } from '../ingest/transfer';
import { counted, hasOrHave } from '../format/plural';

const asText = (value: AssertionValue | undefined): string => shownValue(value) || '—';

/** The preview of a transfer: per key, the ghost's value, the note's, and whether to write it. */
export class TransferModal extends Modal {
	constructor(app: App, private readonly name: string, private readonly rows: TransferRow[], private readonly write: (rows: TransferRow[]) => void) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle('Metadata of the ghost note');
		contentEl.createEl('p', { text: `What to write in the properties of "${this.name}". Empty properties are ticked; ticking another replaces its value.` });
		const table = contentEl.createEl('table', { cls: 'sci-graph-preview' });
		const head = table.createEl('tr');
		for (const title of ['Property', 'Ghost note', 'Note', 'Write']) head.createEl('th', { text: title });
		for (const row of this.rows) {
			const line = table.createEl('tr');
			line.createEl('td', { text: row.key });
			line.createEl('td', { text: asText(row.ghost) });
			line.createEl('td', { text: asText(row.note) });
			const box = line.createEl('td').createEl('input', { type: 'checkbox' });
			box.checked = row.write;
			box.addEventListener('change', () => {
				row.write = box.checked;
			});
		}
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		const finish = (rows: TransferRow[]) => {
			this.write(rows);
			this.close();
		};
		buttons.createEl('button', { text: 'Write ticked', cls: 'mod-cta' }).addEventListener('click', () => finish(this.rows));
		buttons.createEl('button', { text: 'Write all' }).addEventListener('click', () => finish(this.rows.map((r) => ({ ...r, write: true }))));
		buttons.createEl('button', { text: 'Not now' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** A preview in a few lines, then one action or nothing. */
export class ConfirmModal extends Modal {
	constructor(app: App, private readonly heading: string, private readonly lines: string[], private readonly action: string, private readonly run: () => void) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(this.heading);
		for (const line of this.lines) this.contentEl.createEl('p', { text: line });
		const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: this.action, cls: 'mod-cta' }).addEventListener('click', () => {
			this.close();
			this.run();
		});
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export interface PairAction {
	label: string;
	run: () => void;
}

export interface PairRow {
	title: string;
	detail: string;
	actions: PairAction[];
}

/** A list of what to decide, each row leaving once decided. */
export class PairsModal extends Modal {
	constructor(app: App, private readonly heading: string, private readonly rows: PairRow[], private readonly remark = '') {
		super(app);
	}

	onOpen(): void {
		this.setTitle(this.heading);
		if (this.remark) this.contentEl.createEl('p', { text: this.remark, cls: 'sci-graph-muted' });
		const list = this.contentEl.createDiv({ cls: 'sci-graph-pairs' });
		if (this.rows.length === 0) list.createEl('p', { text: 'Nothing to review.' });
		for (const row of this.rows) {
			const item = list.createDiv({ cls: 'sci-graph-pair' });
			item.createDiv({ text: row.title });
			item.createDiv({ text: row.detail, cls: 'sci-graph-muted' });
			const buttons = item.createDiv({ cls: 'sci-graph-buttons' });
			for (const action of row.actions) {
				buttons.createEl('button', { text: action.label }).addEventListener('click', () => {
					action.run();
					item.remove();
				});
			}
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** A list this long is read through its counts: the rest would only slow the window. */
const ROWS_SHOWN = 200;

/** The preview of a merge of copies: nothing happens before "Merge". */
export class CopiesModal extends Modal {
	constructor(app: App, private readonly groups: { title: string; detail: string }[], private readonly copies: number, private readonly run: () => void) {
		super(app);
	}

	onOpen(): void {
		const { contentEl, groups } = this;
		this.setTitle('Merge copies of works');
		contentEl.createEl('p', { text: `${counted(this.copies, 'ghost note')} will become redirections to ${counted(groups.length, 'work')}. Only copies that are certain: the same DOI or ISBN, or the same first author, year and title. Citations follow. It can be undone.` });
		const list = contentEl.createDiv({ cls: 'sci-graph-pairs' });
		for (const group of groups.slice(0, ROWS_SHOWN)) {
			const row = list.createDiv({ cls: 'sci-graph-pair' });
			row.createDiv({ text: group.title });
			row.createDiv({ text: group.detail, cls: 'sci-graph-muted' });
		}
		if (groups.length > ROWS_SHOWN) list.createEl('p', { text: `And ${counted(groups.length - ROWS_SHOWN, 'other')}.`, cls: 'sci-graph-muted' });
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Merge', cls: 'mod-cta' }).addEventListener('click', () => {
			this.close();
			this.run();
		});
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export interface NotePlan {
	path: string;
	plan: MigrationPlan;
	include: boolean;
}

/** The preview of the migration, per note: nothing happens before "Apply", and removals are asked for apart. */
export class MigrationModal extends Modal {
	private readonly choices: MigrationChoices = { removeOldKeys: false, removeConfirmedKeys: false };

	constructor(app: App, private readonly plans: NotePlan[], private readonly apply: (plans: NotePlan[], choices: MigrationChoices) => void) {
		super(app);
	}

	private option(parent: HTMLElement, text: string, set: (on: boolean) => void): void {
		const label = parent.createEl('label', { cls: 'sci-graph-option' });
		const box = label.createEl('input', { type: 'checkbox' });
		label.appendText(` ${text}`);
		box.addEventListener('change', () => set(box.checked));
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle('Migrate old properties');
		contentEl.createEl('p', { text: `${counted(this.plans.length, 'note')} ${hasOrHave(this.plans.length)} something to migrate. Standard properties are added; nothing is removed unless you tick it below. The text of the notes is not touched.` });
		this.option(contentEl, 'Also remove the old properties, once replaced', (on) => {
			this.choices.removeOldKeys = on;
		});
		this.option(contentEl, 'Remove statut, Statut and Zotero, whose values are lost for good', (on) => {
			this.choices.removeConfirmedKeys = on;
		});
		const list = contentEl.createDiv({ cls: 'sci-graph-pairs' });
		for (const entry of this.plans) {
			const details = list.createEl('details', { cls: 'sci-graph-pair' });
			const summary = details.createEl('summary');
			const box = summary.createEl('input', { type: 'checkbox' });
			box.checked = entry.include;
			box.addEventListener('change', () => {
				entry.include = box.checked;
			});
			summary.appendText(` ${entry.path}`);
			const line = (title: string, items: string[]) => {
				if (items.length > 0) details.createDiv({ text: `${title}: ${items.join(', ')}`, cls: 'sci-graph-muted' });
			};
			line('To add', entry.plan.add.map((a) => `${a.key} = ${shownValue(a.value)}`));
			line('Keywords as links', entry.plan.keywords ?? []);
			line('Old properties', entry.plan.oldKeys);
			line('Removed only if ticked above', entry.plan.confirmedKeys);
			line('Could not be converted, left as they are', entry.plan.flags);
		}
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Apply', cls: 'mod-cta' }).addEventListener('click', () => {
			this.apply(this.plans.filter((p) => p.include && !planIsEmpty(p.plan, this.choices)), this.choices);
			this.close();
		});
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
