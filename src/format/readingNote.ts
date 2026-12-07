/** The reading list exported as a note (spec 11.2): a property that keeps it out of the literature, and one table. No Obsidian here. */

export const READING_LIST_MARK = 'reading-list';

/** Such a note is never a publication, whatever the literature setting says. */
export const isReadingList = (frontmatter: Record<string, unknown> | null | undefined): boolean => frontmatter?.['sci-graph'] === READING_LIST_MARK;

export interface ExportRow {
	title: string;
	year: number | null;
	reference: string;
	doi: string;
	isbn: string;
	url: string;
	citedBy: number;
	cites: number;
}

/** A cell stays one cell and makes no link of the vault. */
const cell = (text: string): string => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').replace(/\[\[/g, '\\[\\[').trim();

/** Parentheses and pipes would end a Markdown link or a cell. */
const address = (url: string): string => url.replace(/[ ()|<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

const link = (text: string, url: string): string => (url ? `[${cell(text)}](${address(url)})` : '');

export function readingNote(rows: readonly ExportRow[]): string {
	const head = ['#', 'Title', 'Year', 'Full reference', 'DOI', 'ISBN', 'URL', 'Cited by my notes', 'Cites my notes', 'Search'];
	const lines = rows.map((r, i) =>
		[
			String(i + 1),
			cell(r.title),
			String(r.year ?? ''),
			cell(r.reference),
			link(r.doi, r.doi && `https://doi.org/${r.doi}`),
			cell(r.isbn),
			link('Link', r.url),
			String(r.citedBy),
			String(r.cites),
			link('Scholar', r.title && `https://scholar.google.com/scholar?q=${encodeURIComponent(r.title)}`),
		].join(' | '),
	);
	return `---\nsci-graph: ${READING_LIST_MARK}\n---\n\n| ${head.join(' | ')} |\n|${' --- |'.repeat(head.length)}\n${lines.map((l) => `| ${l} |\n`).join('')}`;
}

/** `Reading list 2026-11-29.md`, then " (2)"...: never over a file. */
export function readingNotePath(folder: string, date: Date, taken: (path: string) => boolean): string {
	const two = (n: number) => String(n).padStart(2, '0');
	const name = `${folder && folder !== '/' ? `${folder}/` : ''}Reading list ${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
	let path = `${name}.md`;
	for (let n = 2; taken(path); n++) path = `${name} (${n}).md`;
	return path;
}
