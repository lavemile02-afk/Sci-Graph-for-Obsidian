/**
 * Entry point of the compression worker, bundled on its own by esbuild and embedded in main.js as text (see
 * `gzipRunner.ts`). Parts of a text come one by one, then null: the gzip of the whole is answered, or an error.
 */
const scope = self as unknown as {
	postMessage(message: ArrayBuffer | string, transfer?: Transferable[]): void;
	onmessage: ((event: MessageEvent<string | null>) => void) | null;
};

const parts: string[] = [];

scope.onmessage = ({ data }) => {
	if (data !== null) {
		parts.push(data);
		return;
	}
	new Response(new Blob(parts).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer().then(
		(bytes) => scope.postMessage(bytes, [bytes]),
		(error: unknown) => scope.postMessage(String(error)),
	);
};
