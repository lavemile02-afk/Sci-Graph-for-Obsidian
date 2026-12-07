import { Particle, ParticleContainer, Texture } from 'pixi.js';
import type { GraphEdge, GraphNode } from '../../core/graphTypes';
import { placeNear } from './placement';
import type { SceneEdges } from './sceneEdges';
import { CIRCLE_TEXTURE_RADIUS, linksOf, radiusOf, SceneLink, SceneNode } from './sceneNode';
import type { WorkLocator } from './workLocator';

/** The part of the scene that holds its works and links: their points, the works that arrive, and which are shown. */
export abstract class SceneWorks {
	// One buffer and one draw call for all the works; written only when a work changes, never for the camera.
	protected readonly nodesLayer = new ParticleContainer({ dynamicProperties: { vertex: false, position: false, rotation: false, uvs: false, color: false } });
	protected nodesDirty = true;
	protected graphEdge: number | null = null;
	protected circleTexture: Texture | null = null;
	nodes: SceneNode[] = [];
	links: SceneLink[] = [];
	readonly byId = new Map<string, SceneNode>();
	private births = 0;
	protected shownChanges = 0;

	protected abstract readonly host: { reducedMotion(): boolean };
	protected abstract readonly edges: SceneEdges;
	protected abstract readonly locator: WorkLocator<SceneNode>;
	/** Other works, places or colours: to be drawn again. */
	abstract moved(): void;

	protected newParticle(radius: number, alpha: number): Particle {
		const scale = radius / CIRCLE_TEXTURE_RADIUS;
		const particle = new Particle({ texture: this.circleTexture ?? Texture.WHITE, anchorX: 0.5, anchorY: 0.5, scaleX: scale, scaleY: scale, alpha });
		this.nodesLayer.particleChildren.push(particle);
		this.nodesDirty = true;
		return particle;
	}

	private placeNear(node: SceneNode): void {
		placeNear(node, ++this.births, () => {
			// Once a frame at most: a thousand lonely works must not each look at all the others.
			if (this.graphEdge === null) {
				let far = 0;
				for (const n of this.nodes) if (n.wanted && n.x !== undefined) far = Math.max(far, Math.hypot(n.x, n.y ?? 0));
				this.graphEdge = far;
			}
			return this.graphEdge;
		});
	}

	/** A work arrives: at the end of the list, and fading in. Its links are those with works already here. */
	addWork(data: GraphNode, edges: readonly GraphEdge[]): { node: SceneNode; links: SceneLink[] } {
		const radius = radiusOf(data);
		const sprite = this.newParticle(radius, 0);
		const node: SceneNode = { data, index: this.nodes.length, sprite, groupColor: null, label: null, radius, neighbors: new Set(), wanted: true, level: 0 };
		this.nodes.push(node);
		this.byId.set(data.id, node);
		const links = linksOf(edges, this.byId);
		this.links.push(...links);
		this.placeNear(node);
		this.locator.stale();
		return { node, links };
	}

	/** A work that left comes back, near a work linked to it: it was left where it went out. */
	revive(node: SceneNode): void {
		node.wanted = true;
		this.placeNear(node);
		this.locator.stale();
		this.nodesDirty = true;
	}

	/** Which works are shown. Works that leave fade; nothing moves. */
	setWanted(ids: ReadonlySet<string> | null): void {
		let changed = false;
		for (const node of this.nodes) {
			const wanted = !ids || ids.has(node.data.id);
			if (wanted === node.wanted) continue;
			node.wanted = wanted;
			changed = true;
			if (this.host.reducedMotion()) node.level = wanted ? 1 : 0;
		}
		// The same works again, after a note was read with nothing new in it: nothing to draw.
		if (!changed) return;
		this.shownChanges++;
		this.moved();
	}
}
