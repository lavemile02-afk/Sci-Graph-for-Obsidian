/**
 * The reference lists of the works citing the notes (spec 10): kept in `catalogues/citing-references/`, apart from
 * every assertion, so that they are drawn on the map and never counted.
 */
import { writeFileAtomic } from '../core/atomicFile';
import { gzipLines, readGzipLines } from '../core/snapshot';
import { FileSystem, ROOT } from '../core/store';

export const CITING_REFERENCES = `${ROOT}/catalogues/citing-references`;

/** Each citing work asked about: its references, by OpenAlex ids (none when it was not answered). A later file's line replaces an earlier one's. */
export async function readCitingReferences(fs: FileSystem, pause: () => Promise<void> = async () => undefined): Promise<Map<string, string[]>> {
	const out = new Map<string, string[]>();
	if (!(await fs.exists(CITING_REFERENCES))) return out;
	for (const file of (await fs.list(CITING_REFERENCES)).filter((f) => f.endsWith('.jsonl.gz')).sort()) {
		await readGzipLines(await fs.readBinary(file), (line) => {
			if (!line) return;
			try {
				const { id, refs } = JSON.parse(line) as { id?: unknown; refs?: unknown };
				if (typeof id === 'string') out.set(id, Array.isArray(refs) ? refs.filter((r): r is string => typeof r === 'string') : []);
			} catch {
				// A damaged line loses its links only: they are drawn, never counted.
			}
		}, pause);
	}
	return out;
}

/** One request's file (spec 10), written whole; `null` for a work asked and not answered. */
export async function writeCitingReferences(fs: FileSystem, episode: string, lists: ReadonlyMap<string, string[] | null>, pause: () => Promise<void> = async () => undefined): Promise<void> {
	if (!(await fs.exists(CITING_REFERENCES))) await fs.mkdir(CITING_REFERENCES);
	const lines = [...lists].map(([id, refs]) => `${JSON.stringify({ id, refs })}\n`);
	await writeFileAtomic(fs, `${CITING_REFERENCES}/${episode}.jsonl.gz`, await gzipLines(lines, pause));
}

/** The references that join two works known here, as pairs of work ids, without those the graph already has. */
export async function citingLinks(refs: ReadonlyMap<string, readonly string[]>, byOpenalex: ReadonlyMap<string, string>, graph: readonly (readonly [string, string])[], pause: () => Promise<void> = async () => undefined): Promise<[string, string][]> {
	// By citing work: no text is made for each of the references looked at.
	const held = new Map<string, Set<string>>();
	for (const [a, b] of graph) {
		const set = held.get(a);
		if (set) set.add(b);
		else held.set(a, new Set([b]));
	}
	const out: [string, string][] = [];
	let seen = 0;
	for (const [citing, list] of refs) {
		// More than a million references in a large corpus.
		if (++seen % 500 === 0) await pause();
		const from = byOpenalex.get(citing);
		if (!from) continue;
		const own = held.get(from);
		for (const reference of list) {
			const to = byOpenalex.get(reference);
			if (to && to !== from && !own?.has(to)) out.push([from, to]);
		}
	}
	return out;
}
