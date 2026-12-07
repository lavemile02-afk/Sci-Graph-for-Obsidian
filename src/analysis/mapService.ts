/**
 * The map, end to end (format spec 3): the work vectors and citations given to a port (the map worker), the
 * files of `map/` and `cache/bundles.bin` written, the user's names carried to the new regions, the map before kept
 * in `map/previous/` for one Undo, and the works that arrived after the map placed among their neighbours.
 * The files go through the store's `FileSystem`: no Obsidian here.
 */
import { writeFileAtomic } from '../core/atomicFile';
import { FileSystem, ROOT } from '../core/store';
import { Bundles, decodeBundles, encodeBundles, positionsKey } from './edgeBundles';
import type { MapJob, MapOutput } from './mapCompute';
import { anchorRegion, buildMapData, MapData, MapFiles, MapInfo, MapName, MapRegion, parseMapInfo, parseNames, parsePlacedTexts, parsePositions, parseRegionLabels, parseRegions, roundedPositions, serializeMapInfo, serializeNames, serializePlacedTexts, serializePositions, serializeRegionLabels, serializeRegions } from './mapFiles';
import { placeNew, unitVectors } from './mapLayout';
import { linkRows, LinkRows } from './mapStrings';
import { matchNames, RegionSet, workDocument } from './regionTerms';
import type { VectorWork } from './vectorService';
import { dot } from './vectors';

export const MAP_DIR = `${ROOT}/map`;
const PREVIOUS = `${MAP_DIR}/previous`;
const BUNDLES = `${ROOT}/cache/bundles.bin`;
/** The bundles of the map in `previous/`; in `cache/`, as they are not shared. */
const KEPT_BUNDLES = `${ROOT}/cache/bundles.previous.bin`;
/** The files moved to `previous/` and put back by Undo: the spec's, and the names, whose anchors a recomputation updates. */
const SWAPPED = ['map.json', 'positions.tsv', 'regions.tsv', 'regions.json', 'names.json', 'texts.tsv'];
/** More new works than this are left to a recomputation: each one is compared with every placed work. */
export const MAX_PLACED = 2000;
const ANCHORS = 5;

/** What the service asks of the computation (a worker, in the plugin). */
export interface MapPort {
	compute(job: MapJob, onProgress: (stage: string, share: number) => void): Promise<MapOutput>;
	/** The citation lines alone, over places already known. */
	bundle(positions: Float32Array, links: LinkRows, onProgress: (stage: string, share: number) => void): Promise<Bundles>;
	cancel(): void;
}

export interface MapHost {
	fs: FileSystem;
	port: MapPort;
	works(): Promise<VectorWork[]>;
	/** Citations as pairs of work ids (the citing work first). */
	citations(): [string, string][];
	/** Links drawn on the map but never counted (the citing works' references, spec 10). */
	drawnLinks(): Promise<[string, string][]>;
	/** The body of a note without its properties; null when it cannot be read. */
	body(note: string): Promise<string | null>;
	/** The vector of each work by a model (its key), as computed in this session. */
	vectors(model: string): Map<string, Float32Array>;
	/** Of the same run: for each work without passages, the key of its "title. abstract". */
	textKeys(model: string): ReadonlyMap<string, string>;
	/** Gives the hand back to the window. */
	pause(): Promise<void>;
	now(): Date;
}

export interface MapReport {
	works: number;
	levels: number[];
	seconds: number;
}

const readText = async (fs: FileSystem, path: string): Promise<string | null> => ((await fs.exists(path)) ? fs.read(path).catch(() => null) : null);

/** The files of `map/` as they are now, or null when there is no map. */
export async function readMapFiles(fs: FileSystem): Promise<MapFiles | null> {
	const positions = parsePositions((await readText(fs, `${MAP_DIR}/positions.tsv`)) ?? '');
	if (!positions || positions.ids.length === 0) return null;
	const [info, labels, regions, names] = await Promise.all(['map.json', 'regions.tsv', 'regions.json', 'names.json'].map((f) => readText(fs, `${MAP_DIR}/${f}`)));
	return { info: info ? parseMapInfo(info) : null, positions, labels: labels ? parseRegionLabels(labels) : null, regions: regions ? parseRegions(regions) : null, names: names ? parseNames(names) : null };
}

