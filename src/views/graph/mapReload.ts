import type { WorkGraph } from '../../core/graphTypes';
import type { GraphHost } from './graphHost';
import type { MapControl } from './mapControl';
import type { GraphScene } from './scene';

/**
 * Hands the scene the map on file and where the links it has not bundled come from. The map is read again only when
 * one of its files changed ("Recompute the map" writes them); `changed` is then called, as every work must be placed
 * again; `bundlesRead` is called when the strings, smoothed after that, are drawn. When the Map is on show, the places the works have are held, so that they glide to the new ones.
 */
export async function readMapInto(map: MapControl, scene: GraphScene, host: GraphHost, graph: WorkGraph, shown: boolean, changed: () => void, bundlesRead: () => void): Promise<void> {
	const frame = map.frame;
	if ((await map.load((id) => host.index.works.has(id))) && scene.pixi) {
		if (shown && frame) scene.holdPlaces(frame);
		scene.map.setData(map.data, map.bundles, map.frame);
		changed();
		// The points first: the strings come when their smoothing ends, if the map is still this one.
		void map.smoothing?.then((adopted) => {
			if (!adopted || !scene.pixi) return;
			scene.map.setBundles(map.bundles);
			scene.invalidate();
			bundlesRead();
		});
	}
	if (!scene.pixi) return;
	scene.map.setLinks(async () => ({ graph: graph.edges.map((e): [string, string] => [e.source, e.target]), drawn: await host.drawnLinks(), notes: new Set(graph.nodes.filter((n) => n.depth === 0).map((n) => n.id)), order: (positions, links) => host.orderLinks(positions, links) }), () => scene.invalidate());
}
