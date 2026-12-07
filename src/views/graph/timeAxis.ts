import { Container, Graphics, Text } from 'pixi.js';
import type { TimelineColumn, TimelineShape } from '../../workers/timeline';
import { UNKNOWN_COLUMN } from '../../workers/timeline';
import type { Theme } from './theme';
import { spacedMarks } from './timeAxisMarks';
import { plausibleYear } from './yearRange';

export { plausibleYear };

/** Sizes on screen, in pixels, whatever the zoom. */
const LABEL_SIZE = 13;
const TICK = 8;
const LINE = 1;
/** Labels of neighboring columns take turns on two rows, so that narrow columns can all be named. */
const ROW_HEIGHT = 15;
/** The lines are drawn again when the zoom has changed by this share. */
const REDRAW_SHARE = 0.05;

interface Mark {
	key: number;
	/** The middle of the column. */
	at: number;
	left: number;
	right: number;
	label: Text;
	/** Higher marks are kept first when they would crowd: "?", centuries, half-centuries, then the others. */
	rank: number;
	row: number;
}

const rankOf = (key: number): number => (key === UNKNOWN_COLUMN ? 4 : key % 100 === 0 ? 3 : key % 50 === 0 ? 2 : key % 10 === 0 ? 1 : 0);

/** The column of each interval of years above the chronological layout, and faint lines between columns. Labels keep their size on screen. */
export class TimeAxis {
	readonly layer = new Container();
	private top: Container | null = null;
	private grid: Graphics | null = null;
	private axis: Graphics | null = null;
	private marks: Mark[] = [];
	private theme: Theme | null = null;
	private shape: TimelineShape | null = null;
	private drawnAt = 0;
	private show = false;

	setTheme(theme: Theme): void {
		this.theme = theme;
		this.rebuild();
	}

	setVisible(show: boolean): void {
		this.show = show;
		this.layer.visible = show;
		if (!show) this.drop();
		else if (this.marks.length === 0) this.rebuild();
	}

	private drop(): void {
		for (const child of this.layer.removeChildren()) child.destroy({ children: true });
		this.top = this.grid = this.axis = null;
		this.marks = [];
		this.drawnAt = 0;
	}

	/** The columns as the layout has them now. */
	setShape(shape: TimelineShape): void {
		const same = this.marks.length === shape.columns.length && this.marks.every((m, i) => m.key === shape.columns[i]?.key);
		this.shape = shape;
		if (!same) this.rebuild();
		else {
			this.marks.forEach((m, i) => {
				const c = shape.columns[i];
				if (c) this.placeMark(m, c);
			});
			this.drawnAt = 0;
		}
	}

	private placeMark(mark: Mark, column: TimelineColumn): void {
		mark.left = column.left;
		mark.right = column.right;
		mark.at = (column.left + column.right) / 2;
		mark.label.x = mark.at;
	}

	private rebuild(): void {
		this.drop();
		const { theme, shape } = this;
		if (!theme || !shape || !this.show || shape.columns.length === 0) return;
		this.top = new Container();
		this.grid = new Graphics();
		this.axis = new Graphics();
		shape.columns.forEach((column, index) => {
			const label = new Text({ text: column.label, style: { fontSize: LABEL_SIZE, fontWeight: '600', fill: theme.text.color, fontFamily: theme.fontFamily } });
			label.anchor.set(0.5, 1);
			label.resolution = 2;
			label.alpha = 0.85;
			this.top?.addChild(label);
			const mark: Mark = { key: column.key, at: 0, left: 0, right: 0, label, rank: rankOf(column.key), row: index % 2 };
			this.placeMark(mark, column);
			this.marks.push(mark);
		});
		this.top.addChildAt(this.axis, 0);
		this.layer.addChild(this.grid, this.top);
	}

	/** Lines of a constant width on screen. */
	private drawLines(scale: number): void {
		const { grid, axis, theme } = this;
		if (!grid || !axis || !theme) return;
		grid.clear();
		axis.clear();
		const line = LINE / scale;
		const first = this.marks[0];
		const last = this.marks[this.marks.length - 1];
		if (first && last) axis.moveTo(first.left, 0).lineTo(last.right, 0);
		for (const mark of this.marks) {
			grid.moveTo(mark.left, 0).lineTo(mark.left, 1);
			axis.moveTo(mark.at, 0).lineTo(mark.at, -TICK / scale);
		}
		if (last) grid.moveTo(last.right, 0).lineTo(last.right, 1);
		grid.stroke({ width: line, color: theme.line.color, alpha: 0.45 });
		axis.stroke({ width: line * 1.5, color: theme.text.color, alpha: 0.7 });
		const shown = spacedMarks(this.marks, scale);
		this.marks.forEach((m, i) => {
			m.label.visible = shown.has(i);
			m.label.scale.set(1 / scale);
			m.label.position.set(m.at, -(TICK + 4 + m.row * ROW_HEIGHT) / scale);
		});
	}

	/** Keeps the axis just above the works, and its grid down through them. */
	place(scale: number): void {
		const { top, grid, shape } = this;
		if (!top || !grid || !shape) return;
		if (this.drawnAt === 0 || Math.abs(scale / this.drawnAt - 1) > REDRAW_SHARE) {
			this.drawnAt = scale;
			this.drawLines(scale);
		}
		const margin = 24 / scale;
		const y = -shape.height / 2 - margin;
		top.y = y;
		grid.y = y;
		grid.scale.y = shape.height + margin * 2;
	}

	/** Points along the top of the axis, for fitting the view: enough to survive the extremes the fit ignores. */
	fitPoints(count: number, scale: number): { x: number; y: number; radius: number }[] {
		const { shape } = this;
		if (!shape || !this.layer.visible || shape.columns.length === 0) return [];
		const left = shape.columns[0]?.left ?? 0;
		const right = shape.columns[shape.columns.length - 1]?.right ?? 0;
		const y = -shape.height / 2 - (24 + TICK + LABEL_SIZE * 2 + ROW_HEIGHT) / scale;
		return Array.from({ length: count }, (_, i) => ({ x: left + ((right - left) * i) / Math.max(1, count - 1), y, radius: 0 }));
	}
}