/** The key of the model the map was computed with (its `map.json`); null without one. */
export async function mapModelKey(fs: FileSystem): Promise<string | null> {
	const text = await readText(fs, `${MAP_DIR}/map.json`);
	return text ? (parseMapInfo(text)?.model ?? null) : null;
}

/** `map/texts.tsv` (spec 3.7); null for a map that has none yet. */
export async function readPlacedTexts(fs: FileSystem): Promise<Map<string, string> | null> {
	const text = await readText(fs, `${MAP_DIR}/texts.tsv`);
	return text === null ? null : parsePlacedTexts(text);
}

/** Copies the text file `from` over `to`; without a `from`, no stale `to` is left. */
async function mirror(fs: FileSystem, from: string, to: string): Promise<void> {
	const text = await readText(fs, from);
	if (text !== null) await writeFileAtomic(fs, to, text);
	else await fs.remove(to);
}

const copyBytes = async (fs: FileSystem, from: string, to: string): Promise<void> => writeFileAtomic(fs, to, new Uint8Array(await fs.readBinary(from)));

/** Copies the files of `map/` to `previous/`. */
async function keepPrevious(fs: FileSystem): Promise<void> {
	for (const file of SWAPPED) await mirror(fs, `${MAP_DIR}/${file}`, `${PREVIOUS}/${file}`);
	if (await fs.exists(BUNDLES)) await copyBytes(fs, BUNDLES, KEPT_BUNDLES);
}

/** Whether `previous/` holds a map to go back to. */
export const canUndo = (fs: FileSystem): Promise<boolean> => fs.exists(`${PREVIOUS}/positions.tsv`);

/** Puts `previous/` back in place; one level only, so it is emptied. False when there is nothing to go back to. */
export async function undoMap(fs: FileSystem): Promise<boolean> {
	if (!(await canUndo(fs))) return false;
	for (const file of SWAPPED) {
		await mirror(fs, `${PREVIOUS}/${file}`, `${MAP_DIR}/${file}`);
		await fs.remove(`${PREVIOUS}/${file}`);
	}
	// Without them the strings of the map before are lost: those in the cache are keyed to the places just undone.
	if (await fs.exists(KEPT_BUNDLES)) {
		await copyBytes(fs, KEPT_BUNDLES, BUNDLES);
		await fs.remove(KEPT_BUNDLES);
	}
	return true;
}

/** The ids of the regions of a level, each region's works. */
function regionSets(labels: Int32Array, ids: readonly string[], regions: readonly { n: number }[]): RegionSet[] {
	const works = new Map<number, string[]>(regions.map((r) => [r.n, []]));
	labels.forEach((n, row) => works.get(n)?.push(ids[row] as string));
	return regions.map((r) => ({ n: r.n, works: works.get(r.n) ?? [] }));
}

/**
 * The user's names after a recomputation (spec 3.4): each goes to the region of its level that shares most works
 * with the region it named (Jaccard, `matchNames`), and its anchors become the five works nearest that region's
 * centre. A name that finds no region is left as it is.
 */
export function carryNames(before: MapData | null, names: readonly MapName[], after: MapData): MapName[] {
	if (!before) return [...names];
	const moved = new Map<MapName, MapName>();
	after.levels.forEach((level, l) => {
		const entries = names.filter((e) => e.level === l);
		const previous: RegionSet[] = [];
		entries.forEach((e, i) => {
			const old = before.levels[l];
			const n = old ? anchorRegion(old, before.index, e.anchors) : -1;
			// Matched under its position: two regions may have been given the same name.
			if (old && n >= 0) previous.push({ ...regionSets(old.labels, before.ids, [{ n }])[0] as RegionSet, name: String(i) });
		});
		const matched = matchNames(previous, regionSets(level.labels, after.ids, [...level.regions.values()])).names;
		for (const [n, position] of matched) {
			const entry = entries[Number(position)];
			const region = level.regions.get(n);
			if (entry && region) moved.set(entry, { ...entry, anchors: nearestTo(region, level.labels, after.ids, after.xy) });
		}
	});
	return names.map((e) => moved.get(e) ?? e);
}

