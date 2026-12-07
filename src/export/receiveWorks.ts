import { decodeShard, encodeShard, modelMatches, parseModelInfo, shardOf, type ShardRecord } from '../analysis/vectorStore';
import { writeFileAtomic } from '../core/atomicFile';
import { bodyOf } from '../core/anchors';
import { hashText } from '../core/indexFiles';
import { timestamp, type EpisodeFile, type WorkFile } from '../core/model';
import { emptySheet, type Sheet, type WorkText } from '../core/sheets';
import { FileSystem, ROOT, serialize } from '../core/store';
import { entryNames, Manifest, PackagedWork, PackageWork, parseManifest, parsePackagedSheet, parsePackagedWork, receiveSheet } from '../core/workPackage';
import { readZip, type ZipEntry } from '../core/zip';
import type { Corpus } from '../ingest/corpus';
import type { Frontmatter } from '../ingest/frontmatter';
import { incomingWork, matchReceived, type ReceiveMatch } from '../ingest/receiveMatch';

/** Receiving a package of works (send spec 3 and 4). No Obsidian here: the vault comes through the host. */

export const RECEIVED_KIND = 'received';

export interface Package {
	manifest: Manifest;
	entries: Map<string, ZipEntry>;
}

/** Opens a package and checks all of it (spec 4): nothing is written of one that is refused. */
export async function readPackage(blob: Blob, pause: () => Promise<void> = () => Promise.resolve()): Promise<Package> {
	const entries = await readZip(blob);
	const manifest = entries.get('manifest.json');
	if (!manifest) throw new Error('The package is refused: it has no manifest.');
	const parsed = parseManifest(new TextDecoder().decode(await manifest.read()));
	for (const entry of entries.values()) {
		await entry.read();
		await pause();
	}
	for (const work of parsed.works) {
		const names = entryNames(work.id);
		for (const name of [names.note, names.work, ...work.files.map((f) => names.file(f.path))]) {
			const entry = entries.get(name);
			if (!entry) throw new Error(`The package is refused: ${name} is missing.`);
			if (name === names.work) JSON.parse(new TextDecoder().decode(await entry.read()));
		}
	}
	return { manifest: parsed, entries };
}

const bytesOf = async (pack: Package, name: string): Promise<Uint8Array | null> => (await pack.entries.get(name)?.read()) ?? null;
const textOf = async (pack: Package, name: string): Promise<string> => new TextDecoder().decode((await bytesOf(pack, name)) ?? new Uint8Array());

export interface ReceiveHost {
	/** `.sci-graph/`. */
	fs: FileSystem;
	corpus: Corpus;
	/** The literature notes and their text. */
	notes(): Promise<{ path: string; text: string }[]>;
	frontmatter(text: string): Frontmatter | null;
	/** Of the vault: a file or a folder. */
	exists(path: string): Promise<boolean>;
	bytes(path: string): Promise<Uint8Array>;
	/** Creates a file and the folders above it. */
	create(path: string, bytes: Uint8Array): Promise<void>;
	/** The file a link of a note shows; null when none. */
	resolves(link: string, note: string): string | null;
	/** Reads the notes just written, as any new note; resolves once their works are in the corpus. */
	readNotes(paths: string[]): Promise<void>;
	/** The note's text, sections and passages, as the extraction reads them. */
	workText(note: string): Promise<WorkText | null>;
	sheets: {
		get(work: string): Sheet | undefined;
		/** Keeps these sheets and the extraction episode that filled them. */
		keep(sheets: Sheet[], episode: EpisodeFile): Promise<void>;
	};
	/** The statements added to works: saved, shown, with their episode. */
	changed(episodes: EpisodeFile[]): void;
	newExtractionEpisode(): EpisodeFile;
	newValueId(): string;
	pause(): Promise<void>;
}

export interface ReceiveRow {
	work: PackageWork;
	packaged: PackagedWork;
	match: ReceiveMatch;
}

/** What each work of the package is for this vault: nothing is written. */
export async function planReceive(pack: Package, host: ReceiveHost): Promise<ReceiveRow[]> {
	const bodies = new Map<string, string>();
	for (const { path, text } of await host.notes()) bodies.set(hashText(bodyOf(text)), path);
	const rows: ReceiveRow[] = [];
	for (const work of pack.manifest.works) {
		const names = entryNames(work.id);
		const text = await textOf(pack, names.note);
		const packaged = parsePackagedWork(await textOf(pack, names.work));
		const same = bodies.get(hashText(bodyOf(text)));
		const own = same ? host.corpus.index.workOfNote(same) : undefined;
		rows.push({ work, packaged, match: own ? { kind: 'there', work: own } : matchReceived(host.corpus.index, incomingWork(host.frontmatter(text), bodyOf(text), packaged)) });
		await host.pause();
	}
	return rows;
}

