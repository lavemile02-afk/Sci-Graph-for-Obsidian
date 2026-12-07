import { Menu } from 'obsidian';
import { entryLink, EntryLink } from '../core/entryState';
import type { EpisodeFile, ReferenceEntry, WorkFile } from '../core/model';
import { workLabel } from '../format/labels';
import { retarget, rejectLink } from '../ingest/decisions';
import type SciGraphPlugin from '../plugin';
import { LINK_PLACE, openWork } from './navigation';
import { WorkPicker } from './workPicker';
import type { EntryActions } from './marginButtons';

/** What the buttons beside the reference entries do, in the editor and in reading view. */

export function marginActions(plugin: SciGraphPlugin): EntryActions {
	return {
		entries: (path: string) => entriesOf(plugin, path),
		open: (link: EntryLink) => {
			if (link.target) void openWork(plugin.app, link.target, LINK_PLACE);
		},
		retarget: (path: string, reference: ReferenceEntry) => pickTarget(plugin, path, reference),
		reject: (path: string, reference: ReferenceEntry) => decide(plugin, path, (work) => rejectLink(plugin.corpus, work.id, reference.id)),
		accept: (path: string, reference: ReferenceEntry, target: string) => decide(plugin, path, (work) => retarget(plugin.corpus, work.id, reference.id, target)),
		labelOf: (target: string) => {
			const work = plugin.index.resolve(target);
			return work ? workLabel(work, plugin.settings.labelLanguage) : target;
		},
	};
}

function entriesOf(plugin: SciGraphPlugin, path: string): { reference: ReferenceEntry; link: EntryLink }[] {
	const work = plugin.index.workOfNote(path);
	if (!work) return [];
	return work.references.filter((r) => !r.orphaned).map((reference) => ({ reference, link: entryLink(work, reference, plugin.index) }));
}

function decide(plugin: SciGraphPlugin, path: string, action: (work: WorkFile) => EpisodeFile[]): void {
	const work = plugin.index.workOfNote(path);
	if (!work) return;
	void plugin.save(action(work));
	plugin.changed();
}

function pickTarget(plugin: SciGraphPlugin, path: string, reference: ReferenceEntry): void {
	const works = [...plugin.index.works.values()].filter((w) => !w.redirect && w.note !== path);
	new WorkPicker(plugin.app, works, plugin.settings.labelLanguage, (target) => decide(plugin, path, (work) => retarget(plugin.corpus, work.id, reference.id, target.id))).open();
}

export function entryMenu(plugin: SciGraphPlugin, work: WorkFile, reference: ReferenceEntry, event: MouseEvent): void {
	const path = work.note;
	if (!path) return;
	const menu = new Menu();
	menu.addItem((i) => i.setTitle('Choose another work').setIcon('search').onClick(() => pickTarget(plugin, path, reference)));
	menu.addItem((i) => i.setTitle('Reject').setIcon('x').onClick(() => decide(plugin, path, (w) => rejectLink(plugin.corpus, w.id, reference.id))));
	menu.showAtMouseEvent(event);
}
