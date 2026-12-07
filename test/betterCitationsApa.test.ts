import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CslItem, CslName, unpublishedThesis } from '../src/format/csl';
import { renderReferences, Rendered } from '../src/format/references';
import { startEngine } from '../src/format/wasmEngine';

/**
 * Comparison cases of decision 31. Provenance: the expected values are those of the APA tests of
 * Better Citations for Obsidian, `test/apa.test.ts` and `test/references.test.ts`, at commit 8cbbefe
 * (MIT, same author), rewritten here as CSL-JSON in the format of this project. Its code is not copied.
 * The test records the rate and the known differences: a change in either fails.
 */

const name = (text: string): CslName => {
	const [family, given] = text.split(', ');
	const particle = /^(van) (.*)$/.exec(family ?? '');
	return { ...(particle ? { family: particle[2] ?? '', 'non-dropping-particle': particle[1] ?? '' } : { family: family ?? '' }), ...(given ? { given } : {}) };
};

const work = (id: string, authors: string[], year: number | null, title = id, more: Partial<CslItem> = {}): CslItem => ({ id, type: 'article-journal', author: authors.map(name), ...(year === null ? {} : { issued: { 'date-parts': [[year]] } }), title, ...more });

interface Case {
	name: string;
	items: CslItem[];
	locale: 'en-US' | 'fr-CA';
	/** Work id → expected in-text label. */
	labels?: Record<string, string>;
	/** Expected reference of the first item, emphasis left out. */
	reference?: string;
}

const BOURGEOIS = [work('a', ['Bourgeois, B.', 'Vanasse, A.', 'González, E.', 'Andersen, R.', 'Poulin, M.'], 2016, 'Threshold dynamics'), work('b', ['Bourgeois, B.', 'González, E.', 'Vanasse, A.', 'Aubin, I.', 'Poulin, M.'], 2016, 'Spatial processes')];

const ARTICLE = work('x', ['Bourgeois, B.', 'Vanasse, A.', 'González, E.', 'Andersen, R.', 'Poulin, M.'], 2016, 'Threshold dynamics', { 'container-title': 'Journal of Applied Ecology', volume: '53', issue: '6', page: '1704-1713' });
const EDITED: CslItem = { id: 'x', type: 'book', editor: ['Batzer, D. P.', 'Baldwin, A. H.'].map(name), issued: { 'date-parts': [[2012]] }, title: 'Wetland habitats of North America', publisher: 'University of California Press' };
const EDITION = work('x', ['Craft, C.'], 2022, 'Creating and restoring wetlands', { type: 'book', edition: '2', publisher: 'Elsevier' });
const THESIS = work('x', ['Howie, S. A.'], 2013, 'Bogs and their laggs', { type: 'thesis', genre: 'Doctoral dissertation', publisher: 'Simon Fraser University' });
const UNPUBLISHED = unpublishedThesis(THESIS);
const PREPRINT = work('x', ['Lehnhart-Barnett, H. T.'], 2024, 'Water deficit', { type: 'article', genre: 'Preprint', publisher: 'Authorea' });
const CHAPTER = work('x', ['Smith, J.'], 2020, 'A chapter', { type: 'chapter', editor: ['Doe, A.', 'Roe, B.'].map(name), 'container-title': 'A book', page: '10-20', publisher: 'Publisher' });
const NO_EDITOR = work('x', ['van Dam, A. A.'], 2023, 'What drives wetland loss?', { type: 'chapter', 'container-title': 'Ramsar wetlands', page: '259-306', publisher: 'Elsevier' });
const PAGE = work('x', ['Organisation, X.'], null, 'A page', { type: 'webpage', 'container-title': 'Food and Agriculture' });

