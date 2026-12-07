/**
 * The tokenizer of the multilingual model (XLM-R's SentencePiece Unigram), read from its `tokenizer.json`
 * as Hugging Face's tokenizers library runs it: the "Precompiled" normalizer (SentencePiece's character map,
 * NFKC and a few clean-ups, held as a double-array trie), a split on white space, the "▁" of Metaspace before
 * each word, the most probable cut of each word into pieces (Viterbi over the pieces' scores), then `<s>` …
 * `</s>`, at most `maxTokens` in all. No Obsidian here.
 */

const SPACE = '▁';
/** Score of an unknown character, under the lowest piece (the library's `K_UNK_PENALTY`). */
const UNK_PENALTY = 10;

/** SentencePiece's character map: a double-array trie (darts-clone) over UTF-8 bytes, and the replacements. */
export interface CharsMap {
	trie: Uint32Array;
	/** Replacement strings, each ended by a zero byte. */
	normalized: Uint8Array;
}

export interface Unigram {
	pieces: Map<string, number>;
	scores: Float64Array;
	/** Longest piece, in code points. */
	longest: number;
	unk: number;
	bos: number;
	eos: number;
	unkScore: number;
	charsMap: CharsMap | null;
	/** Graphemes already normalized: a corpus uses few distinct ones. */
	memo: Map<string, string>;
}

/** The map as tokenizers stores it: a little-endian trie size in bytes, the trie, then the replacement strings. */
export function readCharsMap(bytes: Uint8Array): CharsMap {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const size = view.getUint32(0, true);
	const trie = new Uint32Array(size / 4);
	for (let i = 0; i < trie.length; i++) trie[i] = view.getUint32(4 + 4 * i, true);
	return { trie, normalized: bytes.slice(4 + size) };
}

// The units of a darts-clone trie.
const hasLeaf = (unit: number): boolean => ((unit >>> 8) & 1) === 1;
const valueOf = (unit: number): number => unit & 0x7fffffff;
const labelOf = (unit: number): number => (unit & 0x800000ff) >>> 0;
const offsetOf = (unit: number): number => (unit >>> 10) << ((unit & (1 << 9)) >>> 6);

/** The replacement of the shortest key that starts `bytes`, as `spm_precompiled` takes it (its first match), or null. */
export function lookUp(map: CharsMap, bytes: Uint8Array): string | null {
	let at = offsetOf(map.trie[0] ?? 0);
	for (const c of bytes) {
		if (c === 0) break;
		at ^= c;
		const unit = map.trie[at] ?? 0;
		if (labelOf(unit) !== c) return null;
		at ^= offsetOf(unit);
		if (hasLeaf(unit)) {
			const from = valueOf(map.trie[at] ?? 0);
			let to = from;
			while (to < map.normalized.length && map.normalized[to] !== 0) to++;
			return new TextDecoder().decode(map.normalized.subarray(from, to));
		}
	}
	return null;
}

const encoder = new TextEncoder();
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** One grapheme normalized: whole when it is short and the map knows it, else character by character. */
function normalizeGrapheme(t: Unigram, map: CharsMap, g: string): string {
	let out = t.memo.get(g);
	if (out !== undefined) return out;
	const whole = encoder.encode(g);
	const replaced = whole.length < 6 ? lookUp(map, whole) : null;
	if (replaced !== null) out = replaced;
	else {
		out = '';
		for (const c of g) out += lookUp(map, encoder.encode(c)) ?? c;
	}
	t.memo.set(g, out);
	return out;
}

/** The "Precompiled" normalizer of tokenizers. */
export function normalize(t: Unigram, text: string): string {
	const map = t.charsMap;
	if (!map) return text;
	let out = '';
	// Plain ASCII without line ends: every character is a grapheme of its own.
	if (/^[\x20-\x7e]*$/.test(text)) for (const c of text) out += normalizeGrapheme(t, map, c);
	else for (const { segment } of segmenter.segment(text)) out += normalizeGrapheme(t, map, segment);
	return out;
}

