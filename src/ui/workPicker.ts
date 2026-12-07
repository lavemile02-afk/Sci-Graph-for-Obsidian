import { App, FuzzyMatch, FuzzySuggestModal } from 'obsidian';
import type { WorkFile } from '../core/model';
import { displayedText } from '../core/priority';
import { workChoice } from '../format/labels';

/** Chooses a work, by its label, its note's path and its title. */
export class WorkPicker extends FuzzySuggestModal<WorkFile> {
	constructor(
		app: App,
		private readonly works: WorkFile[],
		private readonly language: string,
		private readonly chosen: (work: WorkFile) => void,
	) {
		super(app);
		this.setPlaceholder('Choose the cited work');
	}

	getItems(): WorkFile[] {
		return this.works;
	}

	/** What is searched: more than what is shown, so that a title finds a note named otherwise. */
	getItemText(work: WorkFile): string {
		return `${workChoice(work, this.language)} ${displayedText(work.assertions, 'title')}`;
	}

	renderSuggestion(match: FuzzyMatch<WorkFile>, el: HTMLElement): void {
		el.setText(workChoice(match.item, this.language));
	}

	onChooseItem(work: WorkFile): void {
		this.chosen(work);
	}
}
