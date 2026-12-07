/**
 * Int8 vector storage (format spec 2.2 and 2.3, W3): one scale per vector, shard files `00.bin` ... `ff.bin`
 * chosen by the first byte of the key, records sorted by key. Knows no file API: the caller reads and writes
 * the bytes. No Obsidian here.
 */
import { normalized } from './vectors';

const MAGIC = 'SGV1';
const HEADER = 12;
const KEY_BYTES = 8;

/** What `model.json` says about a vector folder (spec 2.2). */
export interface ModelInfo {
	schema_version: number;
	model: string;
	revision: string;
	dims: number;
	storage: 'int8';
	key: 'sha256-64';
}

/** The parsed `model.json`, or null when it is not valid (a folder that does not match is ignored, never rewritten). */
export function parseModelInfo(raw: string): ModelInfo | null {
	let o: unknown;
	try {
		o = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof o !== 'object' || o === null) return null;
	const m = o as Record<string, unknown>;
	const ok =
		typeof m.schema_version === 'number' && typeof m.model === 'string' && m.model !== '' && typeof m.revision === 'string' &&
		typeof m.dims === 'number' && Number.isInteger(m.dims) && m.dims > 0 && m.storage === 'int8' && m.key === 'sha256-64';
	return ok ? (m as unknown as ModelInfo) : null;
}

/** Whether a folder's `model.json` fits the model that is loaded (same dims and storage). */
export const modelMatches = (info: ModelInfo, dims: number): boolean => info.dims === dims && info.storage === 'int8';

/** The largest component maps to 127; the scale brings it back. */
export function quantize(v: Float32Array): { scale: number; q: Int8Array } {
	let max = 0;
	for (const x of v) max = Math.max(max, Math.abs(x));
	const q = new Int8Array(v.length);
	if (max === 0) return { scale: 0, q };
	// Single precision, as the file holds it: the vector rebuilt in memory is the one read back later.
	const scale = Math.fround(max / 127);
	for (let i = 0; i < v.length; i++) q[i] = Math.round((v[i] as number) / scale);
	return { scale, q };
}

/** The vector rebuilt from its Int8 form, brought back to length 1 (a zero vector stays zero). */
export function dequantize(q: Int8Array, scale: number): Float32Array {
	const out = new Float32Array(q.length);
	for (let i = 0; i < q.length; i++) out[i] = (q[i] as number) * scale;
	return normalized(out) ?? out;
}

/** The shard of a key: its first byte, as two hex digits. */
export const shardOf = (key: string): string => key.slice(0, 2);

const isKey = (key: string): boolean => /^[0-9a-f]{16}$/.test(key);

export interface ShardRecord {
	/** 16 lowercase hex digits. */
	key: string;
	scale: number;
	q: Int8Array;
}

/** The bytes of a shard file; records are sorted by key here, whatever the input order. */
export function encodeShard(dims: number, records: ShardRecord[]): Uint8Array {
	const sorted = [...records].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	const size = KEY_BYTES + 4 + dims;
	const out = new Uint8Array(HEADER + sorted.length * size);
	const view = new DataView(out.buffer);
	out.set(new TextEncoder().encode(MAGIC));
	view.setUint32(4, sorted.length, true);
	view.setUint32(8, dims, true);
	let at = HEADER;
	for (const r of sorted) {
		if (!isKey(r.key) || r.q.length !== dims) throw new Error(`Invalid vector record ${r.key}`);
		for (let i = 0; i < KEY_BYTES; i++) out[at + i] = parseInt(r.key.slice(i * 2, i * 2 + 2), 16);
		view.setFloat32(at + KEY_BYTES, r.scale, true);
		out.set(new Uint8Array(r.q.buffer, r.q.byteOffset, dims), at + KEY_BYTES + 4);
		at += size;
	}
	return out;
}

