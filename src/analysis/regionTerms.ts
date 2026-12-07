import { isStopWord } from './meaning';

/**
 * Automatic names of the regions (PROTOCOL.md 5): the terms that set a region's works apart from the
 * others', by class-based TF-IDF (c-TF-IDF, Grootendorst 2022): the works of a region are read as one
 * document, a term weighs its frequency there times the log of how rare it is among all regions. A port of
 * `name_regions` of the phase-0 prototype (`bench/prototype/maps.py`), without scikit-learn. Also here: the
 * renaming that follows a recomputed map (`matchNames`, spec 3.4).
 *
 * No Obsidian or Pixi here.
 */

/** Terms kept by the name: words of three letters or more, without these (English, French, and filler of papers). */
const ENGLISH = (
	'about above across after afterwards again against all almost alone along already also although always among amongst amount and another any anyhow anyone ' +
	'anything anyway anywhere are around because become becomes becoming been before beforehand behind being below beside besides between beyond both but ' +
	'can cannot could did does done down due during each either else elsewhere enough etc even ever every everyone everything everywhere except few first ' +
	'for former formerly from further had has have having hence her here hereafter hereby herein hereupon hers herself him himself his how however ' +
	'inc indeed into its itself just latter latterly least less made many may meanwhile might more moreover most mostly much must myself namely neither ' +
	'never nevertheless next nobody none noone nor not nothing now nowhere off often once only onto other others otherwise our ours ourselves out over ' +
	'own per perhaps rather same seem seemed seeming seems several she should since some somehow someone something sometime sometimes somewhere still such ' +
	'than that the their theirs them themselves then thence there thereafter thereby therefore therein thereupon these they this those though three through ' +
	'throughout thru thus together too toward towards two under until upon very via was were what whatever when whence whenever where whereafter whereas ' +
	'whereby wherein whereupon wherever whether which while whither who whoever whole whom whose why will with within without would yet you your yours ' +
	'yourself yourselves fig figure table et al'
).split(' ');

/*
 * Function words of the other languages of a corpus (names must not read "und · der"). Written without
 * accents: `termWords` also looks a word up without them. Only words of three letters or more matter.
 */
const FRENCH = (
	'les des une aux dans sur pour par avec sans est sont que qui cette ces son ses nous vous ils elles pas plus leur leurs ' +
	'ont ainsi entre comme mais dont tout tous toute toutes fait faire peut peuvent etre ete avait sont lors selon chez vers ' +
	'sous aussi donc alors encore tres bien elle lui eux meme autres autre celle celui ceux cela ceci quand comment pendant'
).split(' ');

const GERMAN = (
	'und der die das den dem des ein eine einer eines einem einen mit von zur zum ist sind nicht fur auf sich auch als bei ' +
	'nach aus wird werden wurde wurden oder uber unter durch zwischen sowie diese dieser dieses wie wenn noch nur kann ' +
	'konnen hat haben sein seine ihre ihr wir sie man vor bis gegen ohne dass also aber mehr sehr'
).split(' ');

const SWEDISH = (
	'och att det som med for den till har inte ett hon han var sig eller vid fran kan sin sina sitt alla under ' +
	'efter mot blir blev vara varit dessa detta denna eftersom samt nar ocksa mellan genom utan hos skall ska'
).split(' ');

const FINNISH = (
	'jaa etta joka jotka oli ovat ole kuin myos tai mutta sen sita seka niin kun jos tama tassa taman nama kanssa ' +
	'mukaan lisaksi vain voi ollut olla ovat siita sille sitten koska kuten ennen jalkeen alla yli noin hyvin'
).split(' ');

/** Spanish and Italian, close enough to share one list of the commonest. */
const ROMANCE = 'del los las por con para una uno que como mas pero sus esta este entre sobre sin tambien della delle degli con per che nel nella sono questo'.split(' ');

/** Portuguese. Without "sem", which papers write for scanning electron microscopy. */
const PORTUGUESE = (
	'dos das uma umas uns nao sao pelo pela pelos pelas mais foi foram ser sua seu suas seus quando muito isso nas nos ' +
	'aos ate apos ainda onde cada pode podem qual quais estes estas essa esse'
).split(' ');

const DUTCH = 'van het een voor met zijn niet door bij ook naar uit wordt worden deze dit'.split(' ');

