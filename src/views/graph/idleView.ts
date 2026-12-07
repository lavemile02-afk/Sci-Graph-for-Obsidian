import { nextWait, Pulse, pulseAlong, reach, slice, volley } from './pulses';

/** The pulses of a volley start within this long of each other. */
const SPREAD_MS = 250;
/** The tail is drawn in pieces, each stronger than the one behind. */
const PIECES = 4;
const CORE_PX = 2;
const GLOW_PX = 7;
const GLOW_ALPHA = 0.25;

/** What the animation needs of the graph. */
export interface IdleSource {
	/** The graph's own canvas, null before it is there. */
	canvas(): HTMLCanvasElement | null;
	camera(): { x: number; y: number; scale: number };
	/** A string on screen, in the view's units; null if none was found. */
	string(): number[] | null;
	colors(): number[];
	shown(): boolean;
}

/**
 * The idle animation: pulses drawn on a canvas of their own over the graph, which is never drawn again for them.
 * Frames only while a pulse runs; a timer waits between two volleys. The overlay is there only while it plays.
 */
export class IdleView {
	running = false;
	/** Started from the panel's button: clicks are ignored until then, so that this click does not stop it. */
	graceUntil = 0;
	/** Counted for the measures. */
	framesDrawn = 0;
	private overlay: HTMLCanvasElement | null = null;
	private pulses: Pulse[] = [];
	private timer: number | null = null;
	private frame: number | null = null;

	constructor(private readonly source: IdleSource) {}

	start(grace = 0): void {
		const canvas = this.source.canvas();
		if (!canvas || this.running) return;
		this.running = true;
		this.graceUntil = performance.now() + grace;
		this.overlay = createEl('canvas', { cls: 'sci-graph-idle-pulses' });
		canvas.after(this.overlay);
		this.wait(nextWait(Math.random()));
	}

	stop(): void {
		if (!this.running) return;
		this.running = false;
		const win = this.overlay?.win;
		if (this.timer !== null) win?.clearTimeout(this.timer);
		if (this.frame !== null) win?.cancelAnimationFrame(this.frame);
		this.timer = this.frame = null;
		this.pulses = [];
		this.overlay?.remove();
		this.overlay = null;
	}

	private wait(ms: number): void {
		this.timer = this.overlay?.win.setTimeout(() => {
			this.timer = null;
			if (this.source.shown()) this.fire();
			this.wait(nextWait(Math.random()));
		}, ms) ?? null;
	}

	/** A volley of pulses. */
	fire(): void {
		if (!this.running) return;
		const colors = this.source.colors();
		const { scale } = this.source.camera();
		const now = performance.now();
		// A minimized window runs the timer but no frame: what is over is dropped here too.
		this.pulses = this.pulses.filter((p) => now < p.startsAt + p.duration);
		for (let i = volley(Math.random()); i > 0; i--) {
			const line = this.source.string();
			if (line) this.pulses.push(pulseAlong(line, scale, colors[Math.floor(Math.random() * colors.length)] ?? 0xffffff, now + Math.random() * SPREAD_MS));
		}
		this.request();
	}

	private request(): void {
		if (this.frame !== null || this.pulses.length === 0) return;
		this.frame = this.overlay?.win.requestAnimationFrame(() => {
			this.frame = null;
			this.draw();
		}) ?? null;
	}

	private draw(): void {
		const overlay = this.overlay;
		const g = overlay?.getContext('2d');
		if (!overlay || !g) return;
		const ratio = overlay.win.devicePixelRatio;
		const width = Math.round(overlay.clientWidth * ratio);
		const height = Math.round(overlay.clientHeight * ratio);
		if (overlay.width !== width || overlay.height !== height) {
			overlay.width = width;
			overlay.height = height;
		}
		g.setTransform(1, 0, 0, 1, 0, 0);
		g.clearRect(0, 0, width, height);
		// The camera of now: a zoom or a pan carries a pulse with its string.
		const { x, y, scale } = this.source.camera();
		g.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * x, ratio * y);
		g.lineCap = 'round';
		g.lineJoin = 'round';
		const now = performance.now();
		this.pulses = this.pulses.filter((p) => now < p.startsAt + p.duration);
		for (const pulse of this.pulses) {
			const at = reach(pulse, now);
			if (!at) continue;
			g.strokeStyle = `#${pulse.color.toString(16).padStart(6, '0')}`;
			const piece = (at.to - at.from) / PIECES;
			stroke(g, slice(pulse.line, at.from, at.to), GLOW_PX / scale, GLOW_ALPHA);
			for (let k = 0; k < PIECES; k++) stroke(g, slice(pulse.line, at.from + k * piece, at.from + (k + 1) * piece), CORE_PX / scale, (k + 1) / PIECES);
		}
		this.framesDrawn++;
		this.request();
	}
}

function stroke(g: CanvasRenderingContext2D, line: number[], width: number, alpha: number): void {
	if (line.length < 4) return;
	g.lineWidth = width;
	g.globalAlpha = alpha;
	g.beginPath();
	g.moveTo(line[0] as number, line[1] as number);
	for (let i = 2; i + 1 < line.length; i += 2) g.lineTo(line[i] as number, line[i + 1] as number);
	g.stroke();
}
