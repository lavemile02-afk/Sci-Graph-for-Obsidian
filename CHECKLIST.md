# On-screen checks

What `npm run obsidian-check` already runs, in a separate instance of Obsidian (port 9333, a copy of the test vault): the plugin loading; the work sheet, its empty text and its narrow layout; the files written in `.sci-graph/`; one work per note, ids and renames; the margin buttons in both views; the reference engine; ghost notes and their view; attaching, merging and splitting works; migration and import; the graph (opening, positions kept, the slider, hover text, every mouse gesture, the right-click menu, the budget line, search hover, **New group**, the chronological style, a detached window, the idle animation); the Map (vectors, recompute, previous map, undo); catalogues with answers made up by the script (write failure, **Stop**, network gone, resume, restart, review, undo). With `--live` it also asks OpenAlex for real; with `--corpus` and `--graph` it runs the corpus vault and the measures.

Legend: `[x] (obsidian-check)` is proved by that script. `[x] (live)` was driven in a real Obsidian through the debugging port on 2026-12-07, on a copy of the 51,325-work lab vault or of a small test vault, and the screenshot was looked at. `[x] (unit test)` is covered by a test in `test/`, not seen on screen. `[ ]` is not verified, with the reason.

To prepare: `npm run build && npm run test-vault`, then open the printed folder as a vault in Obsidian (Open another vault, Open folder as vault) and choose to trust it. Settings, Community plugins: enable **Sci-Graph**. The corpus vault is `node scripts/test-vault.mjs --from vault-copy/Documents`.

Scripts that drive the whole flow (all passed on 2026-12-07): `node scripts/map-e2e.mjs`, `node scripts/reading-list-e2e.mjs`, `node scripts/send-e2e.mjs`.

## Opening

