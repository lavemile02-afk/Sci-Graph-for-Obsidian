import { bodyOf, makeAnchor } from '../core/anchors';
import { addDerived, entryHash, entryId, isRecomputed, readingEpisode } from '../core/ghosts';
import { WORK_PREFIX } from '../core/graphIndex';
import { familyOfPerson, norm } from '../core/ids';
import { usableDoi } from '../core/identifiers';
import { counts, ParsedReference, ReferenceEntry, SourceId, timestamp, Assertion, WorkFile } from '../core/model';
import { displayedText } from '../core/priority';
import { BibEntry, parseEntry } from './bibliography';
import { linkMentions } from './citationLinks';
import type { Corpus, NoteInput } from './corpus';
import { locateEntries } from './entryLocation';
import { readFrontmatter } from './frontmatter';
import { canBeGhost, Match, matchEntry } from './matching';
import { parseReference } from './referenceParser';

/**
 * Reading a note's reference list and linking its entries, for Corpus: the same
 * steps, apart from the class so that the corpus stays readable. They go through the
 * corpus's own methods and hold no state of their own.
 */
/** A chapter's note carries its book's ISBN: if one note is the book, it is `part-of` it. */
function linkChapter(corpus: Corpus, work: WorkFile): void {
	if (displayedText(work.assertions, 'type') !== 'chapter') return;
	const books = new Map<string, WorkFile>();
	for (const e of work.external_ids) {
		if (e.scheme !== 'isbn' || !counts(e)) continue;
		for (const holder of corpus.index.withExternalId('isbn', e.value)) {
			if (holder.id !== work.id && displayedText(holder.assertions, 'type') === 'book') books.set(holder.id, holder);
		}
	}
	const [book] = books.values();
	if (books.size === 1 && book) corpus.assert(work, 'note', { predicate: 'part-of', object: `${WORK_PREFIX}${book.id}` });
}

export function* linkSteps(corpus: Corpus, input: NoteInput): Generator<void> {
	const work = corpus.index.workOfNote(input.path);
	if (!work || corpus.mergedAway(input.path)) return;
	linkChapter(corpus, work);
	const body = bodyOf(input.text);
	const own = readFrontmatter(input.frontmatter).citation;
	const ownText = own ? norm(own) : null;
	linkMentions(corpus, work, body, corpus.readsCitationLinks());
	// A DOI no catalogue knows was damaged by the conversion: the entry is one without a DOI.
	const found = locateEntries(body).filter((f) => norm(f.entry.text) !== ownText).map((f) => (f.entry.doi && corpus.refutedDois.has(usableDoi(f.entry.doi) ?? '') ? { ...f, entry: { ...f.entry, doi: null } } : f));

	// Entries already known keep their id, by their text, spaces aside.
	const known = new Map<string, ReferenceEntry[]>();
	for (const r of work.references) {
		if (!r.merged_from) known.set(entryHash(r.anchor.exact), [...(known.get(entryHash(r.anchor.exact)) ?? []), r]);
	}
	const read: ReferenceEntry[] = [];
	for (const { entry, start, end } of found) {
		const anchor = makeAnchor(body, start, end);
		const parsed = parseReference(entry);
		let reference = known.get(entryHash(anchor.exact))?.shift();
		if (reference) {
			if (reference.orphaned || reference.anchor.exact !== anchor.exact || reference.anchor.prefix !== anchor.prefix || reference.anchor.suffix !== anchor.suffix) {
				reference.anchor = anchor;
				delete reference.orphaned;
				corpus.touch(work);
			}
			// A file keeps no parsed values: they come back here.
			reference.parsed = parsed;
		} else {
			reference = addReference(corpus, work, anchor, parsed);
		}
		read.push(reference);
		linkEntry(corpus, work, reference, entry);
		yield;
	}
	forgetGone(corpus, work, read);
	corpus.index.put(work);
}

/** Entries no longer in the note: gone, unless a decision is about them; those stay, orphaned. */
function forgetGone(corpus: Corpus, work: WorkFile, read: ReferenceEntry[]): void {
	const seen = new Set(read.map((r) => r.id));
	const left: ReferenceEntry[] = [];
	for (const reference of work.references) {
		if (seen.has(reference.id)) continue;
		if (reference.merged_from) {
			left.push(reference);
			continue;
		}
		const before = work.assertions.length;
		work.assertions = work.assertions.filter((a) => a.reference !== reference.id || !isRecomputed(a, work, corpus.trusted));
		const decided = work.assertions.some((a) => a.reference === reference.id);
		if (decided) left.push(reference);
		if (work.assertions.length !== before || !decided || !reference.orphaned) corpus.touch(work);
		if (decided) reference.orphaned = true;
	}
	// In the order of the note: a file gives back only the entries decided on.
	work.references = [...read, ...left];
}

function addReference(corpus: Corpus, work: WorkFile, anchor: ReferenceEntry['anchor'], parsed: ParsedReference): ReferenceEntry {
	const episode = corpus.episode('bibliography');
	const reference: ReferenceEntry = { id: entryId(anchor.exact, new Set(work.references.map((r) => r.id))), anchor, parsed, source: 'bibliography', episode: episode.id };
	work.references.push(reference);
	episode.counts.references++;
	corpus.touch(work);
	return reference;
}

