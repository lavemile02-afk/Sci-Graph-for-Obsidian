/**
 * The texts that are embedded and the vector of a work (format spec 2.4). The work's vector is not stored:
 * it is the mean of its passages' vectors. Same forms as `bench/prototype/vectors.py` (variant b). No Obsidian here.
 */
import { normalized } from './vectors';

/**
 * The text hashed and embedded for a passage: title, section path, then the passage; without the title for a model that
 * reads few tokens (the multilingual one), so that they go to the passage itself.
 */
export const passageText = (title: string, section: string, text: string, titled = true): string => (titled ? `${title}. ${section}: ${text}` : section ? `${section}: ${text}` : text);

/** The text of a work without passages: its title and abstract, or the title alone when the abstract is unknown. */
export const workText = (title: string, abstract?: string | null): string => (abstract ? `${title}. ${abstract}` : title);

function meanOf(vectors: Float32Array[]): Float32Array | null {
	const first = vectors[0];
	if (!first) return null;
	const sum = new Float32Array(first.length);
	for (const v of vectors) for (let i = 0; i < sum.length; i++) sum[i] = (sum[i] as number) + (v[i] as number);
	return normalized(sum);
}

/**
 * The vector of a work: the normalized mean of its text passages' vectors (tables and captions say little
 * about the topic); with no text passage, of all its passages; with none, the vector of its title and abstract.
 */
export function workVector(passages: { kind: string; vector: Float32Array | null }[], fallback: Float32Array | null): Float32Array | null {
	const have = passages.filter((p): p is { kind: string; vector: Float32Array } => p.vector !== null);
	const texts = have.filter((p) => p.kind === 'text');
	const used = texts.length > 0 ? texts : have;
	return meanOf(used.map((p) => p.vector)) ?? fallback;
}
