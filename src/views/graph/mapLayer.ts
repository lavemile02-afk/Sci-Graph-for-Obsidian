import { Container, Graphics } from 'pixi.js';
import { BundleField, type Bundles } from '../../analysis/edgeBundles';
import type { MapData } from '../../analysis/mapFiles';
import { lineEnds, LineEnds, linesShown, linkRows, LinkRows, stepAlpha, STRINGS } from '../../analysis/mapStrings';
import { breather } from '../../core/cooperative';
import { mixColor } from './colors';
import { MapClouds } from './mapClouds';
import { isDark } from './mapColors';
import { MapNames } from './mapLabels';
import { fineFade, fitScaleOf, MapFrame, nameAlpha, pointPixels, worldX, worldY } from './mapPlace';
import type { SceneNode } from './sceneNode';
import type { Theme } from './theme';

/** The bundled citations: pale lines whose opacity adds up where they cross (the prototype's 0.04 on #d9d9d9, a little paler here). */
const BUNDLE_ALPHA_DARK = 0.035;
const BUNDLE_ALPHA_LIGHT = 0.05;
const BUNDLE_TINT_DARK = 0xc4c4c4;
const BUNDLE_TINT_LIGHT = 0x404040;
/** While a work stands out the other bundles go this far toward the background. */
const BUNDLE_DIM = 0.8;
/** The strings of a work's links, each way: at most this many (a work cited more would cost many frames). */
const MAX_STRINGS = 5000;
/** The camera still for this long (ms), the strings of the works on screen are made. */
const NEAR_REST = 150;
/** The works shown still for this long (ms), the bundles are built again: a slider moves them many times a second. */
const POOL_REST = 150;
/** The work hovered during a selection has its strings paler. */
const EXTRA_STRINGS_ALPHA = 0.5;
/** What is left of the names' strength while the idle animation plays (owner: almost invisible, so that it stands out). */
const QUIET_NAMES = 0.12;
/** The names step back slowly, and are back almost at once after the click (ms). */
const QUIET_IN = 1200;
const QUIET_OUT = 250;
/** A ring is this many pixels outside its point. */
const RING_GAP = 3;
/** Neighbours ringed at most: a work cited hundreds of times would cost a frame. */
const MAX_RINGS = 400;
/** Rings are drawn again when the zoom has changed by this share (their gap is in pixels). */
const RING_ZOOM_STEP = 0.04;

/** What the Map's layer needs of a frame. */
export interface MapLayerFrame {
	scale: number;
	worldX: number;
	worldY: number;
	screen: { width: number; height: number };
	now: number;
	/** The work standing out, how much, and the one hovered during a selection. */
	focus: SceneNode | null;
	level: number;
	extra: SceneNode | null;
	/** Changes when the works shown do: a string only goes to a work shown. */
	shown: string;
	visible(node: SceneNode): boolean;
	drawnRadius(node: SceneNode): number;
	/** The works a work cites and the works citing it. */
	citations(node: SceneNode): { out: readonly SceneNode[]; inward: readonly SceneNode[] };
	/** The work of an id, when the graph holds it. */
	node: (id: string) => SceneNode | undefined;
}

/** What the strings beyond the bundled pool are made from: the graph's links and those only drawn, and which works are notes. */
export interface MapLinks {
	graph: [string, string][];
	drawn: [string, string][];
	notes: ReadonlySet<string>;
	/** Orders them for the places of a map, off the main thread. */
	order: (positions: Float32Array, links: LinkRows) => Promise<Uint32Array>;
}

interface Links {
	/** Every link as pairs of rows, in the order of the strings: the pool's lines are its first. */
	order: Uint32Array;
	/** The links only drawn, by the row they leave and by the row they reach. */
	out: Map<number, number[]>;
	inward: Map<number, number[]>;
}

