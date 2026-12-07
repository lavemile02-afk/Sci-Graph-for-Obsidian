# Benchmarks

Each section is rewritten by its command. Only aggregates reach this file.

## Reference engine: Hayagriva

Command: `node engine/measure.mjs` (Node v24.20.0, Hayagriva 0.10.1, styles b0114ef, locales 8bef426).

| Size | Bytes |
|---|---:|
| WebAssembly, raw | 2.01 MB |
| WebAssembly, gzip | 0.74 MB |
| JavaScript glue | 11.0 KB |
| APA style and en-US, fr-CA, fr-FR locales, raw | 177.2 KB |
| The same, gzip | 21.6 KB |
| **Added to `main.js`: engine alone (gzip + base64)** | **0.99 MB** |
| **Added to `main.js`: engine, APA and three locales** | **1.02 MB** |

| Time (median) | ms |
|---|---:|
| Cold start, in a new process: decompressing and compiling | 6.9 |
| Cold start: parsing the APA style and three locales | 31.7 |
| Cold start: the first reference | 8.0 |
| **Cold start, in all** | **46.5** |
| Formatting 1 reference | 0.82 |
| Formatting 100 references, as one list | 66.0 (0.66 per reference) |
| Formatting 1,000 references, as one list | 645 (0.65 per reference) |

**Fidelity against citeproc-js 2.4.63, the processor Zotero uses, on the same CSL-JSON (348 references rebuilt from the notes; criterion: at least 95 % identical).** It was run as a local measuring tool, outside this repository. Same in-text citation: 332 of 348.

| Result | References | Share |
|---|---:|---:|
| identical | 340 | 97.7 % |
| authors | 5 | 1.4 % |
| capitalization only | 3 | 0.9 % |

