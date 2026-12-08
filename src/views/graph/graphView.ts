import { debounce } from 'obsidian';
import type { GraphEdge, GraphNode, WorkGraph } from '../../core/graphTypes';
import { breather, pause } from '../../core/cooperative';
import type { LayoutRunner } from '../../workers/layoutRunner';
import { LayoutStyle, LayoutUpdate } from '../../workers/layout';
import { applyGroups } from './graphGroups';
import { LayoutControl, Positions } from './graphLayoutRun';
import { Arrivals } from './arrivals';
import { edgesByWork, GraphFilters, graphKey, onSide, percentForCount, Side, subgraph, visibleIds, withoutIsolated } from './graphModel';
import { GraphLookView } from './graphLook';
import { labelThreshold } from './labels';
import { mapBudget } from './mapDetail';
import { buildPanels, PanelHost, Panels } from './panels';
import { setUpPointer } from './pointer';
import { Busy } from './busy';
import { GraphScene, SceneHost, SceneNode } from './scene';
import { WorkSuggest } from './workSuggest';
import { summaryOf } from './graphText';
import { MapControl } from './mapControl';
import { mapFilters } from '../../ui/mapWorks';
import { bundlesNeeded } from './bundlesNeeded';
import { readMapInto } from './mapReload';
import { MapUpdateButton } from './mapUpdateButton';
import { Overlays } from './overlays';
import { watchActivity } from './idleWatch';
import { bindWorkspace } from './viewEvents';
import { ReadingPanel } from './readingPanel';

export const GRAPH_VIEW = 'sci-graph-graph';

export type { GraphHost, GraphState } from './graphHost';

/** About this many works at first (decision 40): the rest is one move of the slider away. */
const DEFAULT_SHOWN = 3000;
const OPENING_ALPHA = 0.3;

/**
 * The graph of the literature. Nothing is drawn unless something changes: a frame
 * is requested when the layout moves, the pointer hovers, the camera moves or the
 * data change, and frames stop when all is still or the view is hidden.
 */
export class GraphView extends GraphLookView implements PanelHost, SceneHost {
	private panels: Panels | null = null;
	protected syncPanels(): void {
		this.panels?.sync();
	}
	private overlays: Overlays | null = null;
	private updateButton: MapUpdateButton | null = null;
	private reading: ReadingPanel | null = null;
	private displayRun = 0;
	private loading = 0;
	private full: WorkGraph | null = null;
	private order: string[] = [];
	private shownKey = '';
	private summary = '';
	private dataById = new Map<string, GraphNode>();
	private edgesOf = new Map<string, GraphEdge[]>();
	protected readonly run = new LayoutControl({ scene: () => this.scene, forces: () => this.saved.forces, writePositions: (positions) => this.host.writePositions(positions), busy: (on) => this.busy.set('layout', on) });
	private readonly busy = new Busy();
	private readonly arrivals = new Arrivals({
		scene: () => this.scene,
		data: (id) => this.dataById.get(id),
		edgesOf: (id) => this.edgesOf.get(id) ?? [],
		send: (message) => this.layout?.send(message),
		describe: () => this.describe(),
	});
	private readonly reload = debounce(() => void this.loadData(), 2000, true);
	private readonly extendSoon = debounce(() => this.applyVisible(), 120, true);

	/** The layout's worker, for the measures. */
	get layout(): LayoutRunner | null {
		return this.run.runner;
	}

	/** The places kept by style, for the measures. */
	get positions(): Positions {
		return this.run.positions;
	}

	get container(): HTMLElement {
		return this.contentEl;
	}

	getViewType(): string {
		return GRAPH_VIEW;
	}

	getDisplayText(): string {
		return 'Work graph';
	}

	getIcon(): string {
		return 'waypoints';
	}

