import { Notice } from 'obsidian';
import { MAX_PLACED } from '../../analysis/mapService';
import { counted } from '../../format/plural';
import type { GraphHost } from './graphHost';

/** The "Update the map" button: only in the Map style, when a map exists and works are new to it or changed. */
export class MapUpdateButton {
	private readonly el: HTMLButtonElement;
	private updating = false;

	/** `available`: whether the view is in the Map style and a map exists. */
	constructor(parent: HTMLElement, private readonly host: GraphHost, private readonly available: () => boolean) {
		this.el = parent.createEl('button', { cls: 'sci-graph-map-update is-hidden' });
		this.el.addEventListener('click', () => void this.update());
	}

	show(): void {
		if (this.updating) return;
		const count = this.host.pendingMapWorks();
		this.el.toggleClass('is-hidden', !(this.available() && count > 0));
		this.el.setText(count > MAX_PLACED ? `Recompute the map (${counted(count, 'work')} behind)` : `Update the map (${counted(count, 'work')})`);
	}

	private async update(): Promise<void> {
		if (this.updating) return;
		// A recomputation rearranges the whole map: it stays the user's command, this only says so.
		if (this.host.pendingMapWorks() > MAX_PLACED) {
			new Notice(`Too many works to place one by one (more than ${MAX_PLACED.toLocaleString('en')}): run the command “Recompute the map”. It rearranges the whole map and can be undone.`, 15000);
			return;
		}
		this.updating = true;
		this.el.disabled = true;
		this.el.setText('Computing the vectors, then placing the works…');
		try {
			await this.host.updateMap();
		} finally {
			this.updating = false;
			this.el.disabled = false;
			this.show();
		}
	}
}
