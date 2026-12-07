/**
 * The files of `.sci-graph/map/` (docs/spec/format-v1.md 3): `map.json`, `positions.tsv`, `regions.tsv`,
 * `regions.json` and `names.json`, read and written, and the map they make once put together (`MapData`), with
 * the user's names laid over the automatic ones. Reading is tolerant: a work the corpus no longer knows is
 * skipped, a damaged file reads as null. `cache/bundles.bin` is read with `decodeBundles`, keyed by the
 * positions as this file holds them. Pure: no Obsidian, no Pixi, so a worker or a test can use it.
 */
import { serialize } from '../core/store';
import { Bundles, decodeBundles, positionsKey, smoothBundlesSoftly } from './edgeBundles';
import type { Region } from './mapRegions';

/** `map.json` (spec 3.1): how the map was computed. */
export interface MapInfo {
	schema_version: number;
	/** The model's name and version, as in `vectors/model.json`. */
	model: string;
	/** Which work vector (spec 2.4): "passages-mean" for instance. */
	vector: string;
	umap: { neighbors: number; min_dist: number; metric: string; seed: number; epochs: number };
	/** ISO date of the computation. */
	computed: string;
	works: number;
	levels: number;
}

/** A region of `regions.json` (spec 3.3): its works' count, its centre, its parent and its automatic name. */
export interface MapRegion extends Region {
	name: string;
	terms: string[];
}

/** A name the user gave a region (spec 3.4). */
export interface MapName {
	name: string;
	level: number;
	/** The five works nearest the region's centre when it was renamed. */
	anchors: string[];
	recorded: string;
	from: string;
}

/** `positions.tsv`: the works in the file's order, and their x, y pairs. */
export interface MapPositions {
	ids: string[];
	xy: Float32Array;
}

/** `regions.tsv`: the works in the file's order, and per level (coarse to fine) the region of each, -1 for none. */
export interface MapLabels {
	ids: string[];
	levels: Int32Array[];
}

export interface MapLevel {
	/** The region of each placed work (aligned with `MapData.ids`), -1 for none. */
	labels: Int32Array;
	/** The regions by their number, with the user's names over the automatic ones. */
	regions: Map<number, MapRegion>;
}

/** The map as the view draws it: the works with a place, theirs, and the regions of each level. */
export interface MapData {
	info: MapInfo | null;
	ids: string[];
	/** Row of each work in `ids`. */
	index: Map<string, number>;
	xy: Float32Array;
	levels: MapLevel[];
	/** The key of `cache/bundles.bin` for these positions (`positionsKey` of the file's own order). */
	key: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isString = (value: unknown): value is string => typeof value === 'string';

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

/** The lines of a TSV file, without the line ends of either system and without the empty last line. */
const lines = (text: string): string[] => text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line !== '');

// ----- map.json -----

export function parseMapInfo(text: string): MapInfo | null {
	const data = parseJson(text);
	if (!isObject(data) || !isNumber(data.schema_version) || !isObject(data.umap)) return null;
	const u = data.umap;
	return {
		schema_version: data.schema_version,
		model: isString(data.model) ? data.model : '',
		vector: isString(data.vector) ? data.vector : '',
		umap: {
			neighbors: isNumber(u.neighbors) ? u.neighbors : 0,
			min_dist: isNumber(u.min_dist) ? u.min_dist : 0,
			metric: isString(u.metric) ? u.metric : '',
			seed: isNumber(u.seed) ? u.seed : 0,
			epochs: isNumber(u.epochs) ? u.epochs : 0,
		},
		computed: isString(data.computed) ? data.computed : '',
		works: isNumber(data.works) ? data.works : 0,
		levels: isNumber(data.levels) ? data.levels : 0,
	};
}

export const serializeMapInfo = (info: MapInfo): string => serialize(info);

// ----- texts.tsv -----

/** Spec 3.7: for each work placed without passages, the key of the text its vector was made of. Null when the header is not the spec's. */
export function parsePlacedTexts(text: string): Map<string, string> | null {
	const rows = lines(text);
	if (rows[0]?.trim() !== 'id\tkey') return null;
	const out = new Map<string, string>();
	for (const row of rows.slice(1)) {
		const [id, key] = row.split('\t');
		if (id && key) out.set(id, key);
	}
	return out;
}

