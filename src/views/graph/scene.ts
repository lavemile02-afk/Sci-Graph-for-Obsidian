import { Application, Container, Graphics, Particle, Ticker } from 'pixi.js';
import type { WorkGraph } from '../../core/graphTypes';
import { CHRONOLOGICAL_POINT_SCALE } from '../../workers/shapes';
import type { LayoutStyle, LayoutUpdate } from '../../workers/layout';
import type { Camera } from './camera';
import { CameraMode, SceneCamera } from './sceneCamera';
import { SceneEdges } from './sceneEdges';
import { SceneFocus } from './sceneFocus';
import { linkAt, pickString, pulseColors } from './idleStrings';
import { IdleView } from './idleView';
import { DEFAULT_LABEL_SLIDER, labelThreshold } from './labels';
import { placeForStyle, placeNewWorks } from './placement';
import { LabelFrame, SceneLabels } from './sceneLabels';
import { MapLayer } from './mapLayer';
import type { MapFrame } from './mapPlace';
import { MapTween, reframe } from './mapTween';
import { SceneFrames } from './sceneFrames';
import { SceneWorks } from './sceneWorks';
import { CIRCLE_TEXTURE_RADIUS, fadeWorks, MAX_NODE_RADIUS, linksOf, paintNode, radiusOf, refreshNodes, SceneLink, SceneNode } from './sceneNode';
import { WorkLocator } from './workLocator';
import type { Theme } from './theme';
import { TimeAxis } from './timeAxis';

export type { SceneLink, SceneNode } from './sceneNode';

/** What the scene asks of its view. */
export interface SceneHost {
	/** The room taken by the open panels, on the right of the view. */
	rightInset(): number;
	/** The room taken by the reading list, on the left of the view. */
	leftInset(): number;
	reducedMotion(): boolean;
	/** Whether the canvas is drawn with multisampling: it multiplies the cost of every pixel (an integrated GPU drew the Map at 10 frames/s with it, 55 without). */
	smoothEdges(): boolean;
	/** Called before each frame is drawn; true if more frames are needed. */
	beforeFrame(now: number): boolean;
}

/** A point is never drawn smaller than this, in screen pixels (radius). */
const MIN_POINT_RADIUS_PX = 1;
/** The smallest radius a work has (`radiusOf`): below the zoom where this one reaches the minimum, no point's size depends on the zoom. */
const SMALLEST_WORK_RADIUS = 4;
/** In the Map style a point's size on screen follows the zoom (`pointPixels`): the works are painted again when it has changed by this share. */
const MAP_REPAINT_STEP = 0.05;

/** The drawing of the graph: Pixi on demand, and a frame only when something moves. */
export class GraphScene extends SceneWorks {
	pixi: Application | null = null;
	// Its own render group: moving the camera changes one matrix, not the transform of every work.
	readonly world = new Container({ isRenderGroup: true });
	protected readonly edges = new SceneEdges();
	private detailStale = true;
	/** The zoom the works were last painted at: the smallest size of a point follows it. */
	private paintedScale = 0;
	private readonly frames = new SceneFrames(() => this.container.win, () => !!this.pixi, () => this.frame());
	private readonly labels = new SceneLabels();
	/** The Map style's bundles, rings and names. */
	readonly map = new MapLayer();
	/** The move from one map to the next. */
	private readonly tween = new MapTween();
	private readonly axis = new TimeAxis();
	protected readonly locator = new WorkLocator<SceneNode>();
	/** The radius from which a label appears, in pixels on screen (decision 59). */
	labelRadius = labelThreshold(DEFAULT_LABEL_SLIDER);
	theme: Theme | null = null;
	readonly focus = new SceneFocus(this.edges);
	readonly idle = new IdleView({
		canvas: () => this.pixi?.canvas ?? null,
		camera: () => ({ x: this.world.x, y: this.world.y, scale: this.world.scale.x }),
		string: () => this.randomString(),
		colors: () => pulseColors(this.theme),
		shown: () => this.container.isShown(),
	});
	dragged: SceneNode | null = null;
	private readonly camera = new SceneCamera(this.world, () => this.pixi?.screen ?? null, {
		nodes: () => this.nodes,
		drawnRadius: (node) => this.drawnRadius(node),
		axisPoints: (count, scale) => this.axis.fitPoints(count, scale),
		rightInset: () => this.host.rightInset(),
		leftInset: () => this.host.leftInset(),
		requestFrame: () => this.requestFrame(),
		select: (node) => this.select(node),
	});
	private layoutMoving = false;
	/** Counted for the measures: a graph at rest must not draw. */
	framesDrawn = 0;
	filter = '';
	yearLimit: number | null = null;
	style: LayoutStyle = 'map';
	pointScale = 1;

