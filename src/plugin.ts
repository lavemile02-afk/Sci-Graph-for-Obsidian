import { App, FileView, getFrontMatterInfo, Notice, parseYaml, Plugin, TAbstractFile, TFile, TFolder, WorkspaceLeaf, WorkspaceParent } from 'obsidian';
import { Activity } from './core/activity';
import { breather } from './core/cooperative';
import { storedWork } from './core/ghosts';
import { GraphIndex } from './core/graphIndex';
import { migrateFiles } from './core/migrate';
import { migrateV4 } from './core/migrateV4';
import type { EpisodeFile, WorkFile } from './core/model';
import { SCHEMA_VERSION, timestamp } from './core/model';
import { buildSnapshot, fingerprint } from './core/snapshot';
import { SciGraphStore } from './core/store';
import { cslForReference } from './format/csl';
import { isReadingList } from './format/readingNote';
import type { Rendered } from './format/references';
import { ReferenceService } from './format/service';
import { consolidateGhosts } from './ingest/copies';
import { Corpus, NoteInput } from './ingest/corpus';
import { withoutProperties } from './ingest/noteText';
import { proposeMoves } from './ingest/decisions';
import { marginExtension, marginPostProcessor } from './ui/marginButtons';
import { CatalogueActions } from './ui/catalogueActions';
import { registerCommands } from './ui/commands';
import { marginActions } from './ui/entryActions';
import { ghostHost, graphHost, searchHost, sheetHost } from './ui/hosts';
import { ghostViews, graphViews, openWork, placeOf, renderSheets, sheets } from './ui/navigation';
import { GraphDataCache } from './views/graph/graphData';
import { isQuery, SciGraphSettings, settingsFrom, TRUST_SETTING } from './ui/settingsRegistry';
import { SciGraphSettingTab } from './ui/settingsTab';
import { MapController } from './ui/mapCommand';
import { graphWorks } from './ui/mapWorks';
import { gzipInWorker } from './workers/gzipRunner';
import { ImportActions } from './ui/importActions';
import { VectorController } from './ui/vectorCommand';
import { SearchController } from './ui/searchCommand';
import { SheetsController } from './ui/sheetsController';
import { REVIEW_VIEW, ReviewView } from './views/review/reviewView';
import { vaultFiles } from './ui/vaultFiles';
import { WorkActions } from './ui/workActions';
import { WorkMenu } from './ui/workMenu';
import { WelcomeModal } from './ui/welcomeModal';
import { queryMatcher } from './views/graph/colorGroups';
import { GHOST_VIEW, GhostView } from './views/ghost/ghostView';
import { defaultGraphState, graphStateFrom } from './views/graph/graphHost';
import { GRAPH_VIEW, GraphState, GraphView } from './views/graph/graphView';
import { WORK_SHEET_VIEW, WorkSheetView } from './views/panel/workSheetView';
import { SEARCH_VIEW, SearchView } from './views/search/searchView';

/** Long enough that typing in a note never writes it; the first reading of a corpus still gets one soon. */
const SNAPSHOT_DELAY = 20000;

