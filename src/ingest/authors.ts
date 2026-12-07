import { familyOf } from './bibliography';

/**
 * Reads the author part of a reference into "Family, I." names. It stands apart from the reference
 * parsers so that the author-year and the numbered readers both take it without importing each other.
 * No Obsidian here.
 */

/** Initials, with a period if they are two letters: "J.", "JM", "M-C", "Ch."; "Li" and "Yi" are names. */
const INITIAL = /^(?:\p{Lu}{1,3}\.?|\p{Lu}\p{Ll}\.)(?:[\s.‐-]*(?:\p{Lu}{1,3}\.?|\p{Lu}\p{Ll}\.))*[\s.]*$/u;
/** A given name before dotted initials: "Jan G.M.". */
const GIVEN_AND_INITIALS = /^\p{Lu}\p{Ll}+\s+(?:\p{Lu}\.[\s‐-]*)+$/u;
const JOIN = /\s*(?:;|&|\band\b|\bet\b|\by\b|\bund\b)\s*/;

/** "Keller J" and "J. Keller" and "Keller, J." as "Keller, J."; an organization stays whole. */
function person(family: string, initials: string): string {
	const given = initials.trim().replace(/\s+/g, ' ');
	return given ? `${family}, ${given}` : family;
}

/** Initials around one name: "J. Keller", "Keller JM", "Keller". */
function onePerson(raw: string): string | null {
	// Initials with a hyphen ("LeBlanc M-C") are not part of the name.
	const words = raw.trim().split(/\s+/);
	const hyphenated: string[] = [];
	while (words.length > 1 && /^\p{Lu}{1,3}(?:[-‐]\p{Lu}{1,3})+\.?$/u.test(words[words.length - 1] ?? '')) hyphenated.unshift(words.pop() ?? '');
	const text = words.join(' ');
	const family = familyOf(text);
	if (!family || !/\p{L}{2}/u.test(family)) return null;
	const given = text.replace(family, ' ').replace(/[(),]/g, ' ').trim();
	return person(family, [given, ...hyphenated].filter(Boolean).join(' '));
}

export function parseAuthors(raw: string): { authors: string[]; etAl: boolean } {
	const editors = raw.replace(/\((?:eds?|dir|hrsg)\.?\)/gi, ' ').replace(/\b(?:eds?|dir)\.\s*$/i, ' ');
	const etAl = /\bet\s+al\b/i.test(editors);
	const text = editors
		.replace(/\bet\s+al\b.*$/i, '')
		.replace(/\s*(?:\.\.\.|…)\s*/g, ', ')
		.replace(/[\s,;:&]+$/, '')
		// The period of an initial stays; the one that ends a sentence goes.
		.replace(/(\p{L}{3,})\.$/u, '$1')
		.trim();
	if (!text) return { authors: [], etAl };
	const parts = text.split(JOIN).flatMap((p) => p.split(/,\s*/)).map((p) => p.trim()).filter(Boolean);
	const authors: string[] = [];
	for (let i = 0; i < parts.length; i++) {
		const part = (parts[i] ?? '').replace(/\s+(?:Jr|Sr)\.?$/, '');
		const next = parts[i + 1];
		// "Family, I." reads as two parts, unless the first is itself initials.
		// A particle after the initials ("Genuchten, M. T. van") belongs to the name before.
		const particle = next ? /^(.*\S)\s+((?:van|von|de|der|den|du|la|le|ter|ten)(?:\s+(?:der|den|de|la))?)$/.exec(next) : null;
		if (particle?.[1] && particle[2] && INITIAL.test(particle[1])) {
			authors.push(person(`${particle[2]} ${part}`, particle[1]));
			i++;
			continue;
		}
		// "Price J." beside "Strack M" is a person of its own; "Jan G.M." after "Roelofs" is a given name.
		const ownInitials = /\s(?:\p{Lu}{1,3}\.?|\p{Lu}\.[\s\p{Lu}.‐-]*)$/u.test(part);
		if (next && (INITIAL.test(next) || (GIVEN_AND_INITIALS.test(next) && !ownInitials)) && !INITIAL.test(part)) {
			authors.push(person(part, next));
			i++;
			continue;
		}
		const one = onePerson(part);
		if (one) authors.push(one);
	}
	return { authors, etAl };
}
