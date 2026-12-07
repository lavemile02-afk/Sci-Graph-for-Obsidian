import { GraphIndex, WORK_PREFIX } from '../core/graphIndex';
import { counts, WorkFile } from '../core/model';
import { displayedText } from '../core/priority';
import { Corpus, NoteInput } from '../ingest/corpus';
import { findDuplicates } from '../ingest/duplicates';
import { ghostCandidates } from '../ingest/integration';
import { vaultWorkOf } from '../ingest/matching';
import { noteInputs } from './references';

/**
 * Ghost integration on the owner's notes (section 8): the notes with a DOI are
 * hidden, the ghosts their citers make are recreated, and the notes come back.
 */

export interface IntegrationMeasures {
	notes: number;
	withDoi: number;
	/** Hidden notes that some other note cites: their ghost exists. */
	cited: number;
	attached: number;
	attachedRight: number;
	wrong: { note: string; ghost: string }[];
	proposedRight: number;
	/** Ghosts proposed for a note they are not: the user reads them and says no. */
	proposalsWrong: number;
	missed: string[];
	/** For reading by hand: what the note and its ghosts say. Private. */
	missedDetail: { note: string; ghosts: string[] }[];
	/** Hidden notes nothing cites, wrongly attached to something. */
	uncitedAttached: number;
	duplicates: { paths: string[]; reason: string }[];
}

function build(inputs: NoteInput[], random: () => number): Corpus {
	const corpus = new Corpus(new GraphIndex(), { random });
	for (const input of inputs) corpus.readNote(input);
	for (const input of inputs) corpus.linkNote(input);
	return corpus;
}

const entryKey = (citer: WorkFile, reference: string): string => `${citer.note ?? ''}\u0000${reference}`;

function links(work: WorkFile): [string, string][] {
	return work.assertions.flatMap((a): [string, string][] => (a.predicate === 'cites' && counts(a) && a.reference && a.object?.startsWith(WORK_PREFIX) ? [[a.reference, a.object.slice(WORK_PREFIX.length)]] : []));
}

export function measureIntegration(files: { path: string; text: string }[], random: () => number): IntegrationMeasures {
	const inputs = noteInputs(files);
	const full = build(inputs, random);
	const hiddenIds = new Set<string>();
	const withDoi: NoteInput[] = [];
	for (const input of inputs) {
		const work = full.index.workOfNote(input.path);
		if (work?.external_ids.some((e) => e.scheme === 'doi' && counts(e))) {
			withDoi.push(input);
			hiddenIds.add(work.id);
		}
	}
	// Which entries designate which hidden note, when it is there.
	const truth = new Map<string, string>();
	for (const work of full.index.works.values()) {
		if (!work.note) continue;
		for (const [reference, target] of links(work)) if (hiddenIds.has(target)) truth.set(entryKey(work, reference), target);
	}

	const hidden = new Set(withDoi.map((i) => i.path));
	const corpus = build(inputs.filter((i) => !hidden.has(i.path)), random);
	const ghostsOf = new Map<string, Set<string>>();
	for (const work of corpus.index.works.values()) {
		if (!work.note) continue;
		for (const [reference, target] of links(work)) {
			const note = truth.get(entryKey(work, reference));
			if (note && !corpus.index.works.get(target)?.note) ghostsOf.set(note, new Set([...(ghostsOf.get(note) ?? []), target]));
		}
	}

	const out: IntegrationMeasures = { notes: inputs.length, withDoi: withDoi.length, cited: ghostsOf.size, attached: 0, attachedRight: 0, wrong: [], proposedRight: 0, proposalsWrong: 0, missed: [], missedDetail: [], uncitedAttached: 0, duplicates: [] };
	for (const input of withDoi) {
		const id = full.index.workOfNote(input.path)?.id ?? '';
		const expected = ghostsOf.get(id);
		corpus.attachments.length = 0;
		const work = corpus.readNote(input);
		const [attachment] = corpus.attachments;
		if (attachment) {
			out.attached++;
			if (expected?.has(attachment.work)) out.attachedRight++;
			else {
				out.wrong.push({ note: input.path, ghost: attachment.work });
				if (!expected) out.uncitedAttached++;
			}
			continue;
		}
		const candidates = ghostCandidates(corpus.index, work);
		out.proposalsWrong += candidates.filter((c) => !expected?.has(c.ghost.id)).length;
		if (!expected) continue;
		if (candidates.some((c) => expected.has(c.ghost.id))) out.proposedRight++;
		else {
			out.missed.push(input.path);
			const describe = (w: WorkFile | undefined) => ['author', 'issued', 'title', 'DOI'].map((k) => displayedText(w?.assertions ?? [], k)).join(' | ');
			out.missedDetail.push({ note: describe(work), ghosts: [...expected].map((g) => describe(corpus.index.works.get(g))) });
		}
	}

	const notes = [...full.index.works.values()].filter((w): w is WorkFile & { note: string } => Boolean(w.note));
	out.duplicates = findDuplicates(notes.map((w) => ({ path: w.note, work: vaultWorkOf(w) }))).map((g) => ({ paths: g.paths, reason: g.reason }));
	return out;
}

const share = (n: number, of: number): string => `${of === 0 ? '–' : ((100 * n) / of).toFixed(1)} %`;

export function integrationSection(m: IntegrationMeasures, duplicatesChecked: string): string {
	const found = m.attachedRight + m.proposedRight;
	return `## Ghost integration and duplicates

Command: \`npm run bench:references\`. The ${m.withDoi} notes of \`vault-copy/Documents\` with a DOI, of ${m.notes}, are hidden; the others are read, which makes the ghosts of what they cite; each hidden note then comes back, in turn. What a note's ghost is comes from the same entries linked when the note is present.

| Measure | Value | Criterion |
|---|---:|---|
| Hidden notes that another note cites, so that a ghost exists | ${m.cited} | |
| Attached automatically | ${m.attached} | |
| **Precision of the automatic attachment** | **${share(m.attachedRight, m.attached)}** (${m.wrong.length} wrong) | 100 % |
| Of the hidden notes with a ghost: attached | ${share(m.attachedRight, m.cited)} | |
| Of the hidden notes with a ghost: proposed to the user | ${share(m.proposedRight, m.cited)} | |
| **Found, automatic and proposed** | **${share(found, m.cited)}** (${m.missed.length} missed) | at least 95 % |
| Hidden notes nothing cites, attached to some ghost | ${m.uncitedAttached} | 0 |
| Ghosts proposed for a note they are not | ${m.proposalsWrong} | (only proposed) |

Duplicates among the notes: ${m.duplicates.length} groups (${m.duplicates.filter((d) => d.reason === 'doi').length} by DOI, ${m.duplicates.filter((d) => d.reason === 'title').length} by author, year and title). ${duplicatesChecked}

Limits: only notes with a DOI are hidden, as the criterion says; notes that come back in turn, in one order; the truth is the matching itself, so a wrong link when the note is present would count as right.
`;
}