/** The records of a shard file, or null when the file is damaged (wrong magic, short, wrong size or dimensions). */
export function decodeShard(bytes: Uint8Array): { dims: number; records: ShardRecord[] } | null {
	if (bytes.length < HEADER || new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const n = view.getUint32(4, true);
	const dims = view.getUint32(8, true);
	const size = KEY_BYTES + 4 + dims;
	if (dims === 0 || bytes.length !== HEADER + n * size) return null;
	const records: ShardRecord[] = [];
	for (let i = 0, at = HEADER; i < n; i++, at += size) {
		let key = '';
		for (let k = 0; k < KEY_BYTES; k++) key += (bytes[at + k] as number).toString(16).padStart(2, '0');
		// Copied, so the record does not keep the whole file's buffer alive.
		records.push({ key, scale: view.getFloat32(at + KEY_BYTES, true), q: Int8Array.from(new Int8Array(bytes.buffer, bytes.byteOffset + at + KEY_BYTES + 4, dims)) });
	}
	return { dims, records };
}

/** The vectors of a model folder, held in memory by shard; the caller loads and saves the shard bytes. */
export class VectorShards {
	private readonly shards = new Map<string, ShardRecord[]>();
	private readonly changed = new Set<string>();

	constructor(readonly dims: number) {}

	/** Adds the bytes of a shard file; false (and nothing added) when the file is damaged or has other dimensions. */
	load(shard: string, bytes: Uint8Array): boolean {
		const decoded = decodeShard(bytes);
		if (!decoded || decoded.dims !== this.dims || decoded.records.some((r) => shardOf(r.key) !== shard)) return false;
		this.shards.set(shard, decoded.records.sort((a, b) => (a.key < b.key ? -1 : 1)));
		return true;
	}

	private find(records: ShardRecord[], key: string): number {
		let lo = 0;
		let hi = records.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			const k = (records[mid] as ShardRecord).key;
			if (k === key) return mid;
			if (k < key) lo = mid + 1;
			else hi = mid - 1;
		}
		return -(lo + 1);
	}

	/** Whether a vector is held, without rebuilding it. */
	has(key: string): boolean {
		const records = this.shards.get(shardOf(key));
		return records !== undefined && this.find(records, key) >= 0;
	}

	/** Whether the shard's file was loaded (an absent file is not loaded, and nothing is held for it). */
	isLoaded(shard: string): boolean {
		return this.shards.has(shard);
	}

	get(key: string): Float32Array | null {
		const records = this.shards.get(shardOf(key));
		if (!records) return null;
		const at = this.find(records, key);
		if (at < 0) return null;
		const r = records[at] as ShardRecord;
		return dequantize(r.q, r.scale);
	}

	put(key: string, vector: Float32Array): void {
		if (!isKey(key) || vector.length !== this.dims) throw new Error(`Invalid vector ${key}`);
		const shard = shardOf(key);
		const records = this.shards.get(shard) ?? [];
		const { scale, q } = quantize(vector);
		const at = this.find(records, key);
		if (at >= 0) records[at] = { key, scale, q };
		else records.splice(-at - 1, 0, { key, scale, q });
		this.shards.set(shard, records);
		this.changed.add(shard);
	}

	/** The shards to write back since they were loaded or last encoded. */
	changedShards(): string[] {
		return [...this.changed].sort();
	}

	/** The bytes of a shard to write; it is no longer counted as changed. */
	encode(shard: string): Uint8Array {
		this.changed.delete(shard);
		return encodeShard(this.dims, this.shards.get(shard) ?? []);
	}

	/** Drops the vectors no current text asks for (spec 2.3, "Nettoyage"); the caller does it only after a complete computation. */
	prune(keep: Set<string>): void {
		for (const [shard, records] of this.shards) {
			const kept = records.filter((r) => keep.has(r.key));
			if (kept.length === records.length) continue;
			this.shards.set(shard, kept);
			this.changed.add(shard);
		}
	}

	/** Number of vectors held. */
	get size(): number {
		let n = 0;
		for (const records of this.shards.values()) n += records.length;
		return n;
	}
}
