/**
 * The plan of "Export the corpus": which files go where, and whether the
 * destination is acceptable. Pure: the listing of files and the copying are
 * the caller's. No Obsidian here.
 */

export interface PlanFile {
	/** Vault-relative, with `/`: kept as is at the destination, so that it opens as a vault. */
	path: string;
	size: number;
}

export type PlanGroup = 'notes' | 'sci-graph' | 'plugin';

export interface PlanInput {
	notes: PlanFile[];
	sciGraph: PlanFile[];
	/** The plugin's own files that exist (`main.js`, `manifest.json`, `styles.css`), already vault-relative. */
	plugin: PlanFile[];
}

export interface ExportPlan {
	files: { file: PlanFile; group: PlanGroup }[];
	counts: Record<PlanGroup, number>;
	bytes: Record<PlanGroup, number>;
	totalFiles: number;
	totalBytes: number;
}

/** A leftover of an interrupted atomic write (`name.tmp-xxxxxx`): not a file anyone wants. */
const TEMPORARY = /\.tmp-[a-z0-9]+$/;

/** The only files of the plugin's folder a colleague needs: not `models/` (downloaded on first use), not `data.json` (the owner's settings, and maybe a contact e-mail and API key). */
export const PLUGIN_FILES = ['main.js', 'manifest.json', 'styles.css'];

export function buildPlan(input: PlanInput): ExportPlan {
	const files: ExportPlan['files'] = [];
	const counts: Record<PlanGroup, number> = { notes: 0, 'sci-graph': 0, plugin: 0 };
	const bytes: Record<PlanGroup, number> = { notes: 0, 'sci-graph': 0, plugin: 0 };
	const seen = new Set<string>();
	const add = (list: PlanFile[], group: PlanGroup): void => {
		for (const file of list) {
			if (TEMPORARY.test(file.path) || seen.has(file.path)) continue;
			seen.add(file.path);
			files.push({ file, group });
			counts[group]++;
			bytes[group] += file.size;
		}
	};
	add(input.notes, 'notes');
	add(input.sciGraph, 'sci-graph');
	add(input.plugin, 'plugin');
	return { files, counts, bytes, totalFiles: files.length, totalBytes: bytes.notes + bytes['sci-graph'] + bytes.plugin };
}

/** Case-insensitive, `/`-separated, no trailing slash: Windows paths compare this way. */
function normal(path: string): string {
	return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export interface DestinationFacts {
	destination: string;
	vaultRoot: string;
	/** How many entries the folder holds; null when it does not exist yet (it will be created). */
	entries: number | null;
}

/** Why the destination cannot be used, or null when it can. */
export function checkDestination(facts: DestinationFacts): string | null {
	const dest = normal(facts.destination.trim());
	const vault = normal(facts.vaultRoot);
	if (!dest) return 'Choose a destination folder.';
	if (!/^([a-z]:|\/|\/\/)/.test(dest)) return 'The destination must be a full path.';
	if (dest === vault || dest.startsWith(`${vault}/`)) return 'The destination is inside this vault: choose a folder outside it.';
	if (vault.startsWith(`${dest}/`)) return 'This vault is inside the destination: choose a folder that does not contain it.';
	if (facts.entries !== null && facts.entries > 0) return 'The destination folder is not empty: choose an empty or a new folder.';
	return null;
}

export interface ReportFacts {
	date: string;
	pluginVersion: string;
	plan: ExportPlan;
	/** Files actually copied (fewer than planned if cancelled or one failed). */
	copied: number;
	includesPlugin: boolean;
	/** Whether the abstracts that came from catalogues are copied (off by default: their publishers' terms may not allow it). */
	withCatalogueAbstracts: boolean;
	/** How many of them were left out of the copies. */
	abstractsLeftOut: number;
}

const megabytes = (bytes: number): string => (bytes / 1e6).toFixed(1);

/** The `EXPORT.txt` at the destination's root: what a colleague opening the folder needs to know. */
export function exportReport(facts: ReportFacts): string {
	const { plan } = facts;
	const lines = [
		'Export of a Sci-Graph corpus',
		'',
		`- Date: ${facts.date}`,
		`- Plugin version: ${facts.pluginVersion}`,
		`- Files copied: ${facts.copied} of ${plan.totalFiles} planned (${megabytes(plan.totalBytes)} MB)`,
		`- Literature notes: ${plan.counts.notes} (${megabytes(plan.bytes.notes)} MB)`,
		`- \`.sci-graph/\` (works, ghosts, catalogues, vectors, map, caches): ${plan.counts['sci-graph']} files (${megabytes(plan.bytes['sci-graph'])} MB)`,
		facts.includesPlugin ? `- The plugin (\`main.js\`, \`manifest.json\`, \`styles.css\`): ${plan.counts.plugin} files` : '- The plugin itself is not included: install Sci-Graph in this vault.',
		'',
		'Open this folder as a vault in Obsidian, then enable the community plugin Sci-Graph.',
		'',
		facts.withCatalogueAbstracts ? "The abstracts that came from catalogues (OpenAlex, Crossref, Semantic Scholar) are included, as the sender chose; check their publishers' terms before passing them on." : 'The abstracts that came from catalogues are not included (see below).',
		'',
		'## Not included',
		'',
		'- Attachments (PDFs, images) and every note outside the literature notes: only the corpus is exported.',
		...(facts.withCatalogueAbstracts ? [] : [`- The abstracts that came from catalogues (OpenAlex, Crossref, Semantic Scholar): ${facts.abstractsLeftOut} left out, because their publishers' terms may not allow passing them on. The works, their other metadata, the vectors and the map are there; abstracts from the notes, from you or from imported files stay. To get these abstracts back in the new vault, run Get the abstracts there.`]),
		'- The embedding models (`models/` in the plugin folder): they are large and public. Sci-Graph asks to download them on first use, after you agree; the vectors and the map are already in `.sci-graph/`, so the map opens without a model.',
		'- The plugin settings (`data.json`): they hold the sender\'s choices, and possibly a contact e-mail and an API key.',
		'',
	];
	return lines.join('\n');
}
