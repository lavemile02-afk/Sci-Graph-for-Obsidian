import { GridItem, SpatialGrid } from './spatialGrid';

const HIT_SLACK = 3;
const MIN_HIT_RADIUS = 8;

/** Finds works by place, from a grid made again only when they have moved. No Pixi here. */
export class WorkLocator<T extends GridItem> {
	private readonly grid = new SpatialGrid<T>();
	private isStale = true;

	stale(): void {
		this.isStale = true;
	}

	private refresh(items: readonly T[]): void {
		if (!this.isStale) return;
		this.isStale = false;
		this.grid.build(items);
	}

	within(items: readonly T[], minX: number, minY: number, maxX: number, maxY: number, visit: (item: T) => void): void {
		this.refresh(items);
		this.grid.forEachIn(minX, minY, maxX, maxY, visit);
	}

	/** The item at a point of the world, within a few pixels of its edge; the nearest edge wins. */
	at(items: readonly T[], p: { x: number; y: number }, scale: number, largestRadius: number, counts: (item: T) => boolean, radiusOf: (item: T) => number): T | null {
		let best: T | null = null;
		let bestGap = Infinity;
		const margin = Math.max(largestRadius + HIT_SLACK / scale, MIN_HIT_RADIUS / scale);
		this.within(items, p.x - margin, p.y - margin, p.x + margin, p.y + margin, (item) => {
			if (item.x === undefined || item.y === undefined || !counts(item)) return;
			const radius = radiusOf(item);
			const reach = Math.max(radius + HIT_SLACK / scale, MIN_HIT_RADIUS / scale);
			const d = Math.hypot(item.x - p.x, item.y - p.y);
			if (d > reach) return;
			const gap = d - radius;
			if (gap <= bestGap) {
				best = item;
				bestGap = gap;
			}
		});
		return best;
	}
}
