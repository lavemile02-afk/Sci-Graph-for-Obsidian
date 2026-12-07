/** External identifiers of a work, read the same way everywhere. No Obsidian here. */

/** The 13-digit ISBNs in a text, digits only ("978-0-12-823981-0" and "b978-0-12-823981-0.00012-5" give "9780128239810"). */
export function isbnsIn(text: string): string[] {
	return [...new Set([...text.matchAll(/97[89](?:[-.\s]?\d){10}/g)].map((m) => m[0].replace(/\D/g, '')))];
}

/** An ISBN of 10 characters as 13 digits; null if it is not one. */
export function isbn10to13(text: string): string | null {
	const plain = text.replace(/[-\s]/g, '').toUpperCase();
	if (!/^\d{9}[\dX]$/.test(plain)) return null;
	const body = `978${plain.slice(0, 9)}`;
	let sum = 0;
	for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
	return `${body}${(10 - (sum % 10)) % 10}`;
}

/** The ISBNs of a property: 13 digits, whichever way they are written. */
export function isbnsOfProperty(text: string): string[] {
	const found = isbnsIn(text);
	for (const part of text.split(/[,;]/)) {
		const converted = isbn10to13(part.trim());
		if (converted && !found.includes(converted)) found.push(converted);
	}
	return found;
}

/** Lower case, without the https://doi.org/ prefix. */
export function normalizeDoi(doi: string): string {
	return doi
		.trim()
		.replace(/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//i, '')
		.replace(/^doi:\s*/i, '')
		.toLowerCase();
}

/**
 * The DOI, unless the conversion plainly damaged it (followed by ".pdf", an
 * escape or a percent sign left in it): such a text identifies nothing. A DOI cut
 * short cannot be told from here: a catalogue will say at step 4.
 */
export function usableDoi(doi: string | null | undefined): string | null {
	if (!doi) return null;
	const plain = normalizeDoi(doi).replace(/[.,;]+$/, '');
	if (!/^10\.\d{4,9}\/\S+$/.test(plain)) return null;
	if (/\.(?:pdf|html?|xml)$/.test(plain) || /[\\%]/.test(plain)) return null;
	// Cut at a line break ("10.1016/j.", "10.1126/science."): what is left names a publisher or
	// a journal, shared by unrelated works. A DOI's suffix holds a digit.
	if (!/\d/.test(plain.slice(plain.indexOf('/')))) return null;
	return plain;
}