/** In the order of the ids, so that a shared vault's file changes only where a work did. */
export const serializePlacedTexts = (keys: ReadonlyMap<string, string>): string => `${['id\tkey', ...[...keys.keys()].sort().map((id) => `${id}\t${keys.get(id)}`)].join('\n')}\n`;

// ----- positions.tsv -----

/** Null when the header is not the spec's; a line whose numbers do not read is skipped. */
export function parsePositions(text: string): MapPositions | null {
	const rows = lines(text);
	if (rows[0]?.trim() !== 'id\tx\ty') return null;
	const ids: string[] = [];
	const xy: number[] = [];
	for (let i = 1; i < rows.length; i++) {
		const [id, x, y] = (rows[i] ?? '').split('\t');
		const px = Number(x);
		const py = Number(y);
		if (!id || x === undefined || y === undefined || x === '' || y === '' || !Number.isFinite(px) || !Number.isFinite(py)) continue;
		ids.push(id);
		xy.push(px, py);
	}
	return { ids, xy: new Float32Array(xy) };
}

/** Four decimals (spec 3.2), LF, a final line end. */
export function serializePositions(positions: MapPositions): string {
	const out = ['id\tx\ty'];
	positions.ids.forEach((id, i) => out.push(`${id}\t${(positions.xy[2 * i] ?? 0).toFixed(4)}\t${(positions.xy[2 * i + 1] ?? 0).toFixed(4)}`));
	return `${out.join('\n')}\n`;
}

/**
 * The positions exactly as the file gives them back: the bundles' key must be computed on these, not on the
 * unrounded positions of the computation, or the cache would never match what is read. A value that rounds to a
 * negative zero becomes +0 (adding 0): the file writes "0.0000", which reads back as +0, and the two zeros differ in bytes.
 */
export function roundedPositions(xy: Float32Array): Float32Array {
	return Float32Array.from(xy, (v) => Number(v.toFixed(4)) + 0);
}

// ----- regions.tsv -----

/** Null when the header is not `id` then `l0`, `l1`…; an unreadable value is no region (-1). */
export function parseRegionLabels(text: string): MapLabels | null {
	const rows = lines(text);
	const header = (rows[0] ?? '').trim().split('\t');
	if (header[0] !== 'id' || header.length < 2 || header.slice(1).some((name, l) => name !== `l${l}`)) return null;
	const count = header.length - 1;
	const ids: string[] = [];
	const values: number[][] = Array.from({ length: count }, () => []);
	for (let i = 1; i < rows.length; i++) {
		const cells = (rows[i] ?? '').split('\t');
		const id = cells[0];
		if (!id) continue;
		ids.push(id);
		for (let l = 0; l < count; l++) {
			const cell = cells[l + 1] ?? '-';
			const n = /^\d+$/.test(cell) ? Number(cell) : -1;
			values[l]?.push(n);
		}
	}
	return { ids, levels: values.map((v) => Int32Array.from(v)) };
}

export function serializeRegionLabels(labels: MapLabels): string {
	const out = [['id', ...labels.levels.map((_, l) => `l${l}`)].join('\t')];
	labels.ids.forEach((id, i) => out.push([id, ...labels.levels.map((level) => ((level[i] ?? -1) < 0 ? '-' : String(level[i])))].join('\t')));
	return `${out.join('\n')}\n`;
}

// ----- regions.json -----

function regionOf(value: unknown): MapRegion | null {
	if (!isObject(value) || !isNumber(value.n) || value.n < 0 || !isNumber(value.x) || !isNumber(value.y)) return null;
	return {
		n: value.n,
		works: isNumber(value.works) ? value.works : 0,
		x: value.x,
		y: value.y,
		parent: isNumber(value.parent) ? value.parent : -1,
		name: isString(value.name) ? value.name : '',
		terms: Array.isArray(value.terms) ? value.terms.filter(isString) : [],
	};
}

/** Per level, coarse to fine, its regions; null when the file is not a list of lists. A region without a number or a centre is skipped. */
export function parseRegions(text: string): MapRegion[][] | null {
	const data = parseJson(text);
	if (!Array.isArray(data) || !data.every((level) => Array.isArray(level))) return null;
	return (data as unknown[][]).map((level) => level.flatMap((r) => regionOf(r) ?? []));
}