async function readLinks(data: MapData, { graph, drawn, notes, order }: MapLinks): Promise<Links> {
	const pause = breather();
	const extra = linkRows(data.index, drawn);
	await pause();
	const ordered = await order(data.xy, { notes: Uint8Array.from(data.ids, (id) => (notes.has(id) ? 1 : 0)), counted: linkRows(data.index, graph), drawn: extra });
	const out = new Map<number, number[]>();
	const inward = new Map<number, number[]>();
	const add = (map: Map<number, number[]>, key: number, value: number): void => {
		const list = map.get(key);
		if (list) list.push(value);
		else map.set(key, [value]);
	};
	for (let i = 0; i + 1 < extra.length; i += 2) {
		add(out, extra[i] as number, extra[i + 1] as number);
		add(inward, extra[i + 1] as number, extra[i] as number);
		if (i % 20000 === 0) await pause();
	}
	return { order: ordered, out, inward };
}

/** The `k`th bundled line in the view's units, as x, y. */
function worldLine(f: MapFrame, { offsets, points }: Bundles, k: number): number[] {
	const line: number[] = [];
	for (let i = offsets[k] ?? 0; i < (offsets[k + 1] ?? 0); i++) line.push(worldX(f, points[2 * i] ?? 0), worldY(f, points[2 * i + 1] ?? 0));
	return line;
}

/** Adds bundled lines (all, or those of `which`) to a Graphics' path, in the view's units; the caller strokes them. */
function addLines(g: Graphics, f: MapFrame, bundles: Bundles, which?: Uint32Array): void {
	const count = which?.length ?? bundles.offsets.length - 1;
	for (let i = 0; i < count; i++) {
		const line = worldLine(f, bundles, which?.[i] ?? i);
		// One polygon per line, open: a path of many `lineTo` costs an object per point.
		if (line.length >= 4) g.poly(line, false);
	}
}

/**
 * The Map's own drawing, besides the points (PROTOCOL 4): the bundled citations, pale, tessellated once, one Graphics
 * per step of zoom, in the view's units (never again per frame: the camera only moves the world); when zoomed, the
 * strings of the links of the works on screen; the strings of the links of the work standing out; the rings around it
 * and its neighbours; and the regions' names (`MapNames`).
 */
export class MapLayer {
	/** The level of detail and its clouds, under everything. */
	readonly clouds = new MapClouds();
	readonly bundles = new Container();
	/** The steps of the pool, then `near`. */
	private steps: Graphics[] = [];
	/** The bundled lines drawn, those between works shown; null before they are first built. */
	private lines: Uint32Array | null = null;
	private ends: LineEnds | null = null;
	/** The works shown the bundles were built for, and those awaited. */
	private poolOf = '';
	private asked = { shown: '', since: 0 };
	/** The works shown the names were last told of. */
	private namesOf = '';
	private readonly near = new Graphics();
	private nearKey = '';
	private camera = { key: '', since: 0 };
	/** Read at the first need (a hover, or a close zoom): the reference lists are large. */
	private loadLinks: (() => Promise<MapLinks>) | null = null;
	private redraw: () => void = () => undefined;
	private links: Links | 'loading' | null = null;
	/** On the instance, so that a trial can try other counts. */
	readonly table = STRINGS;
	/** The strings of the work standing out, and of the one hovered during a selection. */
	readonly strings = new Graphics();
	readonly extraStrings = new Graphics();
	readonly rings = new Graphics();
	readonly names = new MapNames();
	/** Set while the idle animation plays. */
	quiet = false;
	/** How far the names have stepped back, 0 to 1, and when that last moved (0: at rest). */
	private quietness = 0;
	private quietAt = 0;
	frame: MapFrame | null = null;
	/** How much of what is drawn from the places shows: 0 while the works glide to a new map, back to 1 after. */
	settled = 1;
	private levels = 0;
	private fit = { width: 0, height: 0, scale: 1 };
	private fade = { from: Infinity, to: Infinity };
	private ringKey = '';
	private stringKey = '';
	private data: MapData | null = null;
	private source: Bundles | null = null;
	/** The density of the bundles, made at the first hover. */
	private field: BundleField | null = null;
	private theme: Theme | null = null;

	constructor() {
		this.bundles.eventMode = 'none';
		this.rings.eventMode = 'none';
		this.strings.eventMode = 'none';
		this.extraStrings.eventMode = 'none';
		this.extraStrings.alpha = EXTRA_STRINGS_ALPHA;
		this.setShown(false);
	}

