/** What the main thread and the map worker say to each other. No Obsidian here. */
import type { Bundles } from '../analysis/edgeBundles';
import type { MapJob, MapOutput } from '../analysis/mapCompute';
import type { LinkRows } from '../analysis/mapStrings';

export type MapRequest = { type: 'compute'; job: MapJob } | { type: 'bundle'; positions: Float32Array; links: LinkRows }
	/** Every link that can be drawn, in the order of the strings. */
	| { type: 'order'; positions: Float32Array; links: LinkRows };

export type MapResponse =
	| { type: 'progress'; stage: string; share: number }
	| { type: 'done'; output: MapOutput }
	| { type: 'bundled'; bundles: Bundles }
	| { type: 'ordered'; order: Uint32Array }
	| { type: 'error'; error: string };