	async onOpen(): Promise<void> {
		const el = this.contentEl;
		el.empty();
		el.addClass('sci-graph-view');
		this.overlays = new Overlays(el, this.host.guide);
		this.register(this.host.guide.listen(() => void this.overlays?.guide.update()));
		this.updateButton = new MapUpdateButton(el, this.host, () => this.isMap() && !!this.map.data);
		this.busy.mount(el);
		this.showBudget();
		const search = el.createDiv({ cls: 'sci-graph-view-search' }).createEl('input', { type: 'search', attr: { placeholder: 'Find a work', 'aria-label': 'Find a work in the graph' } });
		new WorkSuggest(this.app, search, () => this.scene.nodes.filter((n) => n.wanted).map((n) => n.data), (work) => this.goTo(work.id), (work) => this.preview(work?.id ?? null));
		this.scene = new GraphScene(el, this);
		this.map = new MapControl(this.app);
		await this.scene.init();
		this.scene.style = this.style();
		this.scene.pointScale = this.pointScale();
		this.scene.map.clouds.budget = mapBudget(this.host.mapPoints());
		this.scene.labelRadius = labelThreshold(this.saved.labels);
		this.panels = buildPanels(this);
		this.reading = new ReadingPanel(el, this.host.reading, {
			onGraph: (id) => this.dataById.has(id) && (!this.isMap() || this.map.wantedOf([id], null)?.has(id) !== false),
			preview: (id) => this.preview(id),
			changed: () => {
				this.applyVisible();
				this.panelChanged();
			},
		});
		const pixi = this.scene.pixi;
		if (!pixi) return;
		setUpPointer(this.scene, pixi.canvas, {
			drag: (node, x, y) => this.layout?.send({ type: 'drag', index: node.index, x, y }),
			release: (node) => this.layout?.send({ type: 'release', index: node.index }),
			open: (node, newTab) => this.host.openWork(node.data.id, (newTab ?? this.host.doubleClickOpens() === 'tab') || this.leaf),
			selected: (node) => this.selected(node),
			hint: (node) => this.showHint(node ?? this.scene.selected),
			menu: (node, event) => this.host.workMenu(node.data.id, event),
		});
		this.run.open(el.win, (update) => this.onLayout(update));
		this.retheme();
		bindWorkspace(this, () => this.scene, {
			themeChanged: () => this.retheme(),
			selectionCleared: () => this.selected(null),
		});
		watchActivity(this, el, () => this.scene, () => this.host.idleSettings());
		this.run.positions = await this.host.readPositions();
		await this.loadData();
	}

	/** The selected work's id, for the sheet. */
	get selectedId(): string | null {
		return this.scene?.selected?.data.id ?? null;
	}

	private selected(node: SceneNode | null): void {
		this.host.selectWork(node?.data.id ?? null);
		this.showHint(this.scene.hovered ?? node);
	}

	/** A result of the search: selected, and the camera goes to it. */
	private goTo(id: string): void {
		this.scene.goTo(id);
		this.selected(this.scene.selected);
	}

	/** A result of the search under the pointer stands out as a hovered work does. */
	private preview(id: string | null): void {
		const node = id ? (this.scene.byId.get(id) ?? null) : null;
		this.scene.setHovered(node?.wanted ? node : null);
		this.showHint(this.scene.hovered ?? this.scene.selected);
	}

	playIdle(): void {
		this.scene.startIdle(1500);
	}

	onResize(): void {
		if (this.scene?.pixi) this.scene.resize(this.contentEl.clientWidth, this.contentEl.clientHeight);
	}

	async onClose(): Promise<void> {
		this.loading++;
		this.run.close();
		this.busy.destroy();
		this.scene?.destroy();
	}

	/** The corpus changed: read again once it has settled. */
	dataChanged(): void {
		this.showBudget();
		if (this.scene?.pixi) this.reload();
	}

	private showBudget(): void {
		this.overlays?.showBudget(this.host);
	}

	async loadData(): Promise<void> {
		const run = ++this.loading;
		if (!this.host.ready()) {
			this.overlays?.status.setText('Reading the notes…');
			this.overlays?.setLoading('Reading the notes of the corpus…');
			return;
		}
		// This read takes the latest corpus: a read still waiting (the corpus changed just before) would only repeat it, and
		// could abort a slow first one.
		this.reload.cancel();
		const breathe = breather();
		// The Map always holds the citing works.
		const filters = this.isMap() ? mapFilters(this.saved.filters) : this.saved.filters;
		const { graph, order } = await this.host.graphData(filters);
		if (run !== this.loading || !this.scene.pixi) return;
		this.overlays?.setLoading(null);
		this.full = graph;
		this.order = order;
		this.dataById = new Map(graph.nodes.map((n) => [n.id, n]));
		await breathe();
		this.edgesOf = edgesByWork(graph);
		await readMapInto(this.map, this.scene, this.host, graph, this.shownKey.startsWith('map\u0001'), () => (this.shownKey = ''), () => this.rebuildBundlesIfLacking());
		if (run !== this.loading || !this.scene.pixi) return;
		this.showCurrent();
		this.host.checkMapUpdate();
		void this.reading?.refresh();
	}

