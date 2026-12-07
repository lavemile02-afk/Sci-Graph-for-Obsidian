import { FileSystemAdapter, Modal, Notice, Setting, TFile } from 'obsidian';
import { buildPlan, checkDestination, ExportPlan, exportReport, PLUGIN_FILES } from '../core/exportPlan';
import { copyPlan, CopyProgress, entriesOf, listFolder, writeReport } from '../export/corpusCopy';
import { ROOT } from '../core/store';
import { counted } from '../format/plural';
import { pickPath } from './electronDialog';
import type SciGraphPlugin from '../plugin';

/** Brand names kept out of a literal: the sentence-case rule of the interface lints would lowercase them. */
const CATALOGUE_NAMES = 'OpenAlex, Crossref, Semantic Scholar';

const mb = (bytes: number): string => (bytes / 1e6 >= 10 ? Math.round(bytes / 1e6) : Math.round(bytes / 1e5) / 10).toString();

/** What the export would copy: the corpus's notes (literature notes only), the whole `.sci-graph/`, and the plugin's three files. */
export async function planExport(plugin: SciGraphPlugin, withPlugin: boolean): Promise<{ plan: ExportPlan; root: string } | null> {
	const { app } = plugin;
	if (!(app.vault.adapter instanceof FileSystemAdapter)) return null;
	const root = app.vault.adapter.getBasePath();
	const notes = app.vault.getMarkdownFiles().filter((f: TFile) => plugin.isLiterature(f)).map((f) => ({ path: f.path, size: f.stat.size }));
	const sciGraph = await listFolder(root, ROOT);
	const pluginFolder = plugin.manifest.dir ?? `${app.vault.configDir}/plugins/${plugin.manifest.id}`;
	const own = withPlugin ? (await listFolder(root, pluginFolder)).filter((f) => PLUGIN_FILES.includes(f.path.slice(pluginFolder.length + 1))) : [];
	return { plan: buildPlan({ notes, sciGraph, plugin: own }), root };
}

/** The command "Export the corpus": says what is copied, asks where, copies in slices, and can be cancelled. */
export class ExportModal extends Modal {
	private cancelRequested = false;
	private running = false;
	private destination = '';
	private withPlugin = true;
	/** Off by default: the publishers of OpenAlex, Crossref and Semantic Scholar may not allow passing their abstracts on. */
	private withCatalogueAbstracts = false;

	constructor(private readonly plugin: SciGraphPlugin) {
		super(plugin.app);
	}

	async onOpen(): Promise<void> {
		this.setTitle('Export the corpus');
		const { contentEl } = this;
		contentEl.createEl('p', { text: 'Loading…' });
		const planned = await planExport(this.plugin, this.withPlugin);
		contentEl.empty();
		if (!planned) {
			contentEl.createEl('p', { text: 'The export needs a vault on this computer’s disk.' });
			return;
		}
		this.render(planned.plan, planned.root);
	}