	constructor(private readonly container: HTMLElement, protected readonly host: SceneHost) {
		super();
	}

	async init(): Promise<void> {
		const pixi = new Application();
		await pixi.init({
			width: Math.max(1, this.container.clientWidth),
			height: Math.max(1, this.container.clientHeight),
			backgroundAlpha: 0,
			antialias: this.host.smoothEdges(),
			resolution: activeWindow.devicePixelRatio,
			autoDensity: true,
			// Frames are drawn on demand, not 60 times a second.
			autoStart: false,
		});
		pixi.ticker.stop();
		// Pixi's housekeeping ticker would wake the window 60 times a second at rest (a laptop's battery): it is run
		// after each frame drawn instead.
		Ticker.system.autoStart = false;
		Ticker.system.stop();
		this.pixi = pixi;
		this.container.prepend(pixi.canvas);
		// One circle texture, drawn once, shared by every node.
		const circle = new Graphics().circle(CIRCLE_TEXTURE_RADIUS, CIRCLE_TEXTURE_RADIUS, CIRCLE_TEXTURE_RADIUS).fill(0xffffff);
		this.circleTexture = pixi.renderer.generateTexture({ target: circle, resolution: 2, antialias: true });
		this.nodesLayer.texture = this.circleTexture;
		circle.destroy();
		this.world.addChild(this.map.clouds.layer, this.map.bundles,this.map.extraStrings, this.map.strings, this.axis.layer, ...this.edges.meshes, this.nodesLayer, this.map.rings, this.labels.layer);
		// The regions' names are in pixels on screen, over everything: outside the world, which the camera scales.
		pixi.stage.addChild(this.world, this.map.names.layer);
		pixi.stage.eventMode = 'none';
		this.world.position.set(pixi.screen.width / 2, pixi.screen.height / 2);
	}

	destroy(): void {
		this.frames.stop();
		this.idle.stop();
		this.pixi?.destroy(true, { children: true });
		this.pixi = null;
	}

	resize(width: number, height: number): void {
		const pixi = this.pixi;
		if (!pixi || width <= 0 || height <= 0) return;
		if (width !== pixi.screen.width || height !== pixi.screen.height) {
			const camera = this.camera.getCamera();
			pixi.renderer.resize(width, height);
			this.camera.setCamera(camera);
		}
		this.resume();
	}

	setTheme(theme: Theme): void {
		this.theme = theme;
		this.labels.setTheme(theme);
		this.map.setTheme(theme);
		this.axis.setTheme(theme);
		this.moved();
	}

	// ----- The graph -----

	/** Lays a graph in the scene, keeping the sprites and places of the works already there. */
	/** `restyled`: the style changed since the graph last shown, whose places are then all dropped (`placeForStyle`). */
	setGraph(graph: WorkGraph, saved: Record<string, [number, number]>, restyled = false): { fromSaved: number; before: number } {
		const previous = new Map(this.nodes.map((n) => [n.data.id, n]));
		const kept = new Set(graph.nodes.map((n) => n.id));
		for (const node of this.nodes) {
			if (kept.has(node.data.id)) continue;
			this.labels.drop(node);
		}
		const gone = new Set(this.nodes.filter((n) => !kept.has(n.data.id)).map((n) => n.sprite));
		if (gone.size > 0) this.nodesLayer.particleChildren = this.nodesLayer.particleChildren.filter((p) => !gone.has(p as Particle));
		const { byId } = this;
		byId.clear();
		this.nodes = graph.nodes.map((data, index) => {
			const old = previous.get(data.id);
			const radius = radiusOf(data);
			if (old) {
				old.data = data;
				old.index = index;
				old.radius = radius;
				old.neighbors = new Set();
				this.labels.rename(old);
				byId.set(data.id, old);
				return old;
			}
			const sprite = this.newParticle(radius, 1);
			const node: SceneNode = { data, index, sprite, groupColor: null, label: null, radius, neighbors: new Set(), wanted: true, level: 1 };
			byId.set(data.id, node);
			return node;
		});
		// Notes over the other works (as the prototype draws them): particles are drawn in the order of their list.
		const isNote = new Set(this.nodes.filter((n) => n.data.depth === 0).map((n) => n.sprite));
		this.nodesLayer.particleChildren.sort((a, b) => Number(isNote.has(a as Particle)) - Number(isNote.has(b as Particle)));
		this.links = linksOf(graph.edges, byId);
		// Other works, even when each is shown: the Map's strings are made again.
		this.shownChanges++;
		const fromSaved = restyled ? placeForStyle(this.nodes, saved) : placeNewWorks(this.nodes, saved, this.host.reducedMotion());
		this.camera.remap(byId);
		this.dragged = null;
		this.focus.remap(byId, this.links);
		this.showAxis();
		this.moved();
		// The places are no longer the Map's: nothing more is moved.
		if (this.style !== 'map') {
			this.tween.cancel();
			this.map.settled = 1;
		}
		return { fromSaved, before: previous.size };
	}

