import { ProgressBarComponent } from 'obsidian';
import type { Progress } from '../../core/activity';
import { counted } from '../../format/plural';

/** The model of the map, as the guide says it. */
export interface GuideModel {
	name: string;
	megabytes: number;
	present: boolean;
	downloading: Progress | null;
}

/** What the guide asks of the plugin. */
export interface GuideHost {
	model(): Promise<GuideModel>;
	/** The map being built (vectors, then the map itself); null when nothing is. */
	building(): Progress | null;
	/** Whether no folder or query narrows the notes: every note is then taken for a publication. */
	wholeVault(): boolean;
	chooseNotes(): void;
	showModelSettings(): void;
	buildMap(): void;
	/** Told when a download or a computation moves; returns the way to stop. */
	listen(listener: () => void): () => void;
}

/** One numbered step: what it does, its button, and the bar of its work. */
class Step {
	private readonly el: HTMLElement;
	private readonly mark: HTMLElement;
	private readonly desc: HTMLElement;
	private readonly progress: HTMLElement;
	private readonly progressText: HTMLElement;
	private readonly bar: ProgressBarComponent;
	readonly button: HTMLButtonElement;

	constructor(parent: HTMLElement, private readonly number: number, title: string, action: () => void) {
		this.el = parent.createDiv({ cls: 'sci-graph-guide-step' });
		this.mark = this.el.createDiv({ cls: 'sci-graph-guide-mark' });
		const body = this.el.createDiv({ cls: 'sci-graph-guide-body' });
		body.createDiv({ cls: 'sci-graph-guide-title', text: title });
		this.desc = body.createDiv({ cls: 'sci-graph-guide-desc' });
		this.progress = body.createDiv({ cls: 'sci-graph-guide-progress' });
		this.progressText = this.progress.createDiv();
		this.bar = new ProgressBarComponent(this.progress);
		this.button = this.el.createEl('button');
		this.button.addEventListener('click', action);
	}

	/** `next`: the step to do now, whose button stands out. */
	show(state: { done: boolean; next: boolean; desc: string; label: string; disabled?: boolean; progress?: Progress | null }): void {
		this.el.toggleClass('is-done', state.done);
		this.mark.setText(state.done ? '✓' : String(this.number));
		this.desc.setText(state.desc);
		this.button.setText(state.label);
		this.button.disabled = state.disabled ?? false;
		this.button.toggleClass('mod-cta', state.next && !this.button.disabled);
		const progress = state.progress ?? null;
		this.progress.toggleClass('is-hidden', !progress);
		this.progressText.setText(progress?.text ?? '');
		this.bar.setValue(100 * (progress?.share ?? 0));
	}
}

/** The Map before there is a map: the steps that lead to it, each with its button. */
export class StartGuide {
	private notes = 0;
	private steps: [Step, Step, Step] | null = null;
	/** Only the latest reading of the model's files is shown. */
	private run = 0;

	constructor(private readonly el: HTMLElement, private readonly host: GuideHost) {}

	show(notes: number): void {
		this.notes = notes;
		this.el.removeClass('is-hidden');
		if (!this.steps) this.build();
		void this.update();
	}

	hide(): void {
		this.steps = null;
		this.el.empty();
		this.el.addClass('is-hidden');
	}

	private build(): void {
		this.el.empty();
		const card = this.el.createDiv({ cls: 'sci-graph-guide-card' });
		card.createDiv({ cls: 'sci-graph-guide-heading', text: 'Your map in three steps' });
		this.steps = [
			new Step(card, 1, 'Choose your notes', () => this.host.chooseNotes()),
			new Step(card, 2, 'Download the model', () => this.host.showModelSettings()),
			new Step(card, 3, 'Build the map', () => this.host.buildMap()),
		];
	}

	async update(): Promise<void> {
		if (!this.steps) return;
		const run = ++this.run;
		const model = await this.host.model();
		if (run !== this.run || !this.steps) return;
		const [choose, download, build] = this.steps;
		const found = this.notes > 0;
		const building = this.host.building();
		choose.show({
			done: found,
			next: !found,
			desc: !found
				? 'No literature notes found. Choose the folder that holds your publications, one Markdown note each.'
				: `${counted(this.notes, 'note is', 'notes are')} read as publications${this.host.wholeVault() ? ': your whole vault. If it holds other notes, choose the folder of your publications' : ''}.`,
			label: found && !this.host.wholeVault() ? 'Change' : 'Choose the folder',
		});
		download.show({
			done: model.present,
			next: found && !model.present,
			desc: model.present ? `${model.name} is on your computer.` : `A small language model reads your notes (${model.name}, about ${model.megabytes} MB, downloaded once). You are asked before anything is downloaded.`,
			label: model.present ? 'Settings' : 'Open the model settings',
			progress: model.downloading,
		});
		build.show({
			done: false,
			next: found && model.present,
			desc: !found || !model.present ? 'Available once the steps above are done.' : 'Reads your notes and places the works by what they are about, on your computer. A large corpus takes a few minutes.',
			label: building ? 'Building…' : 'Build the map',
			disabled: !found || !model.present || building !== null,
			progress: building,
		});
	}
}
