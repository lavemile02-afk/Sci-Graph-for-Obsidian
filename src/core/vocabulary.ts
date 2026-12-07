/**
 * The base vocabularies (specification, section 5). Add freely; never rename;
 * deprecate with a pointer to the replacement.
 */

export type VocabularyStatus = 'stable' | 'experimental' | 'deprecated';

export interface VocabularyEntry {
	id: string;
	labels: Record<string, string>;
	definition: string;
	status: VocabularyStatus;
	replaced_by?: string;
}

export const RELATIONS: VocabularyEntry[] = [
	{ id: 'cites', labels: { en: 'cites', fr: 'cite' }, definition: 'A reference list or a catalogue says the subject cites the object.', status: 'stable' },
	{ id: 'part-of', labels: { en: 'part of', fr: 'partie de' }, definition: 'A chapter of a book.', status: 'stable' },
	{ id: 'mentions', labels: { en: 'mentions', fr: 'mentionne' }, definition: 'A citation link of a note leads to the object.', status: 'stable' },
	{ id: 'same-as', labels: { en: 'same as', fr: 'identique à' }, definition: 'Two ids of one work: the subject redirects to the object.', status: 'experimental' },
	{ id: 'authored-by', labels: { en: 'authored by', fr: 'écrit par' }, definition: 'A person among the authors, with a rank.', status: 'experimental' },
	{ id: 'published-in', labels: { en: 'published in', fr: 'publié dans' }, definition: 'The journal or series of the work.', status: 'experimental' },
	{ id: 'about', labels: { en: 'about', fr: 'porte sur' }, definition: 'A topic, keyword or concept of the work, with a score.', status: 'experimental' },
	{ id: 'related-to', labels: { en: 'related to', fr: 'lié à' }, definition: 'A free relation, with a label.', status: 'experimental' },
];

export const SOURCES: VocabularyEntry[] = [
	{ id: 'user', labels: { en: 'You', fr: 'Vous' }, definition: 'Written or chosen by the user.', status: 'stable' },
	{ id: 'note', labels: { en: 'Note', fr: 'Note' }, definition: 'The frontmatter or the text of the note.', status: 'stable' },
	{ id: 'bibliography', labels: { en: 'Reference list', fr: 'Bibliographie' }, definition: 'A reference list of a note.', status: 'stable' },
	{ id: 'openalex', labels: { en: 'OpenAlex', fr: 'OpenAlex' }, definition: 'The OpenAlex catalogue.', status: 'stable' },
	{ id: 'crossref', labels: { en: 'Crossref', fr: 'Crossref' }, definition: 'The Crossref catalogue.', status: 'stable' },
	{ id: 'semanticscholar', labels: { en: 'Semantic Scholar', fr: 'Semantic Scholar' }, definition: 'Abstracts from Semantic Scholar (semanticscholar.org).', status: 'experimental' },
	{ id: 'local-estimate', labels: { en: 'Estimate', fr: 'Estimation' }, definition: 'Computed on this computer.', status: 'stable' },
	{ id: 'agent', labels: { en: 'Agent', fr: 'Agent' }, definition: 'An agent working through the episode inbox.', status: 'stable' },
	{ id: 'import', labels: { en: 'Bibliography file', fr: 'Fichier de bibliographie' }, definition: 'A bibliography file (RIS, BibTeX, CSL-JSON) the user imported, from Zotero or another manager.', status: 'experimental' },
];

/** The sources that are catalogues: answers asked of a service, kept in `catalogues/`, whose publishers' terms may not allow passing their text on. */
export const CATALOGUE_SOURCES: readonly string[] = ['openalex', 'crossref', 'semanticscholar'];

/** Keys read as values (CSL names, exact spelling) and shown on the work sheet, in this order. */
export const KEYS: string[] = [
	'type', 'genre', 'title', 'author', 'issued', 'container-title', 'volume', 'issue', 'page', 'publisher', 'publisher-place',
	'edition', 'editor', 'DOI', 'ISBN', 'ISSN', 'URL', 'language', 'abstract', 'number-of-pages', 'aliases', 'source-file', 'part-of', 'cited-by-count', 'document-type',
];

/** The predicate of a work's type as a catalogue states it (OpenAlex: "article", "peer-review"...). Not the CSL `type`, which has its own vocabulary. */
export const DOCUMENT_TYPE = 'document-type';

/**
 * OpenAlex types that are not publications read for their content: the map leaves them out. Chosen for what
 * these hold (reviews of other works, notices, front matter, grants), never for who publishes them. Types
 * missing here (article, book, preprint, dissertation, report, review...) and works without a type stay.
 */
export const NON_PUBLICATION_TYPES: ReadonlySet<string> = new Set([
	'peer-review', 'erratum', 'retraction', 'paratext', 'editorial', 'letter', 'libguides', 'grant', 'supplementary-materials',
]);

/**
 * Titles that name no publication, for works no catalogue typed: peer-review exchanges and parts of a volume.
 * The openings are those of journals' open discussions; the other words count only as the whole title.
 * "Response to ..." is not one: real articles open so ("Response to disturbance in a highly managed alluvial river").
 */
const NON_PUBLICATION_TITLES: readonly RegExp[] = [
	/^reply (on|to) (rc|cc|ec)\d*/i,
	/^(comment|review) (on|of) [a-z]+-\d{4}-\d+/i,
	/^(invited )?referee/i,
	/^(preface|foreword|references|bibliography|index|contents|table of contents|front matter|back matter|acknowledge?ments?|editorial board|errat(um|a))$/i,
];

export const isNonPublicationTitle = (title: string): boolean => NON_PUBLICATION_TITLES.some((pattern) => pattern.test(title.trim()));

/** The label of a source, in the language of the labels. */
export function sourceLabel(source: string, language: string): string {
	const entry = SOURCES.find((s) => s.id === source);
	return entry?.labels[language] ?? entry?.labels.en ?? source;
}
