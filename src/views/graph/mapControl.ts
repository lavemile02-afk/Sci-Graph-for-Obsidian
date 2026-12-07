import type { App } from 'obsidian';
import type { Bundles } from '../../analysis/edgeBundles';
import { buildMapData, MapData, parseMapInfo, parseNames, parsePositions, parseRegionLabels, parseRegions, readMapBundles } from '../../analysis/mapFiles';
import { breather } from '../../core/cooperative';
import { ROOT } from '../../core/store';
import type { ColorBy } from './graphHost';
import type { TopicTree } from '../../analysis/topicTree';
import { fieldColors, isDark, regionColors, yearColor, yearSpan } from './mapColors';
import { MapFrame, mapFrameOf, worldX, worldY } from './mapPlace';
import { mixColor } from './colors';
import type { SceneNode } from './sceneNode';
import type { Theme } from './theme';
import { plausibleYear } from './timeAxis';

const MAP = `${ROOT}/map`;
const FILES = { info: `${MAP}/map.json`, positions: `${MAP}/positions.tsv`, labels: `${MAP}/regions.tsv`, regions: `${MAP}/regions.json`, names: `${MAP}/names.json`, bundles: `${ROOT}/cache/bundles.bin` };
/** How far a work placed on little information goes toward the background (the prototype's `PALE`). */
const PALE = 0.5;

/** What "Color by Field" needs: the tree's fields and each work's field id (null without a topic). */
export interface FieldSource {
	tree: TopicTree;
	fieldOf(workId: string): string | null;
}

/** The strings of a map:`bundles` is undefined while they are smoothed, and `done` resolves with them. */
interface Smoothed {
	of: string;
	bundles: Bundles | null | undefined;
	done: Promise<Bundles | null>;
}

/** The strings last read and smoothed (a second of work on a laptop), for the next graph opened on the same map. */
let smoothed: Smoothed | null = null;

export const NO_MAP = 'No map yet: run Compute the vectors, then Recompute the map.';

/**
 * The map the Map style reads (it never computes one: "Recompute the map" writes it): the files of `map/` and
 * `cache/bundles.bin`, read again only when one of them changed, the works' places in the view's units, and the
 * colours of the works by region, year or the user's groups.
 */
export class MapControl {
	data: MapData | null = null;
	/** Null while they are smoothed (`smoothing`), so that the points are drawn without waiting for them. */
	bundles: Bundles | null = null;
	/** Set while the strings are smoothed; resolves true once `bundles` holds them, false if another map replaced this one. */
	smoothing: Promise<boolean> | null = null;
	frame: MapFrame | null = null;
	/** Works the slider shows that the map has no place for: not drawn in the Map style. */
	unplaced = 0;
	private stamp = '';

	constructor(private readonly app: App) {}

	private reading: Promise<unknown> = Promise.resolve();

	/**
	 * Reads the map if a file changed since the last reading. True when what is read is new. One reading at a time,
	 * so that a slow one never lands on top of a later one.
	 */
	load(known: (id: string) => boolean): Promise<boolean> {
		const next = this.reading.then(() => this.read(known));
		this.reading = next.catch(() => undefined);
		return next;
	}

	private async read(known: (id: string) => boolean): Promise<boolean> {
		const adapter = this.app.vault.adapter;
		const stats = await Promise.all(Object.values(FILES).map(async (path) => {
			const stat = await adapter.stat(path).catch(() => null);
			return stat ? `${stat.mtime}:${stat.size}` : '-';
		}));
		const stamp = stats.join('|');
		if (stamp === this.stamp) return false;
		this.stamp = stamp;
		const text = async (path: string): Promise<string | null> => ((await adapter.exists(path)) ? adapter.read(path).catch(() => null) : null);
		const positions = parsePositions((await text(FILES.positions)) ?? '');
		if (!positions || positions.ids.length === 0) {
			this.data = this.bundles = this.frame = this.smoothing = null;
			return true;
		}
		const [info, labels, regions, names] = await Promise.all([text(FILES.info), text(FILES.labels), text(FILES.regions), text(FILES.names)]);
		const data = buildMapData({ info: info ? parseMapInfo(info) : null, positions, labels: labels ? parseRegionLabels(labels) : null, regions: regions ? parseRegions(regions) : null, names: names ? parseNames(names) : null }, known);
		const of = `${stats[Object.keys(FILES).indexOf('bundles')]} ${data.key}`;
		if (smoothed?.of !== of) {
			const entry: Smoothed = { of, bundles: undefined, done: Promise.resolve(null) };
			entry.done = (async () => {
				const bytes = (await adapter.exists(FILES.bundles)) ? await adapter.readBinary(FILES.bundles).catch(() => null) : null;
				entry.bundles = bytes ? await readMapBundles(new Uint8Array(bytes), data, breather()) : null;
				return entry.bundles;
			})();
			smoothed = entry;
		}
		const entry = smoothed;
		// The places and the strings of two maps never meet: the strings come later, for these places only.
		this.data = data;
		this.frame = mapFrameOf(data.xy);
		this.bundles = entry.bundles ?? null;
		this.smoothing = entry.bundles === undefined ? entry.done.then((late) => this.adopt(data, late)) : null;
		return true;
	}

