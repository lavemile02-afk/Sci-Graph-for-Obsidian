/**
 * The whole computation of the map, from the vectors to the bundles: positions (UMAP), the nested regions,
 * their names and the bundled citation lines. It is what the map worker runs; pure, so a test can run it too.
 */
import { Bundles, bundleEdges } from './edgeBundles';
import { computeMap, nearestNeighbours, unitVectors } from './mapLayout';
import { roundedPositions } from './mapFiles';
import { LinkRows, orderedLinks } from './mapStrings';
import { computeRegions, RegionLevel } from './mapRegions';
import { indexTerms, NAME_TERMS, nameRegions, RegionName } from './regionTerms';

/** What the worker is asked: one vector per work (rows of `dims` numbers), one text per work, links as pairs of rows. */
export interface MapJob {
	vectors: Float32Array;
	dims: number;
	docs: string[];
	links: LinkRows;
	/** The places of the map before, NaN for a work it did not hold (`MapOptions.init`). */
	init?: Float32Array;
}

export interface MapOutput {
	/** x, y pairs rounded as `positions.tsv` will hold them: the bundles' key is computed on these. */
	positions: Float32Array;
	levels: RegionLevel[];
	names: RegionName[][];
	bundles: Bundles;
	/** The layout's epochs: fewer when it started from the map before. */
	epochs: number;
}

export interface MapHooks {
	/** Awaited between the steps of the computation: a worker answers a cancellation there. */
	pause?: () => Promise<void>;
	progress?: (stage: string, share: number) => void;
}

export async function computeFullMap(job: MapJob, hooks: MapHooks = {}): Promise<MapOutput> {
	const { dims } = job;
	const n = Math.floor(job.vectors.length / dims);
	const pause = hooks.pause ?? (() => Promise.resolve());
	const progress = hooks.progress ?? (() => undefined);
	const vectors = Array.from({ length: n }, (_, i) => job.vectors.subarray(i * dims, (i + 1) * dims));
	progress('Finding the neighbours of each work', 0);
	const knn = nearestNeighbours(unitVectors(vectors), 15);
	const map = await computeMap(vectors, {
		knn,
		init: job.init,
		pause: async (epoch, epochs) => {
			progress('Laying the works out', epoch / epochs);
			await pause();
		},
	});
	const positions = roundedPositions(map.positions);
	progress('Finding the regions', 0);
	await pause();
	const levels = computeRegions(knn, positions);
	progress('Naming the regions', 0);
	await pause();
	const index = indexTerms(job.docs);
	const names = levels.map((level, k) => nameRegions(index, level.labels, level.regions.length, NAME_TERMS[k] ?? 3));
	progress('Bundling the citations', 0);
	const bundles = await bundleEdges(positions, orderedLinks(job.links), { pause, progress: (share) => progress('Bundling the citations', share) });
	return { positions, levels, names, bundles, epochs: map.epochs };
}
