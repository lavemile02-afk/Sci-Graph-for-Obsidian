/** When the scene's frames are drawn: on demand only, none while the view is hidden. */
export class SceneFrames {
	paused = false;
	private id: number | null = null;
	private win: Window | null = null;

	constructor(private readonly window: () => Window, private readonly ready: () => boolean, private readonly draw: () => void) {}

	/** Asks for one frame. */
	request(): void {
		if (this.id !== null || !this.ready() || this.paused) return;
		this.win = this.window();
		this.id = this.win.requestAnimationFrame(() => {
			this.id = null;
			this.draw();
		});
	}

	stop(): void {
		if (this.id !== null) this.win?.cancelAnimationFrame(this.id);
		this.id = null;
	}
}