/** What the user chose for a row: a new note, the note of a work, or nothing. */
export type Choice = 'new' | 'skip' | { same: string };

export const defaultChoice = (match: ReceiveMatch): Choice => (match.kind === 'new' ? 'new' : match.kind === 'there' ? { same: match.work.id } : 'skip');

export interface ReceiveReport {
	notes: number;
	completed: number;
	skipped: number;
	/** Images and notes not written, or not read as works, with why. */
	problems: string[];
	valuesAdded: number;
	valuesLeft: number;
	vectors: number;
}

const free = async (host: ReceiveHost, path: (suffix: string) => string): Promise<string> => {
	for (let n = 1; ; n++) {
		const candidate = path(n === 1 ? '' : ` ${n}`);
		if (!(await host.exists(candidate))) return candidate;
	}
};

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Where a new work was written, and its images, to be checked once the note is there. */
interface Written {
	note: string;
	images: { link: string; path: string }[];
}

/** Writes the images then the note of a new work. Nothing is ever replaced. */
async function writeNote(pack: Package, host: ReceiveHost, work: PackageWork, destination: string, report: ReceiveReport): Promise<Written> {
	const names = entryNames(work.id);
	const base = work.note.replace(/\.md$/i, '');
	const at = (path: string): string => (destination ? `${destination}/${path}` : path);
	// A work with images beside it has a folder of its own (E6): converters give the same image names to many articles.
	const folder = work.files.some((f) => f.from === 'beside') ? await free(host, (s) => at(`${base}${s}`)) : null;
	const note = folder ? `${folder}/${work.note}` : await free(host, (s) => at(`${base}${s}.md`));
	const images: Written['images'] = [];
	for (const file of work.files) {
		const path = file.from === 'vault' ? file.path : `${folder as string}/${file.path}`;
		const bytes = (await bytesOf(pack, names.file(file.path))) as Uint8Array;
		if (!(await host.exists(path))) await host.create(path, bytes);
		else if (!same(await host.bytes(path), bytes)) report.problems.push(`${path}: another file is already there; the image of ${work.note} is not written.`);
		images.push({ link: file.link, path });
	}
	await host.create(note, (await bytesOf(pack, names.note)) as Uint8Array);
	return { note, images };
}

/** Adds the vectors the vault does not have; none is replaced. */
async function addVectors(pack: Package, host: ReceiveHost, ids: string[], report: ReceiveReport): Promise<void> {
	for (const { key, info } of pack.manifest.models) {
		const folder = `${ROOT}/vectors/${key}`;
		const infoPath = `${folder}/model.json`;
		const given = parseModelInfo(JSON.stringify(info));
		const present = (await host.fs.exists(infoPath)) ? parseModelInfo(await host.fs.read(infoPath)) : null;
		if (!given || (present && !modelMatches(present, given.dims)) || (!present && (await host.fs.exists(infoPath)))) {
			report.problems.push(`The vectors of ${key} do not fit those of this vault: they are left out.`);
			continue;
		}
		const byShard = new Map<string, ShardRecord[]>();
		for (const id of ids) {
			const bytes = await bytesOf(pack, entryNames(id).vectors(key));
			const decoded = bytes && decodeShard(bytes);
			if (!decoded || decoded.dims !== given.dims) continue;
			for (const record of decoded.records) byShard.set(shardOf(record.key), [...(byShard.get(shardOf(record.key)) ?? []), record]);
		}
		if (byShard.size === 0) continue;
		if (!present) await writeFileAtomic(host.fs, infoPath, serialize(given));
		// shortcut: a vector computation running at the same time could write over a shard; its next run computes what is lost.
		for (const [shard, records] of byShard) {
			const path = `${folder}/${shard}.bin`;
			const old = (await host.fs.exists(path)) ? decodeShard(new Uint8Array(await host.fs.readBinary(path))) : null;
			if ((await host.fs.exists(path)) && (!old || old.dims !== given.dims)) continue;
			const all = new Map((old?.records ?? []).map((r) => [r.key, r]));
			const before = all.size;
			for (const record of records) if (!all.has(record.key)) all.set(record.key, record);
			if (all.size > before) await writeFileAtomic(host.fs, path, encodeShard(given.dims, [...all.values()]));
			report.vectors += all.size - before;
			await host.pause();
		}
	}
}

/**
 * Adds what came with a work to its file, under the usual rules of doubles and refusals. Marked `received`: a
 * catalogue's value is otherwise recomputed from its answers, which this vault does not have.
 */
