/**
 * The colours of the Map: one hue per coarse region, laid around the map so that neighbouring regions differ
 * (the idea of DataMapPlot's `palette_from_datamap`, which the prototype used), shades of it for the regions of
 * the middle level; a sequential scale for the years. Colours are made in OKLCH, so that hues of the same
 * lightness look equally light, and are lighter on a dark theme than on a light one. No Obsidian, no Pixi.
 */

import { mixColor } from './colors';

/** OKLCH (lightness 0 to 1, chroma, hue in degrees) to 0xrrggbb, each channel clipped to sRGB. */
export function oklch(l: number, c: number, h: number): number {
	const a = c * Math.cos((h * Math.PI) / 180);
	const b = c * Math.sin((h * Math.PI) / 180);
	const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const linear = [4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1, -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1, -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1];
	const [r = 0, g = 0, bl = 0] = linear.map((v) => {
		const x = Math.min(1, Math.max(0, v));
		const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
		return Math.round(s * 255);
	});
	return (r << 16) | (g << 8) | bl;
}

/** 0xrrggbb to OKLCH, the other way of `oklch`: the shades of a colour chosen by hand. */
export function toOklch(color: number): [number, number, number] {
	const [r = 0, g = 0, bl = 0] = [16, 8, 0].map((shift) => {
		const x = ((color >> shift) & 0xff) / 255;
		return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
	});
	const l1 = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
	const m1 = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
	const s1 = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
	const a = 1.9779984951 * l1 - 2.428592205 * m1 + 0.4505937099 * s1;
	const b = 0.0259040371 * l1 + 0.7827717662 * m1 - 0.808675766 * s1;
	return [0.2104542553 * l1 + 0.793617785 * m1 - 0.0040720468 * s1, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
}

/** Whether a background colour is dark (its relative luminance under a half). */
export function isDark(background: number): boolean {
	const lin = (v: number) => {
		const x = v / 255;
		return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
	};
	const lum = 0.2126 * lin((background >> 16) & 0xff) + 0.7152 * lin((background >> 8) & 0xff) + 0.0722 * lin(background & 0xff);
	return lum < 0.5;
}

/** A region as the colours need it: its number, place, size and parent. */
export interface ColorRegion {
	n: number;
	x: number;
	y: number;
	works: number;
	parent: number;
}

/** Lightness and chroma of a region's colour by theme; the first hue, so that the biggest regions are not all blue. */
const DARK = { l: 0.72, c: 0.15 };
const LIGHT = { l: 0.56, c: 0.15 };
const FIRST_HUE = 25;
/** How far the middle regions of a coarse one spread in lightness and in hue. */
const SHADE_LIGHTNESS = 0.16;
const SHADE_HUE = 26;

const angleAround = (r: ColorRegion, cx: number, cy: number): number => Math.atan2(r.y - cy, r.x - cx);

/** The weighted centre of regions. */
function centreOf(regions: readonly ColorRegion[]): { x: number; y: number } {
	let w = 0;
	let x = 0;
	let y = 0;
	for (const r of regions) {
		const k = Math.max(1, r.works);
		w += k;
		x += r.x * k;
		y += r.y * k;
	}
	return w > 0 ? { x: x / w, y: y / w } : { x: 0, y: 0 };
}

/** The colour of the `i`th of `n` evenly spaced hues. */
export function automaticRegion(i: number, n: number, dark: boolean): number {
	const tone = dark ? DARK : LIGHT;
	return oklch(tone.l, tone.c, (FIRST_HUE + (i * 360) / Math.max(1, n)) % 360);
}

/**
 * The colour of each coarse region and of each middle one. Coarse regions take evenly spaced hues (or, with
 * `chosen`, its colours in turn) in the order of their angle around the map's centre; the middle regions of each
 * take shades of its colour, in the order of their angle around its centre. A middle region whose parent is unknown
 * keeps a coarse colour of its own.
 */
export function regionColors(coarse: readonly ColorRegion[], middle: readonly ColorRegion[], dark: boolean, chosen?: readonly number[]): { coarse: Map<number, number>; middle: Map<number, number> } {
	const tone = dark ? DARK : LIGHT;
	const centre = centreOf(coarse);
	const order = [...coarse].sort((a, b) => angleAround(a, centre.x, centre.y) - angleAround(b, centre.x, centre.y) || a.n - b.n);
	/** Lightness, chroma and hue of each coarse region. */
	const tones = new Map<number, [number, number, number]>();
	const coarseColors = new Map<number, number>();
	order.forEach((r, i) => {
		if (!chosen?.length) {
			const h = (FIRST_HUE + (i * 360) / Math.max(1, order.length)) % 360;
			tones.set(r.n, [tone.l, tone.c, h]);
			coarseColors.set(r.n, oklch(tone.l, tone.c, h));
			return;
		}
		// The last one closes the circle: not the first one's colour, its neighbour.
		const turn = i === order.length - 1 && i > 0 && i % chosen.length === 0 ? 1 : i;
		const color = chosen[turn % chosen.length] as number;
		tones.set(r.n, toOklch(color));
		coarseColors.set(r.n, color);
	});
	const middleColors = new Map<number, number>();
	const byParent = new Map<number, ColorRegion[]>();
	for (const r of middle) byParent.set(r.parent, [...(byParent.get(r.parent) ?? []), r]);
	for (const [parent, children] of byParent) {
		const of = tones.get(parent);
		const around = coarse.find((r) => r.n === parent) ?? centreOf(children);
		const sorted = [...children].sort((a, b) => angleAround(a, around.x, around.y) - angleAround(b, around.x, around.y) || a.n - b.n);
		sorted.forEach((r, j) => {
			const t = sorted.length > 1 ? j / (sorted.length - 1) - 0.5 : 0;
			// A middle region outside every coarse one: a hue of its own, from its angle around the map.
			const [l, c, h] = of ?? [tone.l, tone.c, ((angleAround(r, centre.x, centre.y) * 180) / Math.PI + 360) % 360];
			// A grey has no hue to turn: only its lightness spreads.
			middleColors.set(r.n, oklch(l + t * SHADE_LIGHTNESS, c, h + t * SHADE_HUE));
		});
	}
	return { coarse: coarseColors, middle: middleColors };
}

/**
 * The colour of each OpenAlex field (by id): a hue per domain, shades of it for the fields of the domain. The
 * classification has no places, so domains and fields are given evenly spread ones on a circle, which only fixes
 * the order of the hues.
 */
export function fieldColors(tree: { domains: readonly { id: string }[]; fields: readonly { id: string; domain: string }[] }, dark: boolean, chosen?: readonly number[]): Map<string, number> {
	const onCircle = (i: number, count: number) => ({ x: Math.cos((2 * Math.PI * i) / count), y: Math.sin((2 * Math.PI * i) / count), works: 1 });
	const domains = tree.domains.map((_, n) => ({ n, parent: -1, ...onCircle(n, tree.domains.length) }));
	const fields = tree.fields.map((f, n) => ({ n, parent: tree.domains.findIndex((d) => d.id === f.domain), ...onCircle(n, tree.fields.length) }));
	const colors = regionColors(domains, fields, dark, chosen).middle;
	return new Map(tree.fields.flatMap((f, n): [string, number][] => (colors.has(n) ? [[f.id, colors.get(n) as number]] : [])));
}

/** The years' scale, old to recent: blue to yellow through green (as viridis), light enough to show on the theme's background. */
export function yearColor(t: number, dark: boolean, chosen?: readonly number[]): number {
	const x = Math.min(1, Math.max(0, t));
	if (chosen && chosen.length > 1) {
		const at = x * (chosen.length - 1);
		const i = Math.min(chosen.length - 2, Math.floor(at));
		return mixColor(chosen[i] as number, chosen[i + 1] as number, at - i);
	}
	const [l0, l1] = dark ? [0.55, 0.9] : [0.4, 0.75];
	return oklch(l0 + (l1 - l0) * x, 0.13, 265 - 180 * x);
}

/** The span of years the scale covers: the 2nd to 98th percentiles, so that one work of 1850 does not make every other one yellow. */
export function yearSpan(years: readonly number[]): [number, number] | null {
	if (years.length === 0) return null;
	const sorted = [...years].sort((a, b) => a - b);
	const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.round(q * (sorted.length - 1)))] ?? 0;
	const lo = at(0.02);
	const hi = at(0.98);
	return hi > lo ? [lo, hi] : [lo, lo + 1];
}