	/** The map to draw, its bundles (null: none, or not for these positions) and its frame in the view's units. */
	setData(data: MapData | null, bundles: Bundles | null, frame: MapFrame | null): void {
		this.frame = data ? frame : null;
		this.data = data;
		this.namesOf = '';
		this.source = bundles;
		this.field = null;
		this.links = null;
		this.stringKey = '';
		this.levels = data?.levels.length ?? 0;
		this.fit.width = 0;
		this.dropBundles();
		const f = this.frame;
		if (data && f) this.names.setRegions(data.levels.map((l) => [...l.regions.values()]), (r) => ({ x: worldX(f, r.x), y: worldY(f, r.y) }));
		else this.names.clear();
		this.ringKey = '';
	}

	/** The bundles of the map on show, smoothed after its points were drawn; the links read meanwhile are kept. */
	setBundles(bundles: Bundles | null): void {
		this.source = bundles;
		this.field = null;
		this.stringKey = '';
		this.dropBundles();
	}

	/** Where the links come from, for the map on show; `redraw` once they are read. */
	setLinks(load: () => Promise<MapLinks>, redraw: () => void): void {
		this.loadLinks = load;
		this.redraw = redraw;
		this.links = null;
		this.stringKey = '';
		this.nearKey = '';
	}

	/** The links once read; null, and asked for, until then. */
	private readyLinks(): Links | null {
		if (this.links === null && this.loadLinks && this.data) {
			const { data } = this;
			this.links = 'loading';
			const load = this.loadLinks;
			void load().then((links) => readLinks(data, links)).then((links) => {
				// Another map or other links came while these were read.
				if (this.data !== data || this.loadLinks !== load || this.links !== 'loading') return;
				this.links = links;
				this.stringKey = '';
				this.nearKey = '';
				this.ringKey = '';
				this.redraw();
			}).catch((error) => console.warn('Sci-Graph: could not read the links of the map', error));
		}
		return typeof this.links === 'object' ? this.links : null;
	}

	/** The works a work reaches by the links only drawn: lit with its neighbours, as they are, and never counted. */
	drawnOf(node: SceneNode, byId: (id: string) => SceneNode | undefined): { out: SceneNode[]; inward: SceneNode[] } {
		const { data } = this;
		const row = data?.index.get(node.data.id);
		const links = row === undefined ? null : this.readyLinks();
		const works = (rows: number[] | undefined): SceneNode[] => (rows ?? []).flatMap((r) => byId(data?.ids[r] ?? '') ?? []);
		return { out: works(links?.out.get(row ?? -1)), inward: works(links?.inward.get(row ?? -1)) };
	}

	/** The bundles of another map: built again at the next frame. */
	private dropBundles(): void {
		for (const g of this.steps) g.destroy();
		this.steps = [];
		this.lines = this.ends = null;
		this.poolOf = '';
		this.near.clear();
		this.nearKey = '';
	}

	/** Builds the bundles between the works shown, once those have settled. True while that is awaited. */
	private syncBundles(f: MapLayerFrame): boolean {
		const { source, frame, data } = this;
		if (!source || !frame || !data || f.shown === this.poolOf) return false;
		if (this.lines) {
			if (this.asked.shown !== f.shown) this.asked = { shown: f.shown, since: f.now };
			if (f.now - this.asked.since < POOL_REST) return true;
		}
		this.poolOf = f.shown;
		const visible = (row: number): boolean => {
			const node = f.node(data.ids[row] ?? '');
			return node !== undefined && f.visible(node);
		};
		const total = source.offsets.length - 1;
		// Nothing hidden (the usual case): the ends need not be looked for.
		const lines = data.ids.every((_, row) => visible(row)) ? Uint32Array.from({ length: total }, (_, k) => k) : linesShown((this.ends ??= lineEnds(source, data.xy)), visible);
		if (this.lines?.length === lines.length && this.lines.every((line, k) => lines[k] === line)) return false;
		this.drawBundles(source, frame, lines);
		return false;
	}

	/** Tells the names which regions still have a work shown. */
	private syncNames(f: MapLayerFrame): void {
		const { data } = this;
		if (!data || f.shown === this.namesOf) return;
		this.namesOf = f.shown;
		const live = data.levels.map(() => new Set<number>());
		data.ids.forEach((id, row) => {
			const node = f.node(id);
			if (node && f.visible(node)) data.levels.forEach((level, k) => live[k]?.add(level.labels[row] ?? -1));
		});
		this.names.setLive(live);
	}

