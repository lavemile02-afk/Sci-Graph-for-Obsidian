import { hexColor, mixColor } from './colors';
import { OUTSIDE_BLEND } from './paletteTheme';

/** A color of the theme, read from a CSS variable, as Pixi wants it. */
export interface ThemeColor {
	color: number;
	alpha: number;
}

export interface Theme {
	node: ThemeColor;
	/** Works outside the literature notes. */
	outside: ThemeColor;
	focused: ThemeColor;
	/** Arrows of the works citing the hovered work. */
	incoming: ThemeColor;
	line: ThemeColor;
	text: ThemeColor;
	background: ThemeColor;
	fontFamily: string;
	/** Set by a palette (`applyPalette`); each is automatic without it: the Map's strings, regions and years. */
	strings?: number;
	regions?: number[];
	years?: number[];
}

/** Converts any CSS color to a number and an alpha, through a canvas. */
export function parseCssColor(css: string, fallback: string): ThemeColor {
	const ctx = createEl('canvas').getContext('2d');
	if (!ctx) return { color: 0x888888, alpha: 1 };
	ctx.fillStyle = fallback;
	ctx.fillStyle = css.trim() || fallback;
	const value = ctx.fillStyle; // "#rrggbb" or "rgba(r, g, b, a)"
	if (value.startsWith('#')) return { color: Number.parseInt(value.slice(1), 16), alpha: 1 };
	const parts = /rgba?\(([^)]+)\)/.exec(value)?.[1]?.split(',').map((p) => Number.parseFloat(p)) ?? [];
	const [r = 136, g = 136, b = 136, a = 1] = parts;
	return { color: (r << 16) + (g << 8) + b, alpha: a };
}

/** A CSS color as "#rrggbb", for the color picker. */
export const cssToHex = (css: string): string => hexColor(parseCssColor(css, '#999999').color);

/** The theme's graph colors. Works outside the folder are the notes' color blended with the background. */
export function readTheme(el: HTMLElement): Theme {
	const style = getComputedStyle(el.doc.body);
	const v = (name: string) => style.getPropertyValue(name);
	const node = parseCssColor(v('--graph-node'), '#999999');
	const background = parseCssColor(v('--background-primary'), '#202020');
	return {
		node,
		outside: { color: mixColor(node.color, background.color, OUTSIDE_BLEND), alpha: node.alpha },
		focused: parseCssColor(v('--graph-node-focused'), '#7f6df2'),
		incoming: parseCssColor(v('--color-orange'), '#e0913a'),
		line: parseCssColor(v('--graph-line'), '#555555'),
		text: parseCssColor(v('--graph-text'), '#dddddd'),
		background,
		fontFamily: v('--font-interface') || 'sans-serif',
	};
}
