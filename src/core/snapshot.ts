import { assertionKey, emptyGhost, idOfKey,isReading, isRecomputed, readingEpisode } from './ghosts';
import { wideHash } from './ids';
import { Assertion, ReferenceEntry, SCHEMA_VERSION, SNAPSHOT_LAYOUT, SnapshotAssertion, SnapshotEntry, SnapshotFile, SnapshotRow, SourceId, Status, WorkFile } from './model';

/**
 * The rebuildable snapshot of `cache/`: what notes and reference lists give, so
 * that opening does not read every note. Reading it gives back what reading the
 * notes would give. No Obsidian here.
 */

/**
 * What the snapshot must agree with to be used: the works with a note and the links
 * decided on them. Another computer may have changed them (a pull): it is then rebuilt.
 */
export function fingerprint(works: Iterable<WorkFile>, trusted: (source: SourceId) => boolean): string {
	const parts: string[] = [];
	for (const work of works) {
		if (!work.note) continue;
		const links = work.assertions.filter((a) => a.predicate === 'cites' && !isRecomputed(a, work, trusted)).map((a) => `${a.object ?? ''}\u0002${a.status}`).sort();
		parts.push(`${work.id}:${wideHash(links.join('\u0000'))}`);
	}
	return wideHash(parts.sort().join('\u0001'));
}

/** Compact: a snapshot holds every entry of every list, and only what is computed again. */
export function toSnapshotRow(work: WorkFile, trusted: (source: SourceId) => boolean): SnapshotRow {
	const row: SnapshotRow = {
		i: work.id,
		x: work.external_ids.filter((e) => isRecomputed(e, work, trusted) && e.status !== 'superseded').map((e): SnapshotRow['x'][number] => (isReading(e.source) ? [e.scheme, e.value, e.source] : [e.scheme, e.value, e.source, e.episode])),
		a: work.assertions.filter((a) => isRecomputed(a, work, trusted) && a.status !== 'superseded').map((a): SnapshotAssertion => {
			const row: SnapshotAssertion = [a.predicate, a.value ?? null, a.object ?? null, a.source, a.rank ?? null, a.reference ?? null];
			if (!isReading(a.source)) row[6] = a.episode;
			if (a.score !== undefined) {
				row[6] ??= null;
				row[7] = a.score;
			}
			return row;
		}),
	};
	if (work.note) {
		row.r = work.references.filter((r) => !r.merged_from && !r.orphaned).map((r): SnapshotEntry => [r.id, r.anchor.exact, r.anchor.prefix, r.anchor.suffix, r.parsed, r.proposals?.map(({ target, score, reasons }) => ({ target, score, reasons })) ?? null]);
	}
	return row;
}

/** Lays a row under what the files keep: a decision replaces the statement it is about. */
export function applyRow(work: WorkFile, row: SnapshotRow, built: string, trusted: (source: SourceId) => boolean): void {
	const status = (source: SourceId): Status => (trusted(source) ? 'established' : 'suggested');
	const decided = new Set(work.assertions.map(assertionKey));
	const statements: Assertion[] = [];
	for (const [predicate, value, object, source, rank, reference, episode, score] of row.a) {
		const fields = { predicate, source, ...(value === null ? {} : { value }), ...(object === null ? {} : { object }), ...(reference === null ? {} : { reference }) };
		const key = assertionKey(fields);
		if (decided.has(key)) continue;
		// One key for both: this runs for every statement of the corpus at each opening.
		statements.push({ id: idOfKey(key), ...fields, episode: episode ?? readingEpisode(source), status: status(source), recorded: built, ...(rank === null ? {} : { rank }), ...(score === undefined ? {} : { score }) });
	}
	work.assertions = [...statements, ...work.assertions];
	const keptIds = new Set(work.external_ids.map((e) => `${e.source}\u0001${e.scheme}\u0001${e.value}`));
	const external = row.x.filter(([scheme, value, source]) => !keptIds.has(`${source}\u0001${scheme}\u0001${value}`));
	work.external_ids = [...external.map(([scheme, value, source, episode]) => ({ scheme, value, source, episode: episode ?? readingEpisode(source), status: status(source), recorded: built })), ...work.external_ids];
	if (row.r) {
		const kept = new Map(work.references.map((r) => [r.id, r]));
		const read = row.r.map(([id, exact, prefix, suffix, parsed, proposals]): ReferenceEntry => {
			kept.delete(id);
			return { id, anchor: { type: 'TextQuoteSelector', exact, prefix, suffix }, parsed, source: 'bibliography', episode: readingEpisode('bibliography'), ...(proposals ? { proposals: proposals.map((p) => ({ ...p, episode: readingEpisode('bibliography') })) } : {}) };
		});
		// What is left was decided on and is no longer in the note, or was merged in.
		work.references = [...read, ...kept.values()];
	}
}

