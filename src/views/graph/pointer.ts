import { GestureTracker } from './gestures';
import type { GraphScene, SceneNode } from './scene';

export interface PointerHost {
	drag(node: SceneNode, x: number, y: number): void;
	release(node: SceneNode): void;
	/** A double click, or Ctrl + click (`newTab`). */
	open(node: SceneNode, newTab: boolean | null): void;
	/** The selection changed: the work, or none. */
	selected(node: SceneNode | null): void;
	hint(node: SceneNode | null): void;
	menu(node: SceneNode, event: MouseEvent): void;
}

/**
 * Pointer interactions, on the canvas itself rather than through Pixi's event system: Pixi
 * listens on the main window's document, which never sees them in a detached window. During
 * a drag or a pan the canvas captures the pointer, so moves and release still reach it.
 * What a press means is decided by `gestures.ts`.
 */
export function setUpPointer(scene: GraphScene, canvas: HTMLCanvasElement, host: PointerHost): void {
	const gestures = new GestureTracker();
	let pressed: SceneNode | null = null;
	let middle = false;
	let panning: { x: number; y: number } | null = null;
	const at = (e: MouseEvent) => {
		const rect = canvas.getBoundingClientRect();
		return { x: e.clientX - rect.left, y: e.clientY - rect.top };
	};
	const { world } = scene;
	const select = (node: SceneNode | null) => {
		scene.select(node);
		host.selected(node);
	};

	canvas.addEventListener('pointerdown', (e: PointerEvent) => {
		if (e.button !== 0 && e.button !== 1) return;
		// The click that stops an idle animation only stops it (decision 27); the animation may have just been started by a button.
		const { idle } = scene;
		if (idle.running) {
			if (performance.now() > idle.graceUntil) scene.stopIdle();
			return;
		}
		const p = at(e);
		// The middle button only pans, as in Obsidian's graph.
		const node = e.button === 0 ? scene.nodeAt(p) : null;
		pressed = node;
		middle = e.button === 1;
		gestures.down({ work: node?.data.id ?? null, at: performance.now(), x: p.x, y: p.y, ctrl: e.ctrlKey || e.metaKey });
		// The Map is static (PROTOCOL 4): a press on a work there pans, as on the background; a short click still selects it.
		if (node && scene.style !== 'map') scene.dragged = node;
		else panning = { x: p.x - world.x, y: p.y - world.y };
		try {
			canvas.setPointerCapture(e.pointerId);
		} catch {
			// The pointer is already gone: nothing to capture.
		}
		// A middle click would otherwise start the browser's autoscroll.
		if (e.button === 1) e.preventDefault();
	});

	canvas.addEventListener('pointermove', (e: PointerEvent) => {
		const p = at(e);
		const dragged = scene.dragged;
		if (dragged) {
			const wasDragging = gestures.dragging;
			if (!gestures.move(p.x, p.y)) return;
			if (!wasDragging) scene.cameraMode = null;
			const w = world.toLocal(p);
			dragged.x = w.x;
			dragged.y = w.y;
			host.drag(dragged, w.x, w.y);
			scene.invalidate();
		} else if (panning) {
			// Below the slop the view does not move: a click on the background is a click.
			if (!gestures.move(p.x, p.y)) return;
			scene.cameraMode = null;
			scene.zoom = null;
			world.position.set(p.x - panning.x, p.y - panning.y);
			scene.requestFrame();
		} else {
			const node = scene.nodeAt(p);
			canvas.style.cursor = node ? 'pointer' : '';
			if (node !== scene.hovered) {
				scene.setHovered(node);
				host.hint(node);
			}
		}
	});

	canvas.addEventListener('pointerleave', () => {
		if (scene.dragged || panning) return;
		scene.setHovered(null);
		host.hint(null);
	});

	const release = (e: PointerEvent, cancelled: boolean) => {
		const node = scene.dragged ?? pressed;
		const held = scene.dragged !== null;
		panning = null;
		pressed = null;
		if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
		scene.dragged = null;
		// The middle button pans and nothing else.
		const gesture = gestures.up(performance.now(), cancelled || middle);
		// On the Map nothing is held, so nothing is released.
		if (gesture.kind === 'drop' && node) {
			if (held) host.release(node);
		} else if (gesture.kind === 'select' && node) select(node);
		else if (gesture.kind === 'open' && node) host.open(node, null);
		else if (gesture.kind === 'open-tab' && node) {
			select(node);
			host.open(node, true);
		} else if (gesture.kind === 'deselect') select(null);
		scene.requestFrame();
	};
	canvas.addEventListener('pointerup', (e: PointerEvent) => release(e, false));
	// A drag cut short (the window lost the pointer): released without opening.
	canvas.addEventListener('pointercancel', (e: PointerEvent) => release(e, true));

	canvas.addEventListener(
		'wheel',
		(e: WheelEvent) => {
			e.preventDefault();
			const p = at(e);
			const delta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
			scene.wheelZoom(delta, p.x, p.y);
		},
		{ passive: false },
	);

	// Right click on a work: what can be corrected of it by hand (owner, 2026-11-10).
	canvas.addEventListener('contextmenu', (e: MouseEvent) => {
		const p = at(e);
		const node = scene.nodeAt(p);
		if (!node) return;
		e.preventDefault();
		host.menu(node, e);
	});

	canvas.addEventListener('dblclick', (e: MouseEvent) => {
		if (!scene.nodeAt(at(e))) scene.fitToView();
	});
}
