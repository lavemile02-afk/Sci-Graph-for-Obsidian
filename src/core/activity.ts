/** Where a long task is: a download, the vectors, the map. `share` is from 0 to 1, null when it cannot be said. */
export interface Progress {
	text: string;
	share: number | null;
}

/** The long tasks under way, for whatever shows them (the guide of the graph, the settings). */
export class Activity {
	private readonly tasks = new Map<string, Progress>();
	private readonly listeners = new Set<() => void>();

	get(key: string): Progress | null {
		return this.tasks.get(key) ?? null;
	}

	/** Null: the task is over. */
	set(key: string, progress: Progress | null): void {
		if (progress) this.tasks.set(key, progress);
		else this.tasks.delete(key);
		this.changed();
	}

	changed(): void {
		for (const listener of this.listeners) listener();
	}

	/** Returns the way to stop listening. */
	listen(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => void this.listeners.delete(listener);
	}
}