	/** The graph shown is the same, but not what is said of its works. */
	refresh(data: ReadonlyMap<string, WorkGraph['nodes'][number]>): boolean {
		const changed = refreshNodes(this.nodes, data, (node) => this.labels.rename(node));
		if (changed) this.moved();
		return changed;
	}

	/** Another map is about to be laid: where the works are now, in `frame`, the map they are on. */
	holdPlaces(frame: MapFrame): void {
		this.tween.hold(frame, this.nodes);
		// The new strings and names must not show over the old places.
		this.map.settled = 0;
	}

	/** The works are at their new places: they glide there from the held ones (not with reduced motion). */
	glide(frame: MapFrame | null): void {
		const before = this.tween.take();
		if (!before) return;
		this.map.settled = 1;
		if (!frame || !this.pixi) return;
		// A view the user chose stays on the same part of the map.
		this.setCamera(reframe(this.getCamera(), before.frame, frame));
		if (this.host.reducedMotion() || !this.tween.begin(before, frame, this.nodes)) return;
		this.map.settled = 0;
		this.moved();
	}

	/** The axis is there for the chronological style; its columns come from the layout. */
	showAxis(): void {
		this.axis.setVisible(this.style === 'chronological');
	}

	/** New positions from the layout. */
	applyLayout(update: LayoutUpdate): void {
		const p = update.positions;
		for (const node of this.nodes) {
			// The dragged node is where the pointer is, which may be newer.
			if (node === this.dragged) continue;
			// A work added since these positions were computed stays where it was born.
			if (node.index * 2 + 1 >= p.length) continue;
			node.x = p[node.index * 2];
			node.y = p[node.index * 2 + 1];
		}
		if (update.timeline) this.axis.setShape(update.timeline);
		this.layoutMoving = update.moving;
		this.locator.stale();
		this.nodesDirty = true;
		this.edges.dirty = true;
		this.requestFrame();
	}

	/** Other works, places or colours: found and drawn there, and the Map's level of detail counted again. */
	moved(): void {
		this.locator.stale();
		this.detailStale = true;
		this.invalidate();
	}

	// ----- Camera -----

	get cameraMode(): CameraMode {
		return this.camera.cameraMode;
	}

	set cameraMode(mode: CameraMode) {
		this.camera.cameraMode = mode;
	}

	get zoom(): SceneCamera['zoom'] {
		return this.camera.zoom;
	}

	set zoom(zoom: SceneCamera['zoom']) {
		this.camera.zoom = zoom;
	}

	getCamera(): Camera {
		return this.camera.getCamera();
	}

	setCamera(camera: Camera): void {
		this.camera.setCamera(camera);
	}

	cameraGoal(): Camera | null {
		return this.camera.cameraGoal();
	}

	fitToView(): void {
		this.camera.fitToView();
	}

	goTo(id: string): void {
		this.camera.goTo(id);
	}

	wheelZoom(delta: number, px: number, py: number): void {
		this.camera.wheelZoom(delta, px, py);
	}
	// ----- Hover and hit -----

	private matches(node: SceneNode): boolean {
		return !this.filter || `${node.data.label} ${node.data.title}`.toLowerCase().includes(this.filter);
	}

	outOfTime(node: SceneNode): boolean {
		return this.yearLimit !== null && node.data.year !== null && node.data.year !== undefined && node.data.year > this.yearLimit;
	}

	private readonly radiusOf = (node: SceneNode): number => this.drawnRadius(node);

	private readonly nodeOf = (id: string): SceneNode | undefined => this.byId.get(id);

	private readonly citationsOf =(node: SceneNode) => ({ out: this.links.filter((l) => l.source === node).map((l) => l.target), inward: this.links.filter((l) => l.target === node).map((l) => l.source) });

