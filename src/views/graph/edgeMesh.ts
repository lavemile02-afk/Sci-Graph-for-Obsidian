import { Mesh, MeshGeometry, Texture } from 'pixi.js';
import { edgeIndices, VERTICES_PER_EDGE, writeEdge } from './edgeGeometry';
import type { ThemeColor } from './theme';

/** What an edge needs of its two ends. */
export interface MeshLink {
	source: { x?: number; y?: number };
	target: { x?: number; y?: number; radius: number };
}

/** A set of edges drawn as one mesh of one color: one draw call and one buffer update per frame, however many edges. */
export class EdgeMesh<L extends MeshLink> {
	readonly mesh: Mesh<MeshGeometry>;
	private links: L[] = [];
	private capacity = 1;
	private positions: Float32Array<ArrayBufferLike> = new Float32Array(0);

	constructor() {
		this.mesh = new Mesh({ geometry: EdgeMesh.geometry(0), texture: Texture.WHITE });
	}

	/** A geometry for `count` edges (at least one, so the mesh stays valid). */
	private static geometry(count: number): MeshGeometry {
		const n = Math.max(1, count);
		const positions = new Float32Array(n * VERTICES_PER_EDGE * 2);
		return new MeshGeometry({ positions, uvs: new Float32Array(positions.length), indices: edgeIndices(n) });
	}

	setLinks(links: L[]): void {
		this.links = links;
		this.allocate(links.length);
		this.mesh.visible = links.length > 0;
	}

	/** Edges added while works arrive: the buffers double when full, so that they are rarely made again. */
	append(links: L[]): void {
		if (links.length === 0) return;
		this.links.push(...links);
		if (this.links.length > this.capacity) this.allocate(this.links.length * 2);
		this.mesh.visible = true;
	}

	private allocate(count: number): void {
		const old = this.mesh.geometry;
		const geometry = EdgeMesh.geometry(count);
		this.capacity = Math.max(1, count);
		this.positions = geometry.positions;
		this.mesh.geometry = geometry;
		old.destroy();
	}

	/** Moves the edges to their nodes' current positions. */
	update(width: number, arrow: number): void {
		if (this.links.length === 0) return;
		const out = this.positions;
		const ends = { x1: 0, y1: 0, x2: 0, y2: 0, targetRadius: 0 };
		this.links.forEach((link, i) => {
			ends.x1 = link.source.x ?? 0;
			ends.y1 = link.source.y ?? 0;
			ends.x2 = link.target.x ?? 0;
			ends.y2 = link.target.y ?? 0;
			ends.targetRadius = link.target.radius;
			writeEdge(out, i, ends, width, arrow);
		});
		this.mesh.geometry.getBuffer('aPosition').update();
	}

	/** A mesh not shown is not written either, so it costs nothing. */
	setShown(shown: boolean): void {
		this.mesh.visible = shown && this.links.length > 0;
	}

	style(color: ThemeColor, alpha: number): void {
		this.mesh.tint = color.color;
		this.mesh.alpha = alpha;
	}
}
