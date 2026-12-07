import { BufferImageSource, Container, Sprite, Texture } from 'pixi.js';
import { appearOrder, CLOUD_VIEW, cloudGrid, cloudTexels, LOD, lodAlpha, lodAt, tieOf } from './mapDetail';
import { fitScaleOf, MapFrame } from './mapPlace';
import type { SceneNode } from './sceneNode';
import type { Theme } from './theme';

/**
 * The level of detail of the works shown (`mapDetail.ts`): how many there are, each one's turn to appear, and their
 * clouds, one texture in the view's units, made again only when the works, their places or their colours change.
 */
export class MapClouds {
	readonly layer = new Container();
	/** On the instance, so that a tuning session can try other numbers. */
	readonly table = LOD;
	/** The ghosts the user wants drawn before zooming. */
	budget = LOD.budget;
	private sprite: Sprite | null = null;
	private readonly turns = new Map<SceneNode, number>();

	set(frame: MapFrame | null, works: readonly SceneNode[], theme: Theme): void {
		this.sprite?.destroy({ texture: true, textureSource: true });
		this.sprite = null;
		this.turns.clear();
		if (!frame || works.length === 0) return;
		const turn = appearOrder(works.map((n) => n.data.citedBy), works.map((n) => tieOf(n.data.id)));
		works.forEach((n, i) => this.turns.set(n, turn[i] as number));
		// Under the count where the effect starts there is no cloud to make.
		if (works.length <= this.table.from) return;
		const cell = this.table.cloudPixels;
		const scale = fitScaleOf(frame, CLOUD_VIEW.width, CLOUD_VIEW.height);
		const left = (frame.box.x0 + frame.box.x1) / 2 - CLOUD_VIEW.width / 2 / scale;
		const top = (frame.box.y0 + frame.box.y1) / 2 - CLOUD_VIEW.height / 2 / scale;
		const xy = new Float32Array(2 * works.length);
		const colors = new Int32Array(works.length);
		works.forEach((n, i) => {
			xy[2 * i] = (((n.x ?? 0) - left) * scale) / cell;
			xy[2 * i + 1] = (((n.y ?? 0) - top) * scale) / cell;
			colors[i] = (n.tint ?? (n.data.depth === 0 ? (n.groupColor ?? theme.node) : theme.outside)).color;
		});
		const grid = cloudGrid(xy, colors, Math.ceil(CLOUD_VIEW.width / cell) + 1, Math.ceil(CLOUD_VIEW.height / cell) + 1);
		const source = new BufferImageSource({ resource: cloudTexels(grid), width: grid.width, height: grid.height, alphaMode: 'premultiplied-alpha' });
		this.sprite = new Sprite(new Texture({ source }));
		// A texel's centre is its cell's node.
		this.sprite.position.set(left - cell / 2 / scale, top - cell / 2 / scale);
		this.sprite.scale.set(cell / scale);
		this.layer.addChild(this.sprite);
	}

	/** The size factor of a ghost at `zoom` times the fitted view. */
	size(zoom: number): number {
		return lodAt(this.turns.size, zoom).size;
	}

	/** How strongly each work is drawn at a zoom, from 0 to 1: notes always in full. */
	strengthAt(zoom: number): (node: SceneNode) => number {
		const { share } = lodAt(this.turns.size, zoom, this.budget);
		return (node) => (node.data.depth === 0 || share >= 1 ? 1 : lodAlpha(this.turns.get(node) ?? 0, share));
	}

	/** `dim`: how far the clouds step back while a work stands out. */
	show(zoom: number, dim: number): void {
		this.layer.alpha = lodAt(this.turns.size, zoom, this.budget).cloud * (1 - dim);
	}
}