	drawnRadius(node: SceneNode): number {
		const screen = this.pixi?.screen;
		if (this.style === 'map' && screen) return this.map.pointRadius(node.data.depth === 0, this.world.scale.x, screen) * this.pointScale;
		const size = (this.style === 'chronological' ? node.radius * CHRONOLOGICAL_POINT_SCALE : node.radius) * this.pointScale;
		// Zoomed far out a point keeps a size on screen: 2 pixels across.
		return Math.max(size, MIN_POINT_RADIUS_PX / this.world.scale.x);
	}

	/** The work under a point of the view: within a few pixels of its edge; the nearest edge wins. */
	nodeAt(global: { x: number; y: number }): SceneNode | null {
		const p = this.world.toLocal(global);
		const largest = MAX_NODE_RADIUS * this.pointScale * CHRONOLOGICAL_POINT_SCALE;
		// A work the level of detail does not draw cannot be picked.
		return this.locator.at(this.nodes, p, this.world.scale.x, largest, (node) => node.wanted && !this.outOfTime(node) && (this.style !== 'map' || node.sprite.alpha > 0), (node) => this.drawnRadius(node));
	}

	/** The idle animation starts, unless nothing is shown or a work is held. */
	startIdle(grace = 0): void {
		if (this.nodes.length === 0 || this.frames.paused || !this.container.isShown() || this.dragged || this.host.reducedMotion()) return;
		this.setHovered(null);
		this.idle.start(grace);
		this.quietNames(this.idle.running);
	}

	/** A click on the graph: the view as before. */
	stopIdle(): void {
		this.idle.stop();
		this.quietNames(false);
	}

	private quietNames(quiet: boolean): void {
		this.map.quiet = quiet;
		this.requestFrame();
	}

	/** A string on screen for a pulse: a bundled citation of the Map, a link elsewhere. */
	private randomString(): number[] | null {
		const screen = this.pixi?.screen;
		if (!screen) return null;
		const { x, y } = this.world;
		const scale = this.world.scale.x;
		const rect = { left: -x / scale, top: -y / scale, right: (screen.width - x) / scale, bottom: (screen.height - y) / scale };
		const at = this.style === 'map' ? (r: number) => this.map.stringAt(r) : (r: number) => linkAt(this.links, r, this.hiddenLink);
		return pickString(at, rect, scale);
	}

	get hovered(): SceneNode | null {
		return this.focus.hovered;
	}

	get selected(): SceneNode | null {
		return this.focus.selected;
	}

	setHovered(node: SceneNode | null): void {
		if (this.dragged) return;
		this.focus.hovered = node;
		this.focus.update(this.links);
		this.nodesDirty = true;
		this.requestFrame();
	}

	/** The selected work stays in front until another is selected, or none (owner, 2026-11-10). */
	select(node: SceneNode | null): void {
		this.focus.selected = node;
		this.focus.update(this.links);
		this.nodesDirty = true;
		this.requestFrame();
	}

	// ----- Frames -----

	invalidate(): void {
		this.edges.dirty = true;
		this.nodesDirty = true;
		this.requestFrame();
	}

	/** Asks for one frame; frames keep coming only while something moves. */
	requestFrame(): void {
		this.frames.request();
	}

	/** Frames stopped while the view was hidden: start them again. */
	resume(): void {
		if (!this.frames.paused) return;
		this.frames.paused = false;
		this.invalidate();
	}

	private frame(): void {
		const pixi = this.pixi;
		const theme = this.theme;
		if (!pixi || !theme) return;
		const startedAt = performance.now();
		this.graphEdge = null;
		// A hidden view costs nothing; `resume` restarts it.
		if (!this.container.isShown()) {
			this.frames.paused = true;
			return;
		}
		let again = false;
		if (this.tween.running) {
			this.map.settled = this.tween.step(startedAt);
			// The level of detail and its clouds are counted again from the places reached.
			if (!this.tween.running) this.detailStale = true;
			this.locator.stale();
			this.nodesDirty = true;
			again = true;
		}
		const glide = this.host.reducedMotion() ? 1 : null;
		if (this.focus.step(glide, this.links)) {
			again = true;
			this.nodesDirty = true;
		}
		if (fadeWorks(this.nodes, glide)) {
			again = true;
			this.edges.dirty = true;
			this.nodesDirty = true;
		}
		if (this.camera.step(glide)) again = true;
		// The arrivals, after the camera.
		if (this.host.beforeFrame(performance.now())) again = true;
		const scale = this.world.scale.x;
		this.edges.noteZoom(scale, again);
		this.axis.place(scale);
		if (this.draw(theme)) again = true;
		pixi.render();
		Ticker.system.update();
		this.framesDrawn++;
		if (again) this.requestFrame();
	}