export function fromSnapshotGhost(row: SnapshotRow, built: string, trusted: (source: SourceId) => boolean): WorkFile {
	const ghost = emptyGhost(row.i, readingEpisode('bibliography'));
	applyRow(ghost, row, built, trusted);
	return ghost;
}

const noPause = (): Promise<void> => Promise.resolve();
/** Characters handed to the compression at once: small enough that no step is long. */
const PART_LENGTH = 1 << 18;

export async function buildSnapshot(works: Iterable<WorkFile>, print: string, notes: SnapshotFile['notes'], built: string, trusted: (source: SourceId) => boolean, pause: () => Promise<void> = noPause): Promise<SnapshotFile> {
	const rows: SnapshotRow[] = [];
	for (const work of works) {
		rows.push(toSnapshotRow(work, trusted));
		await pause();
	}
	return { schema_version: SCHEMA_VERSION, layout: SNAPSHOT_LAYOUT, built, fingerprint: print, notes, rows };
}

/**
 * JSON lines, the header then one work per line, as parts and never as one text:
 * every list of a corpus in one string would stop Obsidian while it is built or split.
 */
export async function snapshotLines(snapshot: SnapshotFile, pause: () => Promise<void> = noPause): Promise<string[]> {
	const { rows, ...header } = snapshot;
	const lines = [`${JSON.stringify(header)}\n`];
	for (const row of rows) {
		lines.push(`${JSON.stringify(row)}\n`);
		await pause();
	}
	return lines;
}

/** The lines as texts of about `PART_LENGTH` characters, made one at a time. */
export function* textParts(lines: readonly string[]): Generator<string> {
	let part: string[] = [];
	let length = 0;
	for (const line of lines) {
		part.push(line);
		length += line.length;
		if (length < PART_LENGTH) continue;
		yield part.join('');
		part = [];
		length = 0;
	}
	if (part.length > 0) yield part.join('');
}

/** Lines to gzip bytes, with what both Electron and Node have. */
export async function gzipLines(lines: readonly string[], pause: () => Promise<void> = noPause): Promise<Uint8Array> {
	// Written to the stream part by part, never as Blobs (a large corpus spends seconds making them).
	const compression = new CompressionStream('gzip');
	// Read from the start: the stream takes no more than it has been relieved of.
	const out = new Response(compression.readable).arrayBuffer();
	const writer = compression.writable.getWriter();
	const encoder = new TextEncoder();
	for (const part of textParts(lines)) {
		await writer.write(encoder.encode(part));
		await pause();
	}
	await writer.close();
	return new Uint8Array(await out);
}

/** Reads gzipped lines as they are decompressed, one by one. */
export async function readGzipLines(bytes: ArrayBuffer | Uint8Array, take: (line: string) => void, pause: () => Promise<void> = noPause): Promise<void> {
	const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
	const decoder = new TextDecoder();
	let rest = '';
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
		rest = lines.pop() ?? '';
		for (const line of lines) {
			if (line) take(line);
			await pause();
		}
	}
	const last = rest + decoder.decode();
	if (last) take(last);
}

/** Reads the file as it is decompressed, line by line. */
export async function readSnapshotBytes(bytes: ArrayBuffer | Uint8Array, pause: () => Promise<void> = noPause): Promise<SnapshotFile> {
	let snapshot: SnapshotFile | null = null;
	await readGzipLines(
		bytes,
		(line) => {
			if (snapshot) snapshot.rows.push(JSON.parse(line) as SnapshotRow);
			else snapshot = { ...(JSON.parse(line) as Omit<SnapshotFile, 'rows'>), rows: [] };
		},
		pause,
	);
	if (!snapshot) throw new Error('An empty snapshot.');
	return snapshot;
}
