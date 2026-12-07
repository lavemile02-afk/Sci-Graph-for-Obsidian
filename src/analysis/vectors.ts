/**
 * Small pure helpers on vectors that several modules need, kept here so each is written once: dot product,
 * normalization, smoothstep, a seeded random generator. No Obsidian here.
 */

/** The dot product of two vectors (the cosine when both have length 1). */
export function dot(a: Float32Array, b: Float32Array): number {
	let s = 0;
	for (let i = 0; i < a.length; i++) s += (a[i] ?? 0) * (b[i] ?? 0);
	return s;
}

/** A vector scaled to length 1 (null for a zero vector). */
export function normalized(v: ArrayLike<number>): Float32Array | null {
	let s = 0;
	for (let i = 0; i < v.length; i++) s += (v[i] ?? 0) ** 2;
	if (s === 0) return null;
	const out = new Float32Array(v.length);
	const n = Math.sqrt(s);
	for (let i = 0; i < v.length; i++) out[i] = (v[i] ?? 0) / n;
	return out;
}

/** 0 below 0, 1 above 1, and the smooth S curve between (the input is clamped to [0, 1]). */
export function smoothstep(t: number): number {
	const c = Math.min(1, Math.max(0, t));
	return c * c * (3 - 2 * c);
}

/** A small seeded random generator (mulberry32), so what depends on it is the same each time. */
export function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