	private readonly visible = (node: SceneNode): boolean => node.wanted && !this.outOfTime(node);

	private hiddenLink = (link: SceneLink): boolean => !link.source.wanted || !link.target.wanted || this.outOfTime(link.source) || this.outOfTime(link.target);

	/** One frame's drawing. True if labels are still to be made. */
	private draw(theme: Theme): boolean {
		const scale = this.world.scale.x;
		const level = this.focus.level;
		const focus = this.focus.shown;
		const lerp = (a: number, b: number) => a + (b - a) * level;
		const now = performance.now();
		this.edges.draw({ scale, map: this.style === 'map', level, theme });

		// A zoom changes a point's size only where the minimum size binds; zoomed in from far out, the points were left at the minimum (blobs).
		const mapStyle = this.style === 'map';
		if (mapStyle ? Math.abs(Math.log(scale / this.paintedScale)) > MAP_REPAINT_STEP : Math.min(scale, this.paintedScale) * SMALLEST_WORK_RADIUS * this.pointScale < MIN_POINT_RADIUS_PX && scale !== this.paintedScale) this.nodesDirty = true;
		const screen = this.pixi?.screen ?? { width: 0, height: 0 };
		if (mapStyle && this.detailStale && !this.tween.running) {
			this.detailStale = false;
			this.map.clouds.set(this.map.frame, this.nodes.filter((n) => n.wanted && n.x !== undefined && !this.outOfTime(n)), theme);
		}
		const painted = this.nodesDirty;
		if (painted) {
			this.nodesDirty = false;
			this.paintedScale = scale;
			// On the Map the works reached by links only drawn are lit like the others.
			const drawn = (n: SceneNode | null) => (n && this.style === 'map' ? this.map.drawnOf(n, this.nodeOf) : { out: [], inward: [] });
			const [lit, extra] = [drawn(focus), drawn(this.focus.extra)];
			const besideExtra = new Set([...extra.out, ...extra.inward]);
			const paint = { focus, level, lerp, theme, cited: new Set([...this.focus.cited, ...lit.out]), citing: new Set([...this.focus.citing, ...lit.inward]), nearExtra: (n: SceneNode) => this.focus.nearExtra(n) || besideExtra.has(n), drawnRadius: (n: SceneNode) => this.drawnRadius(n), outOfTime: (n: SceneNode) => this.outOfTime(n), matches: (n: SceneNode) => this.matches(n), filtering: this.filter !== '', strength: mapStyle ? this.map.strengthAt(scale, screen) : () => 1 };
			for (const node of this.nodes) paintNode(node, paint);
		}
		const labelsWaiting = this.labels.draw(this.labelFrame(scale, focus, level, lerp));
		this.map.setShown(mapStyle);
		const namesWaiting = mapStyle && this.map.draw({ scale, worldX: this.world.x, worldY: this.world.y, screen, now, focus, level, extra: this.focus.extra, drawnRadius: this.radiusOf, citations: this.citationsOf, node: this.nodeOf, shown: `${this.shownChanges} ${this.yearLimit}`, visible: this.visible });
		// The buffer is written only when a work changed, never for the camera alone.
		if (painted) this.nodesLayer.update();
		return labelsWaiting || namesWaiting;
	}

	private labelFrame(scale: number, focus: SceneNode | null, level: number, lerp: (a: number, b: number) => number): LabelFrame {
		const screen = this.pixi?.screen ?? { width: 0, height: 0 };
		const { x: worldX, y: worldY } = this.world;
		return {
			scale,
			focus,
			extra: this.focus.extra,
			level,
			lerp,
			screen,
			worldX,
			worldY,
			filtering: this.filter !== '',
			threshold: this.labelRadius,
			matches: (node) => this.matches(node),
			outOfTime: (node) => this.outOfTime(node),
			drawnRadius: (node) => this.drawnRadius(node),
			forEachOnScreen: (visit) => {
				// A label's rule needs a radius of at least `labelRadius` on screen: far enough out, no work can reach it (on the Map, until zoomed very close).
				const margin = this.style === 'map' ? this.map.pointRadius(true, scale, screen) * this.pointScale : MAX_NODE_RADIUS * this.pointScale * CHRONOLOGICAL_POINT_SCALE;
				if (!this.filter && margin * scale < this.labelRadius) return;
				this.locator.within(this.nodes, -worldX / scale - margin, -worldY / scale - margin, (screen.width - worldX) / scale + margin, (screen.height - worldY) / scale + margin, visit);
			},
		};
	}
}
