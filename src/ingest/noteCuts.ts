import { passagesOf, type Passage } from './passages';
import { sectionsOf, type Section } from './sections';

/**
 * The sections and passages of the literature notes, cut when asked for and kept until the note changes: the
 * inbox needs every current section to check a file, the index files need all of them and the passages. Nothing is
 * cut ahead of a need. No Obsidian here: the caller says where the notes are and gives their text.
 */

export interface NoteRef {
	work: string;
	path: string;
	/** Changes when the note does (its time and size). */
	version: string;
}

export interface NoteSource {
	/** The literature notes with their works. */
	notes(): NoteRef[];
	/** A note's text without its properties; null when it cannot be read. */
	body(path: string): Promise<string | null>;
}

interface Cut {
	version: string;
	sections: Section[];
	passages: { words: number; found: Passage[] } | null;
}

export class NoteCuts {
	private readonly cuts = new Map<string, Cut>();

	constructor(private readonly source: NoteSource, private readonly pause: () => Promise<void>) {}

	/** The sections of a note, in order; empty for a note that cannot be read. */
	async sections(note: NoteRef): Promise<readonly Section[]> {
		return (await this.cut(note)).sections;
	}

	private async cut(note: NoteRef): Promise<Cut> {
		const kept = this.cuts.get(note.path);
		if (kept?.version === note.version) return kept;
		const body = await this.source.body(note.path);
		await this.pause();
		const cut: Cut = { version: note.version, sections: body === null ? [] : sectionsOf(body), passages: null };
		this.cuts.set(note.path, cut);
		return cut;
	}

	/** The passages of a note, cut at this many words (the map's model's). */
	async passages(note: NoteRef, words: number): Promise<readonly Passage[]> {
		const kept = await this.cut(note);
		if (kept.passages?.words === words) return kept.passages.found;
		const body = await this.source.body(note.path);
		const found = body === null ? [] : passagesOf(body, words);
		kept.passages = { words, found };
		return found;
	}

	/** Gives the memory back: all the notes cut hold their text several times over (hundreds of MB for a few hundred notes). */
	clear(): void {
		this.cuts.clear();
	}
}