/** The works of a region nearest its centre (spec 3.4's anchors). */
function nearestTo(region: MapRegion, labels: Int32Array, ids: readonly string[], xy: Float32Array): string[] {
	const near: [number, number][] = [];
	labels.forEach((n, row) => {
		if (n === region.n) near.push([row, Math.hypot((xy[2 * row] ?? 0) - region.x, (xy[2 * row + 1] ?? 0) - region.y)]);
	});
	return near.sort((a, b) => a[1] - b[1]).slice(0, ANCHORS).map(([row]) => ids[row] as string);
}

export class MapService {
	private running = false;
	private cancelled = false;
	/** The places whose strings were asked for in this session. */
	private readonly bundled = new Set<string>();

	constructor(private readonly host: MapHost) {}

	/** The links between works of `ids`, as pairs of rows; the computation orders them. */
	private async links(ids: readonly string[], works: readonly VectorWork[]): Promise<LinkRows> {
		const row = new Map(ids.map((id, i) => [id, i]));
		const notes = new Set(works.filter((w) => w.note).map((w) => w.id));
		return { notes: Uint8Array.from(ids, (id) => (notes.has(id) ? 1 : 0)), counted: linkRows(row, this.host.citations()), drawn: linkRows(row, await this.host.drawnLinks()) };
	}

	/**
	 * Bundles the citations again over the places on file when `cache/bundles.bin` is missing or was made for other
	 * places (`cache/` is not shared, spec 3.6). Once per session for each set of places, so that a failing write does
	 * not loop. True when a file was written.
	 */
	async rebuildBundles(onProgress: (stage: string, share: number) => void = () => undefined): Promise<boolean> {
		if (this.running) return false;
		this.running = true;
		this.cancelled = false;
		try {
			const { fs, port } = this.host;
			const read = async () => parsePositions((await readText(fs, `${MAP_DIR}/positions.tsv`)) ?? '');
			const positions = await read();
			if (!positions || positions.ids.length === 0) return false;
			const key = positionsKey(positions.xy);
			if (this.bundled.has(key)) return false;
			if ((await fs.exists(BUNDLES)) && decodeBundles(new Uint8Array(await fs.readBinary(BUNDLES)), key)) return false;
			this.bundled.add(key);
			const bundles = await port.bundle(positions.xy, await this.links(positions.ids, await this.host.works()), onProgress);
			// An Undo during the computation puts other places back: these lines are not theirs.
			const now = await read();
			if (this.cancelled || !now || positionsKey(now.xy) !== key) return false;
			await writeFileAtomic(fs, BUNDLES, encodeBundles(bundles, key));
			return true;
		} catch (error) {
			if (this.cancelled) return false;
			throw error;
		} finally {
			this.running = false;
		}
	}

	/** The links changed (new reference lists): the strings on file are no longer theirs, and are made again. */
	async forgetBundles(): Promise<void> {
		this.bundled.clear();
		await this.host.fs.remove(BUNDLES).catch(() => undefined);
	}

	/** Asks the computation to stop; `recompute` then resolves to null and writes nothing. */
	cancel(): void {
		this.cancelled = true;
		this.host.port.cancel();
	}

	/**
	 * Computes the map of the works that have a vector by `model` (its key, which `map.json` keeps), and writes it, the one
	 * before going to `previous/`. Null when cancelled.
	 */
	async recompute(model: string, onProgress: (stage: string, share: number) => void = () => undefined): Promise<MapReport | null> {
		if (this.running) throw new Error('The map is already being computed.');
		this.running = true;
		this.cancelled = false;
		try {
			return await this.run(model, onProgress);
		} catch (error) {
			if (this.cancelled) return null;
			throw error;
		} finally {
			this.running = false;
		}
	}

