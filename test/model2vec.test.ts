import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, preTokenize, readSafetensors, readStaticModel, readTokenizer, tokenIds } from '../src/analysis/model2vec';

/** A safetensors file holding one F32 tensor. */
function safetensors(name: string, shape: number[], values: number[]): Uint8Array {
	const header = new TextEncoder().encode(JSON.stringify({ __metadata__: { format: 'pt' }, [name]: { dtype: 'F32', shape, data_offsets: [0, values.length * 4] } }));
	const bytes = new Uint8Array(8 + header.length + values.length * 4);
	const view = new DataView(bytes.buffer);
	view.setBigUint64(0, BigInt(header.length), true);
	bytes.set(header, 8);
	values.forEach((v, i) => view.setFloat32(8 + header.length + 4 * i, v, true));
	return bytes;
}

const tokenizer = JSON.stringify({
	normalizer: { type: 'BertNormalizer', lowercase: true, strip_accents: null },
	model: { type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100, vocab: { '[UNK]': 0, peat: 1, '##land': 2, bog: 3, ',': 4, fen: 5 } },
});

test('safetensors are read', () => {
	const t = readSafetensors(safetensors('embeddings', [2, 2], [1, 2, 3, 4])).get('embeddings');
	assert.deepEqual(t?.shape, [2, 2]);
	assert.deepEqual([...(t?.data ?? [])], [1, 2, 3, 4]);
});

test('WordPiece: lowercase, accents, punctuation, longest pieces, unknown words', () => {
	const t = readTokenizer(tokenizer);
	assert.deepEqual(preTokenize('Peatland, Fén!', t), ['peatland', ',', 'fen', '!']);
	// A private-use glyph after a name (U+F6DB) and a zero-width space are dropped, not part of the word; a tab is a space.
	assert.deepEqual(preTokenize('Orion meter​\tfen', t), ['orion', 'meter', 'fen']);
	assert.deepEqual(tokenIds('Peatland, bog fen xyz', t), [1, 2, 4, 3, 5, 0]);
});

test('a text is the mean of its tokens, of length 1, unknown tokens dropped', () => {
	// Rows: [UNK], peat, ##land, bog, ",", fen.
	const model = readStaticModel(safetensors('embeddings', [6, 2], [9, 9, 1, 0, 1, 0, 0, 1, 0, 0, 0, 1]), tokenizer);
	const v = encode(model, 'peatland bog xyz');
	assert.ok(v);
	// (1,0) + (1,0) + (0,1) → (2,1) / 3, normalized.
	assert.ok(Math.abs((v[0] ?? 0) - 2 / Math.sqrt(5)) < 1e-6);
	assert.ok(Math.abs((v[1] ?? 0) - 1 / Math.sqrt(5)) < 1e-6);
	assert.equal(encode(model, 'xyz'), null);
});