	/** One Graphics per step of zoom, with the most important of the lines first. */
	private drawBundles(bundles: Bundles, f: MapFrame, lines: Uint32Array): void {
		for (const g of this.steps) g.destroy();
		this.steps = [];
		this.lines = lines;
		this.nearKey = '';
		let from = 0;
		for (const [, count] of this.table.shown) {
			const to = Math.min(lines.length, count);
			const g = new Graphics();
			addLines(g, f, bundles, lines.subarray(from, to));
			// One pixel wide at every zoom, so the lines never need to be built again for the camera.
			g.stroke({ width: 1, pixelLine: true, color: 0xffffff, alpha: 1 });
			this.steps.push(g);
			this.bundles.addChild(g);
			from = to;
		}
		this.bundles.addChild(this.near);
	}

	/** One of the bundled citations showing at this zoom (`r` from 0 to 1), in the view's units; none without bundles. */
	stringAt(r: number): number[] | null {
		const { source, frame, lines } = this;
		if (!source || !frame || !lines) return null;
		const showing = this.steps.reduce((count, g, k) => (g.visible ? (this.table.shown[k]?.[1] ?? count) : count), 0);
		const line = lines[Math.floor(r * Math.min(showing, lines.length))];
		return line === undefined ? null : worldLine(frame, source, line);
	}

	/** The share of the strings each step of zoom brings. */
	private showSteps(zoom: number): void {
		const { shown } = this.table;
		this.steps.forEach((g, k) => {
			g.alpha = stepAlpha(zoom, shown[Math.max(0, k - 1)]?.[0] ?? 1, shown[k]?.[0] ?? 1);
			g.visible = g.alpha > 0;
		});
	}

	/**
	 * Beyond the pool: the strings of the links of the works on screen that it lacks, the most important first, made
	 * when the camera rests. True while one is awaited.
	 */
	private drawNear(f: MapLayerFrame, zoom: number): boolean {
		const { near, nearFrom } = this.table;
		const alpha = stepAlpha(zoom, nearFrom / 2, nearFrom);
		this.near.alpha = alpha;
		this.near.visible = alpha > 0;
		const { data, frame, source } = this;
		if (alpha === 0 || !data || !frame || !source) return false;
		const camera = `${Math.round(f.worldX)} ${Math.round(f.worldY)} ${f.scale.toPrecision(4)} ${f.shown}`;
		if (camera !== this.camera.key) this.camera = { key: camera, since: f.now };
		if (camera === this.nearKey) return false;
		const links = this.readyLinks();
		if (!links) return false;
		if (f.now - this.camera.since < NEAR_REST) return true;
		this.nearKey = camera;
		const left = -f.worldX / f.scale;
		const top = -f.worldY / f.scale;
		const right = left + f.screen.width / f.scale;
		const bottom = top + f.screen.height / f.scale;
		const { xy, ids } = data;
		const onScreen = (row: number): boolean => {
			const x = worldX(frame, xy[2 * row] ?? 0);
			const y = worldY(frame, xy[2 * row + 1] ?? 0);
			return x >= left && x <= right && y >= top && y <= bottom;
		};
		const wanted = (row: number): boolean => {
			const node = f.node(ids[row] ?? '');
			return node !== undefined && f.visible(node);
		};
		const ends: number[] = [];
		const { order } = links;
		for (let i = 2 * (source.offsets.length - 1); i + 1 < order.length && ends.length < 4 * near; i += 2) {
			const a = order[i] as number;
			const b = order[i + 1] as number;
			if ((onScreen(a) || onScreen(b)) && wanted(a) && wanted(b)) ends.push(xy[2 * a] ?? 0, xy[2 * a + 1] ?? 0, xy[2 * b] ?? 0, xy[2 * b + 1] ?? 0);
		}
		this.field ??= new BundleField(source);
		this.near.clear();
		addLines(this.near, frame, this.field.route(Float32Array.from(ends)));
		this.near.stroke({ width: 1, pixelLine: true, color: 0xffffff, alpha: 1 });
		return false;
	}