/** Words of papers that say nothing of a subject (`GENERIC`). */
const GENERIC = 'study results effect effects analysis data based using new use used studies result'.split(' ');

/** What the markup of a converted note leaves behind (the prototype named regions "sup", from `<sup>`). */
const MARKUP = 'sup sub href http https www com org doi html xml amp nbsp img src div span png jpg pdf'.split(' ');

const DROPPED = new Set([...ENGLISH, ...FRENCH, ...GERMAN, ...SWEDISH, ...FINNISH, ...ROMANCE, ...PORTUGUESE, ...DUTCH, ...GENERIC, ...MARKUP]);

const plain = (word: string): string => word.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Words of a text that may start a name: lower case, letters only, three or more, none of the dropped words. */
export function termWords(text: string): string[] {
	const out: string[] = [];
	// Tags go first: their names are not words of the text.
	for (const match of text.replace(/<[^>]*>/g, ' ').toLowerCase().matchAll(/\p{L}{3,}/gu)) {
		const word = match[0];
		if (!DROPPED.has(word) && !DROPPED.has(plain(word)) && !isStopWord(plain(word))) out.push(word);
	}
	return out;
}

/** The text a work is named from: title, abstract, and the first 300 words of a note's text (the prototype's). */
export function workDocument(title: string | null | undefined, abstract: string | null | undefined, text?: string | null): string {
	const first = text ? text.split(/\s+/).filter(Boolean).slice(0, 300).join(' ') : '';
	return [title ?? '', abstract ?? '', first].join(' ');
}

/** Terms of the works: unigrams and bigrams in at least `minDf` works, and each work's counts of them. */
export interface TermIndex {
	terms: string[];
	/** Per work, the ids of its terms and how many times each occurs. */
	ids: Int32Array[];
	counts: Int32Array[];
}

/**
 * Reads the documents (one per work) into terms. A bigram is two words that follow each other once the
 * dropped words are out (as scikit-learn's CountVectorizer forms them). `minDf` counts works, not regions:
 * a word that only one work of a region uses is noise, one that two use may name it.
 */
export function indexTerms(docs: string[], minDf = 2): TermIndex {
	// A bigram is frequent only if both its words are: counting just those keeps the vocabulary small.
	const uniDf = new Map<string, number>();
	for (const doc of docs) for (const w of new Set(termWords(doc))) uniDf.set(w, (uniDf.get(w) ?? 0) + 1);
	const bigrams = (list: string[]): string[] => {
		const out: string[] = [];
		for (let i = 1; i < list.length; i++) {
			const a = list[i - 1] as string;
			const b = list[i] as string;
			if ((uniDf.get(a) ?? 0) >= minDf && (uniDf.get(b) ?? 0) >= minDf) out.push(`${a} ${b}`);
		}
		return out;
	};
	const df = new Map<string, number>();
	for (const [w, c] of uniDf) if (c >= minDf) df.set(w, c);
	const biDf = new Map<string, number>();
	for (const doc of docs) for (const b of new Set(bigrams(termWords(doc)))) biDf.set(b, (biDf.get(b) ?? 0) + 1);
	for (const [b, c] of biDf) if (c >= minDf) df.set(b, c);
	const terms = [...df.keys()].sort();
	const id = new Map(terms.map((t, i) => [t, i]));
	const ids: Int32Array[] = [];
	const counts: Int32Array[] = [];
	for (const doc of docs) {
		const list = termWords(doc);
		const here = new Map<number, number>();
		for (const t of [...list, ...bigrams(list)]) {
			const k = id.get(t);
			if (k !== undefined) here.set(k, (here.get(k) ?? 0) + 1);
		}
		ids.push(Int32Array.from(here.keys()));
		counts.push(Int32Array.from(here.values()));
	}
	return { terms, ids, counts };
}

/** A term's words without a plural "s", so that a name does not read "peatland · peatlands". */
const stems = (term: string): string[] => term.split(' ').map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

export interface RegionName {
	/** The name: its terms joined by " · ". */
	name: string;
	terms: string[];
}

/** Terms in a name by level, coarse to fine (the prototype's: 2 for the coarsest, 3 for the others). */
export const NAME_TERMS = [2, 3, 3];

