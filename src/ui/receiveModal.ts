import { Modal, Notice, Setting, TFile, TFolder } from 'obsidian';
import { breather } from '../core/cooperative';
import { startEpisode } from '../core/inbox';
import { randomToken } from '../core/ids';
import { applyReceive, Choice, defaultChoice, destinationFor, Package, planReceive, readPackage, ReceiveHost, ReceiveReport, ReceiveRow } from '../export/receiveWorks';
import { workChoice } from '../format/labels';
import { counted } from '../format/plural';
import { withoutProperties } from '../ingest/noteText';
import { passagesOf } from '../ingest/passages';
import { sectionsOf } from '../ingest/sections';
import { EMBED_MODEL } from '../analysis/embedModel';
import { safePath } from '../core/workPackage';
import type SciGraphPlugin from '../plugin';
import { isQuery } from './settingsRegistry';
import { vaultFiles } from './vaultFiles';

export function receiveHost(plugin: SciGraphPlugin): ReceiveHost {
	const { app } = plugin;
	const file = (path: string): TFile => {
		const found = app.vault.getAbstractFileByPath(path);
		if (!(found instanceof TFile)) throw new Error(`${path} is not in the vault.`);
		return found;
	};
	const folder = async (path: string): Promise<void> => {
		if (!path || app.vault.getAbstractFileByPath(path) instanceof TFolder) return;
		await folder(path.slice(0, Math.max(0, path.lastIndexOf('/'))));
		await app.vault.createFolder(path);
	};
	return {
		fs: vaultFiles(app),
		corpus: plugin.corpus,
		notes: async () => {
			const out: { path: string; text: string }[] = [];
			for (const note of app.vault.getMarkdownFiles().filter((f) => plugin.isLiterature(f))) out.push({ path: note.path, text: await app.vault.cachedRead(note) });
			return out;
		},
		frontmatter: (text) => plugin.frontmatterIn(text),
		// The disk is asked, not the cache: on Windows two names that differ by their case are one file.
		exists: (path) => app.vault.adapter.exists(path),
		bytes: async (path) => new Uint8Array(await app.vault.readBinary(file(path))),
		create: async (path, bytes) => {
			await folder(path.slice(0, Math.max(0, path.lastIndexOf('/'))));
			await app.vault.createBinary(path, new Uint8Array(bytes).buffer);
		},
		resolves: (link, note) => app.metadataCache.getFirstLinkpathDest(link, note)?.path ?? null,
		readNotes: (paths) => plugin.readNewNotes(paths),
		workText: async (note) => {
			const body = withoutProperties(await app.vault.cachedRead(file(note)));
			const words = ((await plugin.vectors.mapModel()) ?? EMBED_MODEL).passageWords;
			return { body, sections: sectionsOf(body), passages: passagesOf(body, words) };
		},
		sheets: {
			get: (work) => plugin.sheets.service.sheets.get(work),
			keep: (sheets, episode) => plugin.sheets.service.receive(sheets, episode),
		},
		changed: (episodes) => {
			void plugin.save(episodes);
			plugin.changed();
		},
		newExtractionEpisode: () => startEpisode(new Date(), Math.random),
		newValueId: () => `x-${randomToken(6, Math.random)}`,
		pause: breather(25),
	};
}

/** The command "Receive works…": a file dropped or chosen, what it would do, then what it did. */
export class ReceiveModal extends Modal {
	private destination: string;
	private readonly choices = new Map<string, Choice>();

	constructor(private readonly plugin: SciGraphPlugin) {
		super(plugin.app);
		const literature = plugin.settings.literatureQuery.trim();
		this.destination = literature && !isQuery(literature) && plugin.app.vault.getAbstractFileByPath(destinationFor(literature)) instanceof TFolder ? destinationFor(literature) : 'Received works';
	}

	onOpen(): void {
		this.setTitle('Receive works');
		const { contentEl } = this;
		if (!this.plugin.ready) {
			contentEl.createEl('p', { text: 'The notes are still being read: try again in a moment.' });
			return;
		}
		const drop = contentEl.createDiv({ cls: 'sci-graph-drop' });
		drop.createEl('p', { text: 'Drop a package of works (.zip) here, or choose it.' });
		const input = drop.createEl('input', { type: 'file', attr: { accept: '.zip' } });
		input.addEventListener('change', () => {
			const [chosen] = Array.from(input.files ?? []);
			if (chosen) void this.preview(chosen);
		});
		drop.addEventListener('dragover', (event) => event.preventDefault());
		drop.addEventListener('drop', (event) => {
			event.preventDefault();
			const [dropped] = Array.from(event.dataTransfer?.files ?? []);
			if (dropped) void this.preview(dropped);
		});
	}