	setTheme(theme: Theme): void {
		this.theme = theme;
		this.names.setTheme(theme);
		this.ringKey = '';
		this.stringKey = '';
	}

	/**
	 * Light lines on a dark theme, dark on a light one: tint and alpha only, the geometry stays. Where bundles pile
	 * up the lines add to the tint itself, so while a work stands out (`level`) the tint goes toward the background
	 * as well as the alpha falling.
	 */
	private paintBundles(theme: Theme, level: number): void {
		const dark = isDark(theme.background.color);
		const dim = BUNDLE_DIM * level;
		this.bundles.tint = mixColor(theme.strings ?? (dark ? BUNDLE_TINT_DARK : BUNDLE_TINT_LIGHT), theme.background.color, dim);
		this.bundles.alpha = (dark ? BUNDLE_ALPHA_DARK : BUNDLE_ALPHA_LIGHT) * (1 - dim) * this.settled;
	}

	setShown(shown: boolean): void {
		this.clouds.layer.visible = shown;
		this.bundles.visible = shown;
		this.rings.visible = shown;
		this.strings.visible = shown;
		this.extraStrings.visible = shown;
		this.names.setShown(shown);
	}

	/** The zoom of the fitted view for a screen; kept, since every point's size asks for it. */
	fitScale(screen: { width: number; height: number }): number {
		const f = this.frame;
		if (!f) return 1;
		if (this.fit.width !== screen.width || this.fit.height !== screen.height) {
			this.fit = { width: screen.width, height: screen.height, scale: fitScaleOf(f, screen.width, screen.height) };
			this.fade = fineFade(f, this.fit.scale, this.levels);
		}
		return this.fit.scale;
	}

	/** A point's radius in the view's units at a scale: a size on screen that grows slowly with the zoom, smaller for the ghosts of a large map far out. */
	pointRadius(note: boolean, scale: number, screen: { width: number; height: number }): number {
		const zoom = scale / this.fitScale(screen);
		return (pointPixels(note, zoom) * (note ? 1 : this.clouds.size(zoom))) / scale;
	}

	/** How strongly each work is drawn at a scale (level of detail). */
	strengthAt(scale: number, screen: { width: number; height: number }): (node: SceneNode) => number {
		return this.clouds.strengthAt(scale / this.fitScale(screen));
	}

	/** The scales between which the finest names fade out, for the measures and the report. */
	fineFade(screen: { width: number; height: number }): { from: number; to: number } {
		this.fitScale(screen);
		return this.fade;
	}

	/** One frame of the Map's own drawing. True if another frame is needed to finish the names. */
	draw(f: MapLayerFrame): boolean {
		const fit = this.fitScale(f.screen);
		const fade = this.fade;
		if (this.theme) this.paintBundles(this.theme, f.level);
		const { settled } = this;
		this.strings.alpha = f.level * settled;
		this.extraStrings.alpha = EXTRA_STRINGS_ALPHA * settled;
		this.rings.alpha = settled;
		const quietening = this.stepQuiet(f.now);
		this.names.layer.alpha = settled * (1 - (1 - QUIET_NAMES) * this.quietness);
		this.clouds.show(f.scale / fit, BUNDLE_DIM * f.level);
		this.clouds.layer.alpha *= settled;
		// While the works glide nothing is made from their places; the rings are made again once they are there.
		if (settled === 0) {
			this.near.visible = false;
			this.ringKey = '';
			return false;
		}
		const bundlesAwaited = this.syncBundles(f);
		this.showSteps(f.scale / fit);
		const nearAwaited = this.drawNear(f, f.scale / fit);
		this.drawStrings(f);
		this.drawRings(f);
		this.syncNames(f);
		const namesAwaited = this.names.draw({ scale: f.scale, worldX: f.worldX, worldY: f.worldY, screen: f.screen, now: f.now, alpha: (level) => nameAlpha(level, this.levels, f.scale, fit, fade) });
		return quietening || bundlesAwaited || nearAwaited || namesAwaited;
	}

