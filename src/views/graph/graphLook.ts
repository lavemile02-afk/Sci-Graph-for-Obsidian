import { debounce, ItemView, WorkspaceLeaf } from 'obsidian';
import { isLayoutStyle, LayoutStyle } from '../../workers/layout';
import type { ColorGroup } from './colorGroups';
import type { QueryData } from './groupQueries';
import { applyGroups, queryDataOf } from './graphGroups';
import type { LayoutControl } from './graphLayoutRun';
import { defaultColorBy, type ColorBy, type GraphHost, type GraphState } from './graphHost';
import { labelThreshold } from './labels';
import { mapBudget } from './mapDetail';
import { mainField } from '../../analysis/topicTree';
import { bundledTopicTree, loadedTopicTree } from '../../analysis/topicTreeData';
import type { FieldSource, MapControl } from './mapControl';
import { coloursOf, PaletteState, Slot } from './palette';
import { applyPalette, slotColour } from './paletteTheme';
import type { GraphScene } from './scene';
import { readTheme } from './theme';
import { plausibleYear } from './timeAxis';

/**
 * The part of the graph view that answers for how the graph shown looks: labels, point sizes, colours and groups,
 * forces, years and the fit. Which works are shown is `GraphView`'s.
 */
export abstract class GraphLookView extends ItemView {
	protected scene!: GraphScene;
	protected map!: MapControl;
	protected abstract readonly run: LayoutControl;
	/** The layout's collision follows the drawn size: bigger points push each other apart a little, instead of overlapping. */
	private readonly relayoutSoon = debounce(() => this.startLayout(0.3), 250, true);

	constructor(leaf: WorkspaceLeaf, protected readonly host: GraphHost) {
		super(leaf);
	}

	protected abstract startLayout(alpha: number): void;

	protected get saved(): GraphState {
		return this.host.state();
	}

	style(): LayoutStyle {
		const style = this.saved.style;
		return isLayoutStyle(style) ? style : 'map';
	}

	isMap(): boolean {
		return this.scene.style === 'map';
	}

	/** A note was saved with nothing new for the graph: only its colour group may differ. */
	noteEdited(): void {
		if (!this.scene?.pixi || this.saved.groups.length === 0) return;
		applyGroups(this.app, this.scene, this.saved.groups, this.host.collections());
		this.applyColors();
	}

	/** The works' colours by "Color by" (the groups' own are set by `applyGroups`). */
	protected applyColors(): void {
		const theme = this.scene.theme;
		if (theme) this.map.applyColors(this.scene.nodes, this.colorBy(), theme, this.isMap(), this.colorBy() === 'field' ? this.fieldSource() : null);
		this.scene.moved();
	}

	/** The tree once it is read; until then the works keep the theme's colour, and the colours are applied again when it arrives. */
	private fieldSource(): FieldSource | null {
		const tree = loadedTopicTree();
		if (!tree) {
			void bundledTopicTree().then(() => { if (this.scene?.pixi) this.applyColors(); });
			return null;
		}
		return { tree, fieldOf: (id) => { const work = this.host.index.works.get(id); return work ? (mainField(tree, work.assertions)?.id ?? null) : null; } };
	}

	setFilterText(text: string): void {
		this.scene.filter = text;
		this.scene.invalidate();
	}

	/** The theme under the palette chosen: at opening, when Obsidian's theme changes and when the palette does. */
	retheme(): void {
		if (!this.scene?.pixi) return;
		const colours = coloursOf(this.saved.palette);
		this.scene.setTheme(applyPalette(readTheme(this.contentEl), colours));
		// The hint line counts the links in their colours.
		this.contentEl.setCssProps({ '--sci-graph-selected': colours.selected ?? '', '--sci-graph-citing': colours.citing ?? '' });
		this.applyColors();
		this.syncPanels();
	}

	palette(): PaletteState {
		return this.saved.palette;
	}

	paletteChanged(): void {
		this.host.paletteChanged();
	}

	/** What a slot of the palette looks like now. */
	colourOf(slot: Slot): string {
		return slotColour(readTheme(this.contentEl), coloursOf(this.saved.palette), slot);
	}

	labelSlider(): number {
		return this.saved.labels;
	}

	setLabelSlider(value: number): void {
		this.saved.labels = value;
		this.host.saveState();
		this.scene.labelRadius = labelThreshold(value);
		this.scene.invalidate();
	}

	forces(): GraphState['forces'] {
		return this.saved.forces;
	}

	forcesChanged(): void {
		this.host.saveState();
		this.run.sendForces();
	}

	restartLayout(): void {
		this.startLayout(1);
		this.scene.cameraMode = 'fit';
		this.scene.requestFrame();
	}

	pointScale(): number {
		const chosen = Number(this.saved.pointScales[this.style()]);
		return Math.min(3, Math.max(0.25, chosen || 1));
	}

	setPointScale(scale: number): void {
		this.saved.pointScales[this.style()] = scale;
		this.host.saveState();
		this.scene.pointScale = scale;
		this.scene.invalidate();
		this.relayoutSoon();
	}

	points(): string {
		return this.host.mapPoints();
	}

	setPoints(choice: string): void {
		this.host.setMapPoints(choice);
	}

	/** The setting "Points before zooming" changed, here, in another graph or in the settings. */
	pointsChanged(): void {
		if (!this.scene?.pixi) return;
		this.scene.map.clouds.budget = mapBudget(this.host.mapPoints());
		this.scene.invalidate();
		this.syncPanels();
	}

	protected abstract syncPanels(): void;

	colorBy(): ColorBy {
		return this.saved.colorBy[this.style()] ?? defaultColorBy(this.style());
	}

	setColorBy(value: ColorBy): void {
		this.saved.colorBy[this.style()] = value;
		this.host.saveState();
		this.applyColors();
	}

	groups(): ColorGroup[] {
		return this.saved.groups;
	}

	queryData(): QueryData {
		return queryDataOf(this.app, this.scene, this.host.collections().keys());
	}

	setGroups(groups: ColorGroup[]): void {
		this.saved.groups = groups;
		this.host.saveState();
		applyGroups(this.app, this.scene, this.saved.groups, this.host.collections());
		this.scene.moved();
	}

	yearRange(): [number, number] | null {
		const years = this.scene.nodes.flatMap((n) => plausibleYear(n.data.year) ?? []);
		return years.length === 0 ? null : [years.reduce((a, b) => Math.min(a, b)), years.reduce((a, b) => Math.max(a, b))];
	}

	yearLimit(): number | null {
		return this.scene.yearLimit;
	}

	setYearLimit(year: number | null): void {
		this.scene.yearLimit = year;
		this.scene.moved();
	}

	fit(): void {
		this.scene.fitToView();
	}

	panelChanged(): void {
		if (this.scene.cameraMode === 'fit') this.scene.requestFrame();
	}
}
