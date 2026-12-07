import { constants } from 'fs';
import { access, open, unlink } from 'fs/promises';
import { join } from 'path';
import { Modal, Notice, Setting, TFile } from 'obsidian';
import { MODELS } from '../analysis/embedModel';
import { breather } from '../core/cooperative';
import { displayedList, displayedText } from '../core/priority';
import { planSend, SendHost, SendPlan, writePackage } from '../export/sendWorks';
import { counted } from '../format/plural';
import { withoutProperties } from '../ingest/noteText';
import type SciGraphPlugin from '../plugin';
import { filterRows, PropertyFilter, SendFilter, SendRow } from './sendFilters';
import { pickPath } from './electronDialog';
import { vaultFiles } from './vaultFiles';

/** Rows drawn: the filters narrow the list, and "Select all" takes every work they keep, drawn or not. */
const SHOWN = 200;

const megabytes = (bytes: number): string => (bytes / 1e6).toFixed(1);

export function sendHost(plugin: SciGraphPlugin): SendHost {
	const { app } = plugin;
	const file = (path: string): TFile => {
		const found = app.vault.getAbstractFileByPath(path);
		if (!(found instanceof TFile)) throw new Error(`${path} is not in the vault.`);
		return found;
	};
	return {
		fs: vaultFiles(app),
		work: (id) => plugin.index.works.get(id),
		embeds: (note) =>
			(app.metadataCache.getFileCache(file(note))?.embeds ?? []).map((embed) => {
				let link = embed.link.split(/[#|]/)[0] ?? '';
				try {
					link = decodeURIComponent(link);
				} catch {
					// A bare % in a name: the link is as written.
				}
				return { link, target: app.metadataCache.getFirstLinkpathDest(link, note)?.path ?? null };
			}),
		size: (path) => file(path).stat.size,
		bytes: async (path) => new Uint8Array(await app.vault.readBinary(file(path))),
		body: async (path) => withoutProperties(await app.vault.cachedRead(file(path))),
		sheet: (work) => plugin.sheets.service.sheets.get(work),
		keywordLabel: (id) => plugin.index.entities.keyword.get(id)?.label,
		models: MODELS,
		pause: breather(25),
	};
}

/** The works with a note, as the list shows and filters them. */
export function sendRows(plugin: SciGraphPlugin): SendRow[] {
	const collections = [...plugin.imports.collections()];
	return [...plugin.index.works.values()]
		.flatMap((work) => {
			const file = work.note && !work.redirect ? plugin.app.vault.getAbstractFileByPath(work.note) : null;
			if (!(file instanceof TFile)) return [];
			const authors = displayedList(work.assertions, 'author');
			return [{
				id: work.id,
				title: displayedText(work.assertions, 'title') || file.basename,
				authors: authors.join('; '),
				year: Number(displayedText(work.assertions, 'issued').slice(0, 4)) || null,
				properties: plugin.app.metadataCache.getFileCache(file)?.frontmatter ?? {},
				collections: collections.filter(([, ids]) => ids.has(work.id)).map(([name]) => name),
			}];
		})
		.sort((a, b) => a.authors.localeCompare(b.authors) || (a.year ?? 0) - (b.year ?? 0));
}

/** The command "Send works…": the list, its filters, what will be written, then the file. */
export class SendModal extends Modal {
	private readonly ticked = new Set<string>();
	private readonly filter: SendFilter = { text: '', from: null, to: null, collection: '', properties: [] };
	private rows: SendRow[] = [];
	private extraction = false;
	private catalogueAbstracts = false;
	private folder = '';
	private list: HTMLElement | null = null;
	private total: HTMLElement | null = null;
	private closed = false;

	constructor(private readonly plugin: SciGraphPlugin) {
		super(plugin.app);
	}

	onOpen(): void {
		this.setTitle('Send works');
		this.modalEl.addClass('sci-graph-send');
		if (!this.plugin.ready) {
			this.contentEl.createEl('p', { text: 'The notes are still being read: try again in a moment.' });
			return;
		}
		this.rows = sendRows(this.plugin);
		this.choose();
	}

	private choose(): void {
		const { contentEl } = this;
		contentEl.empty();
		new Setting(contentEl).setName('Title or authors').addText((t) => t.setValue(this.filter.text).onChange((v) => this.refilter(() => (this.filter.text = v))));
		const years = new Setting(contentEl).setName('Years');
		for (const [bound, placeholder] of [['from', 'From'], ['to', 'To']] as const) {
			years.addText((t) => t.setPlaceholder(placeholder).setValue(String(this.filter[bound] ?? '')).onChange((v) => this.refilter(() => (this.filter[bound] = Number(v) || null))));
		}
		const collections = [...new Set(this.rows.flatMap((r) => r.collections))].sort();
		if (collections.length > 0) {
			new Setting(contentEl).setName('Collection').addDropdown((d) => {
				d.addOption('', 'Any');
				for (const name of collections) d.addOption(name, name);
				d.setValue(this.filter.collection).onChange((v) => this.refilter(() => (this.filter.collection = v)));
			});
		}
		const names = [...new Set(this.rows.flatMap((r) => Object.keys(r.properties)))].sort((a, b) => a.localeCompare(b));
		const properties = contentEl.createDiv();
		const addProperty = (filter: PropertyFilter): void => {
			const setting = new Setting(properties).setName('Property');
			setting.addDropdown((d) => {
				for (const name of names) d.addOption(name, name);
				d.setValue(filter.key).onChange((v) => this.refilter(() => (filter.key = v)));
			});
			setting.addText((t) => t.setPlaceholder('Contains (empty: has the property)').setValue(filter.value).onChange((v) => this.refilter(() => (filter.value = v))));
			setting.addExtraButton((b) => b.setIcon('x').setTooltip('Remove this filter').onClick(() => {
				this.filter.properties.splice(this.filter.properties.indexOf(filter), 1);
				setting.settingEl.remove();
				this.draw();
			}));
		};
		for (const filter of this.filter.properties) addProperty(filter);
		if (names.length > 0) {
			new Setting(contentEl).addButton((b) => b.setButtonText('Add a property filter').onClick(() => {
				const filter = { key: names[0] as string, value: '' };
				this.filter.properties.push(filter);
				addProperty(filter);
				this.draw();
			}));
		}
		new Setting(contentEl)
			.addButton((b) => b.setButtonText('Select all').onClick(() => this.tick(true)))
			.addButton((b) => b.setButtonText('Select none').onClick(() => this.tick(false)));
		this.total = contentEl.createEl('p');
		this.list = contentEl.createDiv({ cls: 'sci-graph-pairs' });
		new Setting(contentEl).setName('Include the extraction').setDesc('What agents extracted of these works, with its quotes.').addToggle((t) => t.setValue(this.extraction).onChange((on) => (this.extraction = on)));
		new Setting(contentEl).setName('Include the abstracts from catalogues').setDesc('Off: their publishers’ terms may not allow passing them on.').addToggle((t) => t.setValue(this.catalogueAbstracts).onChange((on) => (this.catalogueAbstracts = on)));
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Continue', cls: 'mod-cta' }).addEventListener('click', () => void this.confirm());
		buttons.createEl('button', { text: 'Close' }).addEventListener('click', () => this.close());
		this.draw();
	}

	private refilter(change: () => void): void {
		change();
		this.draw();
	}

	private tick(on: boolean): void {
		for (const row of filterRows(this.rows, this.filter)) {
			if (on) this.ticked.add(row.id);
			else this.ticked.delete(row.id);
		}
		this.draw();
	}

	private count(shown: number): void {
		this.total?.setText(`${counted(this.ticked.size, 'work')} ticked; the filters show ${shown} of ${this.rows.length}.`);
	}

	private draw(): void {
		const { list } = this;
		if (!list) return;
		list.empty();
		const kept = filterRows(this.rows, this.filter);
		for (const row of kept.slice(0, SHOWN)) {
			const line = list.createEl('label', { cls: 'sci-graph-pair sci-graph-send-row' });
			const box = line.createEl('input', { type: 'checkbox' });
			box.checked = this.ticked.has(row.id);
			box.addEventListener('change', () => {
				if (box.checked) this.ticked.add(row.id);
				else this.ticked.delete(row.id);
				this.count(kept.length);
			});
			const first = row.authors.split(/[,;]/)[0] || 'No author';
			line.createSpan({ text: `${first}, ${row.year ?? 'no year'}: ${row.title}` });
		}
		if (kept.length > SHOWN) list.createEl('p', { text: `And ${counted(kept.length - SHOWN, 'other')}: narrow the filters to see them.`, cls: 'sci-graph-muted' });
		this.count(kept.length);
	}

	private async confirm(): Promise<void> {
		if (this.ticked.size === 0) {
			new Notice('Tick the works to send.');
			return;
		}
		const host = sendHost(this.plugin);
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('p', { text: 'Loading…' });
		const plan = await planSend(host, [...this.ticked]);
		contentEl.empty();
		contentEl.createEl('p', { text: `${counted(plan.items.length, 'work')}, ${counted(plan.images, 'image')}, about ${megabytes(plan.bytes)} MB before compression.` });
		contentEl.createEl('p', { text: 'The notes are sent whole, with all their properties. Your own text on the work sheets and your decisions on links are not sent. Nothing is sent over the network: you pass the file on as you like.' });
		if (plan.missing.length > 0) {
			contentEl.createEl('p', { text: `${counted(plan.missing.length, 'image')} cannot go (not found, or outside the note's folder):`, cls: 'mod-warning' });
			const missing = contentEl.createDiv({ cls: 'sci-graph-pairs' });
			for (const line of plan.missing.slice(0, SHOWN)) missing.createDiv({ text: line, cls: 'sci-graph-pair' });
		}
		let input: HTMLInputElement | null = null;
		new Setting(contentEl)
			.setName('Save in the folder')
			.setDesc('A full path.')
			.addText((t) => {
				input = t.inputEl;
				t.setValue(this.folder).onChange((v) => (this.folder = v));
			})
			.addButton((b) => b.setButtonText('Browse…').onClick(async () => {
				const picked = await pickPath(['openDirectory', 'createDirectory']);
				if (picked && input) input.value = this.folder = picked;
				else if (!picked) new Notice('The folder picker is not available here, or was cancelled: type the path.');
			}));
		const progress = contentEl.createEl('p');
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		const write = buttons.createEl('button', { text: 'Write the package', cls: 'mod-cta' });
		write.addEventListener('click', () => {
			write.disabled = true;
			void this.write(host, plan, progress).then((done) => (write.disabled = done));
		});
		buttons.createEl('button', { text: 'Back' }).addEventListener('click', () => this.choose());
	}

	private async write(host: SendHost, plan: SendPlan, progress: HTMLElement): Promise<boolean> {
		try {
			const path = await freeFile(this.folder.trim(), `sci-graph-works-${new Date().toISOString().slice(0, 10)}`);
			await writeFileOnce(path, (write) =>
				writePackage(host, plan, { extraction: this.extraction, catalogueAbstracts: this.catalogueAbstracts, pluginVersion: this.plugin.manifest.version, now: new Date() }, write, (done) => {
					if (this.closed) throw new Error('Cancelled.');
					progress.setText(`${done} of ${counted(plan.items.length, 'work')}`);
				}),
			);
			progress.setText(`Written: ${path}`);
			new Notice(`${counted(plan.items.length, 'work')} written to ${path}.`, 10000);
			return true;
		} catch (error) {
			console.error('Sci-Graph: could not write the package', error);
			progress.setText(`The package was not written: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		}
	}

	onClose(): void {
		this.closed = true;
		this.contentEl.empty();
	}
}

/** `<folder>/<name>.zip`, or with ` 2`, ` 3`… when it is taken: no file is replaced. */
async function freeFile(folder: string, name: string): Promise<string> {
	if (!folder) throw new Error('Choose the folder to save the package in.');
	await access(folder, constants.W_OK);
	for (let n = 1; ; n++) {
		const path = join(folder, `${name}${n === 1 ? '' : ` ${n}`}.zip`);
		if (!(await access(path).then(() => true, () => false))) return path;
	}
}

/** A new file written part by part; removed if the writing fails, so that no cut package is left. */
export async function writeFileOnce(path: string, fill: (write: (bytes: Uint8Array) => Promise<void>) => Promise<unknown>): Promise<void> {
	const handle = await open(path, 'wx');
	let done = false;
	try {
		await fill(async (bytes) => {
			await handle.writeFile(bytes);
		});
		done = true;
	} finally {
		await handle.close();
		if (!done) await unlink(path).catch(() => undefined);
	}
}