	/** Also what the in-Obsidian checks call. */
	async preview(blob: Blob): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('p', { text: 'Loading…' });
		try {
			const host = receiveHost(this.plugin);
			const pack = await readPackage(blob, breather(25));
			const rows = await planReceive(pack, host);
			this.summary(host, pack, rows);
		} catch (error) {
			console.error('Sci-Graph: could not read the package', error);
			contentEl.empty();
			contentEl.createEl('p', { text: error instanceof Error ? error.message : String(error), cls: 'mod-warning' });
			contentEl.createEl('p', { text: 'Nothing was written.' });
		}
	}

	private summary(host: ReceiveHost, pack: Package, rows: ReceiveRow[]): void {
		const { contentEl } = this;
		contentEl.empty();
		const language = this.plugin.settings.labelLanguage;
		const count = (kind: ReceiveRow['match']['kind']): number => rows.filter((r) => r.match.kind === kind).length;
		contentEl.createEl('p', { text: `${counted(rows.length, 'work')}: ${count('new')} new, ${count('there')} already here, ${count('uncertain')} uncertain. A work already here only receives what it lacks; its note is not touched.` });
		contentEl.createEl('p', { text: 'Notes are written as they were sent: open only packages from people you trust, since a note can hold blocks that other plugins run.' });
		new Setting(contentEl).setName('Folder for new notes').setDesc('In this vault. A work with images gets a folder of its own there.').addText((t) => t.setValue(this.destination).onChange((v) => {
			this.destination = destinationFor(v);
			warn();
		}));
		const warning = contentEl.createEl('p', { cls: 'mod-warning' });
		const warn = (): void => {
			const literature = this.plugin.settings.literatureQuery.trim();
			if (!literature) warning.setText('');
			else if (isQuery(literature)) warning.setText('Your literature notes setting is a query: a note that does not match it will not be a work.');
			else warning.setText(`${this.destination}/`.startsWith(`${destinationFor(literature)}/`) ? '' : 'This folder is outside your literature notes: the notes written there will not be works.');
		};
		warn();
		const list = contentEl.createDiv({ cls: 'sci-graph-pairs' });
		for (const row of rows) {
			const { id, title, files } = row.work;
			const images = files.length > 0 ? `, ${counted(files.length, 'image')}` : '';
			const setting = new Setting(list).setName(title);
			if (row.match.kind === 'uncertain') {
				const works = row.match.works;
				setting.setDesc(`Uncertain${images}: nothing is done until you choose.`).addDropdown((d) => {
					d.addOption('skip', 'Leave');
					d.addOption('new', 'Another work');
					for (const work of works) d.addOption(work.id, `Same as ${workChoice(work, language)}`.slice(0, 90));
					d.onChange((v) => this.choices.set(id, v === 'skip' || v === 'new' ? v : { same: v }));
				});
			} else {
				setting.setDesc(row.match.kind === 'new' ? `New${images}` : `Already here: ${row.match.work.note ?? ''}`);
				setting.addToggle((t) => t.setValue(true).onChange((on) => this.choices.set(id, on ? defaultChoice(row.match) : 'skip')));
			}
		}
		const progress = contentEl.createEl('p');
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		const go = buttons.createEl('button', { text: 'Receive', cls: 'mod-cta' });
		go.addEventListener('click', () => {
			if (this.destination && !safePath(this.destination)) {
				new Notice('This folder cannot be used.');
				return;
			}
			go.disabled = true;
			progress.setText('Writing…');
			void applyReceive(pack, host, rows, this.choices, this.destination)
				.then((report) => this.report(report))
				.catch((error: unknown) => {
					console.error('Sci-Graph: could not receive the works', error);
					progress.setText(`The works were not all received: ${error instanceof Error ? error.message : String(error)}`);
				});
		});
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
	}

	private report(report: ReceiveReport): void {
		const { contentEl } = this;
		contentEl.empty();
		const lines = [
			`${counted(report.notes, 'note')} written, ${counted(report.completed, 'work')} already here completed, ${counted(report.skipped, 'work')} left.`,
			`${counted(report.vectors, 'vector')} added.`,
			...(report.valuesAdded + report.valuesLeft > 0 ? [`Extraction: ${counted(report.valuesAdded, 'value')} to review, ${report.valuesLeft} left out (their quote is not in your note).`] : []),
			...(report.notes > 0 ? ['The map places the new works when you update it.'] : []),
		];
		for (const line of lines) contentEl.createEl('p', { text: line });
		const problems = contentEl.createDiv({ cls: 'sci-graph-pairs' });
		for (const problem of report.problems) problems.createDiv({ text: problem, cls: 'sci-graph-pair' });
		contentEl.createDiv({ cls: 'modal-button-container' }).createEl('button', { text: 'Close' }).addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