function linkEntry(corpus: Corpus, work: WorkFile, reference: ReferenceEntry, entry: BibEntry): void {
	const link = work.assertions.find((a) => a.predicate === 'cites' && a.reference === reference.id && counts(a));
	if (link) {
		// A link accepted earlier is in the file, but its ghost still has to be told what the entry says.
		const target = link.source === 'bibliography' && link.object?.startsWith(WORK_PREFIX) ? corpus.index.works.get(link.object.slice(WORK_PREFIX.length)) : null;
		if (target && !target.note) deriveFrom(corpus, target, reference);
		return;
	}
	const match: Match = matchEntry(entry, reference.parsed, corpus.index, work.id);
	// A note citing itself is a slip of the conversion, not a work to create.
	if (match.kind === 'self') return;
	const refused = (id: string) => work.assertions.some((a) => a.predicate === 'cites' && a.reference === reference.id && a.status === 'rejected' && a.object === `${WORK_PREFIX}${id}`);
	if (match.kind === 'link' && !refused(match.target.id)) {
		linkTo(corpus, work, reference, match.target);
		if (!match.target.note) deriveFrom(corpus, match.target, reference);
		return;
	}
	if (match.kind === 'proposals') {
		const open = match.proposals.filter((p) => !refused(p.target.id));
		if (open.length > 0) {
			const proposals = open.map((p) => ({ target: p.target.id, score: Number(p.score.toFixed(2)), reasons: p.reasons, episode: corpus.episode('bibliography').id }));
			if (JSON.stringify(proposals) !== JSON.stringify(reference.proposals)) {
				reference.proposals = proposals;
				corpus.touch(work);
			}
			return;
		}
	}
	if (reference.proposals) {
		delete reference.proposals;
		corpus.touch(work);
	}
	// What the note cites and the corpus does not have becomes a ghost note, filled from the reference.
	if (match.kind !== 'link' && canBeGhost(entry, reference.parsed)) linkTo(corpus, work, reference, createGhost(corpus, reference, entry));
}

function linkTo(corpus: Corpus, work: WorkFile, reference: ReferenceEntry, target: WorkFile): void {
	if (reference.proposals) delete reference.proposals;
	corpus.assert(work, 'bibliography', { predicate: 'cites', object: `${WORK_PREFIX}${target.id}`, reference: reference.id });
}

/** What a reference says goes on its ghost, without a trace in the store: it will be computed again. */
function deriveFrom(corpus: Corpus, ghost: WorkFile, reference: ReferenceEntry): void {
	const source = reference.source;
	if (!addDerived(ghost, reference.parsed, source, reference.episode, timestamp(corpus.now()), corpus.trusted(source) ? 'established' : 'suggested')) return;
	corpus.index.put(ghost);
	corpus.snapshotStale = true;
}

/** A ghost's citers changed: what entries say of it is read from those that cite it now. */
export function rederiveGhost(corpus: Corpus, ghost: WorkFile): void {
	const derived = (a: { source: SourceId; status: Assertion['status'] }) => a.source === 'bibliography' && isRecomputed(a, ghost, corpus.trusted);
	ghost.assertions = ghost.assertions.filter((a) => !derived(a) || a.reference);
	ghost.external_ids = ghost.external_ids.filter((e) => !derived(e));
	corpus.snapshotStale = true;
	for (const { from, assertion } of corpus.index.citersOf(ghost.id)) {
		const citer = corpus.index.works.get(from);
		const link = citer?.assertions.find((a) => a.id === assertion);
		const reference = citer?.references.find((r) => r.id === link?.reference);
		if (reference) deriveFrom(corpus, ghost, reference);
	}
	if (ghost.identity) addDerived(ghost, ghost.identity, 'bibliography', readingEpisode('bibliography'), timestamp(corpus.now()), corpus.trusted('bibliography') ? 'established' : 'suggested');
	corpus.index.put(ghost);
}

function createGhost(corpus: Corpus, reference: ReferenceEntry, entry: BibEntry): WorkFile {
	const parsed = reference.parsed;
	const ghost = corpus.createWork('bibliography', null, {
		author: familyOfPerson(parsed.author?.[0] ?? ''),
		year: parsed.issued ?? null,
		title: parsed.title ?? null,
		fallbackText: entry.text,
	});
	deriveFrom(corpus, ghost, reference);
	return ghost;
}

/** After notes were added: entries still without a link may now find one. */
export async function relinkUnlinkedEntries(corpus: Corpus, pause: () => Promise<void> = () => Promise.resolve()): Promise<void> {
	for (const work of [...corpus.index.works.values()]) {
		if (!work.note) continue;
		let changed = false;
		for (const reference of work.references) {
			await pause();
			if (reference.orphaned || work.assertions.some((a) => a.predicate === 'cites' && a.reference === reference.id && counts(a))) continue;
			const entry = parseEntry(reference.anchor.exact.replace(/\n+/g, ' '), 0);
			if (!entry) continue;
			linkEntry(corpus, work, reference, entry);
			changed = true;
		}
		if (changed) corpus.index.put(work);
	}
}