function addStatements(corpus: Corpus, work: WorkFile, packaged: PackagedWork, episode: EpisodeFile): boolean {
	const before = episode.additions.length;
	for (const e of packaged.external_ids) {
		if (work.external_ids.some((x) => x.scheme === e.scheme && x.value === e.value && x.status !== 'superseded')) continue;
		work.external_ids.push({ ...e, episode: episode.id, status: corpus.trusted(e.source) ? 'established' : 'suggested', recorded: timestamp(corpus.now()), received: true });
		episode.counts.external_ids++;
		episode.additions.push({ work: work.id, kind: 'external_id', id: `${e.scheme}:${e.value}` });
		corpus.touch(work);
	}
	for (const { source, label, object, ...fields } of packaged.assertions) {
		const target = label ? corpus.keywordObject(label) : object;
		// Said already by anyone: not said twice. A refusal of the receiver stands.
		const known = work.assertions.some((a) => a.predicate === fields.predicate && a.object === target && JSON.stringify(a.value) === JSON.stringify(fields.value));
		if (!known) corpus.assert(work, source, { ...fields, ...(target ? { object: target } : {}), received: true }, episode);
	}
	if (episode.additions.length === before) return false;
	corpus.index.put(work);
	return true;
}

export async function applyReceive(pack: Package, host: ReceiveHost, rows: readonly ReceiveRow[], choices: ReadonlyMap<string, Choice>, destination: string): Promise<ReceiveReport> {
	const report: ReceiveReport = { notes: 0, completed: 0, skipped: 0, problems: [], valuesAdded: 0, valuesLeft: 0, vectors: 0 };
	const chosen = rows.map((row) => ({ row, choice: choices.get(row.work.id) ?? defaultChoice(row.match) })).filter(({ choice }) => choice !== 'skip');
	report.skipped = rows.length - chosen.length;
	// The vectors first: the map looks for the new notes as soon as they are there.
	await addVectors(pack, host, chosen.map(({ row }) => row.work.id), report);

	const written = new Map<string, Written>();
	for (const { row, choice } of chosen) {
		if (choice !== 'new') continue;
		try {
			written.set(row.work.id, await writeNote(pack, host, row.work, destination, report));
			report.notes++;
		} catch (error) {
			report.problems.push(`${row.work.note}: not written (${error instanceof Error ? error.message : String(error)}).`);
		}
		await host.pause();
	}
	if (written.size > 0) await host.readNotes([...written.values()].map((w) => w.note));
	// A file of the same name at the vault's root is shown instead of the one beside the note, and neither can be
	// changed (a body is never rewritten): said, so that the user can rename theirs.
	for (const { note, images } of written.values()) {
		for (const { link, path } of images) {
			const shown = host.resolves(link, note);
			if (shown !== path) report.problems.push(`${note}: its image ${link} shows ${shown ?? 'nothing'}, not ${path}.`);
		}
	}

	const { corpus } = host;
	const episode = corpus.newEpisode(RECEIVED_KIND, 'import');
	const extractionEpisode = host.newExtractionEpisode();
	const sheets: Sheet[] = [];
	for (const { row, choice } of chosen) {
		const path = written.get(row.work.id)?.note;
		const work = choice === 'new' ? (path ? corpus.index.workOfNote(path) : null) : corpus.index.resolve((choice as { same: string }).same);
		if (!work?.note) {
			if (path) report.problems.push(`${path}: written, but not read as a work (does it match the "Literature notes" setting?).`);
			continue;
		}
		let completed = addStatements(corpus, work, row.packaged, episode);
		const raw = await bytesOf(pack, entryNames(row.work.id).extraction);
		const note = raw ? await host.workText(work.note) : null;
		if (raw && note) {
			try {
				const { sheet, refused } = parsePackagedSheet(new TextDecoder().decode(raw));
				const mine = structuredClone(host.sheets.get(work.id) ?? emptySheet(work.id));
				const { added, left } = receiveSheet(mine, sheet, note, { episode: extractionEpisode.id, now: corpus.now(), newId: () => host.newValueId(), references: new Set(work.references.map((r) => r.id)) });
				report.valuesAdded += added;
				report.valuesLeft += left + refused;
				if (added > 0) {
					sheets.push(mine);
					completed = true;
				}
			} catch {
				report.problems.push(`${row.work.note}: its extraction cannot be read.`);
			}
		}
		if (choice !== 'new' && completed) report.completed++;
		await host.pause();
	}
	if (sheets.length > 0) await host.sheets.keep(sheets, extractionEpisode);
	if (episode.additions.length > 0) {
		episode.ended = timestamp(corpus.now());
		host.changed([episode]);
	}
	return report;
}

export const destinationFor = (path: string): string => path.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

