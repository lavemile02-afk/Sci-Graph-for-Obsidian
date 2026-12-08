import { Modal } from 'obsidian';
import type SciGraphPlugin from '../plugin';
import { openGraph } from './navigation';

/** Shown once, when the plugin is installed, and again by its command: what the plugin does; the graph guides the rest. */
export class WelcomeModal extends Modal {
	constructor(private readonly plugin: SciGraphPlugin) {
		super(plugin.app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle('Welcome to Sci-Graph');
		contentEl.createEl('p', { text: 'Sci-Graph turns your publications, one Markdown note each with its reference list at the end, into a map of the works and their citations. The work graph shows the steps that lead to your first map. Nothing is fetched from the network without your click.' });
		contentEl.createEl('p', { text: 'Later, the free online catalogues can complete the reference lists, from the command palette.' });
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Open the work graph', cls: 'mod-cta' }).addEventListener('click', () => {
			this.close();
			void openGraph(this.app);
		});
		buttons.createEl('button', { text: 'Close' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
