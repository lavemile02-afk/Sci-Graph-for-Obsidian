import { mulberry32 } from '../src/analysis/vectors';

/** Coarse clusters around unit axes, each split in two by a smaller offset, with noise; `per` works each. */
export function clusters(coarse: number, per: number, seed = 1, dims = 24): { vectors: Float32Array[]; coarse: number[]; fine: number[] } {
	const random = mulberry32(seed);
	const vectors: Float32Array[] = [];
	const coarseOf: number[] = [];
	const fineOf: number[] = [];
	for (let c = 0; c < coarse; c++) {
		for (let s = 0; s < 2; s++) {
			for (let i = 0; i < per; i++) {
				const v = new Float32Array(dims);
				v[c] = 1;
				v[coarse + c] = s ? 0.2 : -0.2;
				for (let d = 0; d < dims; d++) v[d] = (v[d] ?? 0) + (random() - 0.5) * 0.3;
				vectors.push(v);
				coarseOf.push(c);
				fineOf.push(2 * c + s);
			}
		}
	}
	return { vectors, coarse: coarseOf, fine: fineOf };
}

