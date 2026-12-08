import { CanvasTextMetrics, Container, Text, TextStyle } from 'pixi.js';
import type { MapRegion } from '../../analysis/mapFiles';
import { isDark } from './mapColors';
import type { Theme } from './theme';

/** Size in pixels of each level's names, coarse to fine, for a region of the level's median size. */
const LEVEL_SIZES = [24, 15, 12];
const LEVEL_WEIGHTS = ['700', '600', '400'] as const;
/** A bigger region's name is bigger, within these factors of its level's size (PROTOCOL 4: size by region size). */
const SIZE_RANGE: [number, number] = [0.85, 1.35];
/** While the camera moves, the names are laid out again this often (the prototype's 100 ms); exactly once it stops. */
const LAYOUT_MS = 100;
/** Names made in one layout at most: a name is a texture, and the first zoom to the fine level must not stall a frame. */
const NEW_PER_LAYOUT = 24;
/** Below this, a level is not drawn at all. */
const MIN_ALPHA = 0.02;
const OUTLINE = 3;

/** What a frame gives the names. */
export interface NamesFrame {
	scale: number;
	worldX: number;
	worldY: number;
	screen: { width: number; height: number };
	now: number;
	/** How visible a level's names are now (`nameAlpha`). */
	alpha(level: number): number;
}

interface NameItem {
	level: number;
	region: MapRegion;
	/** The region's anchor, in the view's units. */
	x: number;
	y: number;
	text: Text | null;
	style: TextStyle;
	content: string;
	width: number;
	height: number;
}

interface View {
	scale: number;
	x: number;
	y: number;
	width: number;
	height: number;
}

const sameView = (a: View | null, b: View): boolean => a !== null && a.scale === b.scale && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * The names of the regions, laid over the points (PROTOCOL 4): coarse names at the fitted view, then the middle and
 * the fine ones as the view zooms in; the biggest regions first, and a name that would overlap one already placed
 * is dropped (the prototype's rule). They live in screen space, at a fixed size in pixels: only their places follow
 * the camera at each frame; which names are shown is decided again every `LAYOUT_MS` while it moves.
 */
export class MapNames {
	readonly layer = new Container();
	private items: NameItem[] = [];
	private placed: NameItem[] = [];
	private laidView: View | null = null;
	private lastView: View | null = null;
	private laidAt = -Infinity;
	private theme: Theme | null = null;
	/** For each level, the numbers of the regions with a work shown; null until told. */
	private live: readonly ReadonlySet<number>[] | null = null;

	/** A region none of whose works is shown has no name. */
	setLive(live: readonly ReadonlySet<number>[]): void {
		this.live = live;
		this.laidView = null;
	}

	/** The regions of each level and where their names go, in the view's units. */
	setRegions(levels: readonly (readonly MapRegion[])[], place: (r: MapRegion) => { x: number; y: number }): void {
		this.clear();
		levels.forEach((regions, level) => {
			const sizes = regions.map((r) => r.works).sort((a, b) => a - b);
			const median = Math.max(1, sizes[Math.floor(sizes.length / 2)] ?? 1);
			for (const region of regions) {
				if (!region.name.trim()) continue;
				const factor = Math.min(SIZE_RANGE[1], Math.max(SIZE_RANGE[0], Math.sqrt(region.works / median)));
				const style = new TextStyle({
					fontSize: Math.round((LEVEL_SIZES[level] ?? LEVEL_SIZES[LEVEL_SIZES.length - 1] ?? 11) * factor),
					fontWeight: LEVEL_WEIGHTS[level] ?? '400',
					align: 'center',
					stroke: { width: OUTLINE, join: 'round' },
				});
				this.paint(style);
				// The coarse and middle names on one line per term, as the prototype's large labels.
				const content = level < 2 ? region.name.split(' · ').join('\n') : region.name;
				const metrics = CanvasTextMetrics.measureText(content, style);
				const at = place(region);
				this.items.push({ level, region, x: at.x, y: at.y, text: null, style, content, width: metrics.width, height: metrics.height });
			}
		});
		// The order in which names are placed: coarse first, then the biggest regions.
		this.items.sort((a, b) => a.level - b.level || b.region.works - a.region.works);
		this.laidView = null;
	}

	clear(): void {
		for (const item of this.items) item.text?.destroy();
		this.items = [];
		this.placed = [];
		this.layer.removeChildren();
		this.laidView = null;
		this.live = null;
	}

	setTheme(theme: Theme): void {
		this.theme = theme;
		for (const item of this.items) this.paint(item.style);
	}

	/** White names with a dark outline on a dark theme, the reverse on a light one. */
	private paint(style: TextStyle): void {
		const theme = this.theme;
		const background = theme?.background.color ?? 0x1e1e1e;
		const dark = isDark(background);
		style.fill = dark ? 0xffffff : 0x1a1a1a;
		style.stroke = { color: dark ? background : 0xffffff, width: OUTLINE, join: 'round', alpha: 0.85 };
		if (theme) style.fontFamily = theme.fontFamily;
	}

	setShown(shown: boolean): void {
		this.layer.visible = shown;
	}

	/** One frame: the names follow the camera; laid out again when due. True if another frame is needed to finish. */
	draw(f: NamesFrame): boolean {
		const view: View = { scale: f.scale, x: f.worldX, y: f.worldY, width: f.screen.width, height: f.screen.height };
		const moving = !sameView(this.lastView, view);
		this.lastView = view;
		let pending = false;
		if (!sameView(this.laidView, view)) {
			if (!moving || f.now - this.laidAt >= LAYOUT_MS) {
				pending = this.layout(f);
				this.laidAt = f.now;
				// Names still to make: the next layout must run even though the view has not moved.
				this.laidView = pending ? null : view;
			} else pending = true;
		}
		for (const item of this.placed) {
			const text = item.text;
			if (!text) continue;
			text.position.set(f.worldX + item.x * f.scale, f.worldY + item.y * f.scale);
			text.alpha = f.alpha(item.level);
		}
		return pending;
	}

	/** Which names are shown for this view. True if some names were left to make in the next layout. */
	private layout(f: NamesFrame): boolean {
		for (const item of this.placed) if (item.text) item.text.visible = false;
		this.placed = [];
		const boxes: { x: number; y: number; w: number; h: number }[] = [];
		let made = 0;
		let pending = false;
		for (const item of this.items) {
			if (f.alpha(item.level) < MIN_ALPHA || this.live?.[item.level]?.has(item.region.n) === false) continue;
			const w = item.width * 1.05;
			const h = item.height * 1.15;
			const x = f.worldX + item.x * f.scale - w / 2;
			const y = f.worldY + item.y * f.scale - h / 2;
			if (x < 0 || y < 0 || x + w > f.screen.width || y + h > f.screen.height) continue;
			if (boxes.some((o) => x < o.x + o.w && o.x < x + w && y < o.y + o.h && o.y < y + h)) continue;
			boxes.push({ x, y, w, h });
			if (!item.text) {
				if (made >= NEW_PER_LAYOUT) {
					pending = true;
					continue;
				}
				made++;
				item.text = new Text({ text: item.content, style: item.style, anchor: 0.5 });
				this.layer.addChild(item.text);
			}
			item.text.visible = true;
			this.placed.push(item);
		}
		return pending;
	}
}