const CASES: Case[] = [
	{ name: 'names added when "et al." collide', items: BOURGEOIS, locale: 'en-US', labels: { a: 'Bourgeois, Vanasse, et al., 2016', b: 'Bourgeois, González, et al., 2016' } },
	{ name: 'the same in French', items: BOURGEOIS, locale: 'fr-CA', labels: { a: 'Bourgeois, Vanasse et al., 2016' } },
	{ name: 'every name when only the last differs', items: [work('a', ['Hasan, N.', 'Liang, Y.', 'Kahn, J.', 'Jones-Miller, T.'], 2015), work('b', ['Hasan, N.', 'Liang, Y.', 'Kahn, J.', 'Weintraub, G.'], 2015)], locale: 'en-US', labels: { a: 'Hasan, Liang, Kahn, & Jones-Miller, 2015', b: 'Hasan, Liang, Kahn, & Weintraub, 2015' } },
	{ name: 'letters only for the same authors and year, by title', items: [work('a', ['Price, J. S.'], 1998, 'Methods for restoration of cutover peatlands'), work('b', ['Price, J. S.'], 1998, 'Energy and moisture considerations'), work('c', ['Price, J. S.', 'Rochefort, L.', 'Quinty, F.'], 1998, 'Another work')], locale: 'en-US', labels: { b: 'Price, 1998a', a: 'Price, 1998b', c: 'Price et al., 1998' } },
	{ name: 'letters for identical "et al." lists', items: [work('a', ['Kapoor, A.', 'Bloom, B.', 'Montez, C.'], 2017, 'Beta study'), work('b', ['Kapoor, A.', 'Bloom, B.', 'Montez, C.'], 2017, 'Alpha study')], locale: 'en-US', labels: { b: 'Kapoor et al., 2017a', a: 'Kapoor et al., 2017b' } },
	{ name: 'initials when first authors share a surname', items: [work('a', ['Taylor, J. M.'], 2020), work('b', ['Taylor, A.'], 2019)], locale: 'en-US', labels: { a: 'J. M. Taylor, 2020', b: 'A. Taylor, 2019' } },
	{ name: 'two authors, in English', items: [work('a', ['Gorham, E.', 'Rochefort, L.'], 2003)], locale: 'en-US', labels: { a: 'Gorham & Rochefort, 2003' } },
	{ name: 'two authors, in French', items: [work('a', ['Gorham, E.', 'Rochefort, L.'], 2003)], locale: 'fr-CA', labels: { a: 'Gorham et Rochefort, 2003' } },
	{ name: 'article', items: [ARTICLE], locale: 'en-US', reference: 'Bourgeois, B., Vanasse, A., González, E., Andersen, R., & Poulin, M. (2016). Threshold dynamics. Journal of Applied Ecology, 53(6), 1704–1713.' },
	{ name: 'article, French', items: [ARTICLE], locale: 'fr-CA', reference: 'Bourgeois, B., Vanasse, A., González, E., Andersen, R. et Poulin, M. (2016). Threshold dynamics. Journal of Applied Ecology, 53(6), 1704–1713.' },
	{ name: 'edited book', items: [EDITED], locale: 'en-US', reference: 'Batzer, D. P., & Baldwin, A. H. (Eds.). (2012). Wetland habitats of North America. University of California Press.' },
	{ name: 'edited book, French', items: [EDITED], locale: 'fr-CA', reference: 'Batzer, D. P. et Baldwin, A. H. (dir.). (2012). Wetland habitats of North America. University of California Press.' },
	{ name: 'edition', items: [EDITION], locale: 'en-US', reference: 'Craft, C. (2022). Creating and restoring wetlands (2nd ed.). Elsevier.' },
	{ name: 'edition, French', items: [EDITION], locale: 'fr-CA', reference: 'Craft, C. (2022). Creating and restoring wetlands (2e éd.). Elsevier.' },
	{ name: 'thesis', items: [UNPUBLISHED], locale: 'en-US', reference: 'Howie, S. A. (2013). Bogs and their laggs [Doctoral dissertation, Simon Fraser University].' },
	{ name: 'thesis, French', items: [{ ...THESIS, genre: 'Thèse de doctorat' }], locale: 'fr-CA', reference: 'Howie, S. A. (2013). Bogs and their laggs (Thèse de doctorat). Simon Fraser University.' },
	{ name: 'preprint', items: [PREPRINT], locale: 'en-US', reference: 'Lehnhart-Barnett, H. T. (2024). Water deficit [Preprint]. Authorea.' },
	{ name: 'preprint, French', items: [{ ...PREPRINT, genre: 'Prépublication' }], locale: 'fr-CA', reference: 'Lehnhart-Barnett, H. T. (2024). Water deficit [Prépublication]. Authorea.' },
	{ name: 'chapter', items: [CHAPTER], locale: 'en-US', reference: 'Smith, J. (2020). A chapter. In A. Doe & B. Roe (Eds.), A book (pp. 10–20). Publisher.' },
	{ name: 'chapter, French', items: [CHAPTER], locale: 'fr-CA', reference: 'Smith, J. (2020). A chapter. Dans A. Doe et B. Roe (dir.), A book (p. 10–20). Publisher.' },
	{ name: 'chapter without editors', items: [NO_EDITOR], locale: 'en-US', reference: 'van Dam, A. A. (2023). What drives wetland loss? In Ramsar wetlands (pp. 259–306). Elsevier.' },
	{ name: 'chapter without editors, French', items: [NO_EDITOR], locale: 'fr-CA', reference: 'van Dam, A. A. (2023). What drives wetland loss? Dans Ramsar wetlands (p. 259–306). Elsevier.' },
	{ name: 'no date', items: [PAGE], locale: 'en-US', reference: 'Organisation, X. (n.d.). A page. Food and Agriculture.' },
	{ name: 'no date, French', items: [PAGE], locale: 'fr-CA', reference: 'Organisation, X. (s.d.). A page. Food and Agriculture.' },
];

