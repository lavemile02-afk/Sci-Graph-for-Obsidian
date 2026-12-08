import { App, Modal, requestUrl } from 'obsidian';
import { downloadInPieces, EmbedModel, fitsFile, hostsOf, megabytesOf } from '../analysis/embedModel';
import type { Progress } from '../core/activity';
import { writeFileAtomic } from '../core/atomicFile';
import type { FileSystem } from '../core/store';
import type { ModelBytes } from '../workers/embedProtocol';
import { vaultFiles } from './vaultFiles';

const hex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** A model's files in the plugin's folder: whether they are there, their bytes, and the download that puts them there. */
export class ModelFiles {
	private readonly fs: FileSystem;

	/** `dir` is vault-relative: the plugin's own folder, never a hard-coded `.obsidian`. */
	constructor(app: App, readonly model: EmbedModel, readonly dir: string) {
		this.fs = vaultFiles(app);
	}

	private path = (name: string): string => `${this.dir}/${name}`;

	async present(): Promise<boolean> {
		for (const file of this.model.files) if (!(await this.fs.exists(this.path(file.name)))) return false;
		return true;
	}

	async read(): Promise<ModelBytes> {
		const out: ModelBytes = {};
		for (const file of this.model.files) out[file.name] = await this.fs.readBinary(this.path(file.name));
		return out;
	}

	/** Downloads and checks every file, and keeps them only if all are the pinned ones; thrown on any mismatch. */
	async download(onProgress: (progress: Progress) => void): Promise<void> {
		const got: { name: string; bytes: ArrayBuffer }[] = [];
		const total = this.model.files.reduce((n, file) => n + file.bytes, 0);
		let before = 0;
		for (const file of this.model.files) {
			const say = (inFile: number): void => onProgress({ text: `Downloading the model: ${Math.round((before + inFile) / 1e6)} of ${Math.round(total / 1e6)} MB`, share: (before + inFile) / total });
			say(0);
			const bytes = await downloadInPieces(
				file,
				async (range) => {
					const response = await requestUrl({ url: file.url, method: 'GET', headers: { Range: range }, throw: false });
					if (response.status >= 400) throw new Error(`${new URL(file.url).host} answered ${response.status} for ${file.name}.`);
					return { status: response.status, bytes: response.arrayBuffer };
				},
				say,
			);
			before += file.bytes;
			const digest = hex(await crypto.subtle.digest('SHA-256', bytes));
			if (!fitsFile(file, bytes.byteLength, digest)) throw new Error(`${file.name} is not the expected file (it has ${bytes.byteLength} bytes and the digest ${digest.slice(0, 12)}…): it was refused.`);
			got.push({ name: file.name, bytes });
		}
		for (const file of got) await writeFileAtomic(this.fs, this.path(file.name), new Uint8Array(file.bytes));
	}
}

/** What is downloaded, from where, where it goes and that nothing else is sent; nothing is fetched before the answer. */
export class ModelDownloadModal extends Modal {
	private answered = false;

	constructor(app: App, private readonly files: ModelFiles, private readonly answer: (yes: boolean) => void) {
		super(app);
	}

	private decide(yes: boolean): void {
		this.answered = true;
		this.answer(yes);
		this.close();
	}

	onOpen(): void {
		const { model, dir } = this.files;
		this.setTitle(model.kind === 'onnx' ? 'Download the multilingual model' : 'Download the embedding model');
		const { contentEl } = this;
		contentEl.createEl('p', {
			text:
				model.kind === 'onnx'
					? 'Sci-Graph can read your notes with a multilingual language model, which places works in different languages by their meaning. It is optional, and not part of the plugin.'
					: 'Sci-Graph reads your notes with a small language model to compute the vectors of your works. The model is not part of the plugin.',
		});
		const list = contentEl.createEl('ul');
		list.createEl('li', { text: `What: ${model.files.length} files, about ${megabytesOf(model)} MB in all. The model is ${model.name}, license ${model.license}.` });
		const files = list.createEl('li', { text: 'From:' }).createEl('ul');
		for (const f of model.files) files.createEl('li', { text: `${f.name} (${Math.round(f.bytes / 1e6)} MB) from ${new URL(f.url).host}` });
		list.createEl('li', { text: `Each file is taken at a pinned version (${hostsOf(model).join(', ')}), checked against its SHA-256, and refused if it differs.` });
		list.createEl('li', { text: `Stored in: ${dir}` });
		list.createEl('li', { text: 'Nothing else is sent: this is a plain download, with none of your notes or data.' });
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Download', cls: 'mod-cta' }).addEventListener('click', () => this.decide(true));
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.decide(false));
	}

	onClose(): void {
		this.contentEl.empty();
		// Closed with Escape or the cross: a refusal.
		if (!this.answered) this.answer(false);
	}
}

export const askToDownload = (app: App, files: ModelFiles): Promise<boolean> => new Promise((resolve) => new ModelDownloadModal(app, files, resolve).open());
