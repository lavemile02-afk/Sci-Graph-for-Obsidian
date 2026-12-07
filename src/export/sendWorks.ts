import { modelMatches, decodeShard, encodeShard, parseModelInfo, shardOf, type ModelInfo, type ShardRecord } from '../analysis/vectorStore';
import { passageText, workText } from '../analysis/workVectors';
import type { EmbedModel } from '../analysis/embedModel';
import type { WorkFile } from '../core/model';
import { displayedText } from '../core/priority';
import { textKey } from '../core/sha256';
import type { Sheet } from '../core/sheets';
import { FileSystem, ROOT, serialize } from '../core/store';
import { entryNames, isImage, Manifest, PACKAGE_FORMAT, PACKAGE_VERSION, packagedSheet, packagedWork, PackageFile, placeImage } from '../core/workPackage';
import { ZipWriter } from '../core/zip';
import { passagesOf } from '../ingest/passages';

/** Making a package of works (send spec 1 and 2). No Obsidian here: the vault comes through the host. */

export interface Embed {
	/** The link as the note writes it, decoded, without subpath or alias. */
	link: string;
	/** The file it shows; null when there is none. */
	target: string | null;
}

export interface SendHost {
	fs: FileSystem;
	work(id: string): WorkFile | undefined;
	embeds(note: string): Embed[];
	/** Size of a file of the vault, in bytes. */
	size(path: string): number;
	bytes(path: string): Promise<Uint8Array>;
	/** The note without its properties. */
	body(note: string): Promise<string>;
	sheet(work: string): Sheet | undefined;
	keywordLabel(id: string): string | undefined;
	models: readonly Pick<EmbedModel, 'key' | 'passageWords' | 'titled'>[];
	pause(): Promise<void>;
}

export interface SendItem {
	id: string;
	title: string;
	notePath: string;
	files: (PackageFile & { source: string })[];
}

export interface SendPlan {
	items: SendItem[];
	images: number;
	/** Notes and images, before compression. */
	bytes: number;
	/** Images the notes show that cannot go, as "note: link". */
	missing: string[];
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** What would be sent of the works ticked: those with a note. */
export async function planSend(host: SendHost, ids: readonly string[]): Promise<SendPlan> {
	const plan: SendPlan = { items: [], images: 0, bytes: 0, missing: [] };
	for (const id of ids) {
		const work = host.work(id);
		const note = work?.note;
		if (!work || !note) continue;
		const folder = note.slice(0, Math.max(0, note.lastIndexOf('/')));
		const files = new Map<string, SendItem['files'][number]>();
		for (const { link, target } of host.embeds(note)) {
			// An embedded note or document is no image, and is not asked for.
			if (!isImage(target ?? link)) continue;
			const placed = target ? placeImage(link, target, folder) : null;
			const taken = placed && files.get(placed.path.toLowerCase());
			if (!placed || !target || (taken && taken.source !== target)) plan.missing.push(`${nameOf(note)}: ${link}`);
			else if (!taken) {
				files.set(placed.path.toLowerCase(), { ...placed, source: target });
				plan.bytes += host.size(target);
			}
		}
		plan.bytes += host.size(note);
		plan.images += files.size;
		plan.items.push({ id: work.id, title: displayedText(work.assertions, 'title') || nameOf(note).replace(/\.md$/, ''), notePath: note, files: [...files.values()] });
		await host.pause();
	}
	return plan;
}

/** The records of a model folder, read shard by shard as they are asked for. */
function vectorReader(host: SendHost, key: string): { info(): Promise<ModelInfo | null>; records(keys: Set<string>): Promise<ShardRecord[]> } {
	const folder = `${ROOT}/vectors/${key}`;
	const shards = new Map<string, Map<string, ShardRecord>>();
	let info: ModelInfo | null | undefined;
	const read = async (): Promise<ModelInfo | null> => {
		if (info === undefined) info = (await host.fs.exists(`${folder}/model.json`)) ? parseModelInfo(await host.fs.read(`${folder}/model.json`)) : null;
		return info;
	};
	return {
		info: read,
		async records(keys) {
			const own = await read();
			const out: ShardRecord[] = [];
			for (const key of keys) {
				const shard = shardOf(key);
				let records = shards.get(shard);
				if (!records) {
					const path = `${folder}/${shard}.bin`;
					const decoded = (await host.fs.exists(path)) ? decodeShard(new Uint8Array(await host.fs.readBinary(path))) : null;
					records = new Map((decoded && own && modelMatches(own, decoded.dims) ? decoded.records : []).map((r) => [r.key, r]));
					shards.set(shard, records);
				}
				const record = records.get(key);
				if (record) out.push(record);
			}
			return out;
		},
	};
}

export interface SendOptions {
	extraction: boolean;
	catalogueAbstracts: boolean;
	pluginVersion: string;
	now: Date;
}

/** Writes the package through `write`, work by work. */
export async function writePackage(host: SendHost, plan: SendPlan, options: SendOptions, write: (bytes: Uint8Array) => Promise<void>, progress: (done: number) => void = () => undefined): Promise<Manifest> {
	const zip = new ZipWriter(write);
	const utf8 = new TextEncoder();
	const readers = host.models.map((model) => ({ model, reader: vectorReader(host, model.key) }));
	const manifest: Manifest = { format: PACKAGE_FORMAT, version: PACKAGE_VERSION, created: options.now.toISOString().replace(/\.\d{3}Z$/, 'Z'), plugin: options.pluginVersion, models: [], works: [] };
	for (const [n, item] of plan.items.entries()) {
		const work = host.work(item.id);
		if (!work) continue;
		const names = entryNames(item.id);
		await zip.add(names.note, await host.bytes(item.notePath));
		for (const file of item.files) await zip.add(names.file(file.path), await host.bytes(file.source), file.path.toLowerCase().endsWith('.svg'));
		await zip.add(names.work, utf8.encode(serialize(packagedWork(work, options.catalogueAbstracts, (id) => host.keywordLabel(id)))));
		const body = await host.body(item.notePath);
		const abstract = displayedText(work.assertions, 'abstract');
		for (const { model, reader } of readers) {
			const info = await reader.info();
			if (!info) continue;
			// The texts the vectors were computed from (format spec 2.4): the passages, else title and abstract.
			const passages = passagesOf(body, model.passageWords);
			const texts = passages.length > 0 ? passages.map((p) => passageText(item.title, p.section, p.text, model.titled)) : [workText(item.title, abstract)];
			const records = await reader.records(new Set(texts.map((t) => textKey(model.key, t))));
			if (records.length === 0) continue;
			await zip.add(names.vectors(model.key), encodeShard(info.dims, records));
			if (!manifest.models.some((m) => m.key === model.key)) manifest.models.push({ key: model.key, info });
		}
		const sheet = options.extraction ? host.sheet(item.id) : undefined;
		const extraction = sheet ? packagedSheet(sheet) : null;
		if (extraction) await zip.add(names.extraction, utf8.encode(serialize(extraction)));
		manifest.works.push({ id: item.id, title: item.title, note: nameOf(item.notePath), files: item.files.map(({ path, link, from }) => ({ path, link, from })), extraction: extraction !== null });
		progress(n + 1);
		await host.pause();
	}
	await zip.add('manifest.json', utf8.encode(serialize(manifest)));
	await zip.finish();
	return manifest;
}
