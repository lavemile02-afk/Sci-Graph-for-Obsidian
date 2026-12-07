import type { CslItem } from './csl';
import { renderReferences, Rendered, RawEngine } from './references';
import { startEngine } from './wasmEngine';

/**
 * The engine for the style the settings choose, started when first needed and
 * started again only when the style changes. No Obsidian here.
 */
export class ReferenceService {
	private engine: RawEngine | null = null;
	private loadedPath: string | null = null;
	private loadedStyle: string | null = null;

	constructor(
		/** The path of the chosen `.csl` file; empty for the bundled APA 7. */
		private readonly stylePath: () => string,
		private readonly readStyle: (path: string) => Promise<string>,
		private readonly locale: () => string,
		private readonly onBadStyle: (error: unknown) => void,
	) {}

	private async current(): Promise<RawEngine> {
		const path = this.stylePath();
		let style: string | null = null;
		let problem: unknown = null;
		if (path) {
			try {
				style = await this.readStyle(path);
			} catch (error) {
				problem = error;
			}
		}
		if (this.engine && this.loadedPath === path && this.loadedStyle === style) return this.engine;
		this.loadedPath = path;
		this.loadedStyle = style;
		// A style that cannot be read must not leave the sheet without a reference. Said once: rendering is frequent.
		if (problem !== null) {
			this.onBadStyle(problem);
			this.engine = await startEngine();
			return this.engine;
		}
		try {
			this.engine = await startEngine(style ?? undefined);
		} catch (error) {
			this.onBadStyle(error);
			this.engine = await startEngine();
		}
		return this.engine;
	}

	async render(items: CslItem[], pause?: () => Promise<void>): Promise<Rendered[]> {
		return renderReferences(await this.current(), items, this.locale(), pause);
	}
}
