/**
 * A grid over the works' positions: what is on screen, and what is under the pointer, without
 * looking at every work. Cells are about one work wide on average. No Obsidian and no Pixi here.
 */

export interface GridItem {
	x?: number;
	y?: number;
}

const MIN_CELL = 16;
const MAX_CELLS_PER_SIDE = 4096;
/** How many items a cell holds on average, about. */
const ITEMS_PER_CELL = 4;

export class SpatialGrid<T extends GridItem> {
	private cellSize = MIN_CELL;
	private minX = 0;
	private minY = 0;
	private cols = 0;
	private rows = 0;
	private cells: (T[] | undefined)[] = [];
	private all: readonly T[] = [];

	/** Lays the items in the grid; cost proportional to their number. Items without a place are left out. */
	build(items: readonly T[]): void {
		this.all = items;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		let n = 0;
		for (const item of items) {
			if (item.x === undefined || item.y === undefined) continue;
			n++;
			if (item.x < minX) minX = item.x;
			if (item.x > maxX) maxX = item.x;
			if (item.y < minY) minY = item.y;
			if (item.y > maxY) maxY = item.y;
		}
		if (n === 0) {
			this.cols = this.rows = 0;
			this.cells = [];
			return;
		}
		const area = Math.max(1, (maxX - minX) * (maxY - minY));
		this.cellSize = Math.max(MIN_CELL, Math.sqrt((area * ITEMS_PER_CELL) / n));
		this.cellSize = Math.max(this.cellSize, (maxX - minX + 1) / MAX_CELLS_PER_SIDE, (maxY - minY + 1) / MAX_CELLS_PER_SIDE);
		this.minX = minX;
		this.minY = minY;
		this.cols = Math.floor((maxX - minX) / this.cellSize) + 1;
		this.rows = Math.floor((maxY - minY) / this.cellSize) + 1;
		this.cells = new Array<T[] | undefined>(this.cols * this.rows);
		for (const item of items) {
			if (item.x === undefined || item.y === undefined) continue;
			const index = this.index(item.x, item.y);
			const cell = this.cells[index];
			if (cell) cell.push(item);
			else this.cells[index] = [item];
		}
	}

	private index(x: number, y: number): number {
		return Math.floor((y - this.minY) / this.cellSize) * this.cols + Math.floor((x - this.minX) / this.cellSize);
	}

	/** Every item in the rectangle, and possibly some just outside it: the caller decides for itself at the edges. */
	forEachIn(minX: number, minY: number, maxX: number, maxY: number, visit: (item: T) => void): void {
		if (this.cols === 0) return;
		const c0 = Math.max(0, Math.floor((minX - this.minX) / this.cellSize));
		const c1 = Math.min(this.cols - 1, Math.floor((maxX - this.minX) / this.cellSize));
		const r0 = Math.max(0, Math.floor((minY - this.minY) / this.cellSize));
		const r1 = Math.min(this.rows - 1, Math.floor((maxY - this.minY) / this.cellSize));
		if (c1 - c0 + 1 >= this.cols && r1 - r0 + 1 >= this.rows) {
			for (const item of this.all) if (item.x !== undefined && item.y !== undefined) visit(item);
			return;
		}
		for (let r = r0; r <= r1; r++) {
			for (let c = c0; c <= c1; c++) {
				const cell = this.cells[r * this.cols + c];
				if (cell) for (const item of cell) visit(item);
			}
		}
	}
}