/** Wiring only: what the plugin does lives in the layers it assembles. */
export default class SciGraphPlugin extends Plugin {
	settings: SciGraphSettings = settingsFrom(null);
	graphState: GraphState = defaultGraphState();
	private positionsTimer: number | null = null;
	private positionsToWrite: Record<string, Record<string, [number, number]>> | null = null;
	readonly index = new GraphIndex();
	readonly corpus = new Corpus(this.index, {
		// `user` and `note` are always trusted; the others as the settings say (decision 18).
		trusted: (source) => source === 'user' || source === 'note' || (source in TRUST_SETTING && this.settings[TRUST_SETTING[source] as keyof SciGraphSettings] === true),
		readsCitationLinks: () => this.settings.readCitationLinks,
	});
	store!: SciGraphStore;
	actions!: WorkActions;
	catalogues!: CatalogueActions;
	imports!: ImportActions;
	menu!: WorkMenu;
	vectors!: VectorController;
	map!: MapController;
	/** The downloads and computations under way. */
	readonly activity = new Activity();
	private settingTab!: SciGraphSettingTab;
	search!: SearchController;
	sheets!: SheetsController;
	/** What the statements in memory were read with: a change means reading them again. */
	private readWith = '';
	private linksRead = true;
	private unloaded = false;
	/** Goes up when links change: the open editors read them again. */
	private linksVersion = 0;
	readonly graphData = new GraphDataCache();
	ready = false;
	/** The corpus is being read, at the start or after the literature notes changed. */
	private loading = false;
	/** What the corpus in memory was read with. */
	private scopeRead = '';
	/** The style in use: a path typed letter by letter is not a wrong path until it has settled. */
	private styleInUse = '';
	/** The note last active, in any window. */
	activeNote: TFile | null = null;
	/** Saves run one after the other: two at once could write a file from a corpus being read again. */
	private saving: Promise<void> = Promise.resolve();
	private saveTimer: number | null = null;
	private settingsTimer: number | null = null;
	private snapshotTimer: number | null = null;
	/** Note path → [modified time, size], as the last reading saw it: an unchanged note is not read. */
	private seen: Record<string, [number, number]> = {};
	private readonly pending = new Map<string, number>();
	private readonly references = new ReferenceService(
		() => this.styleInUse,
		(path) => this.app.vault.adapter.read(path),
		() => (this.settings.labelLanguage === 'fr' ? 'fr-CA' : 'en-US'),
		(error) => {
			console.warn('Sci-Graph: could not read the reference style', error);
			new Notice('This reference style cannot be read: APA 7 is used instead.');
		},
	);