/** The words of a normalized text, each with the "▁" of Metaspace before it, cut again before any "▁" inside it. */
export function preTokenize(text: string): string[] {
	const out: string[] = [];
	for (const word of text.split(/\p{White_Space}+/u)) {
		if (!word) continue;
		const marked = word.startsWith(SPACE) ? word : SPACE + word;
		out.push(...marked.split(new RegExp(`(?=${SPACE})`, 'u')).filter((w) => w));
	}
	return out;
}

/** The most probable cut of a word into pieces (Viterbi; unknown characters run together into one unknown piece). */
export function pieceIds(t: Unigram, word: string): number[] {
	const chars = [...word];
	const n = chars.length;
	const best = new Float64Array(n + 1).fill(-Infinity);
	const from = new Int32Array(n + 1).fill(-1);
	const id = new Int32Array(n + 1).fill(-1);
	best[0] = 0;
	for (let start = 0; start < n; start++) {
		const here = best[start] as number;
		if (here === -Infinity) continue;
		let piece = '';
		let single = false;
		for (let end = start + 1; end <= Math.min(n, start + t.longest); end++) {
			piece += chars[end - 1] as string;
			const found = t.pieces.get(piece);
			if (found === undefined) continue;
			if (end === start + 1) single = true;
			const score = here + (t.scores[found] as number);
			// Strictly better only, the shorter piece first: the library's order when two cuts tie.
			if (from[end] === -1 || score > (best[end] as number)) [best[end], from[end], id[end]] = [score, start, found];
		}
		if (!single) {
			const score = here + t.unkScore;
			if (from[start + 1] === -1 || score > (best[start + 1] as number)) [best[start + 1], from[start + 1], id[start + 1]] = [score, start, t.unk];
		}
	}
	const out: number[] = [];
	for (let end = n; end > 0; end = from[end] as number) out.push(id[end] as number);
	out.reverse();
	return out.filter((x, i) => !(x === t.unk && out[i - 1] === t.unk));
}

/** The token ids of a text, `<s>` first and `</s>` last, cut to `maxTokens` in all. */
export function tokenIds(t: Unigram, text: string, maxTokens = 128): number[] {
	const ids: number[] = [];
	for (const word of preTokenize(normalize(t, text))) {
		ids.push(...pieceIds(t, word));
		if (ids.length >= maxTokens - 2) break;
	}
	return [t.bos, ...ids.slice(0, maxTokens - 2), t.eos];
}

interface TokenizerJson {
	normalizer?: { type?: string; precompiled_charsmap?: string } | null;
	added_tokens?: { id: number; content: string; special?: boolean }[];	model?: { type?: string; vocab?: [string, number][]; unk_id?: number };
}

const base64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export function readUnigram(json: string): Unigram {
	const data = JSON.parse(json) as TokenizerJson;
	const model = data.model;
	if (!model || model.type !== 'Unigram' || !model.vocab) throw new Error(`tokenizer.json: a Unigram tokenizer was expected (found ${model?.type ?? 'none'})`);
	if (data.normalizer && data.normalizer.type !== 'Precompiled') throw new Error(`tokenizer.json: the normalizer ${data.normalizer.type ?? '?'} is not read`);
	const special = new Map((data.added_tokens ?? []).filter((a) => a.special).map((a) => [a.content, a.id]));
	const pieces = new Map<string, number>();
	const scores = new Float64Array(model.vocab.length);
	let longest = 1;
	let lowest = Infinity;
	model.vocab.forEach(([piece, score], i) => {
		scores[i] = score;
		lowest = Math.min(lowest, score);
		// The library takes special tokens out of the text before it cuts it: they are no pieces of words.
		if (special.has(piece)) return;
		pieces.set(piece, i);
		longest = Math.max(longest, [...piece].length);
	});
	const charsmap = data.normalizer?.precompiled_charsmap;
	return {
		pieces,
		scores,
		longest,
		unk: model.unk_id ?? 0,
		bos: special.get('<s>') ?? 0,
		eos: special.get('</s>') ?? 2,
		unkScore: lowest - UNK_PENALTY,
		charsMap: charsmap ? readCharsMap(base64(charsmap)) : null,
		memo: new Map(),
	};
}
