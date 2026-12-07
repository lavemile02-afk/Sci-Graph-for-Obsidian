import { Closeness, closenessOf } from '../analysis/closeness';
import { MAP_DIR } from '../analysis/mapService';
import { MapPositions, parsePositions } from '../analysis/mapFiles';
import type SciGraphPlugin from '../plugin';
import { vaultFiles } from './vaultFiles';

/**
 * What the work sheet asks to rank works by meaning: the work vectors of the map's model when this session computed
 * them (they are not kept on disk as work vectors: the shards hold passages, and rebuilding the works from them
 * means reading every note), else the places on the map. Kept until the vectors or the map file change.
 */
export class ClosenessSource {
	private cached: { vectors: unknown; stamp: number | null; value: Closeness | null } | null = null;

	constructor(private readonly plugin: SciGraphPlugin) {}

	async get(): Promise<Closeness | null> {
		const { plugin } = this;
		// A map of a model this version does not know has no vectors of its own: the setting's model is the best guess.
		const model = (await plugin.vectors.mapModel()) ?? plugin.vectors.chosenModel();
		const vectors = plugin.vectors.workVectors(model.key);
		const path = `${MAP_DIR}/positions.tsv`;
		const stamp = (await plugin.app.vault.adapter.stat(path))?.mtime ?? null;
		if (this.cached?.vectors === vectors && this.cached.stamp === stamp) return this.cached.value;
		// The map file is only read when the vectors are not there to answer.
		let positions: MapPositions | null = null;
		if (vectors.size === 0 && stamp !== null) positions = parsePositions(await vaultFiles(plugin.app).read(path));
		const value = closenessOf(vectors, positions);
		this.cached = { vectors, stamp, value };
		return value;
	}
}
