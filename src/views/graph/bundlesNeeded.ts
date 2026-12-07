/**
 * Whether the strings of the map on show must be computed: there is a map, it has none, and none are being smoothed
 * (they are read from the file, and null while that goes on).
 */
export function bundlesNeeded(hasMap: boolean, bundles: object | null, smoothing: boolean): boolean {
	return hasMap && !bundles && !smoothing;
}
