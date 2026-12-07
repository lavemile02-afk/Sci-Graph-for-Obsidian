import type { GraphIndex } from '../core/graphIndex';
import { hashText, jsonl, noteLines, PASSAGES_FILE, REFERENCES_FILE, SECTIONS_FILE, type IndexLines, type IndexNote, type IndexReference } from '../core/indexFiles';
import { counts, type WorkFile } from '../core/model';
import type { Sheet } from '../core/sheets';
import type { SciGraphStore } from '../core/store';
import type { NoteCuts, NoteRef, NoteSource } from '../ingest/noteCuts';

/**
 * Raise it when the sections, the passages or the lines are made differently: the files are then written again
 * although no note changed. `test/indexFormat.test.ts` fails when that happens.
 */
export const INDEX_FORMAT = 1;

/**
 * Writes `index/sections.jsonl`, `references.jsonl` and `passages.jsonl` for the agents outside Obsidian (extraction
 * spec 2): derived from the literature notes, written at rest, and only when their content changed. They are never
 * read back (the first writing after the start reads what is there once, only to tell whether it is the same).
 */
export class IndexWriter {
	private readonly written = new Map<string, string>();

	constructor(
		private readonly store: SciGraphStore,
		private readonly notes: NoteSource,
		private readonly cuts: NoteCuts,
		private readonly index: GraphIndex,
		private readonly sheets: () => ReadonlyMap<string, Sheet>,
		private readonly passageWords: () => Promise<number>,
		private readonly pause: () => Promise<void>,
	) {}

	/** The episode that filled a section, from the values that still count: a section whose values are out of date is to fill. */
	private extractedBy(work: string): (section: string) => string | null {
		const entry = this.sheets().get(work)?.sections;
		return (section) => {
			if (entry?.[section]?.refill) return null;
			const live = (entry?.[section]?.values ?? []).filter((v) => counts(v) && !v.stale);
			return (live.find((v) => v.slot === 'summary') ?? live[0])?.episode ?? null;
		};
	}

	private referencesOf(work: WorkFile | undefined): IndexReference[] {
		if (!work) return [];
		// A book has thousands of entries: its links are looked up once, not once an entry.
		const links = new Map<string, string>();
		for (const a of work.assertions) {
			if (a.predicate === 'cites' && a.reference && !links.has(a.reference) && counts(a) && a.object?.startsWith('work:')) links.set(a.reference, a.object.slice(5));
		}
		return work.references
			.filter((r) => !r.orphaned)
			.map((r) => {
				const cited = links.get(r.id);
				return { id: r.id, text: r.anchor.exact, target: cited ? (this.index.resolve(cited)?.id ?? cited) : null };
			});
	}

	/** Everything the lines are made of, without cutting a note: the same one means the files on disk still hold. */
	private signature(notes: readonly NoteRef[], words: number): string {
		const made = notes.map((n) => {
			const extracted = this.extractedBy(n.work);
			const filled = Object.keys(this.sheets().get(n.work)?.sections ?? {}).map((id) => [id, extracted(id)]);
			return [n.work, n.path, n.version, this.referencesOf(this.index.works.get(n.work)), filled];
		});
		return `${INDEX_FORMAT} ${words} ${hashText(JSON.stringify(made))}`;
	}

	/** Writes the files whose content changed; returns their names. */
	async write(): Promise<string[]> {
		const words = await this.passageWords();
		const notes = this.notes.notes().sort((a, b) => a.path.localeCompare(b.path));
		const signature = this.signature(notes, words);
		if (await this.store.indexIsOf(signature)) return [];
		const lines: IndexLines = { sections: [], references: [], passages: [] };
		for (const note of notes) {
			const sections = await this.cuts.sections(note);
			const passages = await this.cuts.passages(note, words);
			const part: IndexNote = { work: note.work, path: note.path, sections, passages, references: this.referencesOf(this.index.works.get(note.work)) };
			const one = noteLines(part, this.extractedBy(note.work));
			lines.sections.push(...one.sections);
			lines.references.push(...one.references);
			lines.passages.push(...one.passages);
			await this.pause();
		}
		this.cuts.clear();
		const changed: string[] = [];
		let complete = true;
		for (const [name, rows] of [[SECTIONS_FILE, lines.sections], [REFERENCES_FILE, lines.references], [PASSAGES_FILE, lines.passages]] as const) {
			const text = jsonl(rows);
			const hash = hashText(text);
			const before = (await this.store.hasIndexFile(name)) ? (this.written.get(name) ?? (await this.hashOnDisk(name))) : null;
			if (before !== hash && (await this.store.writeIndexText(name, text))) changed.push(name);
			if (before === hash || changed.includes(name)) this.written.set(name, hash);
			else complete = false;
			await this.pause();
		}
		if (complete) await this.store.saveIndexSignature(signature);
		return changed;
	}

	private async hashOnDisk(name: string): Promise<string | null> {
		const text = await this.store.readIndexText(name);
		return text === null ? null : hashText(text);
	}
}
