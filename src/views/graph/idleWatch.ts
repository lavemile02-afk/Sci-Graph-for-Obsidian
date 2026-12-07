import type { Component } from 'obsidian';
import { IdleClock, type IdleSettings } from './idle';
import type { GraphScene } from './scene';

/**
 * The idle animation starts after a while without a click in the view's window (typing in a note
 * beside the graph lets the time run: only clicks count, decision 27), and only a click on the
 * graph stops it. One look a second at a clock, nothing else at rest. The listeners belong to the
 * view, so they go with it.
 */
export function watchActivity(owner: Component, el: HTMLElement, scene: () => GraphScene, settings: () => IdleSettings): void {
	const clock = new IdleClock(Date.now());
	owner.registerDomEvent(el.doc, 'pointerdown', () => clock.click(Date.now()), { capture: true, passive: true });
	owner.registerInterval(
		el.win.setInterval(() => {
			const current = scene();
			if (clock.due(Date.now(), settings(), current.idle.running)) current.startIdle();
		}, 1000),
	);
}