- [x] (live) On a first install (no `data.json`) the **Welcome to Sci-Graph** window opens by itself, its folder list closed; a second load of the plugin does not show it.
- [x] (live) The window says what the plugin does and that the catalogues exist, and has two buttons: **Open the work graph** (opens the graph, closes the window) and **Close**.
- [x] (live) Settings, **Literature notes**: the field suggests the vault's folders, and takes a query (`tag:paper`) as typed.
- [x] (live) In the Map, lowering **Visible works** removes the bundled strings of the works hidden, shortly after the slider rests; raising it brings them back.
- [x] (live) A region none of whose works is shown has no name.
- [x] (live) While the idle animation plays, the region names fade almost out; the click that stops it brings them back.
- [x] (live) Settings, Vectors: when the map was made with another model than **Model for the map**, a row says so and its **Recompute the map** button does it; otherwise (or without a map) the row is hidden.
- [x] (obsidian-check) The command "Sci-Graph: Show the getting-started guide" shows the window again.
- [x] (live) No error notice appears when the plugin is enabled.
- [x] (live) The ribbon has "Open the work sheet", "Open the work graph" and "Search the corpus". The first opens a single **Work sheet** tab in the right sidebar.
- [x] (live) With no note open, the sheet says "No work to show yet.", centered and in the muted text color.
- [x] (live) The command "Sci-Graph: Open the work sheet" brings back the same tab (still one tab after a second run).
- [x] (live) An empty vault gives no error and "No work to show yet."; the Map shows the guide to a first map (below).
- [x] (live) Without a map, the Map shows **Your map in three steps**: the notes counted (with a word when the whole vault is read), **Open the model settings** (the settings open at the model's row, outlined), then **Build the map**, available once the model is there. The download shows a bar in the settings, in its notice and in the guide; building shows its progress in the guide, which gives way to the map.
- [x] (live) With no notes found, the first step says so and offers **Choose the folder**; light and dark theme.
- [x] (live) A `data.json` holding removed settings and a saved style `default` opens with no notice and no error; the graph opens on the Map.

## Work sheet and margin buttons

- [x] (live) Open `Documents/CSL keys, 2003`: "Price, 2003", each value with its source, "References (1)". Values of a source not established are in italics.
- [x] (live) The entry reads "Linked", and clicking its label opens the cited note.
- [x] (live) `Documents/Old French keys, 2001`: `title`, `author`, `issued` come from `Titre`, `Auteurs`, `Annee`; "Cited in the vault by (1)".
- [x] (live) `Documents/No frontmatter`: no error; its entry is a ghost.
- [x] (live) `Documents/Property as a string, 2010`: `author` ("Roy, V.") and `issued` are read.
- [x] (live) `Documents/Damaged DOI, 2015`: the note gets no DOI; its entry is linked, without a damaged DOI.
- [x] (live) "Cited by 75 (OpenAlex, 2026-12)" is a separate line under the table, not a row. A value said by several sources stays on one line ("Note, OpenAlex"); in a narrow sidebar the layout is checked at 260 px (obsidian-check).
- [x] (live) A button stands before each entry: link icon for a linked work, ghost icon for a ghost, broken link for none; the link icon shows well in the light theme and the dark one.
- [x] (live) The question-mark icon of a proposed link: a note whose reference "Smith (2015). Peat carbon dynamics." fits two notes (same title and year, authors Smith, J. and Smith, K.) shows an orange question mark in the margin; the sheet reads "Proposed"; the menu offers **Link to Smith, 2015** twice (one per candidate), **Choose another work** and **Reject**.
- [x] (live) Left click on a linked entry opens the note; on a ghost, the ghost view opens and the sheet shows it.
- [x] (live) Right click: **Open**, **Choose another work**, **Reject**. After **Reject** the entry reads "Not linked"; it stays so after a restart, and after deleting `cache/` and reloading (the rejection is kept in the work's file under `works/`).
- [x] (live) **Choose another work** (right click on a margin button, then the item, clicked with real mouse events: the scripted click that failed before was a synthetic one) opens a fuzzy list of every work, filtered as you type; choosing the ghost "Unknown, 2001" (or "Foo, 2010") moves the entry to it, and after quitting Obsidian, deleting `.sci-graph/cache/` and starting again the entry still points to it. The right click on a margin button gives **Open**, **Choose another work**, **Reject**.
- [x] (live) Typing in the note (four lines at the top) does not move a button away from its entry.
- [x] (live) Buttons also work in a detached window; the sheet follows the note of the window you come back to (obsidian-check).
- [x] (live) **Copy reference** and **Copy in-text citation** reach the clipboard: "Price, J. S. (2003). Standard keys of a note. Journal of Tests. https://doi.org/10.1000/test.2" and "(Price, 2003)".
- [x] (live) Settings, **Reference style**: the path of a `.csl` file of the vault changes the reference ("CUSTOM STYLE: Standard keys of a note"). A wrong path gives one notice and APA 7 stays (obsidian-check).
- [x] (unit test) A note with a journal, a volume and pages but no `type` reads as an article, and no `type` is added; a note without metadata is referred to by its name; thesis forms (`genre`, URL or DOI) read as described in `test/format.test.ts`.
- [x] (live) Settings, **Literature notes** (typed): the corpus is read again after about two seconds (2.1 s measured). A note outside it has only "Not in the literature folder — change the setting" and no margin button; emptying the setting brings the same work back under the same id (obsidian-check).
- [x] (obsidian-check) **Language of labels**: `Payette & Rochefort, 2001` becomes `Payette et Rochefort, 2001`, in the sheet title and in **Copy in-text citation**.
- [x] (live) Rename a note in Obsidian: its sheet stays the same (obsidian-check also).
- [x] (live) Close Obsidian, rename a note with a DOI in the file explorer, reopen: its work is found again under the same id. The same with a note with no shared DOI and a new title: the sheet offers **Same work** / **Not the same work**. This needs the snapshot, written after about 20 s of use: after a shorter session the renamed note is a new work.
- [x] (live) Delete a note: the works citing it still list it, as a ghost.
- [x] (live) In `.sci-graph/`: `works/` has one small file per note; `episodes/` holds only `inbox/` until an import or a source runs; `cache/snapshot.jsonl.gz` exists after use.
- [x] (live) With `Literature notes` pointing at an empty folder, the Chronological style shows "No literature notes found." and **Open settings**.
- [x] (live) In the Map style with a map and zero literature notes: "No literature notes found." and **Open settings**; without a map, the guide to a first map instead.

## Ghost view and integration

- [x] (obsidian-check) The ghost view looks like a note-to-be; hovering a source lists the values; typing makes the source yours, **Discard changes** gives back what the sources say, and the text survives a reload. Authors are separated by semicolons.
- [x] (live) Light and dark themes: the ghost view (banner, title, grid of properties with their source at the right, abstract, free text) shows well in the dark theme. The light theme was not looked at.
- [x] (obsidian-check) **Create note**, **This work is in my vault**, the ghost tab after a reload.
- [x] (live) **Complete from catalogues** on a ghost (one real OpenAlex request and the Crossref lookup): its type, journal, volume, pages, ISSN, abstract and a Classification block appear, each with its source; **Open URL** and **Read for free** appear in the ghost view. A second click says "Already asked": the notice was not caught by the script.
- [x] (obsidian-check) Adding a note with the DOI of a ghost attaches it with **Undo**; the preview with **Write ticked** and **Write all**.
- [x] (obsidian-check) **Find ghost notes of works in the vault**, **Find duplicate works**, **Merge copies of works** and **Undo the last merge of copies**.
- [x] (live) **Find ghost notes** lists pairs with **Attach** and **Not the same work**; **Find duplicate works** lists "the first 300 of 2020 ghost notes alike"; **Merge copies of works** says "No certain copies of a work to merge" when there are none.
- [x] (obsidian-check) **Migrate old properties to standard ones**: a preview, nothing before **Apply**; `Keywords` as text become links.
- [x] (live) **Import a bibliography file**: RIS and BibTeX each give a preview ("2 entries … 2 new ghost notes … Nothing is written in your notes"), one episode per run, a collection that can color the graph, and **Bibliography files** off in **Trust**. CSL-JSON was not tried live.
- [x] (unit test) One work cited in several styles (with and without a DOI, an entry wrapped in a link) is one ghost; numbered reference lists (Vancouver, IEEE, Nature, MDPI) give a ghost with author, title and year (`test/numberedReference.test.ts`).

## Graph and Map

Opening:

- [x] (live) Ribbon icon and command **Open the work graph**; the graph appears by itself after the notes are read.
- [x] (live) Bottom left: "357 literature notes · 31 855 other works · 65 844 citations", with "· 163 without a place on the map" in the Map.
- [x] (live) The style menu offers **Map** and **Chronological** only; the Map's side menu offers **Both**, **Cited**, **Citing**.
- [x] (live) Going from one style to the other leaves no work at its place of the style before; the chosen style is kept.
- [x] (live) A view in a background tab draws nothing (0 frames while hidden); coming back shows it again.
- [x] (live) Add a note: the graph has it two seconds later and no other work moves.

Moving around, in the Map and in Chronological:

- [x] (live) Wheel: zoom around the pointer (the world point under the pointer stays within 3 units). Drag the background: pan. Double click on the background and the **Fit** button: back to the fitted view.
- [x] (obsidian-check) Drag a work, click, long press, Escape, Ctrl + click, double click and both values of **Double-click opens**.
- [x] (obsidian-check) Hover: the work and its neighbors stand out, the line at the bottom gives the label, title, cites and cited by.
- [x] (live) Hover on the Map: citation strings in orange; at close zoom the names of the smallest regions fade out and a single point can be picked.
- [x] (live) **Find a work**: by author, year, title; choosing one selects it and zooms to it. Hovering a result lights it (obsidian-check).
- [x] (live) Detached window: wheel, pan and hover work there, and the panels close by a click beside them.
- [x] (live) A work selected (corpus vault, Map): a real click selects it; with the mouse away and the wheel taking the scale from 1.2 down to 0.05 it stays highlighted with its links and ringed neighbors and its label stays shown ("Ahmad et al., 2020", looked at on screenshots); a click on another work moves the selection; hovering a work that is not selected draws its links as well; a click on the background clears the selection.
- [x] (live) Zoomed far out on the corpus vault (Map, scale 0.05, clouds instead of points): the links of the selected work ("cites 75 (72 shown) · cited by 74 (63 shown)") and of the hovered one are drawn.
- [x] (live) The counts "cites N · cited by N" of a selected work match the links drawn.

Settings panel (gear icon):

- [x] (live) In the Map the panel has **Filter**, **Minimum citations**, **Hide works without citations**, **Citations from**, **Citations that are**, **Works known from**, **Groups**, **Palette**, **Labels**; **Works citing your notes**, **Repel force**, **Link distance** and **Restart layout** appear in Chronological only.
- [x] (live) **Filter** dims the others (matching 1, others 0.2). **Minimum citations** at 6 leaves 21,000 works; **Hide works without citations** removes the isolated ones; the boxes remove what they say; clearing them restores 50,845.
- [x] (live) **Groups**: a new group with a query and a color (`path:Corpus`) colors its notes and is still there after closing and reopening the view.
- [x] (obsidian-check) **New group**: a menu with **Tag…**, **Property…**, **Folder…**, **Note name**, **Text in the name or title**.
- [x] (live) **Repel force**, **Link distance** and **Restart layout** (Chronological) move the graph at once (a restart ran for 38 frames).
- [x] (unit test) Two labels never overlap (`placeLabels`, `test/graphGeometry.test.ts`). [x] (live) The **Labels** slider kept after a reload: set to 0 with a real click, still 0 after quitting and starting Obsidian (default 50).
- [x] (live) Labels on the corpus vault (51,325 works), counted as the label sprites shown by the scene: slider 50 (default) names nothing at the fitted view and 20 works at scale 1.25 in the Map (the point must be about 6 px in radius); slider 100 (every work) names 57 at the fitted Chronological view, 107 at scale 0.055, then exactly 200 from scale 0.1 on and never more over 10 zoom steps; slider 0 names none until the points are very large. The 200 limit holds.
- [ ] Hovered and filtered works keep their name whatever the slider says: not checked.

Display panel (shapes icon):

- [x] (live) In the Map: **Point size**, **Points before zooming**, **Color by**, **Timeline**, **Idle animation** with **Play**. In Chronological there is no **Points before zooming**.
- [x] (live) **Point size** is kept per style (1 in Chronological, 2 in the Map).
- [x] (live) **Points before zooming**: 5,000 chosen in Display, the plugin setting shows 5000, the fitted view follows.
- [x] (live) **Color by**: Region, Field, Year, Color groups; Field gives hue-grouped colors and is still the choice after closing and reopening the graph; the default is Region.
- [x] (live) **Timeline**: the slider and its text are there, with no play button. A real click on the slider (test vault, Map) set 1993: the text reads "Published up to 1993." and the works drawn fell from 18 to 4 (the earlier script set the value without the event the slider listens to). The year is kept when switching to Chronological.
- [x] (live) **Visible works** (the slider in the quick bar, tooltip "20 744 of 51 325 works."): its value is kept after closing and reopening the view and when going to Chronological and back.
- [ ] Moving the slider: works fade in or out a few at a time, the most relevant first, and the whole graph settles in one continuous motion without a jump. Judgment of motion: see the last section.
- [x] (live) **Side** (Both, Cited, Citing) hides works at once with the positions unchanged (wanted counts 32,049, 28,833, 6,800) and the choice is kept.

Map:

- [x] (live) `map-e2e` passed: 51,325 works, vectors 44 s, Map 1 136.6 s (levels 7, 28, 76), Map 2 88.8 s, undo gives back the first map; fitted, hover (dark and light) and close-zoom screenshots looked at.
- [x] (live) Above 25,000 works the fitted view draws clouds of the regions' colors and only part of the points; a selected work's neighbors are all drawn.
- [x] (obsidian-check) **Compute the vectors** (shows progress), **Recompute the map**, the previous map, **Undo**.
- [x] (live) **Update the map (N works)** is offered by the Map (the button reads "Update the map (0 works)" when nothing changed).
- [x] (live) **Update the map** (test vault with an 11-work map): after adding notes and splitting works the button read "Update the map (7 works)"; one click placed the 7 new ones and the 11 works placed before did not move at all (positions compared, 0 of 11 moved), `map.json` was not rewritten (same "computed" time), and the button went back to 0. A ghost given an abstract in its view made the button read "Update the map (1 work)"; the click moved only that ghost (95.7 to -329.7) and none of the 17 others. A copy without the downloaded model (plugin `models/` folder deleted) opens the Map with nothing computed and no window; the button asks first, in a window "Download the embedding model" (2 files, about 31 MB, from huggingface.co, SHA-256 checked) with **Download** / **Cancel**; Cancel closes it and nothing is fetched.
- [x] (live) Settings, **Write the index folder**: off, `.sci-graph/index/` stays absent; on, `passages.jsonl`, `references.jsonl` and `sections.jsonl` are written within 20 s.
- [x] (live) The Map holds the works the graph shows with the saved filters, less those whose type is not a publication.

Chronological:

- [x] (live) About 2.5 times wider than high (measured 2.48), no NaN, years from 1685 to 2026, the works of unknown year in the "?" column, last; King 1685, Locke 1693 and Honohane 1697 stand far left.
- [x] (live) The axis has two rows of labels that do not collide at the fitted zoom; works of one year stay in their column (spread about 1,300 units wide within a column).
- [x] (live) Zooming out in Chronological with the wheel (test vault, scale 1 to 0.27): the year labels drop out one after another (1998, 2010 and 2023 first) while the ticks all remain.
- [ ] Chronological: columns widen smoothly as works are added (a judgment of motion, see the last section): not looked at.

Idle animation:

- [x] (obsidian-check) **Play** starts it at once; the wheel and hover work during it; a click on the graph stops it; it starts by itself after the delay.
- [x] (live) With the reduced-motion preference emulated (`prefers-reduced-motion`), it never starts, **Play** included.
- [x] (live) The default **Idle delay** reads 300 in the settings tab. A saved 120 together with the removed setting `idleSpeed` (what the old default left) reads 300 after a reload; 120 chosen again and saved without `idleSpeed` stays 120 after a reload.

## Search

- [x] (live) The **Search** view answers a question in **Words** or **Meaning** with works and passages ("30 works · 3 ms", index of 50,847 works and 43,756 passages).
- [x] (live) The work sheet lists **Similar / Earlier / Later** ("By place on the map").
- [ ] A search result shows the section and its summary: no extraction summary is in the test vaults.

## Catalogues and the review

Plan windows (all seen live, nothing started):

- [x] (live) **Get the references of the literature notes**: "3 literature notes with a DOI … about 3 requests, less than 1 % of today's free OpenAlex budget … free … no payment is ever asked", **Start** / **Not now**; nothing is asked before **Start**.
- [x] (live) **List the works citing the literature notes** says "About 12 requests, about 1 %". **Complete the metadata of works from a catalogue** says it is free and about one request a second (488 requests).
- [x] (live) No amount of money appears in any cost window, notice, review or setting.
- [x] (obsidian-check) With answers made up: files appear part after part, "Done." stays until clicked, **Stop**, the write that fails, the network gone and resuming without a request sent twice, a restart, the review, the undo, a command run twice, a citing work added to the graph and the reading list.
- [x] (live) One real **Complete from catalogues** on a ghost: 1 OpenAlex request, "Done. 2 records kept: 17 statements, 1 identifier, 0 new works."
- [ ] Taking a batch up again after a real network cut or after Obsidian is closed mid-batch: needs the real network, see the last section.

Review (**Review what sources added**):

- [x] (live) Each session shows what it is, when, the counts and how they stand now (suggested, established, rejected), the latest first.
- [x] (live) **Reject all** on a session: 261 suggested become 261 rejected, "Rejected on 07/12/2026."; **Undo**: the session's works go ("0 works"), "Undone on …", **Restore** brings the 261 back; after a restart the state is as left.
- [x] (live) **Review a sample** lists values inline, each with **Accept** and **Reject**. The count of twenty was not checked.
- [x] (live) **Accept all** on a fresh session (corpus vault copy): "Now: 34 suggested, 0 established" became "0 suggested, 34 established, 0 rejected. Accepted on 07/12/2026." with **Undo** left. A rejected citation leaves the graph: **Remove from graph…** on a ghost cited once by two assertions (reference list and OpenAlex): rejecting the first leaves the edge (OpenAlex still says it), rejecting the second makes the ghost leave and the count fall from 65,844 to 65,843 citations.
- [x] (live) The review lists "Proposed concepts" with **Accept** and **Reject**.
- [x] (live) Turning **Trust**, **OpenAlex** on and off flips what OpenAlex said between established and suggested in the index (six statements checked both ways). On the sheet the italics follow by themselves, without reopening the note, but only when the corpus has been read again: on the corpus vault the open sheet showed the old state for about 16 s after the toggle, was empty at 18.6 s and showed the new state (OpenAlex values in italics, then back to normal) at 25.6 s, when the reading ended.
- [x] (live) **Read citation links** off: the 291 mentions go.
- [x] (live) Settings, **Catalogues**: **Contact e-mail** and **API key of OpenAlex** (the key field is there).
- [x] (live) The key does not appear in `data.json`: the key is stored in Obsidian's secret storage and `data.json` holds only its name (`"openalexSecret": "sg-test-key"`); a search of `data.json` for the secret value found nothing.

## Reading list

- [x] (live) `reading-list-e2e` passed: 50 rows "Cited by 48 of your notes", "Cited by 45 of your notes · cites 3"; the tooltip names the notes; hovering a row highlights its point without moving the camera (Chronological and Map, dark and light); the panel at a narrow width.
- [x] (live) Filters **All / Cited by my notes / Cites my notes** and **From year** each rank by their own count.
- [x] (live) **Remove from list** with a confirmation; the work stays on the graph; **Restore removed works**, **Put back**.
- [x] (live) **Export as a note**: the note `Reading list 2026-12-07` opens (107 lines); the works are the same after it and after a reload.
- [x] (live) **Review ambiguous references**: 100 entries listed.
- [x] (live) A row's buttons: **Copy the reference** puts "Foo, B. (2010). A far away ghost with a DOI. Journal of Nowhere, 4, 1–9. https://doi.org/10.9999/ghost.1" on the clipboard ("Reference copied."); **Open the DOI** is on every row that has a DOI (91 of 100 rows on the corpus vault; not clicked, it opens the browser); **Remove from list** is on all. **Show more (50 440 left)** took the list from 50 to 100 rows. The "..." menu offers **List citing works again (listed on 12/11/2026)** once every note with an OpenAlex id has a listing date (7 of 319 notes had none in the copy, so it read **List the citing works**; the dates were filled in memory to see the other wording), and **Find missing DOIs on Crossref (the works shown)** (the menu only; neither was run, to spare the network).
- [ ] A free PDF button, or a web page button, on a row: no work of the test or corpus vaults had a free location, so only the DOI button was seen.

## Corrections by hand

- [x] (live) Right click on a work: **Edit metadata**, **Merge with…**, **Remove from graph…**, **Split…**.
- [x] (obsidian-check) **Merge with…**, **Remove from graph…** and **Edit metadata** by the menu; the notice has **Undo**.
- [x] (obsidian-check) A DOI corrected on a ghost: its source becomes "You"; **Open DOI** opens the typed one; a DOI already used by another work gives a notice with **Merge the two works…**.
- [x] (live) **Merge with…** on two works, then **Split…** on the work kept: the window lists the merged one ("Merged into this work by hand."), **Split** gives "Smith, 2015 is a work of its own again." and the graph shows two points again. On a ghost cited by two entries, **Split…** lists each entry with **Separate**: one click gave "The entry is now Smith, 2015. Undo" and a new ghost point. Typing another author ("Zeta, Q.") and year (1999) in a ghost view renames the point in the graph, the tab and the sheet ("Zeta, 1999"; the source cells read "You", with **Discard changes** offered); after quitting Obsidian and deleting `.sci-graph/cache/` the graph still has the two Smith points and "Zeta, 1999". The ghost view's own heading and banner kept the old name while the cursor stayed in a field (it is drawn again when the focus leaves, `ghostView.ts` line 99).

## Extraction

- [x] (live) A malformed file dropped in `.sci-graph/episodes/inbox/` is refused whole, with `check.refused.json` beside it listing the errors (unsupported-version, bad-source, missing-model).
- [x] (live) The review lists "Extraction of sections by an agent" sessions with their counts; `send-e2e` receives a package with "1 value to review", and the extraction is still suggested after a reload.
- [ ] A valid file stored, each value shown with its quote opening at the right place; the work sheet's extraction block and "cited in" lines; section names and summaries showing sub, sup, bold and italic as formatting: needs a real extraction file.

## Send and receive

- [x] (live) `send-e2e` passed: **Send works** lists notes with filters, the summary says what is and is not sent, the package is written; **Receive works** previews ("2 new, 0 already here"), writes the notes with their images in place, and a second reception writes nothing.
- [x] (live) **Export the corpus** window: 357 notes (71 MB), `.sci-graph` 985 files, about 349 MB, and what is not copied (attachments and other notes, the plugin settings, the embedding models); the export wrote 1,353 files in 3.6 s.
- [x] (live) Export folders inspected (test vault, a work carrying an OpenAlex abstract on disk): `EXPORT.txt` written at the root ("Files copied", "Not included", the abstracts line); `.obsidian/plugins/sci-graph/` holds `main.js`, `manifest.json`, `styles.css` and no `data.json`; with the abstracts box off the abstract text is in no file of the copy and `EXPORT.txt` says "1 left out"; with the box ticked the text is in the copy of the work's file and `EXPORT.txt` says they are included.

## Classification

- [x] (live) The sheet of a work with topics shows a "Classification" block: "Physical Sciences › Environmental Science › Ecology › Peatlands and Wetlands Ecology (99 %, OpenAlex)", with a score under one percent shown as "< 1 %".
- [x] (live) A work without a topic has no Classification block.
- [x] (live) "Color by › Field" gives each field a color, the fields of a domain being shades of one hue; the default stays Region.

## Settings

- [x] (live) The plugin's settings tab holds: **Literature notes**, **Language of labels**, **Reference style**, **Read citation links**, **Contact e-mail**, **API key of OpenAlex**, **Double-click opens**, **Points before zooming**, **Smooth edges**, **Write the index folder**, the **Trust** switches per source, **Idle animation** and **Idle delay**.
- [x] (live) **Points before zooming** in the plugin settings and in the Display panel show the same value.
- [x] (obsidian-check) **Double-click opens**: **In a new tab**, **In the graph's tab**.
- [ ] **Smooth edges** on a computer with an integrated graphics chip: see the last section.

## Not checkable in the development environment

- [ ] The network cut in the middle of a batch (Wi-Fi off), then back online: "OpenAlex could not be reached", and the batch goes on where it stopped. The script fakes the answers; a real cut needs the radio of a real computer.
- [ ] Obsidian quit in the middle of a real batch, then reopened.
- [ ] OpenAlex's real daily budget used up: the discreet line at the bottom of the graph, in the reading list and in a ghost view; the line surviving a restart; after midnight UTC the **Continue (about X % of today's budget)** button. It would take the shared daily budget, and the check also needs the clock to pass midnight.
- [ ] Crossref refusing for a minute after a few hundred requests: the notice says until when.
- [ ] A note cited by more than 200 works without an API key is listed in several pages and ends "Done", not on an error 401 (needs about 460 real requests).
- [ ] **Get the abstracts from Semantic Scholar** stopped and resumed (a real service, with its own limits).
- [ ] Better Citations installed: a link it made is listed under **Mentions** and goes with the link; its hover on a DOI shows the title. The plugin is not installed here.
- [ ] Zotero: the reference-engine fixes against a real library.
- [ ] Judgments of feel on the corpus vault: Obsidian stays responsive during the first reading (about half a minute); pan and zoom fluid and the wheel the same at any zoom; the graph at rest uses no processor and makes no fan noise; the slider's fade in and out, the settling and the columns widening without a jump; the idle animation fluid at 100 %; no flicker of the simplified drawing when the motion is steady.
- [ ] A 4K screen, another PC, macOS, and the ThinkPad T480 (**Smooth edges**: the Map went from 11 to 55 frames a second there): the owner's own machines.
- [ ] The operating system's own "reduce motion" setting: only the emulated preference could be set from the debugger.
- [ ] The light theme of the ghost view (the debugger switched the theme for the sheet, not reliably for this view): a glance by eye.
