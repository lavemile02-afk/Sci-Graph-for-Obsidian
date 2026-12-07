import { AbstractInputSuggest, App, Modal, Setting, TFolder } from 'obsidian';
import type SciGraphPlugin from '../plugin';
import { openGraph } from './navigation';
import { SETTINGS } from './settingsRegistry';

const entry = (id: string) => SETTINGS.find((s) => s.id === id)!;

class FolderSuggest extends AbstractInputSuggest<TFolder> {
	constructor(app: App, private readonly input: HTMLInputElement, private readonly chosen: (path: string) => void) {
		super(app, input);
	}

	getSuggestions(query: string): TFolder[] {
		const wanted = query.toLowerCase();
		return this.app.vault.getAllFolders(false).filter((folder) => folder.path.toLowerCase().includes(wanted));
	}

	renderSuggestion(folder: TFolder, el: HTMLElement): void {
		el.setText(folder.path);
	}

	selectSuggestion(folder: TFolder): void {
		this.setValue(folder.path);
		this.chosen(folder.path);
		// A field left focused opens its list again.
		this.input.blur();
		this.close();
	}
}

/** Shown once, when the plugin is installed, and again by its command: the few settings and steps that lead to a first graph. */
export class WelcomeModal extends Modal {
	constructor(private readonly plugin: SciGraphPlugin) {
		super(plugin.app);
	}

	onOpen(): void {
		const { contentEl, plugin } = this;
		this.setTitle('Welcome to Sci-Graph');
		contentEl.createEl('p', { text: 'Sci-Graph turns your publications, one Markdown note each with its reference list at the end, into a graph of the works and their citations. Three steps lead to your first map. Nothing is fetched from the network without your click.' });

		new Setting(contentEl).setName('1. Choose your notes').setHeading();
		const count = createDiv({ cls: 'setting-item-description' });
		const showCount = (): void => {
			const notes = this.app.vault.getMarkdownFiles().filter((file) => plugin.isLiterature(file)).length;
			count.setText(notes === 1 ? '1 note will be read as a work.' : `${notes} notes will be read as works.`);
		};
		const folder = entry('literatureQuery');
		new Setting(contentEl).setName(folder.name).setDesc('The folder that holds your publications (a query such as tag:paper also works). Leave empty to use the whole vault.').addText((text) => {
			const choose = (value: string): void => {
				this.set({ literatureQuery: value });
				showCount();
			};
			text.setPlaceholder(folder.placeholder ?? '').setValue(plugin.settings.literatureQuery).onChange(choose);
			new FolderSuggest(this.app, text.inputEl, choose);
		});
		contentEl.append(count);
		showCount();
		const language = entry('labelLanguage');
		new Setting(contentEl).setName(language.name).setDesc(language.description).addDropdown((dropdown) => {
			dropdown.addOptions(language.options ?? {}).setValue(plugin.settings.labelLanguage).onChange((value) => this.set({ labelLanguage: value }));
		});

		new Setting(contentEl).setName('2. Complete the references (optional)').setHeading();
		const email = entry('contactEmail');
		new Setting(contentEl).setName(email.name).setDesc(email.description).addText((text) => {
			text.setPlaceholder(email.placeholder ?? '').setValue(plugin.settings.contactEmail).onChange((value) => this.set({ contactEmail: value }));
		});
		new Setting(contentEl).setName('References from the catalogues').setDesc('The reference lists written in your notes are read already. The free online catalogues can complete them; you see what will be asked before anything is sent.').addButton((button) => {
			button.setButtonText('Get the references').onClick(async () => {
				await plugin.settle();
				plugin.catalogues.askReferences();
			});
		});

		new Setting(contentEl).setName('3. Build the map and open the graph').setHeading();
		new Setting(contentEl).setName('Map of the works').setDesc('Places the works by what they are about, on your computer. The first time, it asks before downloading a small model.').addButton((button) => {
			button.setButtonText('Build the map').onClick(async () => {
				button.setDisabled(true).setButtonText('Building…');
				await plugin.settle();
				const report = await plugin.map.recompute();
				button.setDisabled(false).setButtonText(report ? 'Build again' : 'Build the map');
			});
		});

		contentEl.createEl('p', { cls: 'setting-item-description',text: 'All of this can be done later: the same actions are in the command palette, and the getting-started guide can be shown again from there.' });
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Open the work graph', cls: 'mod-cta' }).addEventListener('click', () => {
			this.close();
			void plugin.settle().then(() => openGraph(this.app));
		});
		buttons.createEl('button', { text: 'All settings' }).addEventListener('click', () => {
			this.close();
			plugin.openSettings();
		});
		buttons.createEl('button', { text: 'Close' }).addEventListener('click', () => this.close());
	}

	open(): void {
		super.open();
		// Obsidian focuses the first field, and a focused folder field opens its list over the window before anything was read.
		this.contentEl.tabIndex = -1;
		this.contentEl.focus({ preventScroll: true });
	}

	private set(change: Partial<SciGraphPlugin['settings']>): void {
		Object.assign(this.plugin.settings, change);
		void this.plugin.saveSettings();
		this.plugin.onSettingsChanged();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