/** What the engine gives where it differs: `case name` or `case name / id` → the text. Filled from a run, and read by hand. */
const KNOWN: Record<string, string> = {
	'the same in French / a': 'Bourgeois, Vanasse, et al., 2016',
	'initials when first authors share a surname / a': 'Taylor, 2020',
	'initials when first authors share a surname / b': 'Taylor, 2019',
	'article, French': 'Bourgeois, B., Vanasse, A., González, E., Andersen, R., & Poulin, M. (2016). Threshold dynamics. Journal of Applied Ecology, 53(6), 1704‑1713.',
	'edited book, French': 'Batzer, D. P., & Baldwin, A. H. (éds.). (2012). Wetland habitats of North America. University of California Press.',
	'edition, French': 'Craft, C. (2022). Creating and restoring wetlands (2ᵉ éd.). Elsevier.',
	thesis: 'Howie, S. A. (2013). Bogs and their laggs [Unpublished doctoral dissertation]. Simon Fraser University.',
	'thesis, French': 'Howie, S. A. (2013). Bogs and their laggs [Thèse de doctorat]. Simon Fraser University.',
	'chapter, French': 'Smith, J. (2020). A chapter. Dans A. Doe & B. Roe (éds.), A book (p. 10‑20). Publisher.',
	'chapter without editors, French': 'van Dam, A. A. (2023). What drives wetland loss? Dans Ramsar wetlands (p. 259‑306). Elsevier.',
	'no date, French': 'Organisation, X. (s. d.). A page. Food and Agriculture.',
};

const engine = await startEngine();

async function differences(): Promise<{ total: number; found: Record<string, string> }> {
	let total = 0;
	const found: Record<string, string> = {};
	for (const c of CASES) {
		const rendered = await renderReferences(engine, c.items, c.locale);
		const byId = new Map<string, Rendered>(rendered.map((r) => [r.id, r]));
		for (const [id, expected] of Object.entries(c.labels ?? {})) {
			total++;
			const label = byId.get(id)?.label ?? '';
			if (label !== expected) found[`${c.name} / ${id}`] = label;
		}
		if (c.reference !== undefined) {
			total++;
			const reference = rendered[0]?.reference ?? '';
			if (reference !== c.reference) found[c.name] = reference;
		}
	}
	return { total, found };
}

test('the APA cases of Better Citations: the rate and the differences are known', async () => {
	const { total, found } = await differences();
	assert.deepEqual(found, KNOWN);
	assert.equal(total, 30);
	assert.equal(total - Object.keys(found).length, 19, 'concordance: 19 of 30');
});