/**
 * The names of the regions 0..`count`-1 of one level (`labels` gives each work's region, -1 for none).
 * Each region's terms are ranked by c-TF-IDF; a bigram among the best three leads the name (it says more
 * than a word), then the best terms that share no word with those already chosen, up to `nTerms`.
 */
export function nameRegions(index: TermIndex, labels: Int32Array, count: number, nTerms: number): RegionName[] {
	const classes: Map<number, number>[] = Array.from({ length: count }, () => new Map<number, number>());
	const total = new Float64Array(index.terms.length);
	labels.forEach((l, w) => {
		const into = classes[l];
		if (l < 0 || !into) return;
		const ids = index.ids[w] as Int32Array;
		const counts = index.counts[w] as Int32Array;
		for (let e = 0; e < ids.length; e++) {
			const t = ids[e] as number;
			into.set(t, (into.get(t) ?? 0) + (counts[e] as number));
			total[t] = (total[t] ?? 0) + (counts[e] as number);
		}
	});
	let all = 0;
	for (const c of total) all += c;
	const average = all / Math.max(count, 1);
	return classes.map((cls) => {
		let size = 0;
		for (const c of cls.values()) size += c;
		const scored = [...cls].map(([t, c]): [number, number] => [t, (c / Math.max(size, 1)) * Math.log(1 + average / Math.max(total[t] ?? 1, 1))]);
		scored.sort((a, b) => b[1] - a[1] || (index.terms[a[0]] ?? '').localeCompare(index.terms[b[0]] ?? ''));
		const top = scored.slice(0, 12).map(([t]) => index.terms[t] ?? '');
		const lead = top.slice(0, 3).find((t) => t.includes(' ')) ?? top[0];
		if (lead === undefined) return { name: '', terms: [] };
		const chosen = [lead];
		const used = new Set(stems(lead));
		for (const term of top) {
			if (chosen.length >= nTerms) break;
			const parts = stems(term);
			if (!parts.some((p) => used.has(p))) {
				chosen.push(term);
				for (const p of parts) used.add(p);
			}
		}
		return { name: chosen.join(' · '), terms: chosen };
	});
}

/** A region as its set of works (ids), for matching a recomputed map to the one before. */
export interface RegionSet {
	n: number;
	works: readonly string[];
	/** The name the user gave it, if any (on the regions before). */
	name?: string;
}

export interface NameMatch {
	/** New region number → the name it inherits. */
	names: Map<number, string>;
	/** Names whose region is gone: kept by the caller, they come back if the region does (spec 3.4). */
	lost: { n: number; name: string }[];
}

const jaccard = (a: ReadonlySet<string>, b: readonly string[]): number => {
	let shared = 0;
	for (const id of b) if (a.has(id)) shared++;
	return shared / (a.size + b.length - shared || 1);
};

/**
 * The names the user gave to regions of a level, carried to the regions of the recomputed map: pairs of
 * old and new regions are taken from the largest Jaccard index (shared works over works in either) down,
 * each region in at most one pair, and the new region of a pair inherits the old one's name (PROTOCOL.md 5).
 * Below `minJaccard` a pair is no match: a name is not given to a region that took a few of its works. The
 * default 0.1 is a choice of this module; the spec only says that a null index finds nothing.
 */
export function matchNames(previous: RegionSet[], next: RegionSet[], minJaccard = 0.1): NameMatch {
	const named = previous.filter((r) => r.name);
	const sets = named.map((r) => new Set(r.works));
	const pairs: { old: number; fresh: number; score: number }[] = [];
	named.forEach((_, o) => {
		next.forEach((r, f) => {
			const score = jaccard(sets[o] as Set<string>, r.works);
			if (score >= minJaccard && score > 0) pairs.push({ old: o, fresh: f, score });
		});
	});
	pairs.sort((a, b) => b.score - a.score || a.old - b.old || a.fresh - b.fresh);
	const taken = new Set<number>();
	const gone = new Set<number>();
	const names = new Map<number, string>();
	for (const p of pairs) {
		if (taken.has(p.old) || gone.has(p.fresh)) continue;
		taken.add(p.old);
		gone.add(p.fresh);
		names.set((next[p.fresh] as RegionSet).n, (named[p.old] as RegionSet).name as string);
	}
	const lost = named.flatMap((r, o) => (taken.has(o) ? [] : [{ n: r.n, name: r.name as string }]));
	return { names, lost };
}