	/** Moves the names toward where `quiet` wants them. True while they are on their way. */
	private stepQuiet(now: number): boolean {
		const goal = this.quiet ? 1 : 0;
		if (this.quietness !== goal) {
			const step = this.quietAt ? (now - this.quietAt) / (this.quiet ? QUIET_IN : QUIET_OUT) : 0;
			this.quietness = this.quiet ? Math.min(1, this.quietness + step) : Math.max(0, this.quietness - step);
		}
		this.quietAt = this.quietness === goal ? 0 : now;
		return this.quietness !== goal;
	}

	/** The strings of the work standing out, and of the one hovered during a selection; made again only when one of them changes. */
	private drawStrings(f: MapLayerFrame): void {
		const focus = f.level > 0 ? f.focus : null;
		const extra = f.extra !== focus ? f.extra : null;
		const key = `${focus?.data.id ?? ''}\u0000${extra?.data.id ?? ''}\u0000${f.shown}`;
		if (key === this.stringKey) return;
		this.stringKey = key;
		this.strings.clear();
		this.extraStrings.clear();
		if (focus) this.lightUp(this.strings, focus, f);
		if (extra) this.lightUp(this.extraStrings, extra, f);
	}

	/**
	 * A string for each link of a work, counted or only drawn, in the colour of its links: those it makes (focus colour)
	 * and those it receives (incoming colour). Drawn toward the pool's trunks (`BundleField`), so that every one has a
	 * string, in the pool or not.
	 */
	private lightUp(g: Graphics, node: SceneNode, f: MapLayerFrame): void {
		const { theme, data, frame, source } = this;
		const row = data?.index.get(node.data.id);
		if (!theme || !data || !frame || !source || row === undefined) return;
		this.field ??= new BundleField(source);
		const field = this.field;
		const { out, inward } = f.citations(node);
		const drawn = this.drawnOf(node, f.node);
		for (const [others, color] of [[[...out, ...drawn.out], theme.focused], [[...inward, ...drawn.inward], theme.incoming]] as const) {
			const ends: number[] = [];
			for (const other of others) {
				const at = data.index.get(other.data.id);
				if (!f.visible(other) || at === undefined || ends.length >= 4 * MAX_STRINGS) continue;
				ends.push(data.xy[2 * row] ?? 0, data.xy[2 * row + 1] ?? 0, data.xy[2 * at] ?? 0, data.xy[2 * at + 1] ?? 0);
			}
			addLines(g, frame, field.route(Float32Array.from(ends)));
			g.stroke({ width: 1, pixelLine: true, color: color.color, alpha: color.alpha });
		}
	}

	/** The work standing out ringed in the focus colour, its neighbours and the work hovered during a selection in the text colour. */
	private drawRings(f: MapLayerFrame): void {
		const theme = this.theme;
		const focus = f.level > 0 ? f.focus : null;
		const step = Math.round(Math.log(f.scale) / Math.log(1 + RING_ZOOM_STEP));
		const key = focus || f.extra ? `${focus?.data.id ?? ''}\u0000${f.extra?.data.id ?? ''}\u0000${Math.round(f.level * 20)}\u0000${step}` : '';
		if (key === this.ringKey) return;
		this.ringKey = key;
		const g = this.rings;
		g.clear();
		if (!theme || key === '') return;
		const ring = (node: SceneNode, extra = 0) => {
			if (node.x === undefined || node.y === undefined) return;
			g.circle(node.x, node.y, f.drawnRadius(node) + (RING_GAP + extra) / f.scale);
		};
		if (focus) {
			let count = 0;
			const drawn = this.drawnOf(focus, f.node);
			for (const n of new Set([...focus.neighbors, ...drawn.out, ...drawn.inward])) {
				if (!n.wanted || count++ >= MAX_RINGS) continue;
				ring(n);
			}
			g.stroke({ width: 1, pixelLine: true, color: theme.text.color, alpha: 0.8 * f.level });
			ring(focus);
			ring(focus, 1);
			g.stroke({ width: 1, pixelLine: true, color: theme.focused.color, alpha: f.level });
		}
		if (f.extra && f.extra !== focus) {
			ring(f.extra);
			g.stroke({ width: 1, pixelLine: true, color: theme.text.color, alpha: 0.9 });
		}
	}
}