	private render(plan: ExportPlan, root: string): void {
		const { contentEl } = this;
		contentEl.createEl('p', { text: 'Copies the corpus to a folder, for a colleague: the folder opens as a vault. Nothing in this vault is moved, changed or deleted, and no existing file at the destination is overwritten.' });
		const list = contentEl.createEl('ul');
		list.createEl('li', { text: `${counted(plan.counts.notes, 'literature note')} (${mb(plan.bytes.notes)} MB), with the same paths.` });
		list.createEl('li', { text: `The whole .sci-graph folder: ${counted(plan.counts['sci-graph'], 'file')} (${mb(plan.bytes['sci-graph'])} MB), with the vectors, the map and the other caches.` });
		const own = list.createEl('li');
		const pluginLine = (): void => own.setText(this.withPlugin ? 'The plugin (main.js, manifest.json, styles.css), so that your colleague has the same version.' : 'The plugin is not copied: your colleague installs Sci-Graph.');
		pluginLine();
		list.createEl('li', { text: 'Not copied: attachments and other notes, the plugin settings, and the embedding models (large and public; Sci-Graph downloads them on first use, after the user agrees, and the map opens without them).' });
		const total = contentEl.createEl('p', { cls: 'sci-graph-export-total' });
		const totalOf = (): number => plan.bytes.notes + plan.bytes['sci-graph'] + (this.withPlugin ? plan.bytes.plugin : 0);
		const showTotal = (): void => total.setText(`In all about ${mb(totalOf())} MB. Git is out of the plugin’s scope: caches in a git-synced vault grow its history.`);
		showTotal();
		const error = contentEl.createEl('p', { cls: 'mod-warning' });
		const progress = contentEl.createEl('p');
		new Setting(contentEl).setName('Include the plugin').addToggle((t) => t.setValue(this.withPlugin).onChange((on) => {
			this.withPlugin = on;
			pluginLine();
			showTotal();
		}));
		new Setting(contentEl)
			.setName(`Include the abstracts from catalogues (${CATALOGUE_NAMES})`)
			.setDesc('Off: their text is left out of the copies, since their publishers’ terms may not allow passing it on; the vectors and the map are copied as they are. Abstracts from your notes, from you and from imported files always stay.')
			.addToggle((t) => t.setValue(this.withCatalogueAbstracts).onChange((on) => (this.withCatalogueAbstracts = on)));
		let input: HTMLInputElement | null = null;
		const destinationSetting = new Setting(contentEl).setName('Destination folder').setDesc('A full path, outside this vault, empty or not yet created.');
		destinationSetting.addText((t) => {
			input = t.inputEl;
			t.setPlaceholder('Full path of the folder').onChange((value) => (this.destination = value));
		});
		destinationSetting.addButton((b) => b.setButtonText('Browse…').onClick(async () => {
			const picked = await pickPath(['openDirectory', 'createDirectory']);
			if (picked && input) {
				input.value = picked;
				this.destination = picked;
			} else if (!picked) new Notice('The folder picker is not available here, or was cancelled: type the path.');
		}));
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		const go = buttons.createEl('button', { text: 'Export', cls: 'mod-cta' });
		const cancel = buttons.createEl('button', { text: 'Close' });
		cancel.addEventListener('click', () => {
			if (this.running) {
				this.cancelRequested = true;
				cancel.setText('Cancelling…');
			} else this.close();
		});
		go.addEventListener('click', () => {
			void (async () => {
				error.setText('');
				const entries = await entriesOf(this.destination.trim()).catch(() => null);
				const problem = checkDestination({ destination: this.destination, vaultRoot: root, entries });
				if (problem) {
					error.setText(problem);
					return;
				}
				go.disabled = true;
				this.running = true;
				cancel.setText('Cancel');
				await this.run(plan, root, progress);
				this.running = false;
				cancel.setText('Close');
			})();
		});
	}

	private async run(plan: ExportPlan, root: string, progress: HTMLElement): Promise<void> {
		const started = Date.now();
		const chosen = plan.files.filter(({ group }) => group !== 'plugin' || this.withPlugin);
		const sub: ExportPlan = { ...plan, files: chosen, totalFiles: chosen.length, totalBytes: chosen.reduce((n, { file }) => n + file.size, 0) };
		const show = (p: CopyProgress): void => progress.setText(`${p.files} of ${sub.totalFiles} files, ${mb(p.bytes)} of ${mb(sub.totalBytes)} MB`);
		try {
			const result = await copyPlan(sub, root, this.destination.trim(), show, () => this.cancelRequested, this.withCatalogueAbstracts);
			const seconds = Math.round((Date.now() - started) / 100) / 10;
			if (result.cancelled) {
				progress.setText(`Cancelled after ${counted(result.files, 'file')}: the files already copied stay at the destination.`);
				new Notice(`Export cancelled after ${counted(result.files, 'file')}.`);
				return;
			}
			if (result.files > 0) await writeReport(this.destination.trim(), exportReport({ date: new Date().toISOString(), pluginVersion: this.plugin.manifest.version, plan: sub, copied: result.files, includesPlugin: this.withPlugin && plan.counts.plugin > 0, withCatalogueAbstracts: this.withCatalogueAbstracts, abstractsLeftOut: result.abstractsLeftOut })).catch(() => undefined);
			const failed = result.failures.length ? `, ${counted(result.failures.length, 'file')} not copied (see the console)` : '';
			for (const line of result.failures) console.error(`Sci-Graph: export: ${line}`);
			const text = `Exported ${counted(result.files, 'file')} (${mb(result.bytes)} MB) in ${seconds} s${failed}.`;
			progress.setText(text);
			new Notice(text, 10000);
		} catch (error) {
			console.error('Sci-Graph: export failed', error);
			progress.setText('The export failed: see the console.');
			new Notice('The export failed.');
		}
	}

	onClose(): void {
		this.cancelRequested = true;
		this.contentEl.empty();
	}
}