	/** The strings smoothed after the places were handed over; false when another map came meanwhile. */
	private adopt(data: MapData, late: Bundles | null): boolean {
		if (this.data !== data) return false;
		this.bundles = late;
		this.smoothing = null;
		return true;
	}

	/** Of the works the slider shows (all when null), those with a place; `unplaced` counts the others. */
	wantedOf(ids: readonly string[], wanted: ReadonlySet<string> | null): Set<string> {
		const index = this.data?.index;
		const out = new Set<string>();
		let missing = 0;
		for (const id of ids) {
			if (wanted && !wanted.has(id)) continue;
			if (index?.has(id)) out.add(id);
			else missing++;
		}
		this.unplaced = missing;
		return out;
	}

	/** Every work at its place on the map; a work without one has no place at all, and is not shown. */
	place(nodes: readonly SceneNode[]): void {
		const { data, frame } = this;
		for (const node of nodes) {
			const row = data?.index.get(node.data.id);
			if (row === undefined || !data || !frame) {
				node.x = node.y = undefined;
				node.level = 0;
				continue;
			}
			node.x = worldX(frame, data.xy[2 * row] ?? 0);
			node.y = worldY(frame, data.xy[2 * row + 1] ?? 0);
		}
	}

	/** A work's keywords: the name of its finest region that has one ("" for a work without a place or a region). */
	keywords(id: string): string {
		const data = this.data;
		const row = data?.index.get(id);
		if (!data || row === undefined) return '';
		for (const level of [...data.levels].reverse()) {
			const name = level.regions.get(level.labels[row] ?? -1)?.name;
			if (name) return name;
		}
		return '';
	}

	/**
	 * The colour of each work (`SceneNode.tint`; null leaves the theme's and the groups' colours). By region: the
	 * shade of its middle region, or the hue of its coarse one. By year: the years' scale. In the Map style a work
	 * placed on little information (a ghost with neither note nor abstract: `thin`) is paler.
	 */
	applyColors(nodes: readonly SceneNode[], colorBy: ColorBy, theme: Theme, mapStyle: boolean, fields: FieldSource | null = null): void {
		const dark = isDark(theme.background.color);
		const pale = (node: SceneNode, color: number) => ({ color: mapStyle && node.data.thin ? mixColor(color, theme.background.color, PALE) : color, alpha: 1 });
		const data = this.data;
		if (colorBy === 'region' && data && data.levels.length > 0) {
			const [coarse, middle] = data.levels;
			const colors = regionColors([...(coarse?.regions.values() ?? [])], [...(middle?.regions.values() ?? [])], dark, theme.regions);
			for (const node of nodes) {
				const row = data.index.get(node.data.id);
				const m = row === undefined ? -1 : (middle?.labels[row] ?? -1);
				const c = row === undefined ? -1 : (coarse?.labels[row] ?? -1);
				const color = colors.middle.get(m) ?? colors.coarse.get(c);
				node.tint = color === undefined ? null : pale(node, color);
			}
			return;
		}
		if (colorBy === 'field') {
			// A work without a topic (or while the tree loads) keeps the theme's colour.
			const colors = fields ? fieldColors(fields.tree, dark, theme.regions) : null;
			for (const node of nodes) {
				const color = colors?.get(fields?.fieldOf(node.data.id) ?? '');
				node.tint = color === undefined ? null : pale(node, color);
			}
			return;
		}
		if (colorBy === 'year') {
			const span = yearSpan(nodes.flatMap((n) => plausibleYear(n.data.year) ?? []));
			for (const node of nodes) {
				const year = plausibleYear(node.data.year);
				node.tint = year === null || !span ? null : pale(node, yearColor((year - span[0]) / (span[1] - span[0]), dark, theme.years));
			}
			return;
		}
		for (const node of nodes) node.tint = null;
	}

	/** What the status line adds in the Map style. */
	status(): string {
		return this.unplaced > 0 ? ` · ${this.unplaced.toLocaleString()} without a place on the map` : '';
	}
}
