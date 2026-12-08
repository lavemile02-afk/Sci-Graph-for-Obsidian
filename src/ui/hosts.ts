import { attachMoved, refuseMove } from '../ingest/decisions';
import { discardGhostChanges, setGhostValue, setUserText } from '../ingest/ghostActions';
import { breather } from '../core/cooperative';
import type SciGraphPlugin from '../plugin';
import type { GhostHost } from '../views/ghost/ghostView';
import type { GraphHost } from '../views/graph/graphView';
import type { WorkSheetHost } from '../views/panel/workSheetView';
import type { SearchViewHost } from '../views/search/searchView';
import { ClosenessSource } from './closenessSource';
import { buildSummary } from './searchCommand';
import { readingHost } from './readingActions';
import { guideHost } from './guideActions';
import { entryMenu } from './entryActions';
import { graphViews, LINK_PLACE, openWork, placeOf, renderSheets, sheets } from './navigation';

/** What each view asks of the plugin, as the plugin answers it. */

/** The banner of the catalogues, shown by the views that have one. */
function banner(plugin: SciGraphPlugin) {
	return { catalogueStatus: () => plugin.catalogues.status(), continueCatalogues: () => plugin.catalogues.continueWaiting() };
}

export function sheetHost(plugin: SciGraphPlugin): WorkSheetHost {
	const closeness = new ClosenessSource(plugin);
	return {
		index: plugin.index,
		language: () => plugin.settings.labelLanguage,
		activeNote: () => plugin.activeNote ?? plugin.app.workspace.getActiveFile(),
		isLiterature: (file) => plugin.isLiterature(file),
		openSettings: () => plugin.openSettings(),
		moveProposalsOf: (path) => plugin.corpus.moveProposals.filter((m) => m.path === path),
		acceptMove: (path, work) => {
			attachMoved(plugin.corpus, path, work);
			plugin.changed();
		},
		refuseMove: (path, work) => {
			refuseMove(plugin.corpus, path, work);
			renderSheets(plugin.app);
		},
		openWork: (work) => void openWork(plugin.app, work, LINK_PLACE),
		openEntryMenu: (work, reference, event) => entryMenu(plugin, work, reference, event),
		renderReference: (work) => plugin.renderReference(work),
		ghostCandidates: (note) => plugin.actions.candidatesOf(note),
		attachGhost: (note, ghost) => plugin.actions.attach(note, ghost),
		refuseGhost: (note, ghost) => plugin.actions.refuse(note, ghost),
		pickGhost: (note) => plugin.actions.pickGhostFor(note),
		pickMerge: (work) => plugin.actions.pickMerge(work),
		hasTransfer: (path) => plugin.actions.pendingTransfers.has(path),
		openTransfer: (path) => plugin.actions.openTransfer(path),
		completeWork: (work) => plugin.catalogues.completeWork(work),
		closeness: () => closeness.get(),
		sheetPanel: (work) => plugin.sheets.panel(work),
		openQuote: (work, anchor, event) => void plugin.sheets.openQuote(work.id, anchor, placeOf(event)),
	};
}

export function ghostHost(plugin: SciGraphPlugin): GhostHost {
	return {
		...banner(plugin),
		index: plugin.index,
		language: () => plugin.settings.labelLanguage,
		folderLabel: () => plugin.actions.folderLabel(),
		setValue: (work, key, text) => {
			setGhostValue(plugin.corpus, work, key, text);
			if (key === 'DOI') plugin.actions.warnTakenDoi(work, text);
			plugin.changed();
		},
		waitsForCatalogue: (work) => plugin.catalogues.service.waitsForCatalogue(work),
		setText: (work, text) => {
			setUserText(plugin.corpus, work, text);
			plugin.changed();
		},
		discard: (work) => {
			discardGhostChanges(plugin.corpus, work);
			plugin.changed();
		},
		createNote: (work, leaf) => plugin.actions.createNote(work, leaf),
		inMyVault: (work) => plugin.actions.pickNoteFor(work),
		freeLinks: (work) => plugin.actions.freeLinks(work),
		download: (work, url) => plugin.actions.download(work, url),
		shown: () => plugin.followActiveNote(),
	};
}

export function graphHost(plugin: SciGraphPlugin): GraphHost {
	return {
		...banner(plugin),
		reading: readingHost(plugin),
		guide: guideHost(plugin),
		workMenu: (id, event) => {
			const work = plugin.index.resolve(id);
			if (work) plugin.menu.show(work, event);
		},
		index: plugin.index,
		graphData: (filters) => plugin.graphData.get(plugin.index, plugin.settings.labelLanguage, filters, breather()),
		language: () => plugin.settings.labelLanguage,
		ready: () => plugin.ready,
		state: () => plugin.graphState,
		saveState: () => void plugin.saveSettings(),
		openWork: (id, place) => {
			const work = plugin.index.resolve(id);
			if (work) void openWork(plugin.app, work, place);
		},
		doubleClickOpens: () => (plugin.settings.doubleClickOpens === 'graph' ? 'graph' : 'tab'),
		mapPoints: () => plugin.settings.mapPoints,
		setMapPoints: (choice) => {
			plugin.settings.mapPoints = choice;
			void plugin.saveSettings();
			for (const view of graphViews(plugin.app)) view.pointsChanged();
		},
		paletteChanged: () => {
			void plugin.saveSettings();
			for (const view of graphViews(plugin.app)) view.retheme();
		},
		smoothEdges: () => plugin.settings.smoothEdges,
		idleSettings: () => {
			const s = plugin.settings;
			return { enabled: s.idleEnabled, delay: Number(s.idleDelay) };
		},
		// The sheet shows the selected work; without a selection, it follows the active note again.
		selectWork: (id) => {
			if (id) for (const sheet of sheets(plugin.app)) sheet.showWork(id);
			else plugin.followActiveNote();
		},
		readPositions: async () => (await plugin.store.readCacheJson<Record<string, Record<string, [number, number]>>>('positions.json')) ?? {},
		writePositions: (positions) => plugin.writePositionsSoon(positions),
		openSettings: () => plugin.openSettings(),
		pendingMapWorks: () => plugin.map.pending,
		checkMapUpdate: () => plugin.map.checkPending(),
		updateMap: () => plugin.map.update(),
		rebuildBundles: () => void plugin.map.rebuildBundles(),
		drawnLinks: () => plugin.map.drawnLinks(),
		orderLinks: (positions, links) => plugin.map.orderLinks(positions, links),
		collections: () => plugin.imports.collections(),
	};
}

export function searchHost(plugin: SciGraphPlugin): SearchViewHost {
	const { search } = plugin;
	return {
		search: (text, mode, onProgress) => search.search(text, mode, onProgress),
		indexSummary: () => buildSummary(search.lastBuild),
		texts: (work, ids) => search.texts(work, ids),
		label: (work) => search.label(work),
		sectionLines: (work, passages) => plugin.sheets.sectionLines(work, passages),
		openSection: (work, passage, place) => void plugin.sheets.openSection(work, passage, place),
		open: (work, passage, place) => void search.open(work, passage, place),
		downloadModel: () => search.downloadModel(),
		defaultMode: () => search.defaultMode(),
		onIndexChanged: (listener) => search.onIndexChanged(listener),
		closed: () => search.release(),
	};
}