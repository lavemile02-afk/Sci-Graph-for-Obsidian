import { EdgeMesh } from './edgeMesh';
import type { SceneLink } from './scene';
import type { Theme } from './theme';

const FOCUS_EDGE_WIDTH = 1.5;
/** The hovered work's links during a selection: drawn, but behind the selection's and paler. */
const EXTRA_EDGE_WIDTH = 1;
const EXTRA_EDGE_ALPHA = 0.5;
const ARROW_SIZE = 4;
const ARROW_MIN_SCALE = 0.5;
/** Edges are rewritten when the zoom has changed by this share; they keep a width of a fraction of a pixel, so it does not show. */
const EDGE_ZOOM_STEP = 0.03;

/** What the links need of a frame. */
export interface EdgeFrame {
	scale: number;
	/** The Map style: its citations are the bundles and the strings of MapLayer, never straight lines. */
	map: boolean;
	level: number;
	theme: Theme;
}

/**
 * The links drawn: those of the selected work and of the hovered one, in four meshes, one draw call each, written only
 * when they have moved. No other link is drawn, in the Map nor in the Chronological style.
 */
export class SceneEdges {
	readonly focusOut = new EdgeMesh<SceneLink>();
	readonly focusIn = new EdgeMesh<SceneLink>();
	readonly extraOut = new EdgeMesh<SceneLink>();
	readonly extraIn = new EdgeMesh<SceneLink>();
	dirty = true;
	private lastScale = 0;

	/** Back to front. */
	get meshes() {
		return [this.extraIn.mesh, this.extraOut.mesh, this.focusIn.mesh, this.focusOut.mesh];
	}

	setFocus(out: SceneLink[], inward: SceneLink[]): void {
		this.focusOut.setLinks(out);
		this.focusIn.setLinks(inward);
		this.dirty = true;
	}

	setExtra(out: SceneLink[], inward: SceneLink[]): void {
		this.extraOut.setLinks(out);
		this.extraIn.setLinks(inward);
		this.dirty = true;
	}

	/** While the camera moves, widths follow in steps; when it stops, exactly. */
	noteZoom(scale: number, cameraMoving: boolean): void {
		if (scale === this.lastScale) return;
		if (!cameraMoving || this.lastScale === 0 || Math.abs(scale / this.lastScale - 1) > EDGE_ZOOM_STEP) this.dirty = true;
	}

	/** Writes what must be written and sets the colors. */
	draw(f: EdgeFrame): void {
		const { scale, theme, level } = f;
		for (const mesh of [this.focusOut, this.focusIn, this.extraOut, this.extraIn]) mesh.setShown(!f.map);
		if (this.dirty) {
			this.dirty = false;
			this.lastScale = scale;
			// Widths in pixels on screen, whatever the zoom.
			const arrow = scale > ARROW_MIN_SCALE ? ARROW_SIZE / Math.max(scale, 1) : 0;
			this.focusOut.update(FOCUS_EDGE_WIDTH / scale, arrow);
			this.focusIn.update(FOCUS_EDGE_WIDTH / scale, arrow);
			this.extraOut.update(EXTRA_EDGE_WIDTH / scale, arrow);
			this.extraIn.update(EXTRA_EDGE_WIDTH / scale, arrow);
		}
		this.focusOut.style(theme.focused, theme.focused.alpha * level);
		this.focusIn.style(theme.incoming, theme.incoming.alpha * level);
		this.extraOut.style(theme.focused, theme.focused.alpha * EXTRA_EDGE_ALPHA);
		this.extraIn.style(theme.incoming, theme.incoming.alpha * EXTRA_EDGE_ALPHA);
	}
}
