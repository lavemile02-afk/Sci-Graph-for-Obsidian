import type SciGraphPlugin from '../plugin';
import { ExportModal } from './exportModal';
import { openGraph, openReadingList, openSearch, openWorkSheet } from './navigation';
import { reviewAmbiguous } from './readingActions';
import { ReceiveModal } from './receiveModal';
import { SendModal } from './sendModal';
import { WelcomeModal } from './welcomeModal';

/** The ribbon icons and the commands of the plugin. */
export function registerCommands(plugin: SciGraphPlugin): void {
	const { app, actions } = plugin;
	plugin.addRibbonIcon('waypoints', 'Open the work graph', () => void openGraph(app));
	plugin.addCommand({ id: 'open-graph', name: 'Open the work graph', callback: () => void openGraph(app) });
	plugin.addCommand({ id: 'open-reading-list', name: 'Open the reading list', callback: () => void openReadingList(app) });
	plugin.addCommand({ id: 'review-ambiguous-references', name: 'Review ambiguous references', callback: () => reviewAmbiguous(plugin) });
	plugin.addCommand({ id: 'find-ghost-notes', name: 'Find ghost notes of works in the vault', callback: () => actions.findGhostNotes() });
	plugin.addCommand({ id: 'find-duplicate-works', name: 'Find duplicate works', callback: () => actions.findDuplicates() });
	plugin.addCommand({ id: 'merge-copies', name: 'Merge copies of works', callback: () => void actions.offerMergeCopies() });
	plugin.addCommand({ id: 'undo-merge-copies', name: 'Undo the last merge of copies', callback: () => void actions.undoLastMerge() });
	plugin.addCommand({ id: 'import-bibliography-file', name: 'Import a bibliography file…', callback: () => plugin.imports.choose() });
	plugin.addCommand({ id: 'migrate-old-properties', name: 'Migrate old properties to standard ones', callback: () => actions.migrateKeys() });
	plugin.addCommand({ id: 'compute-vectors', name: 'Compute the vectors of the works', callback: () => void plugin.vectors.compute() });
	plugin.addCommand({ id: 'recompute-map', name: 'Recompute the map', callback: () => void plugin.map.recompute() });
	plugin.addCommand({ id: 'undo-recompute-map', name: 'Undo the last recomputation of the map', callback: () => void plugin.map.undo() });
	plugin.addCommand({ id: 'cancel-map', name: 'Cancel the map computation', callback: () => plugin.map.cancel() });
	plugin.addCommand({ id: 'export-corpus', name: 'Export the corpus…', callback: () => new ExportModal(plugin).open() });
	plugin.addCommand({ id: 'send-works', name: 'Send works…', callback: () => new SendModal(plugin).open() });
	plugin.addCommand({ id: 'receive-works', name: 'Receive works…', callback: () => new ReceiveModal(plugin).open() });
	plugin.addRibbonIcon('text-search', 'Search the corpus', () => void openSearch(app));
	plugin.addCommand({ id: 'search-corpus', name: 'Search the corpus', callback: () => void openSearch(app) });
	plugin.addRibbonIcon('library', 'Open the work sheet', () => void openWorkSheet(app));
	plugin.addCommand({ id: 'open-work-sheet', name: 'Open the work sheet', callback: () => void openWorkSheet(app) });
	plugin.addCommand({ id: 'show-guide', name: 'Show the getting-started guide', callback: () => new WelcomeModal(plugin).open() });
}