/** The spec's keys in the spec's order: n, works, x, y, parent, name, terms. */
export function serializeRegions(levels: readonly (readonly MapRegion[])[]): string {
	return serialize(levels.map((level) => level.map((r) => ({ n: r.n, works: r.works, x: r.x, y: r.y, parent: r.parent, name: r.name, terms: r.terms }))));
}

// ----- names.json -----

/** The user's names; null when the file is damaged. A name without a level or anchors is skipped. */
export function parseNames(text: string): MapName[] | null {
	const data = parseJson(text);
	if (!isObject(data) || !Array.isArray(data.names)) return null;
	return data.names.flatMap((entry): MapName[] => {
		if (!isObject(entry) || !isString(entry.name) || entry.name.trim() === '' || !isNumber(entry.level) || !Array.isArray(entry.anchors)) return [];
		return [{ name: entry.name, level: entry.level, anchors: entry.anchors.filter(isString), recorded: isString(entry.recorded) ? entry.recorded : '', from: isString(entry.from) ? entry.from : 'user' }];
	});
}

export const serializeNames = (names: readonly MapName[], schemaVersion = 4): string => serialize({ schema_version: schemaVersion, names });

// ----- The map -----

export interface MapFiles {
	info: MapInfo | null;
	positions: MapPositions;
	labels: MapLabels | null;
	regions: MapRegion[][] | null;
	names: MapName[] | null;
}

/** The region of a level that holds most of the anchors (the lowest number on a tie), -1 when none does. */
export function anchorRegion(level: Pick<MapLevel, 'labels'>, index: ReadonlyMap<string, number>, anchors: readonly string[]): number {
	const votes = new Map<number, number>();
	for (const anchor of anchors) {
		const row = index.get(anchor);
		const n = row === undefined ? -1 : (level.labels[row] ?? -1);
		if (n >= 0) votes.set(n, (votes.get(n) ?? 0) + 1);
	}
	let best = -1;
	let most = 0;
	for (const [n, v] of votes) if (v > most || (v === most && n < best)) [best, most] = [n, v];
	return best;
}
/**
 * The map of the files: the placed works the corpus knows (`known`; every one when left out), in the order of
 * `positions.tsv`, their regions by level (a work `regions.tsv` leaves out, or a region `regions.json` does not
 * list, is in none), and the user's names, each given to the region of its level that holds most of its anchors
 * (spec 3.4: what the plugin can do without the former regions); a later name of the file wins over an earlier
 * one for the same region. A name whose anchors are all gone is not shown, and stays in the file.
 */
export function buildMapData(files: MapFiles, known: (id: string) => boolean = () => true): MapData {
	const { positions } = files;
	const ids: string[] = [];
	const xy: number[] = [];
	const index = new Map<string, number>();
	positions.ids.forEach((id, i) => {
		if (index.has(id) || !known(id)) return;
		index.set(id, ids.length);
		ids.push(id);
		xy.push(positions.xy[2 * i] ?? 0, positions.xy[2 * i + 1] ?? 0);
	});
	const regionLists = files.regions ?? [];
	const labelLevels = files.labels?.levels ?? [];
	const count = files.labels ? Math.min(regionLists.length, labelLevels.length) : 0;
	const levels: MapLevel[] = [];
	for (let l = 0; l < count; l++) {
		const regions = new Map<number, MapRegion>();
		for (const r of regionLists[l] ?? []) regions.set(r.n, { ...r });
		const labels = new Int32Array(ids.length).fill(-1);
		const column = labelLevels[l];
		files.labels?.ids.forEach((id, i) => {
			const row = index.get(id);
			const n = column?.[i] ?? -1;
			if (row !== undefined && regions.has(n)) labels[row] = n;
		});
		levels.push({ labels, regions });
	}
	for (const name of files.names ?? []) {
		const level = levels[name.level];
		const region = level?.regions.get(anchorRegion(level, index, name.anchors));
		if (region) region.name = name.name;
	}
	return { info: files.info, ids, index, xy: new Float32Array(xy), levels, key: positionsKey(positions.xy) };
}

/** The bundles of `cache/bundles.bin` as they are drawn (smoothed), or null when the file is damaged or was made for other positions. */
export async function readMapBundles(bytes: Uint8Array, map: Pick<MapData, 'key'>, pause: () => Promise<void> = () => Promise.resolve()): Promise<Bundles | null> {
	const bundles = decodeBundles(bytes, map.key);
	return bundles && smoothBundlesSoftly(bundles, pause);
}
