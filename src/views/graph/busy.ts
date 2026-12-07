/** Waits this long before showing the indicator: a short computation must not make it flash. */
const BUSY_DELAY_MS = 500;

/**
 * The small spinner in a corner of the graph, shown while something long runs (a layout on the move) so the graph does not look frozen. Several sources can be busy at once; it shows
 * once they have been for BUSY_DELAY_MS, and hides as soon as none is. It polls nothing: the sources tell it.
 */
export class Busy {
	private el: HTMLElement | null = null;
	private readonly sources = new Set<string>();
	private timer: number | null = null;

	mount(host: HTMLElement): void {
		this.el = host.createDiv({ cls: 'sci-graph-view-busy is-hidden', attr: { 'aria-hidden': 'true' } });
	}

	set(source: string, on: boolean): void {
		const el = this.el;
		if (!el) return;
		if (on) this.sources.add(source);
		else this.sources.delete(source);
		if (this.sources.size === 0) {
			this.cancel();
			el.addClass('is-hidden');
		} else if (this.timer === null && el.hasClass('is-hidden')) {
			this.timer = el.win.setTimeout(() => {
				this.timer = null;
				el.removeClass('is-hidden');
			}, BUSY_DELAY_MS);
		}
	}

	destroy(): void {
		this.cancel();
		this.sources.clear();
		this.el = null;
	}

	private cancel(): void {
		if (this.timer === null) return;
		this.el?.win.clearTimeout(this.timer);
		this.timer = null;
	}
}
