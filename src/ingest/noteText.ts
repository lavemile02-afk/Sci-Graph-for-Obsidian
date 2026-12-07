import { bibliographyEntries } from './bibliography';

/**
 * The text of a note as the classification reads it: without its properties,
 * its reference lists and its embeds. Properties are left out because they may hold what
 * is being estimated (accepted topics and keywords): counting them would make
 * accepted values confirm themselves. No Obsidian here.
 */

/** A note's text without its properties block, whatever its line endings. */
export const withoutProperties = (raw: string): string => raw.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');

/** A note's text without what is embedded in it ("![[image.png]]", "![a figure](image.png)"): file names say nothing of its subject. The text of its links stays. */
export const withoutEmbeds = (text: string): string => text.replace(/!\[\[[^\]\r\n]*\]\]/g, '').replace(/!\[[^\]\r\n]*\]\([^)\r\n]*\)/g, '');

/**
 * A note's text without its reference lists: the lines of the entries
 * (`entryLines`, 0-based) and what lies between two entries a few lines apart
 * (an entry cut in two by the conversion), and up to two lines going on after
 * the last entry of a run. The authors and journals of the references would
 * otherwise weigh in the subject of the note.
 */
function withoutLines(text: string, entryLines: number[]): string {
	if (entryLines.length === 0) return text;
	const lines = text.split('\n');
	const drop = new Set<number>();
	const sorted = [...new Set(entryLines)].sort((a, b) => a - b);
	sorted.forEach((line, i) => {
		const next = sorted[i + 1];
		if (next !== undefined && next - line <= 4) {
			for (let l = line; l < next; l++) drop.add(l);
			return;
		}
		drop.add(line);
		// The rest of the last entry, if it goes on (never a heading or past a blank line).
		for (let l = line + 1; l <= line + 2; l++) {
			const rest = (lines[l] ?? '').trim();
			if (!rest || rest.startsWith('#')) break;
			drop.add(l);
		}
	});
	return lines.filter((_, i) => !drop.has(i)).join('\n');
}
/** A note's text without its properties, reference lists and embeds. */
export const noteBody = (raw: string): string => withoutEmbeds(withoutProperties(withoutLines(raw, bibliographyEntries(raw).map((e) => e.line))));