	private async run(model: string, onProgress: (stage: string, share: number) => void): Promise<MapReport | null> {
		const { host } = this;
		const started = host.now();
		const vectors = host.vectors(model);
		const works = (await host.works()).filter((w) => vectors.has(w.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
		if (works.length < 3) throw new Error('There are not enough works with a vector: run Compute the vectors first.');
		const ids = works.map((w) => w.id);
		const dims = vectors.get(ids[0] as string)?.length ?? 0;
		const flat = new Float32Array(ids.length * dims);
		ids.forEach((id, i) => flat.set(vectors.get(id) as Float32Array, i * dims));
		onProgress('Reading the notes', 0);
		const docs: string[] = [];
		for (const [i, w] of works.entries()) {
			const text = w.note ? await host.body(w.note) : null;
			docs.push(workDocument(w.title, w.abstract, text));
			if (i % 50 === 49) await host.pause();
		}
		const output = await host.port.compute({ vectors: flat, dims, docs, links: await this.links(ids, works), init: await this.placesBefore(model, ids) }, onProgress);
		if (this.cancelled) return null;
		await this.write(model, ids, output, started);
		return { works: ids.length, levels: output.levels.map((l) => l.regions.length), seconds: (host.now().getTime() - started.getTime()) / 1000 };
	}

	/** The places of the map on file for `ids`, from which a recomputation starts; none for another model's map. */
	private async placesBefore(model: string, ids: readonly string[]): Promise<Float32Array | undefined> {
		const files = await readMapFiles(this.host.fs);
		if (!files || files.info?.model !== model) return undefined;
		const row = new Map(files.positions.ids.map((id, i) => [id, i]));
		const init = new Float32Array(2 * ids.length).fill(NaN);
		ids.forEach((id, i) => {
			const r = row.get(id);
			if (r !== undefined) init.set(files.positions.xy.subarray(2 * r, 2 * r + 2), 2 * i);
		});
		return init;
	}

	private async write(model: string, ids: string[], out: MapOutput, when: Date): Promise<void> {
		const { fs } = this.host;
		const files = await readMapFiles(fs);
		const before = files ? buildMapData(files) : null;
		const regions: MapRegion[][] = out.levels.map((level, k) => level.regions.map((r) => ({ ...r, x: Number(r.x.toFixed(2)), y: Number(r.y.toFixed(2)), name: out.names[k]?.[r.n]?.name ?? '', terms: out.names[k]?.[r.n]?.terms ?? [] })));
		const labels = { ids, levels: out.levels.map((l) => l.labels) };
		const after = buildMapData({ info: null, positions: { ids, xy: out.positions }, labels, regions, names: null });
		const names = carryNames(before, files?.names ?? [], after);
		const info: MapInfo = {
			schema_version: 4,
			model,
			vector: 'passages-mean',
			umap: { neighbors: 15, min_dist: 0.05, metric: 'cosine', seed: 42, epochs: out.epochs },
			computed: when.toISOString().replace(/\.\d+Z$/, 'Z'),
			works: ids.length,
			levels: regions.length,
		};
		await keepPrevious(fs);
		await writeFileAtomic(fs, `${MAP_DIR}/map.json`, serializeMapInfo(info));
		await writeFileAtomic(fs, `${MAP_DIR}/positions.tsv`, serializePositions({ ids, xy: out.positions }));
		await writeFileAtomic(fs, `${MAP_DIR}/regions.tsv`, serializeRegionLabels(labels));
		await writeFileAtomic(fs, `${MAP_DIR}/regions.json`, serializeRegions(regions));
		if (files?.names) await writeFileAtomic(fs, `${MAP_DIR}/names.json`, serializeNames(names));
		await writeFileAtomic(fs, BUNDLES, encodeBundles(out.bundles, positionsKey(out.positions)));
		const keys = this.host.textKeys(model);
		await this.writePlacedTexts(new Map(ids.flatMap((id): [string, string][] => (keys.has(id) ? [[id, keys.get(id) as string]] : []))));
	}

	private writePlacedTexts(keys: ReadonlyMap<string, string>): Promise<void> {
		return writeFileAtomic(this.host.fs, `${MAP_DIR}/texts.tsv`, serializePlacedTexts(keys));
	}

	/**
	 * Puts the works that have a vector and no place on the map (spec 3.2), and places again the `changed` ones and
	 * those whose vector is no longer made of the text it was placed with (spec 3.7): each among its nearest placed works, no other work moving; a new work's place is appended to `positions.tsv`, a
	 * changed one's replaces its own, and the bundles are keyed again. `model` is the map's (its `map.json`): the vectors
	 * are of its space. Returns how many were placed; no map, nothing placed. Null when the map is left behind: above
	 * `MAX_PLACED` works (left to a recomputation), or a recomputation under way.
	 */
	async placeNew(model: string, changed: readonly string[] = []): Promise<number | null> {
		const { fs } = this.host;
		if (this.running) return null;
		const positions = parsePositions((await readText(fs, `${MAP_DIR}/positions.tsv`)) ?? '');
		if (!positions || positions.ids.length === 0) return 0;
		const vectors = this.host.vectors(model);
		const placed = new Set(positions.ids);
		const redo = new Set(changed);
		const keys = this.host.textKeys(model);
		const texts = await readPlacedTexts(fs);
		for (const [id, key] of texts ?? []) if (keys.get(id) !== key) redo.add(id);
		const wanted = new Set((await this.host.works()).map((w) => w.id));
		const fresh = [...vectors.keys()].filter((id) => wanted.has(id) && (!placed.has(id) || redo.has(id)) && vectors.get(id)?.some((x) => x !== 0)).sort();
		if (fresh.length > MAX_PLACED) return null;
		// A map without the file takes the keys of the moment for every work it already holds.
		const nextTexts = new Map(texts ?? [...keys].filter(([id]) => placed.has(id)));
		if (fresh.length === 0) {
			if (!texts && nextTexts.size > 0) await this.writePlacedTexts(nextTexts);
			return 0;
		}
		// A changed work keeps its row (the bundles are made of rows) but not its old place: it is no neighbour for anyone.
		const row = new Map(positions.ids.map((id, i) => [id, i]));
		const redone = new Set(fresh.filter((id) => row.has(id)));
		const known = positions.ids.flatMap((id, i) => (vectors.has(id) && !redone.has(id) ? [i] : []));
		const corpus = unitVectors(known.map((i) => vectors.get(positions.ids[i] as string) as Float32Array));
		const corpusXY = new Float32Array(known.length * 2);
		known.forEach((i, k) => corpusXY.set(positions.xy.subarray(2 * i, 2 * i + 2), 2 * k));
		const labels = parseRegionLabels((await readText(fs, `${MAP_DIR}/regions.tsv`)) ?? '');
		const labelRow = new Map(labels?.ids.map((id, r) => [id, r]) ?? []);
		/** Each work placed, with the label row of its most similar placed work. */
		const done: { id: string; like: number | undefined }[] = [];
		const ids = [...positions.ids];
		const xy = [...positions.xy];
		for (const [i, unit] of unitVectors(fresh.map((id) => vectors.get(id) as Float32Array)).entries()) {
			const id = fresh[i] as string;
			const at = placeNew(unit, corpus, corpusXY);
			if (at) {
				const [x, y] = roundedPositions(Float32Array.from(at));
				const r = row.get(id);
				if (r === undefined) {
					ids.push(id);
					xy.push(x as number, y as number);
				} else [xy[2 * r], xy[2 * r + 1]] = [x as number, y as number];
				// A placed work takes the regions of its most similar placed work, so it is coloured and named with them.
				let best = -1;
				let bestDot = -Infinity;
				corpus.forEach((v, k) => {
					const d = dot(v, unit);
					if (d > bestDot) [best, bestDot] = [k, d];
				});
				done.push({ id, like: labelRow.get(positions.ids[known[best] ?? -1] ?? '') });
			}
			await this.host.pause();
		}
		if (done.length === 0) return 0;
		if (labels) {
			const levelIds = [...labels.ids];
			const levels = labels.levels.map((level) => [...level]);
			for (const { id, like } of done) {
				if (like === undefined) continue;
				const r = labelRow.get(id) ?? levelIds.push(id) - 1;
				levels.forEach((level, l) => (level[r] = labels.levels[l]?.[like] ?? -1));
			}
			await writeFileAtomic(fs, `${MAP_DIR}/regions.tsv`, serializeRegionLabels({ ids: levelIds, levels: levels.map((l) => Int32Array.from(l)) }));
		}
		const bytes = (await fs.exists(BUNDLES)) ? new Uint8Array(await fs.readBinary(BUNDLES)) : null;
		const bundles = bytes ? decodeBundles(bytes, positionsKey(positions.xy)) : null;
		const next = Float32Array.from(xy);
		await writeFileAtomic(fs, `${MAP_DIR}/positions.tsv`, serializePositions({ ids, xy: next }));
		// Still right for the rows they were made for; a moved work's citations follow its old place until the next recomputation.
		if (bundles) await writeFileAtomic(fs, BUNDLES, encodeBundles(bundles, positionsKey(next)));
		// After the positions: a work whose key is written is not placed again.
		for (const { id } of done) {
			const key = keys.get(id);
			if (key) nextTexts.set(id, key);
			else nextTexts.delete(id);
		}
		await this.writePlacedTexts(nextTexts);
		return done.length;
	}
}