	/** The "Update the map" button: only in the Map style, when a map exists and works are new to it or changed. */
	showMapUpdate(): void {
		this.updateButton?.show();
	}

	// ----- What is shown -----

	private showCurrent(): void {
		const full = this.full;
		if (!full || !this.scene.pixi) return;
		this.showMapUpdate();
		this.rebuildBundlesIfLacking();
		const base = this.hideIsolated() ? withoutIsolated(full) : full;
		const ids = this.shownIds(base);
		// The Map holds every work, at its place: the slider only shows or hides them (nothing to lay out).
		void this.display(this.isMap() ? base : subgraph(base, ids), ids);
	}

	/** `cache/` is not shared with a corpus: a map may arrive without its strings (not while they are smoothed). */
	private rebuildBundlesIfLacking(): void {
		if (this.isMap() && this.scene.pixi && bundlesNeeded(this.map.data !== null, this.map.bundles, this.map.smoothing !== null)) this.host.rebuildBundles();
	}

	/** The works the slider shows; on the Map, those of the side chosen. */
	private shownIds(graph: WorkGraph): ReadonlySet<string> {
		const slider = visibleIds(graph, this.order, this.percent());
		const ids = this.isMap() ? onSide(graph, this.saved.side, slider) : slider;
		// The reading list's rows keep their points, whatever the slider and the side hide.
		return this.reading?.listed.size ? new Set([...ids, ...this.reading.listed]) : ids;
	}

	/**
	 * The slider moved: the works to come join a queue, most relevant first, and the layout goes
	 * on with them, from where everything is, as Obsidian's graph does (decision 40).
	 */
	private applyVisible(): void {
		const full = this.full;
		if (!full || !this.scene.pixi) return;
		const base = this.hideIsolated() ? withoutIsolated(full) : full;
		const ids = this.shownIds(base);
		if (this.isMap()) {
			this.scene.setWanted(this.map.wantedOf(this.scene.nodes.map((n) => n.data.id), ids));
			this.describe();
			return;
		}
		const isIn = (id: string) => this.scene.byId.get(id)?.wanted === true;
		const leaving = [...this.order].reverse().filter((id) => isIn(id) && !ids.has(id)).map((id) => ({ id, arrive: false }));
		const arriving = this.order.filter((id) => ids.has(id) && !isIn(id)).map((id) => ({ id, arrive: true }));
		this.arrivals.set([...leaving, ...arriving]);
		this.scene.requestFrame();
		this.describe();
	}

	/** Before each frame: as many works as the window can take. */
	beforeFrame(now: number): boolean {
		return this.arrivals.step(now);
	}

	/** Works left to arrive or leave, for the measures. */
	get queueLength(): number {
		return this.arrivals.length;
	}

	/** Lays a graph out, unless it is the one already there. */
	private async display(graph: WorkGraph, wanted: ReadonlySet<string> | null): Promise<void> {
		const run = ++this.displayRun;
		this.arrivals.clear();
		// The chronological layout places a work by its year: another year is another layout.
		const key = `${this.scene.style}\u0001${graphKey(graph, this.scene.style === 'chronological')}`;
		// On the Map a work without a place is not drawn.
		const map = this.isMap();
		const shown = map ? this.map.wantedOf(graph.nodes.map((n) => n.id), wanted) : wanted;
		this.scene.setWanted(shown);
		if (key === this.shownKey) {
			if (this.scene.refresh(this.dataById)) {
				applyGroups(this.app, this.scene, this.saved.groups, this.host.collections());
				this.applyColors();
			}
			this.describe();
			return;
		}
		// A turn between the steps: each is short, all of them together are not.
		await pause();
		if (run !== this.displayRun || !this.scene.pixi) return;
		const restyled = this.shownKey !== '' && !this.shownKey.startsWith(`${this.scene.style}\u0001`);
		this.shownKey = key;
		// The Map: nothing lays it out, nothing moves at rest (PROTOCOL 4). Stopped before the works take their places: a
		// layout still running for the style before would send positions that overwrite them.
		if (map) this.run.halt();
		const { fromSaved, before } = this.scene.setGraph(graph, !map ? (this.positions[this.scene.style] ?? {}) : {}, restyled);
		if (map) {
			this.map.place(this.scene.nodes);
			this.scene.moved();
			this.scene.glide(this.map.frame);
		}
		this.scene.setWanted(shown);
		applyGroups(this.app, this.scene, this.saved.groups, this.host.collections());
		this.applyColors();
		await pause();
		if (run !== this.displayRun || !this.scene.pixi) return;
		// Back to a style that kept every shown work's place at rest: nothing moves (`LayoutControl.resume`).
		if (restyled && !map && this.run.keptAll()) this.run.resume();
		else this.startLayout(before > 0 && !restyled ? 0.5 : fromSaved > graph.nodes.length / 2 ? OPENING_ALPHA : 1);
		this.panels?.sync();
		this.describe();
		this.showEmpty(graph);
	}

