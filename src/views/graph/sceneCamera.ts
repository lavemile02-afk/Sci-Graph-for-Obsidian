import type { Container } from 'pixi.js';
import { approach, Camera, clampScale, fitCamera } from './camera';
import { Pacer } from './pacer';
import type { SceneNode } from './sceneNode';

export type CameraMode = 'fit' | 'work' | null;

interface FitPoint {
	x?: number;
	y?: number;
	radius: number;
}

/** What the camera asks of its scene. */
interface CameraSource {
	nodes(): readonly SceneNode[];
	drawnRadius(node: SceneNode): number;
	/** The points of the time axis the fit must keep in view, from a count and the zoom. */
	axisPoints(count: number, scale: number): FitPoint[];
	/** The room taken by the open panels, on the right of the view. */
	rightInset(): number;
	/** The same on the left. */
	leftInset(): number;
	requestFrame(): void;
	select(node: SceneNode): void;
}

const CAMERA_STEP = 0.14;
const ZOOM_STEP = 0.3;
const SEARCH_SCALE = 1.2;
/** The fit camera frames at most this many works, an even sample: its percentiles barely move. */
const FIT_SAMPLE = 2000;

/**
 * The camera of the scene: the position and scale of the world container, what it is moving toward
 * (the whole graph, a work, or nothing) and the wheel's zoom on its way. Kept apart from the drawing
 * so that the scene is about works, links and frames.
 */
export class SceneCamera {
	cameraMode: CameraMode = 'fit';
	zoom: { scale: number; px: number; py: number; wx: number; wy: number } | null = null;
	private searchTarget: SceneNode | null = null;
	private readonly fitPacer = new Pacer();
	private fitGoal: Camera | null = null;

	constructor(
		private readonly world: Container,
		private readonly screen: () => { width: number; height: number } | null,
		private readonly source: CameraSource,
	) {}

	getCamera(): Camera {
		const scale = this.world.scale.x;
		const width = this.screen()?.width ?? 0;
		const height = this.screen()?.height ?? 0;
		return { x: (width / 2 - this.world.x) / scale, y: (height / 2 - this.world.y) / scale, scale };
	}

	setCamera(camera: Camera): void {
		const width = this.screen()?.width ?? 0;
		const height = this.screen()?.height ?? 0;
		this.world.scale.set(camera.scale);
		this.world.position.set(width / 2 - camera.x * camera.scale, height / 2 - camera.y * camera.scale);
	}

	/** After the graph was laid again: the work searched for is the same work, or none. */
	remap(byId: ReadonlyMap<string, SceneNode>): void {
		this.searchTarget = this.searchTarget ? (byId.get(this.searchTarget.data.id) ?? null) : null;
	}

	/**
	 * The points the fit camera frames: an even sample of the works shown, and the largest. The fit runs at every
	 * frame while the layout moves; all 31,878 works sorted twice a frame took half the main thread (lot 5).
	 */
	private fitPoints(): FitPoint[] {
		const nodes = this.source.nodes();
		let count = 0;
		for (const n of nodes) if (n.wanted) count++;
		const stride = Math.max(1, Math.ceil(count / FIT_SAMPLE));
		const points: FitPoint[] = [];
		let largest: SceneNode | null = null;
		let k = 0;
		for (const n of nodes) {
			if (!n.wanted) continue;
			if (k++ % stride === 0) points.push({ x: n.x, y: n.y, radius: this.source.drawnRadius(n) });
			if (!largest || n.radius > largest.radius) largest = n;
		}
		if (largest && stride > 1) points.push({ x: largest.x, y: largest.y, radius: this.source.drawnRadius(largest) });
		return [...points, ...this.source.axisPoints(Math.ceil(points.length * 0.02) + 2, this.world.scale.x)];
	}

	cameraGoal(): Camera | null {
		if (this.cameraMode === 'fit') {
			const screen = this.screen();
			if (!screen) return null;
			// The frame that fits the works is paced: all of them, at every frame while the layout moves, filled the main thread.
			const started = performance.now();
			if (!this.fitPacer.due(started)) {
				// A frame once the rest is over, or the last positions would never be framed.
				this.source.requestFrame();
				return this.fitGoal;
			}
			const right = this.source.rightInset();
			const left = this.source.leftInset();
			const fit = fitCamera(this.fitPoints(), screen.width - right - left, screen.height, 1.5);
			if (fit) fit.x += (right - left) / 2 / fit.scale;
			this.fitGoal = fit;
			this.fitPacer.done(started, performance.now());
			return fit;
		}
		if (this.cameraMode === 'work') {
			const node = this.searchTarget;
			if (!node || node.x === undefined || node.y === undefined) return null;
			return { x: node.x, y: node.y, scale: Math.max(this.world.scale.x, SEARCH_SCALE) };
		}
		return null;
	}

	fitToView(): void {
		this.cameraMode = 'fit';
		this.zoom = null;
		this.source.requestFrame();
	}

	goTo(id: string): void {
		const node = this.source.nodes().find((n) => n.data.id === id);
		if (!node) return;
		this.searchTarget = node;
		this.cameraMode = 'work';
		this.zoom = null;
		this.source.select(node);
	}

	/** The wheel: the zoom to reach, the frames move toward it, the point under the pointer stays. */
	wheelZoom(delta: number, px: number, py: number): void {
		this.cameraMode = null;
		const scale = this.world.scale.x;
		const from = this.zoom?.scale ?? scale;
		this.zoom = { scale: clampScale(from * Math.exp(-delta * 0.0015)), px, py, wx: (px - this.world.x) / scale, wy: (py - this.world.y) / scale };
		this.source.requestFrame();
	}

	/** One frame's move toward the zoom or the goal (`glide`: the whole way at once, for reduced motion). True if more frames are needed. */
	step(glide: number | null): boolean {
		const before = this.world.scale.x;
		if (this.zoom) {
			const z = this.zoom;
			const next = approach({ x: 0, y: 0, scale: before }, { x: 0, y: 0, scale: z.scale }, glide ?? ZOOM_STEP).scale;
			this.world.scale.set(next);
			this.world.position.set(z.px - z.wx * next, z.py - z.wy * next);
			if (next === z.scale) {
				this.zoom = null;
				return false;
			}
			return true;
		}
		if (this.cameraMode) {
			const goal = this.cameraGoal();
			if (goal) {
				const next = approach(this.getCamera(), goal, glide ?? CAMERA_STEP);
				this.setCamera(next);
				return next.x !== goal.x || next.y !== goal.y || next.scale !== goal.scale;
			}
		}
		return false;
	}
}
