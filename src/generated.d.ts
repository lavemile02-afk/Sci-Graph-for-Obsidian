/** Files of `generated/`, embedded by esbuild (loader "base64"): their bytes as a base64 string. */
declare module '*.json.gz' {
	const base64: string;
	export default base64;
}

/** The compiled reference engine, and its style and locales: gzip + base64 (scripts/engine-assets.mjs). */
declare module 'engine-assets:wasm' {
	const base64: string;
	export default base64;
}

declare module 'engine-assets:csl' {
	const base64: string;
	export default base64;
}