	protected startLayout(alpha: number): void {
		if (this.isMap()) this.run.halt();
		else this.run.start(alpha);
	}

	private onLayout(update: LayoutUpdate): void {
		this.run.onUpdate(update);
	}

	private describe(): void {
		// Without a map nothing is drawn, and a count of what is shown would say "0 literature notes" beside the guide.
		this.summary = this.isMap() && !this.map.data ? '' : summaryOf(this.scene.nodes, this.scene.links) + (this.isMap() ? this.map.status() : '');
		this.overlays?.status.setText(this.summary);
		// Works that arrived since the colours were set get theirs.
		if (this.arrivals.length === 0 && this.colorBy() !== 'groups') this.applyColors();
		this.panels?.sync();
	}

	private showEmpty(graph: WorkGraph): void {
		this.overlays?.showEmpty(graph, this.isMap() && !this.map.data, () => this.host.openSettings());
	}

	private showHint(node: SceneNode | null): void {
		// On the Map, the links only drawn are the work's links as well: they are counted with the others.
		const drawn = node && this.isMap() ? this.scene.map.drawnOf(node, (id) => this.scene.byId.get(id)) : { out: [], inward: [] };
		this.overlays?.showHint(node, node ? (this.edgesOf.get(node.data.id) ?? []) : [], drawn, (id) => this.scene.byId.get(id)?.wanted === true, node ? this.map.keywords(node.data.id) : '');
	}

	// ----- SceneHost -----

	leftInset(): number {
		return this.reading?.inset(this.contentEl.clientWidth) ?? 0;
	}

	toggleReadingList(open?: boolean): void {
		this.reading?.toggle(open);
	}

	rightInset(): number {
		return this.panels?.insetOf(this.contentEl.clientWidth) ?? 0;
	}

	smoothEdges(): boolean {
		return this.host.smoothEdges();
	}

	reducedMotion(): boolean {
		return this.contentEl.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
	}
	// ----- PanelHost -----

	setStyle(style: LayoutStyle): void {
		const reread = !this.saved.filters.citingWorks && this.isMap() !== (style === 'map');
		this.saved.style = style;
		this.host.saveState();
		this.scene.style = style;
		this.scene.pointScale = this.pointScale();
		this.scene.cameraMode = 'fit';
		this.scene.showAxis();
		this.panels?.sync();
		// Into or out of the Map, which holds the citing works the filter leaves out: another graph.
		if (reread) void this.loadData();
		else this.showCurrent();
		// Works are counted only while a Map shows: entering it asks for the count.
		if (style === 'map') this.host.checkMapUpdate();
	}

	side(): Side {
		return this.saved.side;
	}

	setSide(side: Side): void {
		this.saved.side = side;
		this.host.saveState();
		this.applyVisible();
	}

	percent(): number {
		const stored = this.saved.visiblePercent;
		if (stored !== null) return stored;
		return this.full ? percentForCount(this.full, this.order, DEFAULT_SHOWN) : 0;
	}

	setPercent(percent: number): void {
		this.saved.visiblePercent = percent;
		this.host.saveState();
		this.extendSoon();
	}

	visibleSummary(): string {
		const full = this.full;
		if (!full) return '';
		return `${this.shownIds(full).size.toLocaleString()} of ${full.nodes.length.toLocaleString()} works.`;
	}

	filters(): GraphFilters {
		return this.saved.filters;
	}

	filtersChanged(): void {
		this.host.saveState();
		void this.loadData();
	}

	hideIsolated(): boolean {
		return this.saved.hideIsolated;
	}

	setHideIsolated(on: boolean): void {
		this.saved.hideIsolated = on;
		this.host.saveState();
		this.showCurrent();
	}
}