Comparison with the `Citation` property of 348 notes of the vault, rebuilt from their other properties (old keys, simple values, so less information than Zotero's CSL-JSON; the notes' French adaptation of the author list is brought back to APA's form before comparing).

| Result | References | Share |
|---|---:|---:|
| identical | 194 | 55.7 % |
| punctuation only | 69 | 19.8 % |
| title, container or locator | 42 | 12.1 % |
| capitalization only | 28 | 8.0 % |
| authors | 14 | 4.0 % |
| DOI or URL | 1 | 0.3 % |

Limits: times are from Node, one machine, unloaded; the size assumes the style and locales stay in `main.js`.

## Reference engine: against Zotero's APA (2026-11-10)

Commands: `node scripts/zotero-samples.mjs --groups <id>,<id>` (fetches two public Zotero group libraries, read only, and Zotero's own APA bibliography of a seeded sample of 100 items; data in a git-ignored folder), then `node scripts/zotero-compare.mjs`. The sample: 53 journal articles, 15 books, 12 chapters, 7 documents, 5 reports, 4 theses, 3 articles, 1 blog post; 27 in French; 35 with accented names, 19 with particles. Comparison on plain text, dashes, quotes and spaces normalized.

| Rendering | Identical (strict) | Identical (normalized) |
|---|---:|---:|
| Before the fixes, each item alone | 50 % | 58 % |
| **After the fixes, each item alone (as Zotero renders it): the criterion** | 88 % | **98 %** |
| After the fixes, the 100 items together (as the plugin renders works alike) | 74 % | 84 % |

Criterion of section 8: at least 95 %: met. The four fixes: a DOI kept in Zotero's Extra field (`note`, "DOI: 10…") read as the DOI, the landing URL then dropped (24 items); `(2016,)` of a year-only `document` or `webpage` (7); initials written without a space and an organization given as a family name with an empty given name, made as the plugin's own names (18); an apostrophe after a space (`Van ’T Hoff`) and a title ending with a colon (`):.`) (3). Tests drawn from these cases in `test/format.test.ts`. What remains: one item whose given names are wrong in the library (`DRichard`; Zotero writes `Dr.`, the engine `D.`; neither is right), and one DOI holding `<` and `>`, which Zotero writes `%3C` and `%3E`. Strict only: Zotero puts a narrow no-break space before `:`, `;` and `?` in French items. Rendered together, 14 items entered twice in the libraries get year letters (`2010a`, `2010b`): the plugin's rule for two works alike, not an error.

Limits: 100 items of two libraries of one field (wetland ecology), mostly journal articles; English locale only; each Zotero entry is a bibliography of one item, so year letters and the "et al." rule of the in-text form are not compared.
## Reference engine: in Obsidian

Command: `npm run obsidian-check`, Obsidian 1.14.4 on Windows 11, separate instance. Cold start 35.6 ms: compiling 1.5 ms, parsing the APA style and three locales 26.7 ms, first reference 7.4 ms. Limits: one machine, one run, an empty vault.

## Reference lists: reading, parser and matching

Command: `npm run bench:references` (the notes of `vault-copy/Documents`; the parser against `data/openalex-cache-benchmark.json`).

| Reading | Value | Criterion |
|---|---:|---|
| Notes, with a reference list | 350, 338 | |
| Entries | 50615 | |
| Entries with author and year | 95.6 % | at least 96.4 % |

| Parser, 6669 entries with a DOI known to OpenAlex | Right | Criterion |
|---|---:|---|
| First author's family name | 88.5 % | |
| Year, within one year of the catalogue's | 92.6 % (exact: 77.4 %) | |
| Title | 85.1 % | |
| **First author, year within one year, title (decision 35)** | **82.9 %** | at least 90 % |
| The same, among entries in an author-year form | 92.0 % | |
| The whole author list | 84.5 % | reported |
| Whole author list, year within one year, title | 79.6 % | reported |
| The same, exact year | 66.4 % | reported |
| Entries not in an author-year form, left out by the parser (decision 24) | 9.9 % | |
| The three together among the others, year within one year | 88.4 % | |
| Container (at least half of its words; abbreviated titles count as missed) | 60.7 % | |

| Matching | Value |
|---|---:|
| Works, of which ghost notes | 32234, 31884 |
| Entries linked, of which to a note | 48494, 3615 |
| Links to a note by DOI; by author, year and title | 1044; 2571 |
| Entries with proposals; not linked | 193; 1928 |
| Time for the corpus in Node; size of the work files | 17.0 s; 0.1 MB |

Precision of matching (criterion: 100 % on a sample checked by hand): not checked yet.

Limits: the catalogue's year may differ from the one a list gives (an online date); the rule for a right title is at least 80 % of the words of each title found in the other, and the catalogue is one source, sometimes wrong. Time without writing the files.
## Ghost store and snapshot

Command: `npm run bench:references`, the 350 notes of `vault-copy/Documents`, written to a real folder, on this computer's disk, in Node.

| On disk | Size |
|---|---:|
| `works/`: 350 files, nothing decided yet, so nothing but the ids | 0.08 MB |
| `ghosts/`, at first: nothing was edited, so nothing to keep | 0.00 MB |
| `ghosts/`, with 1,000 ghosts edited (1 KB of text, an abstract, a decision each) | 2.60 MB, about 2.7 KB per ghost |
| `cache/`: the snapshot of 350 works with their lists and 31884 ghosts, compressed | 9.87 MB |
| `entities/` | 0.16 MB |
| `episodes/` | 0.00 MB |
| `paths.json` | 0.02 MB |

| Time | ms |
|---|---:|
| Writing the works, the store, the entities and the episodes | 679 |
| Writing the snapshot | 1713 |
| Opening: reading `works/` and `ghosts/` | 266 |
| Opening: reading the snapshot, and the graph in memory | 2285 |
| Without the snapshot: reading every note again | 16597 |
| Saving one edit: writing one file of the store, with 1,000 ghosts edited | 8.4 |

The snapshot and reading every note again give the same ghosts, under the same ids: yes.

Limits: Node, one machine, unloaded; the edits are simulated. In Obsidian, see the next section.
## Parser: 100 misses classified by hand

Drawn at random among the 1,695 misses of the parser before this round of corrections, each read against what the catalogue says (2026-11-05). This section is written by hand.

| Cause | Misses | Fixed? |
|---|---:|---|
| Conversion of the PDF, or the list itself: entries cut in two or joined, damaged accents, glued words, DOIs cut at a line break (16), misspelled names (5) | 47 | No: not the parser's. The cut DOIs now identify nothing |
| Parser, on a style out of its scope: the year comes after the journal (Vancouver, Nature, Science, MDPI), decision 24 | 30 | Not parsed. It no longer gives wrong fields: authors and title are left out |
| Parser, on author-year styles | 11 | Yes |
| The benchmark's own comparison: `Kløve` against `Klove` | 2 | Yes |
| Catalogue: another year (online date, or simply wrong), a title shorter or longer, an author added | 10 | No: not the parser's |

A second sample of 50 of the misses left, in author-year styles, read after these corrections: about 14 were the parser's (7 of them a regression of this same round, then fixed). The rest are a misspelled name among many authors, or a list of authors or a title that differs from the catalogue's. The rule counts a whole list as wrong for one such name. After these corrections, the parser was not sampled again.

## The whole corpus in Obsidian

Command: `node scripts/test-vault.mjs --from vault-copy/Documents && npm run obsidian-check -- --corpus`: the 350 notes and the 6 of the test vault, without images, Obsidian 1.14.4, a separate instance, Windows 11.

| Measure | Value | Criterion |
|---|---:|---|
| First reading of the corpus: works, of 357 notes | 33,617 | |
| Snapshot on disk after the first reading, which waits 20 s by design | 38.8 s | |
| Blocks over 50 ms during the first reading | 2, the longest 147 ms | about 50 ms: **missed** |
| **Opening with the snapshot** (plugin disabled then enabled), 33,617 works | **2,806 ms**; 1,730 and 3,365 ms in two earlier runs | under 2 s, for 10,000 works, step 3 |
| Blocks over 50 ms during the opening | 1, the longest 109 ms | about 50 ms: **missed** |
| JavaScript heap of the window, Obsidian included, after the first reading | 338 MB | not measured alone |

Since `schema_version` 3 the snapshot holds every reference list, not only the ghosts, so opening reads more than before (1,277 ms and no block with the ghosts alone). Five earlier runs of the same opening, before the last fixes, took 1.8 to 2.0 s.

Limits: two runs, one machine, used at the same time for other work, so the spread is partly that; the plugin's own memory is not separated from Obsidian's (to measure at step 3, decision 38); the graph view does not exist yet, so the opening of step 3 will add to this; a block is what the browser's long-task observer reports, and which code makes the remaining ones was not found.

## Ghost integration and duplicates

Command: `npm run bench:references`. The 310 notes of `vault-copy/Documents` with a DOI, of 350, are hidden; the others are read, which makes the ghosts of what they cite; each hidden note then comes back, in turn. What a note's ghost is comes from the same entries linked when the note is present.

| Measure | Value | Criterion |
|---|---:|---|
| Hidden notes that another note cites, so that a ghost exists | 127 | |
| Attached automatically | 49 | |
| **Precision of the automatic attachment** | **100.0 %** (0 wrong) | 100 % |
| Of the hidden notes with a ghost: attached | 38.6 % | |
| Of the hidden notes with a ghost: proposed to the user | 59.8 % | |
| **Found, automatic and proposed** | **98.4 %** (2 missed) | at least 95 % |
| Hidden notes nothing cites, attached to some ghost | 0 | 0 |
| Ghosts proposed for a note they are not | 1 | (only proposed) |

Duplicates among the notes: 1 groups (0 by DOI, 1 by author, year and title). Not read by hand yet.

Limits: only notes with a DOI are hidden, as the criterion says; notes that come back in turn, in one order; the truth is the matching itself, so a wrong link when the note is present would count as right.
## Graph: where a frame goes, and what was done about it

Command: `SG_TEST_VAULT=SG-Perf-Vault node scripts/test-vault.mjs --from vault-copy/Documents`, then `node scripts/graph-perf.mjs [--uncapped] [--cpu 4] [--swiftshader] [--only baseline] [--growth] [--shots <prefix>] [--chrono <file>]`. Obsidian 1.14.4, a separate instance, Windows 11, RTX 3090, Ryzen 9 5900X, canvas 1876 × 992, WebGL. The corpus: 31,825 works, 45,908 citations, at 100 % on the slider. A trial is 12 s of one scripted camera, the same for all: half panning at the fit zoom, half zooming in by 8 and back, the layout restarted from the same places at alpha 0.3; three trials each. Written by hand from the command's output. Measured on 2026-11-09.

### Before any change (commit 5040deb), one variable removed at a time

Frames/s without the 60 Hz limit (`--uncapped`, which shows what is left over); mean of three trials, and the slowest 5 %. Under the 60 Hz limit, the same scenario was at 56.5 frames/s, slowest 5 % at 52.8.

| Removed | Computer as it is, mean | slowest 5 % | Processor slowed down 4 times, mean | slowest 5 % |
|---|---:|---:|---:|---:|
| Nothing | 138.1 | 102.8 | 19.6 | 13.8 |
| Layout stopped | 171.2 | 129.9 | 29.3 | 23.5 |
| Links (not computed, not drawn) | 177.4 | 153.1 | 27.5 | 21.5 |
| Links drawn, not moved | 177.3 | 153.9 | 27.8 | 21.6 |
| Arrowheads | 146.1 | 109.9 | 22.8 | 16.9 |
| Labels | 147.7 | 110.7 | 23.4 | 17.2 |
| Points (not updated, not drawn) | 312.6 | 178.6 | 44.5 | 27.7 |
| Points not updated | 189.6 | 121.3 | 31.4 | 21.5 |
| Points as plain squares (they have no outline; this is the nearest) | 134.7 | 99.4 | 20.9 | 14.5 |
| Half the resolution | 127.4 | 91.6 | 21.6 | 14.8 |

Time per frame, in JavaScript (same run, ms): points 2.3, links 1.2, labels 0.16, Pixi 2.9, of a whole frame of 6.8 (at 4 times slower: 11.8, 6.2, 1.2, 24.1, of 44.7). Taking in the positions of the layout: 0.36 ms per update (2.1 at 4 times slower); they arrive about 5 times a second (206 ms apart: a step of the layout at this size); copying them 0.2 ms. Drawn alone and waiting for the card, in ms, over 1.8 for an empty frame: points 4.4, links 3.1, labels 1.9, all together 5.1.

What it shows: the points cost most, in the computer rather than on the card (not updating them gains a third of what removing them gains, and half at 4 times slower). Links drawn but not moved cost as little as no links at all: the cost is rewriting their vertices. Labels are cheap. Half the resolution and plain squares gain nothing: the graphics card is not what limits. Arrowheads and labels gain more than their own 0.1 to 0.2 ms: the first trials of a run are slower, so these lines include some drift.

### What was done, from this

| Change | Why |
|---|---|
| Points in one `ParticleContainer`: one buffer, one draw call | points cost most |
| Points written only when one changes; the camera moves one matrix (a render group) | "not updated" gains a third |
| Links rewritten at each 3 % of zoom, then exactly when the camera stops; not at all when hidden | their cost is writing |
| A grid for what is under the pointer and for the labels | looking at 31,825 works on each pointer move |
| Not done: quality tiers on resolution or point shape | they gain nothing |
| Not done: culling of points and links | once in one buffer, all 31,825 points cost about 1 ms on this card, whether on screen or not, so culling could save only part of that; it was not measured on a weak card (in software graphics, the points alone take 18 ms) |
| Adaptive tiers, by frame time only: no arrowheads, then no links outside the notes, then no links but the hovered work's | activated by 6 frames in a row over 22 ms; off when the mean is under 18 ms for 1.5 s, longer if it had to come back; a last full image after the motion |

### After

The same scenario, on the same computer. **Criterion: at least 50 frames/s with 30,000 works.**

| Profile | Frames/s, mean | Slowest 5 % | Frame, JS ms | Tier |
|---|---:|---:|---:|---|
| **Computer as it is, 60 Hz** | **60.0** | **59.5** | 2.4 | 0, except a short while at the very start of the first trial |
| Without the 60 Hz limit | 2,221 | 362 | 0.3 | 0 (see limits) |
| Processor 4 times slower, 60 Hz | 42.6 (17.8, 55.1, 54.8) | 26.2 | 8.9 | up to 3 |
| Processor 4 times slower, no limit | 517 | 76.5 | 1.5 | 0 |
| Graphics in software (SwiftShader), 60 Hz | 27.2 | 19.6 | 1.2 | up to 3 |

| Adding about 31,400 works, three runs | Value | Before | Criterion |
|---|---|---|---|
| Time | 7.9 s, 7.9 s, 7.9 s | 15.8 s, 206 s, 370 s | under 20 s |
| Frames/s, mean; slowest 5 % | 60.0; 55.9, 55.9, 56.2 | 34 to 55; 21 to 41 | at least 30 |
| Longest gap | 24 to 26 ms; no block over 50 ms | 36 to 135 ms; up to 409 blocks | |
| Largest move in one frame, of 500 works fully shown | 16 px, 99th percentile 11 px | 41, 241, 83 px | no sudden move |

**No visible difference below the threshold**: both builds at 3,189 works from fixed places, the canvas alone at 1876 × 1001, labels hidden (their rule changed on purpose). Far 89 pixels differ (0.005 %, at most 7 levels of 255), near 201 (0.011 %, at most 2), a work hovered 192 (0.010 %, at most 3).

Timeline, on the corpus: at 3,189 works, 10,019 wide and 4,066 high (ratio 2.46); at 31,825 works, 31,777 wide and 12,844 high (2.47). No work outside the column of its year, nor beyond the height, in either (59 columns at 31,825 works).

Limits: one computer, used at the same time for other work, so the first trial of a run is often slower. Without the 60 Hz limit the camera alone asks for nearly nothing, so the very high numbers say what is left, not what one sees. "4 times slower" slows the processor only; software graphics is a much slower card than any real one, the worst case. The 2.9-second stall in the first trial at 4 times slower, which gives its 17.8 frames/s, was not explained. The difference between builds with a work hovered was 13.8 % of pixels in an earlier run where the fading had not ended; with it ended, 0.010 %.

## Graph: fluidity, opening, memory

Command: `node scripts/test-vault.mjs --from vault-copy/Documents`, then `node scripts/obsidian-check.mjs --corpus --graph`, in a separate instance of Obsidian 1.14.4 (357 notes, 32,135 works, of which 31,863 pass the default filters).

| Measure | Value | Criterion |
|---|---|---|
| Opening the view, first works drawn, about 3,000 works | 558 ms; one block of 59 ms | under 2 s; blocks under 50 ms |
| Opening again with cached positions, 10,000 works | 470 to 525 ms; no block | under 2 s; blocks under 50 ms |
| Starting the plugin from the snapshot, 32,135 works | 2.05 s; one block of 70 ms | (decision 38) |
| During the layout, about 3,000 works | 60 frames/s, longest gap 17 ms, no block | 55 frames/s; blocks under 50 ms |
| During the whole layout restarted, 10,000 works | 60 frames/s, longest gap 20 ms, no block | 55 frames/s; blocks under 50 ms |
| Images of the moving layout at 10,000 works | 26 to 29 per second | none: positions arrive as the worker computes them |
| Adding about 31,400 works, from the folder alone to all | 7.9 s; 53 frames/s on average; 38 at the slowest 5 %; longest gap 37 ms; no block (this command follows 500 works on every frame; `graph-perf` gives 60 and 56 without that) | at least 30 frames/s, under 20 s, continuous motion: met |
| Motion of the works during that addition | see "Graph: where a frame goes": largest move 16 pixels among works fully shown; this command's 137 pixels is a work coming back, still invisible | no jump: met |
| Birth of a new work | median 39 units from a visible neighbor, at most 66; none without a neighbor | near a neighbor |
| At rest | 0 frames | 0 frames |
| Memory (Obsidian's heap after collection) | plugin 111 MB, of which the corpus; the graph view 39 MB more, with 10,000 works | reported |
| `main.js` | 1.85 MB, of which the engine 1.02 MB | reported |

Limits: frames per second are those of the display loop: what the window can draw while the layout runs, not how often positions arrive, given apart. A window covered by others does not draw: the instance is started with background throttling off. Measured on one computer, with the owner's Obsidian open beside it.

## Catalogues: requests, cost, undo

Command: `node --max-old-space-size=4000 scripts/bench-catalogues.mjs`. 350 notes of `vault-copy/`, 32233 works from their reference lists. OpenAlex is answered from `data/openalex-cache-benchmark.json`, at its real price per request; Crossref's data are not cached, so it answers empty records, which count requests only.

| Action | Asked about | Requests | Cost (USD) | Share of the free daily budget (0.10) | Statements added | Works created | Time here (s) |
|---|---:|---:|---:|---:|---:|---:|---:|
| References of the notes, and the works they cite | 310 | 318 | 0.0278 | 28 % | 65675 | 2033 | 3.0 |
| Works citing the notes | 312 | 423 | 0.0423 | 42 % | 140950 | 17586 | 4.4 |
| Details of one work (a lookup) | 1 | 2 | 0.0000 | 0 % | 1 | 0 | 0.0 |
| Metadata from Crossref (free) | 24360 | 488 | 0.0000 | 0 % | 24346 | 0 | 1.8 |
| **All of it** | | | **0.0701** | **70 %** | | | |

Criterion (section 8): within the free daily budget without a key: **met**. At the rate kept (9 requests a second), and Crossref's public pool at one a second, these requests take about 595 s of waiting. What the catalogues answered weighs 21.0 MB before compression.

Undoing every episode: 0 statements left, 0 works added left, 0 works of the notes lost: **everything added is gone, and nothing else**. Tests: `test/catalogues.test.ts`. Before the undoing, the catalogues' identifiers had shown 216 copies of a work among the ghosts, merged (decision 49); the plugin reads the notes again after an undoing, which brings those back.

Limits: the cache dates from an earlier listing, so the citing lists are those of that time; live, a work added since costs one list request more. Requests a real run repeats after a refusal are not counted.

## Catalogues: a real run on the corpus, kept as it comes (2026-11-10)

Command: `node scripts/test-vault.mjs --from vault-copy/Documents` with `SG_TEST_VAULT` set to another name, then `node scripts/obsidian-check.mjs --corpus --live`. Every action goes through its command and **Start**, with the real OpenAlex and Crossref, without an API key, on the network's free daily budget. The owner's check had found that **Get the references** kept nothing; this run found why, and the run was taken up again after each fix, on the same vault, as a user would.

| Action | Requests | Cost (USD) | Records kept | Statements | Works created | Time (s) | How it ended |
|---|---:|---:|---:|---:|---:|---:|---|
| References, first run | 241 | 0.0240 | 14508 | 86076 | 3061 | 77 | OpenAlex answered 400 on a list of DOIs from reference lists. Before the fix, this lost everything; now 48 parts were on disk |
| References, taken up again (2 notes, then the DOIs left) | 4 + 20 | 0.0013 | 138 | 1156 | 38 | 7 | Done; nothing asked twice |
| Works citing the notes, first run | 12 | 0.0011 | 753 | 3618 | 480 | 5 | OpenAlex answered 401: "API key required for cursor paging" |
| Works citing the notes, by page number | 461 | 0.0461 | 44399 | 208339 | 27020 | 204 | Done, 300 notes |
| Crossref, first run | 237 | free | 10952 | 131432 | 0 | 402 | Done |
| Crossref, after the citing works (25,796 works with a DOI) | about 70 | free | 3315 | 38154 | 0 | 101 | Crossref refused for a minute; what came is kept |

In all, 0.073 USD of the 0.10 free daily budget, close to the benchmark above (0.070): references 0.025 against 0.028, citing works 0.047 against 0.042 (works citing the notes since the earlier listing). Three requests made by hand to find the causes cost 0.0003 USD more.

What the run showed, and what was done:

- **A batch kept nothing** (the owner's report): it held every answer in memory until its end, and an error other than a refusal or the network was thrown out of the whole session, while the state "already asked" had been changed in memory. Answers are now written by parts, each laid and written in the episode's file before the state says it was asked.
- **400**: a list of DOIs taken from reference lists. A DOI holding a sign of the filters (`,`, `|`, `+`, quotes…) is now asked alone, by a lookup, which is free; a list refused as a bad request is asked again in halves. Taken up again, the DOIs left were checked without a 400.
- **401**: without an API key, OpenAlex now refuses cursor paging past the first page. The works citing a note are listed by page number (up to 10,000 a note).
- **Crossref** refused requests for about a minute after some 300 in the hour, at about one a second. The session stopped, kept what came, and goes on when run again.
- **Two notes offered again**: OpenAlex writes their DOI otherwise than the note does. A note is now said asked by the DOI asked.

Review, a sample of 20 statements, **Undo** (18 s, the notes read again), **Restore** (under 1 s), the four tabs of suggestions and a restart all gave what `CHECKLIST.md` says. Opening the plugin on this corpus, with every catalogue's answer (62,326 works), takes about 6 s; Obsidian stays responsive, with no block over 71 ms. The snapshot held every part, so none was laid again; looking for parts to lay took 0.7 to 0.9 s. The rest is the size of the snapshot. Criterion of section 8 (opening under 2 s) is for 10,000 works; at 62,000 it is a point for the finishing pass.

Limits: one run, on one day; OpenAlex's and Crossref's limits change without notice, as the 401 shows. Which DOI drew the 400 was not isolated: the fix covers both the signs that break a filter and any other cause.

## Timeline: settling after a change of style (2026-11-10)

Command: `node scripts/graph-perf.mjs --chrono <file.png> --percent 100` (corpus vault, 31,878 works, a fresh start of Obsidian; the default layout, then Chronological with its saved places forgotten). "Settled" is the last update of the layout that still moved; "off the timeline" counts works above or below its height.

| | Settled | Works off the timeline, and for how long | At rest: outside their column, beyond the height |
|---|---:|---|---:|
| Before | 43.3 s | about 3,000 for 14 s (2,341 at 11 s) | 0, 0 |
| After | 13.2 s | 2,685 at 0.3 s, 57 at 2.1 s, none from 2.7 s | 0, 0 |

What changed: a work outside its column goes to its place in 15 steps, in a straight line; the cap on the speed of the first steps (decision 55) no longer applies to it, which is what kept it crawling across the axis for 60 steps; the timeline's force comes after that cap, so a work held in its column stays there. The layout cools faster in this style (alpha decay 0.05 instead of 0.0228), and its repulsion is approximated more coarsely (theta 1.5 instead of 0.9): it took two thirds of a step and barely counts across a column. In Node, without Obsidian, 3,000 works: 187 steps, 3.2 s, before; 103 steps, 1.7 s, after; 31,871 works: 213 steps at 269 ms, after: 106 at 175 ms.

Limits: one run each. At 31,000 works a step takes about 175 ms, so the 15 steps of the way in take 2.7 s on screen; in a small graph, a quarter of a second. The look at rest was compared by its measures (columns, box), not by a screenshot side by side.
## Night 2026-11-29: map density

Why the map recomputed on 2026-11-29 (51,286 works) is one dense mass. Same recipe as the reference (potion b, UMAP cosine 15 / 0.05, prototype render) on a backup of SG-Test-Vault: `export.py vault <vault> export-now` and `... export-abs --ghost-abstracts`, then `density.py <folder> out/owner/vec/ids.json out/owner/maps/potion_b.npy [ids of D] [plugin positions.tsv ...]`; `scripts/map-filters.ts` runs the plugin's own `mapWorks` on the vault.

**Measures.** Positions scaled to unit RMS radius about their centroid; 90 % area = the disk about the centroid holding 90 % of the points; occupied = share of its 0.04 cells holding a point; 15-NN = mean distance to the 15 nearest points on the map.

| Map | Works | Occupied | 15-NN |
|---|---|---|---|
| R reference (prototype) | 31,745 | 0.634 | 0.0156 |
| old plugin map (the one the owner likes) | 31,745 | 0.622 | 0.0153 |
| A all works, ghosts by title | 51,306 | 0.762 | 0.0120 |
| B reference ids (31,534 left), with abstracts | 31,534 | 0.675 | 0.0161 |
| C all works, with abstracts | 51,306 | 0.646 | 0.0121 |
| plugin map of 2026-11-29 | 51,286 | 0.690 | 0.0123 |
| D "citing works" off, with abstracts | 33,698 | 0.688 | 0.0154 |

**Neither number follows the eye alone.** Occupied does not rank C above R; 15-NN mostly follows the number of works. The verdict rests on the images, one UMAP run each (seed 42).

**Seen.** R: open, many separated lobes. C: one dense mass, as in the plugin's new map. A: compact mass, a few satellites. B: two halves with gaps, satellites apart; less open than R. D: two groups, lobes and satellites apart; the closest to R. Strings show in all of them with the prototype's bundling.

**Reading.** Mainly the count; abstracts add some merging (B against R). Not a clean separation.

**Saved filters.** The map run applies them (`mapCommand.ts` gives `graphState.filters` to `mapWorks`, which calls `buildWorkGraph`). They remove nothing here: 51,325 of 51,325 pass (51,289 after the publication types), because `citingWorks` is true. Of the 19,772 works not in the reference, 17,586 are there only through it; with it off the map would hold 33,703 works. Title-only ghosts: 33,435, of which 24,809 cited by a single work (24,796 on the map), 5,467 by none.

## Map lab: which measures follow the owner's eye (2026-11-29)

`scripts/map-lab.mjs`, eight maps of the owner's corpus, drawn alike, rated blind by the owner from 1 to 5 (one rating each). Spearman of each measure (`src/analysis/mapMeasures.ts`) with the ratings; in brackets its range when one map is left out. With 8 points this is a sanity check, not statistics.

| Map | Works | Rating, word | Overlapped pixels | Hidden points | Region gap | Trust@10 | Evenness |
|---|---|---|---|---|---|---|---|
| min_dist 0.8 | 50,845 | 4 readable | 0.23 | 0.40 | 1.5 | 0.750 | 0.64 |
| favourite (SG-Map-Old) | 31,745 | 4 readable | 0.36 | 0.62 | 5.1 | 0.813 | 0.99 |
| candidate 1 | 33,699 | 4 dense | 0.42 | 0.68 | 2.0 | 0.828 | 0.95 |
| spread 2, min_dist 0.5 | 50,845 | 3 readable | 0.39 | 0.61 | 4.5 | 0.783 | 0.68 |
| min_dist 0.3 | 50,845 | 3 readable | 0.39 | 0.61 | 3.4 | 0.781 | 0.68 |
| dense map of the night | 51,286 | 3 dense | 0.44 | 0.70 | 10.5 | 0.809 | 0.87 |
| min_dist 0.05 (today) | 50,845 | 2 dense | 0.50 | 0.76 | 4.7 | 0.807 | 0.87 |
| candidate 2 (recomputed) | 26,053 | 1 compact | 0.51 | 0.76 | 1.4 | 0.826 | 0.67 |

| Measure | Spearman | Verdict |
|---|---|---|
| overlapped pixels | -0.80 (-0.95 to -0.69) | **kept**: less overlap, better rating |
| hidden points | -0.63 (-0.73 to -0.46) | follows weakly; reported beside overlap |
| touching pairs | -0.34 (-0.85 to -0.19) | does not follow (one map carries it) |
| density evenness | 0.30 (0.07 to 0.73) | does not follow |
| region gap | 0.08 (-0.42 to 0.26) | does not follow |
| trust@10 | -0.05 (-0.43 to 0.23) | does not follow; still reported as local fidelity |
| number of works | -0.01 (-0.62 to 0.18) | does not follow |

The two nearest maps (min_dist 0.05 today and the night's dense map) were rated 2 and 3: read a one-point difference as noise.

**100,000 synthetic works added** (150,845): neighbours 82 s, UMAP 264 s, regions 9 s, 9 GB at peak in Node (3.5 GB at 50,845); not tried in Obsidian.

## Map: what is known of citing works (2026-11-29, step 3.1)

`scripts/citing-measure.ts` on `SG-Map-Lab` (no network). The map's works, by why they are on it:

| | Only through "citing works" | Cited ghosts | Notes |
|---|---|---|---|
| Works | 17,147 | 33,343 | 357 |
| Abstract (OpenAlex + Semantic Scholar) | 12,033 (11,195 + 838) | 5,394 (5,095 + 300) | 258 (245 + 13) |
| DOI | 15,982 | 7,596 | 315 |
| OpenAlex id | 17,147 | 8,015 | 319 |
| Topics | 16,702 | 7,881 | 314 |
| Keywords | 0 | 0 | 0 |
| Title and abstract under 25 words | 5,072 | 27,654 | 98 (vectors from passages) |
| 25 to 59 words | 312 | 535 | 6 |
| 60 words or more | 11,763 | 5,154 | 253 |
| Linked to 1 note | 13,887 | 26,550 | 11 |
| Linked to 2 notes | 1,790 | 3,082 | 8 |
| Linked to 3 notes or more | 1,470 | 3,711 | 313 |

- The abstracts pass of 2026-11-22 did reach the citing works. Of the 5,114 without an abstract, all were asked of OpenAlex, 4,751 of Semantic Scholar too (362 have no DOI, 1 was not asked): asking again would bring little.
- By publisher (DOI prefix), without abstract: 10.1007 (Springer) 2,059 of 2,656, 10.1016 (Elsevier) 1,920 of 3,421, together 78 % of them. By type: book chapters 922 of 1,357, articles 3,571 of 13,460. Likely cause: these publishers give no abstract to the open catalogues.
- Most title-only works are not citing works: 25,328 cited ghosts have no OpenAlex id (reference-list entries).
- Reference lists: citing records keep only the notes cited (`CITING_SELECT` has no `referenced_works`). 20,816 works cite a note: 417 requests of 50 (0.042 USD, 42 % of the free day).
- Sample of 200 of them (4 requests, nothing written): 65.9 references each on average, 13.5 to works the index knows by OpenAlex id (median 9; 165 of 198 have 3 or more). Laid as citations, as the catalogue lays references, this would bring the graph's 85,003 citations to about 330,000 (estimate), change "cited by" counts and let citing works count as cited. Not fetched: waiting for the owner.

### Reference lists of the citing works (step 3.2, 2026-11-29)

`scripts/citing-references.mjs`: 417 OpenAlex requests (free budget, 0.023 USD left that day), 20,816 works asked, 479 not answered, 1,726,523 references. Kept in `SG-Map-Lab/.sci-graph/lab/citing-references.jsonl`, which the plugin does not read: the graph has not changed.

| Where the references lead | References |
|---|---|
| Notes (links the graph has) | 32,703 |
| Ghosts cited by a note | 209,022 (18,094 works have one or more, 14,404 have three or more; 6,985 ghosts reached) |
| Other known works (citing works no note cites) | 70,636 |
| Works not in the graph | 1,414,162 |

Owner (2026-11-29): links to ghosts already on the graph should show; no new point for a work not in the graph (no depth 2). To judge on the trial maps of step 4. Limit: only 8,015 of the 33,343 cited ghosts have an OpenAlex id, so the others can receive no such link.

## Map: strings by priority and zoom (2026-11-29, step 4c trial, not merged)

`SG-Map-Lab` (50,845 works), 280,777 links of the citing works from `catalogues/citing-references/` (format-v1 10), RTX 3090 desktop (an average laptop not measured). Pool of 56,000 strings; 8,000 drawn at the fitted view, 20,000 at ×2, all at ×4, and from ×8 up to 4,000 more for the works on screen.

| | Before (main) | Trial |
|---|---|---|
| Strings, `bundles.bin` | 15,000, 0.8 MB | 56,000, 3.1 MB |
| Missing file rebuilt, strings shown after | 5 s | 14 s |
| Grey (string) pixels, fitted view | 4.3 % | 2.7 % (4,000: 1.9 %; 15,000: 3.7 %) |
| Grey pixels at ×4 | 30 % | **57 %** |
| Pan frames/s, mean (slowest 5 %) at ×1 / ×4 / ×16 | 60 (59) / 60 (59) / 60 (59) | 60 (57) / 60 (49) / 58 (54) |
| Zooming ×1 to ×16 and back | 60 (59) | 60 (56) |
| Longest block while first reaching ×2, ×4, ×8, ×16 | 53, 60, 287, 108 ms | 312, 243, 224, 169 ms |
| First selection without a close zoom before | - | longest block 308 ms |

The blocks of the trial are one-off: a step's lines are tessellated when first seen, and the links are ordered on the main thread at the first need (and again after the graph is read anew: not measured).

**Owner's tuning** (same day): 15,000 strings at the fitted view, 20,000 at ×4, the pool from ×8 (the works on screen fade in from ×4); works reached by the links only drawn are lit and ringed. Grey pixels, before / trial: ×1 4.3 / 3.7 %, ×2 14.7 / 13.4 %, ×4 30.0 / 32.0 %, ×8 17.9 / 61.1 %, ×16 1.8 / 43.1 %. Frames while panning 58 to 60; longest block while first reaching a zoom 0.16 to 0.42 s.

**Ordering in the worker, and the request** (same day, `482de46`): the links are ordered in the map worker, for the computation and for the view. First selection once the start-up work is over: 2 long tasks, longest 85 ms; none at the second, and none after a corpus change. While the plugin still writes its index files after the start, tasks up to 0.28 s remain, from that work for most of the sampled time. Strings rebuilt 12 to 13 s after the Map shows without `bundles.bin`. The command "Get the reference lists of the citing works" was run on the lab vault: nothing left to ask there, no request sent; the request itself is covered by a test with a fake server.

## Reading list: ranking (2026-11-29)

`scripts/reading-list-lab.ts` on `SG-Map-Lab` (reads only, Node, no network). Publications without a note linked to a note: 50,490; cited by notes 33,343, citing notes 20,374, both 3,227; score 3 or more 5,186, 10 or more 653. Time: graph 324 ms, ranking 83 to 98 ms (five runs); not measured in Obsidian.

In Obsidian (`scripts/reading-list-e2e.mjs`), from the command to the first rows, the graph opening at the same time: 3.5 to 4.2 s; export of 100 rows 0.6 to 0.7 s. After an export and a restart: the same works, notes and citations, the note is no work.

Owner chose the raw count. Variant tried, not in the plugin: the "cites" side times min(1, sqrt(55 / length of the work's reference list)), 55 being the median length; 421 citing works have no known list and keep their count. Top 100 mostly cited / mostly citing: raw 68 / 30, variant 72 / 26. Five of the raw top 30 leave the variant's (two books of Craft, ranks 5 and 23, go to 73 and 154).

## Night 2026-11-30: speed on an average laptop (branch night-perf, not merged)

`node scripts/perf.mjs <vault> 4` (CPU throttled x4 as a stand-in for a laptop processor; the integrated GPU, 4 cores and 8 GB are not emulated; Ryzen 9 5900X, RTX 3090). Large vault: 357 notes, 51,325 works. Before: `main` 8ef2ad8, 3 runs. After: 1 run.

| | before | after |
|---|---|---|
| layout ready to plugin ready | 22.2 s | 15.7 s |
| longest task at first opening, Citations / Map | 1,253 / 1,325 ms | 232 / 681 ms |
| a word changed in a note, graph open: busy 0-10 s / 10-50 s | 8.5 / 24.7 s | 0.18 / 0.03 s |
| the same, no view | 0.08 / 15.9 s | 0.05 / 0.01 s |
| a title changed, no view: busy 10-50 s | 14.6 s | 8.8 s (the snapshot) |
| rest, 30 s with a view: callbacks fired / main thread busy | ~1,740 / 1.2-1.4 s | ~25 / 0.01-0.4 s |
| JS heap settled / Map open | 719 / 1,034 MB | 345 / 665 MB |
| private memory, all processes, Map open | 1,900 MB | 1,480 MB |

Not improved: drawing a view again (Citations about 4.5 s, Map 5.5 s at x4: `buildWorkGraph`, `relevanceOrder`, `citingLinks` on the window's thread), a real change of a work (the graph is built again and the snapshot written, 9 s busy in slices), main.js (2.5 MB, of which the reference engine 41 % and pixi 22 %). Not measured: first computation of vectors and map at x4; any real laptop.

Map zoom, large vault: **43 -> 30 frames/s at x4** (repeated; pan unchanged; ordinary vault 57 -> 55), **57 -> 57 at full speed** (both builds). Cause not isolated: not the Pixi ticker, and the figure does not follow the commits (29, 39, 30 for three successive ones), the same functions running slower per call. To check on the real laptop before judging. At full speed the first drawing of the Map takes 1.6 s against 1.2 s (the strings are smoothed in slices).

## 2026-11-30: opening a graph again (branch speed-open, not merged)

Large vault (357 notes, 51,325 works), processor throttled x4 (Ryzen 9 5900X, RTX 3090), time from the command to the works on screen, one pass of each build, same vault copy.

| | before | after |
|---|---|---|
| Map, first opening / again | 6.0 / 5.3-5.7 s | 2.6 / 2.0-2.9 s |
| Default graph, first opening / again | 5.2-5.5 / 5.0-5.3 s | 2.1 / 1.6-1.7 s |
| Default graph, layout at rest | 48-56 s | 49-59 s (within the spread) |
| JS heap with no graph open | 366 MB | 401 MB (the graph kept) |

Made by: the works of the core counted with marks instead of a set per work (`relevance.ts`, same scores, tested against the plain formula); no text made per reference in `citingLinks`; the graph and its order (`graphData.ts`), the citing works' links and the smoothed strings kept until the corpus or their files change.

Left: a block of 0.5-0.8 s when the points are made; a real change of a work still builds the graph again and writes the snapshot (about 9 s in slices); an open graph keeps a work's former title until it is opened again (as before this branch).

## 2026-11-30: after a title is changed (branch speed-edit, not merged)

`node scripts/perf.mjs <vault> 4 --only-edits`, large vault (357 notes, 51,325 works), processor throttled x4 (Ryzen 9 5900X, RTX 3090), main thread busy after one title changed, median of 3 runs. Before: `main` 7139c6b.

| | before, 0-10 s / 10-50 s | after, 0-10 s / 10-50 s |
|---|---|---|
| Default graph open | 2.0 / 9.6 s | 2.6 / 2.8 s |
| Map open | 6.2 / 14.8 s | 5.4 / 3.0 s |
| no view | 0.09 / 11.3 s | 0.08 / 2.6 s |
| longest task, 10-50 s (graph / Map / none) | 442 / 646 / 586 ms | 63 / 111 / 133 ms |

Made by: the snapshot compressed in a worker (`workers/gzipRunner.ts`; compression on the window's thread was most of its cost) and no longer through Blobs; a displayed value found without building and sorting a list; labels stop at the third author; `resolve` makes nothing for a work that is not redirected; the Map's count of works to update shares the views' graph instead of building its own. A graph left open now shows the new title or year.

The throttling does not slow workers: on a real laptop the compression runs at that laptop's speed, on another core. Default graph, 0-10 s: **0.5 s more than before** (measured twice); building the graph alone is not slower (Node: 263/256 ms before, 218/238 ms after), so it is probably the redraw that shows the new title, not isolated. The first edit of a session costs more than the next ones (6 s and 9.5 s before the median in one session).

main.js: 2,525,046 -> 2,526,743 bytes, no reduction made: reference engine 1.03 MB (WebAssembly already built for size, gzip and base64), pixi.js 563 KB, own code 501 KB. A denser encoding would save about 65 KB with a decoder of our own; leaving out pixi's fallback renderers would remove a function.

## Sending and receiving works (2026-12-05, branch `send`)

A copy of SG-Test-Vault (357 notes, no images, no vectors in the package) received into an empty vault, Ryzen 9 5900X; `scripts/send-e2e.mjs` checks the behaviour on two small vaults.

| works | package | send, writing | receive, preview | receive | longest block while receiving |
|---:|---:|---:|---:|---:|---:|
| 20 | 2.8 MB | 1 s or less | 0.5 s | 19 s | 92 ms |
| 357 | 22.4 MB (71.1 MB before compression) | 3.7 s | 4.6 s | 48 s (10,873 extraction values anchored, 7 left out) | 282 ms |

The first run froze the window for good. `quoteMatch.ts` `fold` read the end of the string it was building at every space, which copies it: one search took 0.1 s on 100,000 characters, 7.7 s on 400,000 and 106 s on 1,600,000. The last character is now kept apart (0.04 s, 0.17 s, 0.42 s) and each stretch of a work's text is folded once for all its quotes (`quoteFinder`). The flaw also slowed re-anchoring after a note changed.

main.js: 2,531,656 -> 2,564,737 bytes.
