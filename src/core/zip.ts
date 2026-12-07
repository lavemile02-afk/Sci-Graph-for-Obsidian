import { deflateRawSync, inflateRawSync } from 'zlib';

/**
 * Plain `.zip` files, as much as a package of works needs: UTF-8 names, stored or deflated entries, no
 * encryption. Written entry by entry through a sink, so that a package of images is never whole in memory;
 * read from a Blob (a dropped or chosen file). No Obsidian here.
 */

// shortcut: no zip64, so 4 GB and 65535 entries at most (refused before they are passed); add zip64 if a corpus ever needs it.
export const ZIP_MAX_BYTES = 0xffffffff;
export const ZIP_MAX_ENTRIES = 0xffff;

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const UTF8 = 0x0800;

const CRC = new Uint32Array(256).map((_, i) => {
	let c = i;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = (CRC[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

/** Little-endian fields: `[value, bytes]` one after the other. */
function record(fields: [number, 2 | 4][]): Uint8Array {
	const out = new Uint8Array(fields.reduce((n, [, size]) => n + size, 0));
	const view = new DataView(out.buffer);
	let at = 0;
	for (const [value, size] of fields) {
		if (size === 2) view.setUint16(at, value, true);
		else view.setUint32(at, value, true);
		at += size;
	}
	return out;
}

export class ZipWriter {
	private readonly central: Uint8Array[] = [];
	private offset = 0;

	constructor(private readonly write: (bytes: Uint8Array) => Promise<void>) {}

	private async put(bytes: Uint8Array): Promise<void> {
		await this.write(bytes);
		this.offset += bytes.length;
	}

	/** `compress`: false for what is compressed already (images). */
	async add(name: string, data: Uint8Array, compress = true): Promise<void> {
		const packed = compress ? deflateRawSync(data) : data;
		const encoded = new TextEncoder().encode(name);
		if (this.central.length >= ZIP_MAX_ENTRIES || this.offset + packed.length + encoded.length + 100 > ZIP_MAX_BYTES) throw new Error('The package is too large for a .zip file (4 GB, 65535 files).');
		const method = compress ? 8 : 0;
		const crc = crc32(data);
		const offset = this.offset;
		const shared: [number, 2 | 4][] = [[20, 2], [UTF8, 2], [method, 2], [0, 2], [0x21, 2], [crc, 4], [packed.length, 4], [data.length, 4], [encoded.length, 2], [0, 2]];
		await this.put(record([[LOCAL, 4], ...shared]));
		await this.put(encoded);
		await this.put(packed);
		const head = record([[CENTRAL, 4], [20, 2], ...shared, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]);
		const entry = new Uint8Array(head.length + encoded.length);
		entry.set(head);
		entry.set(encoded, head.length);
		this.central.push(entry);
	}

	async finish(): Promise<void> {
		const start = this.offset;
		for (const entry of this.central) await this.put(entry);
		const n = this.central.length;
		await this.put(record([[END, 4], [0, 2], [0, 2], [n, 2], [n, 2], [this.offset - start, 4], [start, 4], [0, 2]]));
	}
}

export interface ZipEntry {
	/** Size once decompressed, as the file says it: `read` refuses anything else. */
	size: number;
	/** The bytes, checked against their size and checksum. */
	read(): Promise<Uint8Array>;
}

const damaged = (what: string): Error => new Error(`The package is damaged: ${what}.`);

async function slice(blob: Blob, from: number, length: number): Promise<DataView> {
	if (from < 0 || from + length > blob.size) throw damaged('it ends too soon');
	return new DataView(await blob.slice(from, from + length).arrayBuffer());
}

/** The entries of a `.zip`, by name; throws when the file is not one, or is cut. */
export async function readZip(blob: Blob): Promise<Map<string, ZipEntry>> {
	// The end record is 22 bytes, after a comment of 65535 at most.
	const tailAt = Math.max(0, blob.size - 22 - 0xffff);
	const tail = await slice(blob, tailAt, blob.size - tailAt);
	let end = tail.byteLength - 22;
	while (end >= 0 && tail.getUint32(end, true) !== END) end--;
	if (end < 0) throw new Error('This file is not a .zip.');
	const count = tail.getUint16(end + 10, true);
	const length = tail.getUint32(end + 12, true);
	const central = await slice(blob, tail.getUint32(end + 16, true), length);
	const entries = new Map<string, ZipEntry>();
	let at = 0;
	for (let i = 0; i < count; i++) {
		if (at + 46 > length || central.getUint32(at, true) !== CENTRAL) throw damaged('its list of files is cut');
		const flags = central.getUint16(at + 8, true);
		const method = central.getUint16(at + 10, true);
		const crc = central.getUint32(at + 16, true);
		const packed = central.getUint32(at + 20, true);
		const size = central.getUint32(at + 24, true);
		const nameLength = central.getUint16(at + 28, true);
		const offset = central.getUint32(at + 42, true);
		const name = new TextDecoder().decode(new Uint8Array(central.buffer, at + 46, nameLength));
		at += 46 + nameLength + central.getUint16(at + 30, true) + central.getUint16(at + 32, true);
		// A folder entry, as other tools add them, holds nothing.
		if (name.endsWith('/')) continue;
		if (flags & 1 || (method !== 0 && method !== 8)) throw damaged(`${name} is encrypted or compressed in an unknown way`);
		if (entries.has(name)) throw damaged(`${name} is there twice`);
		entries.set(name, {
			size,
			read: async () => {
				const local = await slice(blob, offset, 30);
				if (local.getUint32(0, true) !== LOCAL) throw damaged(`${name} is not where it is said to be`);
				const raw = new Uint8Array((await slice(blob, offset + 30 + local.getUint16(26, true) + local.getUint16(28, true), packed)).buffer);
				// The limit stops a small entry that would inflate to gigabytes.
				const data = method === 8 ? new Uint8Array(inflateRawSync(raw, { maxOutputLength: Math.max(1, size) })) : raw;
				if (data.length !== size || crc32(data) !== crc) throw damaged(`${name} does not match its checksum`);
				return data;
			},
		});
	}
	return entries;
}
