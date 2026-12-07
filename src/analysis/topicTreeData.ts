import compressed from '../../data/topic-tree.json.gz';
import { parseTopicTree, TopicTree } from './topicTree';

/** The topic tree bundled in main.js (see `scripts/topic-tree.mjs`), read once when first needed. */
let loading: Promise<TopicTree> | null = null;
let loaded: TopicTree | null = null;

/** Text from gzipped bytes in base64 (how main.js holds the tree), with the platform's DecompressionStream. */
async function gunzipBase64(base64: string): Promise<string> {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
	return new Response(stream).text();
}

export function bundledTopicTree(): Promise<TopicTree> {
	loading ??= gunzipBase64(compressed).then((json) => (loaded = parseTopicTree(json)));
	return loading;
}

/** The tree if it is already read, so that a drawing never waits for it. */
export const loadedTopicTree = (): TopicTree | null => loaded;
