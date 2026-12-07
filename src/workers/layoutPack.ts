/**
 * The layout's messages without thousands of small objects: a structured clone
 * of 31,878 works held Obsidian for up to a second, while typed arrays are
 * handed over without a copy.
 * `packMessage` runs in Obsidian, `unpackMessage` in the worker.
 */
import type { LayoutMessage, LinkMessage, NodeMessage } from './layout';

/** The numbers of each work, in this order; NaN when a field is absent. */
const FIELDS = 8;
const OFF = 7;

type Start = Extract<LayoutMessage, { type: 'start' }>;
type Patch = Extract<LayoutMessage, { type: 'patch' }>;
export type WireMessage =
	| Exclude<LayoutMessage, { type: 'start' | 'patch' }>
	| (Omit<Start, 'nodes' | 'links'> & { nodes: Float64Array; links: Int32Array })
	| (Omit<Patch, 'add' | 'links'> & { add: Float64Array; links: Int32Array });

const num = (value: number | null | undefined): number => value ?? NaN;
const opt = (value: number): number | undefined => (Number.isNaN(value) ? undefined : value);

function packNodes(nodes: NodeMessage[]): Float64Array {
	const packed = new Float64Array(nodes.length * FIELDS);
	let at = 0;
	// Written one by one: a temporary array per work, on 31,000 works, cost as much as the copy it saves.
	for (const n of nodes) {
		packed[at] = num(n.x);
		packed[at + 1] = num(n.y);
		packed[at + 2] = num(n.vx);
		packed[at + 3] = num(n.vy);
		packed[at + 4] = n.depth;
		packed[at + 5] = n.radius;
		packed[at + 6] = num(n.year);
		packed[at + OFF] = n.off ? 1 : 0;
		at += FIELDS;
	}
	return packed;
}

function unpackNodes(packed: Float64Array): NodeMessage[] {
	const nodes: NodeMessage[] = [];
	for (let i = 0; i < packed.length; i += FIELDS) {
		const f = (k: number): number => packed[i + k] ?? NaN;
		const node: NodeMessage = { depth: f(4), radius: f(5), year: Number.isNaN(f(6)) ? null : f(6), off: f(OFF) === 1 };
		const [x, y, vx, vy] = [opt(f(0)), opt(f(1)), opt(f(2)), opt(f(3))];
		// d3-force starts the works without a place itself: the keys stay out when unknown.
		if (x !== undefined) node.x = x;
		if (y !== undefined) node.y = y;
		if (vx !== undefined) node.vx = vx;
		if (vy !== undefined) node.vy = vy;
		nodes.push(node);
	}
	return nodes;
}

function packLinks(links: LinkMessage[]): Int32Array {
	const out = new Int32Array(links.length * 3);
	links.forEach((l, i) => out.set([l.source, l.target, l.inVault ? 1 : 0], i * 3));
	return out;
}

function unpackLinks(packed: Int32Array): LinkMessage[] {
	const links: LinkMessage[] = [];
	for (let i = 0; i < packed.length; i += 3) links.push({ source: packed[i] ?? 0, target: packed[i + 1] ?? 0, inVault: packed[i + 2] === 1 });
	return links;
}

/** The message as it goes to the worker, with the buffers to hand over. */
export function packMessage(message: LayoutMessage): { wire: WireMessage; transfer: Transferable[] } {
	if (message.type === 'start') {
		const nodes = packNodes(message.nodes);
		const links = packLinks(message.links);
		return { wire: { ...message, nodes, links }, transfer: [nodes.buffer, links.buffer] };
	}
	if (message.type === 'patch') {
		const add = packNodes(message.add);
		const links = packLinks(message.links);
		return { wire: { ...message, add, links }, transfer: [add.buffer, links.buffer] };
	}
	return { wire: message, transfer: [] };
}

export function unpackMessage(wire: WireMessage): LayoutMessage {
	if (wire.type === 'start') return { ...wire, nodes: unpackNodes(wire.nodes), links: unpackLinks(wire.links) };
	if (wire.type === 'patch') return { ...wire, add: unpackNodes(wire.add), links: unpackLinks(wire.links) };
	return wire;
}