	async onload(): Promise<void> {
		// What a version with features since removed saved is left unread (`settingsFrom`, `graphStateFrom`).
		const data = (await this.loadData()) as (Record<string, unknown> & { graphState?: Partial<GraphState> }) | null;
		this.settings = settingsFrom(data);
		this.graphState = graphStateFrom(data?.graphState);
		this.styleInUse = this.settings.referenceStyle.trim();
		this.store = new SciGraphStore(
			vaultFiles(this.app),
			(ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
			(message, error) => console.error(`Sci-Graph: ${message}`, error),
		);
		this.actions = new WorkActions(this.app, this.corpus, this.store, {
			settings: () => this.settings,
			changed: (episodes) => {
				if (episodes) void this.save(episodes);
				this.changed();
			},
			readAgain: (path) => {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (file instanceof TFile) this.schedule(file);
			},
			notesInScope: () => this.app.vault.getMarkdownFiles().filter((f) => this.isLiterature(f)),
		});
		this.catalogues = new CatalogueActions(this.app, this.corpus, this.store, {
			settings: () => this.settings,
			changed: (episodes) => {
				if (episodes?.length) void this.save(episodes);
				this.changed();
			},
			addLinks: (links) => this.actions.addLinks(links),
			dropLinks: () => this.actions.dropLinks(),
			graphWorks: () => graphWorks(this.index, this.settings.labelLanguage, this.graphState.filters, breather(25)),
			readAgain: () => void this.rescope(true),
			referencesChanged: () => this.map.referencesChanged(),
		});
		this.catalogues.register(this);
		const language = () => this.settings.labelLanguage;
		this.imports = new ImportActions(this.app, this.corpus, this.store, {
			language,
			changed: (episodes) => {
				if (episodes?.length) void this.save(episodes);
				this.changed();
			},
		});
		this.menu = new WorkMenu(this.app, this.corpus, this.actions, {
			language,
			openWork: (work, event) => void this.openWork(work, event),
			changed: (episodes) => {
				if (episodes?.length) void this.save(episodes);
				this.changed();
			},
			episode: (id) => this.store.loadEpisode(id),
		});
		this.registerView(REVIEW_VIEW, (leaf: WorkspaceLeaf) => new ReviewView(leaf, this.sheets.reviewHost(this.imports.reviewHost(this.catalogues.reviewHost(language)))));
		this.vectors = new VectorController(this);
		this.map = new MapController(this);
		this.search = new SearchController(this);
		this.sheets = new SheetsController(this);
		this.settingTab = new SciGraphSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		this.registerView(WORK_SHEET_VIEW, (leaf: WorkspaceLeaf) => new WorkSheetView(leaf, sheetHost(this)));
		this.registerView(GHOST_VIEW, (leaf: WorkspaceLeaf) => new GhostView(leaf, ghostHost(this)));
		this.registerView(GRAPH_VIEW, (leaf: WorkspaceLeaf) => new GraphView(leaf, graphHost(this)));
		this.registerView(SEARCH_VIEW, (leaf: WorkspaceLeaf) => new SearchView(leaf, searchHost(this)));
		registerCommands(this);
		const actions = marginActions(this);
		this.registerEditorExtension(marginExtension(actions, () => this.linksVersion));
		this.registerMarkdownPostProcessor(marginPostProcessor(actions));
		// Coming back to a window tells no leaf change: the sheet follows the window itself. Here, for the windows the layout restores.
		this.registerDomEvent(window, 'focus', () => this.followWindow(this.app.workspace.rootSplit));
		this.registerEvent(this.app.workspace.on('window-open', (floating, opened) => {
			this.registerDomEvent(opened, 'focus', () => this.followWindow(floating));
		}));
		this.app.workspace.onLayoutReady(() => void this.start());
		// No saved data: the plugin has just been installed. Saved at once, so the guide shows only this time.
		if (data === null) {
			this.app.workspace.onLayoutReady(() => {
				void this.saveSettings();
				new WelcomeModal(this).open();
			});
		}
	}

	/** Opens a work: its note, or its ghost view. Also what the in-Obsidian checks call. */
	openWork(work: WorkFile, event: MouseEvent): Promise<void> {
		return openWork(this.app, work, placeOf(event));
	}

	private followWindow(root: WorkspaceParent): void {
		this.followActiveNote(this.app.workspace.getMostRecentLeaf(root));
	}

	onunload(): void {
		this.unloaded = true;
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		if (this.settingsTimer !== null) window.clearTimeout(this.settingsTimer);
		if (this.snapshotTimer !== null) window.clearTimeout(this.snapshotTimer);
		if (this.positionsTimer !== null) window.clearTimeout(this.positionsTimer);
		for (const timer of this.pending.values()) window.clearTimeout(timer);
		this.catalogues.disconnect();
		this.catalogues.stopWatching();
		this.vectors.destroy();
		this.map.destroy();
		this.search.destroy();
		this.sheets.destroy();
		void this.save().then(() => this.saveSnapshot());
	}

	async saveSettings(): Promise<void> {
		await this.saveData({ ...this.settings, graphState: this.graphState });
	}

	/** A query or a path is typed letter by letter: both are used when they have settled. */
	onSettingsChanged(): void {
		if (this.settings.referenceStyle.trim() === this.styleInUse) renderSheets(this.app);
		for (const view of graphViews(this.app)) view.pointsChanged();
		// The model of the map may be another one: the guide to a first map says which.
		this.activity.changed();
		this.sheets.settingsChanged();
		this.afterSettling();
	}

	private afterSettling(): void {
		if (this.settingsTimer !== null) window.clearTimeout(this.settingsTimer);
		this.settingsTimer = window.setTimeout(() => {
			this.settingsTimer = null;
			this.styleInUse = this.settings.referenceStyle.trim();
			// Links are read from the notes, and the snapshot holds what they said: they need the notes again.
			const links = this.settings.readCitationLinks !== this.linksRead;
			if (links || this.settings.literatureQuery.trim() !== this.scopeRead || this.trustSignature() !== this.readWith) void this.rescope(links);
			else renderSheets(this.app);
		}, 2000);
	}

	/** Trust decides the status of everything that is computed again. */
	private trustSignature(): string {
		return JSON.stringify(Object.values(TRUST_SETTING).map((id) => this.settings[id]));
	}

	// ----- Reading the corpus -----

	/** The literature notes are not the ones the corpus was read with: it is read again, from what is on disk. */
	private async rescope(ignoreSnapshot = false): Promise<void> {
		if (this.loading) {
			this.afterSettling();
			return;
		}
		this.loading = true;
		this.ready = false;
		for (const timer of this.pending.values()) window.clearTimeout(timer);
		this.pending.clear();
		await this.save();
		if (this.snapshotTimer !== null) window.clearTimeout(this.snapshotTimer);
		this.snapshotTimer = null;
		this.index.clear();
		this.corpus.reset();
		this.seen = {};
		try {
			await this.readCorpus(ignoreSnapshot);
		} catch (error) {
			console.error('Sci-Graph: could not read the corpus', error);
		}
	}

	isLiterature(file: TFile): boolean {
		// An exported reading list is never a publication (spec 11.2); before the cache has read it, its readers check the text.
		if (isReadingList(this.app.metadataCache.getFileCache(file)?.frontmatter)) return false;
		const setting = this.settings.literatureQuery.trim();
		if (!setting) return true;
		if (!isQuery(setting) && this.app.vault.getAbstractFileByPath(setting.replace(/\/+$/, '')) instanceof TFolder) return file.path.startsWith(`${setting.replace(/\/+$/, '')}/`);
		return queryMatcher(this.app, setting, 'title')(file);
	}

	private async input(file: TFile): Promise<NoteInput> {
		const text = await this.app.vault.cachedRead(file);
		return { path: file.path, text, frontmatter: this.app.metadataCache.getFileCache(file)?.frontmatter ?? this.frontmatterIn(text) };
	}

	/** Obsidian's cache may not have reached a note yet (a vault opened for the first time): a note read without its properties would look like another work. */
	frontmatterIn(text: string): Record<string, unknown> | null {
		const info = getFrontMatterInfo(text);
		if (!info.exists) return null;
		try {
			return parseYaml(info.frontmatter) as Record<string, unknown> | null;
		} catch {
			return null;
		}
	}

	/** Not in Obsidian's published API, but stable: the settings window has no other way in. */
	openSettings(): void {
		const { setting } = this.app as App & { setting: { open(): void; openTabById(id: string): void } };
		setting.open();
		setting.openTabById(this.manifest.id);
	}

	/** The settings, at the row that downloads the model of the map. */
	openModelSettings(): void {
		this.settingTab.revealModel = true;
		this.openSettings();
	}

	private async start(): Promise<void> {
		try {
			this.loading = true;
			await this.readCorpus();
			// Turned off while the corpus was read (seconds on a laptop): events registered now would never be removed.
			if (this.unloaded) return;
			this.registerEvent(this.app.vault.on('create', (file) => {
				if (file instanceof TFile && file.extension === 'md') this.schedule(file);
			}));
			this.registerEvent(this.app.vault.on('rename', (file, old) => this.onRename(file, old)));
			this.registerEvent(this.app.vault.on('delete', (file) => this.onDelete(file)));
			this.registerEvent(this.app.metadataCache.on('changed', (file) => this.schedule(file)));
			// The map is behind on a note that was added or whose text changed (debounced by the controller).
			const mapMayBeBehind = (): void => void this.map.checkPending();
			this.registerEvent(this.app.vault.on('create', mapMayBeBehind));
			this.registerEvent(this.app.vault.on('modify', mapMayBeBehind));
			this.registerEvent(this.app.vault.on('delete', mapMayBeBehind));
			this.registerEvent(this.app.vault.on('rename', mapMayBeBehind));
			this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => this.followActiveNote(leaf)));
			this.registerEvent(this.app.workspace.on('file-open', (file) => {
				if (file) this.activeNote = file;
				this.followActiveNote();
			}));
		} catch (error) {
			console.error('Sci-Graph: could not read the corpus', error);
		}
	}

	/** From the files to the corpus in memory. Works of notes that are not literature notes stay on disk, out of the graph. */
	private async readCorpus(ignoreSnapshot = false): Promise<void> {
		try {
			this.scopeRead = this.settings.literatureQuery.trim();
			this.readWith = this.trustSignature();
			this.linksRead = this.settings.readCitationLinks;
			await this.store.moveCataloguesOutOfCache();
			await this.catalogues.service.load();
			this.catalogues.watchRenewal();
			let rebuilt = false;
			const migrated = migrateFiles(await this.store.loadWorks(), await this.store.loadGhosts(), this.corpus.trusted);
			// After the older migrations; it rewrites paths.json, which is read next.
			await migrateV4(vaultFiles(this.app));
			// paths.json is the reference for where a note is (specification 9.1).
			this.corpus.paths = await this.store.loadPaths();
			const noteOf = new Map(Object.entries(this.corpus.paths).map(([path, id]) => [id, path]));
			for (const work of migrated.works) {
				const path = noteOf.get(work.id) ?? work.note;
				if (path && !this.pathIsLiterature(path)) this.corpus.setAside(work);
				else this.index.put(work);
			}
			for (const id of migrated.rewrite) this.corpus.dirtyWorks.add(id);
			for (const id of migrated.removed) this.corpus.removedWorks.add(id);
			for (const shard of migrated.shards) this.corpus.dirtyShards.add(shard);
			if (migrated.older) await this.store.removeReadingEpisodes();
			const pause = breather();
			const snapshot = ignoreSnapshot ? null : await this.store.loadSnapshot(pause);
			if (snapshot?.fingerprint ===fingerprint(this.index.works.values(), this.corpus.trusted)) {
				await this.corpus.loadSnapshot(snapshot, migrated.stored, pause);
				this.seen = snapshot.notes;
			} else {
				await this.corpus.loadStoredGhosts(migrated.stored, pause);
				rebuilt = true;
			}
			await this.actions.loadLinks();
			for (const kind of ['person', 'venue', 'concept', 'keyword'] as const) {
				const file = await this.store.loadEntities(kind);
				for (const [id, entity] of Object.entries(file.entities)) this.index.entities[kind].set(id, entity);
			}
			await this.sheets.load();
			await this.readAll();
			// The catalogues' statements live in the snapshot: without it they are laid again.
			if (rebuilt) {
				this.actions.addLinks(await this.catalogues.service.replay());
			} else {
				// What an action kept after the snapshot was saved (Obsidian closed during it, say).
				this.actions.addLinks(await this.catalogues.service.replay(snapshot?.catalogues ?? 'all'));
			}
			// The collections of the imported files, now that their works are known.
			await this.imports.refresh();
			this.ready = true;
			this.sheets.start();
			// Views restored with the layout opened before there was anything to show.
			this.changed();
			this.followActiveNote();
			for (const view of graphViews(this.app)) void view.loadData();
		} finally {
			this.loading = false;
		}
	}

	/** A note no longer there is not outside the literature notes: it is looked for as a note that went away. */
	private pathIsLiterature(path: string): boolean {
		const file = this.app.vault.getAbstractFileByPath(path);
		return !(file instanceof TFile) || this.isLiterature(file);
	}

	/** Notes the plugin has just written (received works): read at once, all of them before their links, as at the start. */
	async readNewNotes(paths: readonly string[]): Promise<void> {
		// A query on tags or properties needs Obsidian's cache of the note, which arrives a moment after the file.
		for (const path of paths) {
			const file = this.app.vault.getAbstractFileByPath(path);
			for (let wait = 0; file instanceof TFile && !this.app.metadataCache.getFileCache(file) && wait < 50; wait++) await new Promise((resolve) => window.setTimeout(resolve, 100));
		}
		await this.readAll();
	}

	/** Every literature note: first what each says of its work, then the links, so they find each other. */
	private async readAll(): Promise<void> {
		// In a fixed order, so that reading the notes again from nothing gives the same ghosts.
		const files = this.app.vault.getMarkdownFiles().filter((f) => this.isLiterature(f)).sort((a, b) => a.path.localeCompare(b.path));
		const changes = this.corpus.watchChanges();
		// Against every note of the vault: a note outside the query is not a note that went away.
		this.corpus.reconcile(this.app.vault.getMarkdownFiles().map((f) => f.path));
		const pause = breather();
		const inputs: NoteInput[] = [];
		const known = new Set(Object.keys(this.corpus.paths));
		const created: WorkFile[] = [];
		for (const file of files) {
			const last = this.seen[file.path];
			if (last?.[0] === file.stat.mtime && last[1] === file.stat.size && this.index.workOfNote(file.path)) continue;
			const stamp: [number, number] = [file.stat.mtime, file.stat.size];
			// A note that cannot be read (locked, damaged) is skipped, not the whole corpus, and tried again next time.
			try {
				const input = await this.input(file);
				this.seen[file.path] = stamp;
				if (isReadingList(input.frontmatter)) continue;
				const work = this.corpus.readNote(input);
				if (!known.has(file.path)) created.push(work);
				inputs.push(input);
				await this.sheets.noteRead(work.id, withoutProperties(input.text));
			} catch (error) {
				delete this.seen[file.path];
				console.error(`Sci-Graph: could not read ${file.path}`, error);
			}
			await pause();
		}
		for (const input of inputs) await this.corpus.linkNoteSoftly(input, pause);
		proposeMoves(this.corpus, created);
		// Notes saved with nothing new of their works leave the corpus as the snapshot has it: nothing to link again.
		if (changes()) {
			// A new note may be what entries without a link were waiting for.
			await this.corpus.relinkUnlinked(pause);
			await consolidateGhosts(this.corpus, pause);
			await this.corpus.pruneGhosts(pause);
			this.corpus.snapshotStale = true;
		}
		if (inputs.length > 0) {
			this.actions.offerAttachments();
			this.sheets.indexSoon();
		}
		this.changed();
	}

	/** Typing waits: a note is read again when its properties and text have settled. */
	private schedule(file: TFile): void {
		if (!this.isLiterature(file)) return;
		const before = this.pending.get(file.path);
		if (before !== undefined) window.clearTimeout(before);
		this.pending.set(file.path, window.setTimeout(() => {
			this.pending.delete(file.path);
			void this.readOne(file);
		}, 1500));
	}

	private async readOne(file: TFile): Promise<void> {
		// Obsidian tells of every note when it indexes a vault again: one unchanged has nothing new to say.
		const last = this.seen[file.path];
		if (last?.[0] === file.stat.mtime && last[1] === file.stat.size && this.index.workOfNote(file.path)) return;
		const input = await this.input(file);
		// Everything is being read again: this note is part of it.
		if (!this.ready || isReadingList(input.frontmatter)) return;
		this.seen[file.path] = [file.stat.mtime, file.stat.size];
		let work!: WorkFile;
		const changed = this.corpus.changes(() => {
			work = this.corpus.readNote(input);
			this.corpus.linkNote(input);
		});
		const reanchored = await this.sheets.noteRead(work.id, withoutProperties(input.text));
		this.sheets.indexSoon();
		this.actions.offerAttachments();
		// With nothing new, the snapshot is left as it is (writing it takes seconds): the next opening reads this note again.
		if (changed || reanchored) this.changed();
		// A tag or a property that is not the work's may still move the note in or out of a colour group.
		else for (const view of graphViews(this.app)) view.noteEdited();
	}

	private onRename(file: TAbstractFile, oldPath: string): void {
		if (!(file instanceof TFile) || file.extension !== 'md') return;
		this.corpus.renameNote(oldPath, file.path);
		this.sheets.indexSoon();
		if (this.isLiterature(file)) this.schedule(file);
		else if (this.index.workOfNote(file.path)) this.afterSettling(); // Moved out of the literature notes.
		this.changed();
	}

	private onDelete(file: TAbstractFile): void {
		if (!(file instanceof TFile)) return;
		// An edit still waiting to be read would bring the note's work back.
		window.clearTimeout(this.pending.get(file.path));
		this.pending.delete(file.path);
		this.corpus.removeNote(file.path);
		this.sheets.indexSoon();
		this.changed();
	}

	// ----- Saving -----

	changed(): void {
		this.linksVersion++;
		// Before the views are told: they build from the corpus as it is now.
		this.graphData.clear();
		this.map.corpusChanged();
		renderSheets(this.app);
		for (const view of ghostViews(this.app)) view.refresh();
		for (const leaf of this.app.workspace.getLeavesOfType(REVIEW_VIEW)) if (leaf.view instanceof ReviewView) void leaf.view.render();
		if (this.ready) for (const view of graphViews(this.app)) view.dataChanged();
		this.refreshEditors();
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.save();
		}, 1000);
	}

	save(extra: EpisodeFile[] = []): Promise<void> {
		this.saving = this.saving.then(() => this.writeChanges(extra)).catch((error) => console.error('Sci-Graph: could not save', error));
		return this.saving;
	}

	/** Writes what changed. Files are many: the hand is given back between them. */
	private async writeChanges(extra: EpisodeFile[]): Promise<void> {
		const works = [...this.corpus.dirtyWorks];
		this.corpus.dirtyWorks.clear();
		const pause = breather();
		for (const id of works) {
			const work = this.index.works.get(id);
			if (work) await this.store.saveWork(storedWork(work, this.corpus.trusted));
			await pause();
		}
		const removed = [...this.corpus.removedWorks];
		this.corpus.removedWorks.clear();
		for (const id of removed) if (!this.index.works.get(id)?.note) await this.store.removeWork(id);
		const shards = [...this.corpus.dirtyShards];
		this.corpus.dirtyShards.clear();
		for (const shard of shards) {
			await this.store.saveShard(shard, this.corpus.shardContent(shard));
			await pause();
		}
		for (const kind of this.corpus.dirtyEntities) {
			await this.store.saveEntities({ schema_version: SCHEMA_VERSION, kind, entities: Object.fromEntries(this.index.entities[kind]) });
		}
		this.corpus.dirtyEntities.clear();
		if (this.corpus.pathsChanged) {
			this.corpus.pathsChanged = false;
			await this.store.savePaths(this.corpus.paths);
		}
		const episodes = [...extra, ...this.corpus.finishEpisodes()];
		for (const episode of episodes) await this.store.saveEpisode(episode);
		// The snapshot only makes opening fast: it waits until things have settled. An episode ends an action (a
		// catalogue pass, an import, a review): the snapshot is written at once, since Obsidian may be closed right
		// after, and a closing window does not wait for it (its quit tasks are not awaited: seen on Windows).
		if (episodes.length > 0 && this.corpus.snapshotStale) {
			if (this.snapshotTimer !== null) window.clearTimeout(this.snapshotTimer);
			this.snapshotTimer = null;
			await this.saveSnapshot();
		} else if (this.corpus.snapshotStale && this.snapshotTimer === null) {
			this.snapshotTimer = window.setTimeout(() => {
				this.snapshotTimer = null;
				void this.saveSnapshot();
			}, SNAPSHOT_DELAY);
		}
	}

	private async saveSnapshot(): Promise<void> {
		if (!this.corpus.snapshotStale || this.loading) return;
		this.corpus.snapshotStale = false;
		const pause = breather();
		// Taken before the rows: a part laid while they are built is laid again at opening, which changes nothing.
		const catalogues = { ...this.catalogues.service.applied };
		const snapshot = await buildSnapshot(this.index.works.values(), fingerprint(this.index.works.values(), this.corpus.trusted), this.seen, timestamp(new Date()), this.corpus.trusted, pause);
		await this.store.saveSnapshot({ ...snapshot, catalogues }, pause, gzipInWorker);
	}

	// ----- What the views ask -----

	async renderReference(work: WorkFile): Promise<Rendered | null> {
		return (await this.renderReferences([work]))[0] ?? null;
	}

	/** The engine's references, by work id; none when it fails. */
	async renderReferences(works: readonly WorkFile[]): Promise<Rendered[]> {
		try {
			const apaInEnglish = this.styleInUse === '' && this.settings.labelLanguage !== 'fr';
			return await this.references.render(works.map((work) => cslForReference(work, (id) => this.index.entities.keyword.get(id)?.label, { apaInEnglish })));
		} catch (error) {
			console.error('Sci-Graph: could not render a reference', error);
			return [];
		}
	}

	/** Where the works were when the layout came to rest: rebuildable, and written once it has settled. */
	writePositionsSoon(positions: Record<string, Record<string, [number, number]>>): void {
		this.positionsToWrite = positions;
		if (this.positionsTimer !== null) return;
		this.positionsTimer = window.setTimeout(() => {
			this.positionsTimer = null;
			if (this.positionsToWrite) void this.store.writeCacheText('positions.json', JSON.stringify(this.positionsToWrite));
			this.positionsToWrite = null;
		}, 2000);
	}

	/** The leaf is told by Obsidian, for the window it is in: the sheet follows notes of detached windows too. */
	followActiveNote(leaf?: WorkspaceLeaf | null): void {
		if (leaf?.view instanceof FileView && leaf.view.file) this.activeNote = leaf.view.file;
		if (!this.ready || leaf?.view instanceof WorkSheetView) return;
		const ghost = this.app.workspace.getActiveViewOfType(GhostView);
		const graph = this.app.workspace.getActiveViewOfType(GraphView);
		for (const sheet of sheets(this.app)) sheet.showWork(ghost?.workShown?.id ?? graph?.selectedId ?? null);
	}

	/** An empty transaction, so that each editor's plugin sees the new version of the links. */
	private refreshEditors(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const editor = (leaf.view as { editor?: { cm?: { dispatch: (spec: object) => void } } }).editor;
			editor?.cm?.dispatch({});
		});
	}
}
