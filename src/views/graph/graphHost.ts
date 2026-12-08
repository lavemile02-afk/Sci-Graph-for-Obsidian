import type { WorkspaceLeaf } from 'obsidian';
import type { LinkRows } from '../../analysis/mapStrings';
import type { GraphIndex } from '../../core/graphIndex';
import { isLayoutStyle } from '../../workers/layout';
import type { CatalogueBannerHost } from '../catalogueBanner';
import type { ColorGroup } from './colorGroups';
import type { GraphData } from './graphData';
import { defaultFilters, GraphFilters, Side, SIDES } from './graphModel';
import type { IdleSettings } from './idle';
import type { ReadingHost } from './readingPanel';
import type { GuideHost } from './startGuide';
import { DEFAULT_LABEL_SLIDER } from './labels';
import { defaultPalette, paletteFrom, PaletteState } from './palette';

/** What colours the works (PROTOCOL 4): their map region, their OpenAlex field, their year, or the user's color groups. */
export type ColorBy = 'region' | 'field' | 'year' | 'groups';
export const COLOR_BY: Record<ColorBy, string> = { region: 'Region', field: 'Field', year: 'Year', groups: 'Color groups' };
const isColorBy = (value: unknown): value is ColorBy => typeof value === 'string' && value in COLOR_BY;
/** The Map colours by region unless told otherwise; the other styles keep the groups' colours they always had. */
export const defaultColorBy = (style: string): ColorBy => (style === 'map' ? 'region' : 'groups');

/** What the graph remembers between openings. */
export interface GraphState {
	style: string;
	/** The position of the "Visible works" slider, for every style (decision 40); null until it is moved. */
	visiblePercent: number | null;
	pointScales: Record<string, number>;
	/** "Color by", for each style that was given one. */
	colorBy: Record<string, ColorBy>;
	groups: ColorGroup[];
	forces: { repel: number; linkDistance: number };
	filters: GraphFilters;
	hideIsolated: boolean;
	/** The "Labels" slider, from 0 to 100 (decision 59). */
	labels: number;
	/** The Map's "Cited / Citing" control. */
	side: Side;
	/** The colours chosen, shared by every graph. */
	palette: PaletteState;
}

export const defaultGraphState = (): GraphState => ({ side: 'both', style: 'map', visiblePercent: null, pointScales: {}, colorBy: {}, groups: [], forces: { repel: 90, linkDistance: 60 }, filters: defaultFilters(), hideIsolated: false, labels: DEFAULT_LABEL_SLIDER, palette: defaultPalette() });

/**
 * The graph's state as it was saved. Only the keys of the state are read: what a former version saved for a style or a
 * feature that is gone (the skeleton, the point size of the Meaning style, the Default graph's centre force) is left out,
 * and a style that is not one falls back to the Map.
 */
export function graphStateFrom(stored: Partial<GraphState> | null | undefined): GraphState {
	const fresh = defaultGraphState();
	const pick = <K extends keyof GraphState>(key: K): GraphState[K] => stored?.[key] ?? fresh[key];
	return {
		// The Default graph, a style no more, opens on the Map.
		style: isLayoutStyle(stored?.style) ? stored.style : fresh.style,
		visiblePercent: pick('visiblePercent'),
		pointScales: Object.fromEntries(Object.entries(pick('pointScales')).filter(([style]) => isLayoutStyle(style))),
		// A value a former version saved ("meaning"…) is dropped: the style falls back to its default.
		colorBy: Object.fromEntries(Object.entries(pick('colorBy')).filter(([style, value]) => isLayoutStyle(style) && isColorBy(value))),
		groups: pick('groups'),
		forces: { repel: stored?.forces?.repel ?? fresh.forces.repel, linkDistance: stored?.forces?.linkDistance ?? fresh.forces.linkDistance },
		filters: { ...fresh.filters, ...stored?.filters },
		hideIsolated: pick('hideIsolated'),
		labels: pick('labels'),
		side: stored?.side && stored.side in SIDES ? stored.side : fresh.side,
		palette: paletteFrom(stored?.palette),
	};
}

/** What the view asks of the plugin. */
export interface GraphHost extends CatalogueBannerHost {
	index: GraphIndex;
	/** The graph and the order of its works for these filters, built again only when the corpus changed. */
	graphData(filters: GraphFilters): Promise<GraphData>;
	reading: ReadingHost;
	guide: GuideHost;
	language(): string;
	/** Whether the corpus has been read. */
	ready(): boolean;
	state(): GraphState;
	saveState(): void;
	/** In a new tab (true), the active tab (false), or this leaf. */
	openWork(id: string, place: boolean | WorkspaceLeaf): void;
	/** Where a double click opens a work (setting "Double-click opens"). */
	doubleClickOpens(): 'tab' | 'graph';
	/** The setting "Points before zooming" (`MAP_POINTS`), and its change from a graph. */
	mapPoints(): string;
	setMapPoints(choice: string): void;
	/** The palette changed: every graph takes it. */
	paletteChanged(): void;
	/** The selected work, or none: the sheet shows it. */
	selectWork(id: string | null): void;
	/** The settings of the idle animation (decision 27), shared by every graph. */
	idleSettings(): IdleSettings;
	/** The setting "Smooth edges": read when a graph view opens. */
	smoothEdges(): boolean;
	readPositions(): Promise<Record<string, Record<string, [number, number]>>>;
	writePositions(positions: Record<string, Record<string, [number, number]>>): void;
	openSettings(): void;
	/** How many works the map is behind on (new, or with other passages): the "Update the map" button. */
	pendingMapWorks(): number;
	/** Looks again, once things have settled, for works the map is behind on; the view is told through `showMapUpdate`. */
	checkMapUpdate(): void;
	/** Links drawn on the map but never counted (the citing works' references), as pairs of work ids. */
	drawnLinks(): Promise<[string, string][]>;
	/** Those links in the order of the strings, made off the main thread. */
	orderLinks(positions: Float32Array, links: LinkRows): Promise<Uint32Array>;
	/** Computes the vectors of those works and places them on the map. */
	updateMap(): Promise<void>;
	/** Bundles the citations of the map on file again, when its strings are missing. */
	rebuildBundles(): void;
	/** The collections of imported bibliography files, by name: the ids of their works, for "collection:" groups. */
	collections(): ReadonlyMap<string, ReadonlySet<string>>;
	/** Right click on a work: what can be corrected of it by hand. */
	workMenu(id: string, event: MouseEvent): void;
}
