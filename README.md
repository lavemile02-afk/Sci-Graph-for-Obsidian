# Sci-Graph

![Sci-Graph: your literature, as a map](docs/images/hero.webp)

**Sci-Graph turns the scientific publications of your vault, converted to Markdown, into a knowledge graph you can explore.** It reads each note's reference list, links every entry to the work it cites, and lays your papers and the literature around them on a map of ideas. It works in any discipline, runs on your computer, is free, and needs no account.

Four questions it answers:

- **Where does this paper sit?** Find any work and see its neighbours.
- **What does my corpus look like?** Its regions, its dense areas, its gaps.
- **What should I read next?** The works your notes lean on and that you have not read yet.
- **Can a language model use my library?** An optional index of passages, for an agent outside Obsidian.

## The Map

![The Map: 357 literature notes and about 32,000 related works, with named regions and bundled citations](docs/images/map.webp)

Works are placed by the meaning of their title and text, so that papers on the same subject sit together. Regions are found and named automatically, from broad themes seen from afar to fine ones as you zoom in. Citations run between them as soft bundles. Color the points by region, year, field or your own groups.

*The screenshots show a corpus on peatland research: 357 literature notes, the works they cite and the works citing them.*

## Follow the citations

![Hovering a work draws what it cites and what cites it](docs/images/citations.webp)

Hover or select a work to draw its citations in full: what it cites in one color, what cites it in another.

## Choose what to read next

![The reading list ranks the publications you have no note for](docs/images/reading-list.webp)

The **Reading list** ranks the publications you have no note for by the number of your notes that cite them or are cited by them. Hover a row to find it on the map, open its DOI or free PDF, copy its reference, or export the top of the list as a note.

## Know every work

![The work sheet beside the map, each value with its source](docs/images/work-sheet.webp)

The **work sheet** shows what is known of a work, with the source of each value: your note, OpenAlex, Crossref, Semantic Scholar. Full references and in-text citations are formatted in APA 7 or any `.csl` style. Works you do not have yet become **ghost notes**, which turn into real notes in one click.

## Read it through time

![The Chronological view: works laid out by year](docs/images/chronological.webp)

The **Chronological** view lays works by year: see where an idea comes from and who took it up.

## At home in Obsidian

![The Map in the dark and light themes](docs/images/themes.webp)

Dark or light theme, ready-made palettes (one of them color-blind safe) or your own colors.

And also:

- **Search the corpus** by words and by meaning, down to the passage.
- **Import** RIS, BibTeX or CSL-JSON files from Zotero, ResearchRabbit and others.
- **Send and receive works** with colleagues, or **export the whole corpus** as a vault that opens ready to explore.
- **Correct by hand** anything the plugin decided on its own ([docs/corrections.md](docs/corrections.md)).
- **Your notes stay yours**: their text is never modified, and properties are only added when you ask.

## Installation

Sci-Graph needs Obsidian 1.13.7 or later, on a desktop computer.

To install it by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/sci-graph/`, restart Obsidian, and enable **Sci-Graph** under Settings, Community plugins.

## Getting started

Each paper is one Markdown note, with its reference list at the end (as produced by PDF converters such as Marker or Docling).

When the plugin is first enabled, a short window leads to the work graph; the command **Show the getting-started guide** brings it back. Until there is a map, the graph shows the three steps that lead to it, each with its button:

1. **Choose your notes**: set **Literature notes** to the folder (or query) that holds your papers.
2. **Download the model**: about 30 MB, once, after you agree.
3. **Build the map**.

To complete the reference lists from OpenAlex and Crossref, run **Get the references of the literature notes**. This is optional: the plugin already reads the lists written in your notes.

## Privacy, network and downloads

No account, no telemetry, no advertising. The plugin makes network requests only for what you ask, and everything fetched is kept, so the graph then opens offline.

- **OpenAlex** and **Crossref** are asked for the metadata and reference lists of your works (see Catalogues in the settings), with the contact e-mail and API key you may give. OpenAlex's free daily budget is shown, and nothing is started without a click.
- **Semantic Scholar** (api.semanticscholar.org) is asked only by the command **Get the abstracts from Semantic Scholar**, for the abstracts OpenAlex left. It receives DOIs and nothing else (no e-mail, no key, nothing from your notes), 500 at a time, one request every two seconds; the command waits when the service is busy, stops after six refused tries, and goes on where it stopped when run again. Abstracts from Semantic Scholar (semanticscholar.org) are shown under that name.
- The **embedding model** (potion-base-8M, MIT license, about 30 MB, from huggingface.co at a pinned revision) is downloaded once, only after you agree in a window that says what is fetched and where it is stored. Each file is checked against its SHA-256. The model is kept in the plugin's folder (`models/potion-base-8M/`).
- The optional **multilingual model** (paraphrase-multilingual-MiniLM-L12-v2, Int8, Apache-2.0 license: `model_quantized.onnx`, 118 MB, and `tokenizer.json`, 17 MB, from huggingface.co at a pinned revision), with the engine that runs it (ONNX Runtime Web 1.31.1, MIT license: `ort-wasm-simd-threaded.wasm`, 15 MB, from cdn.jsdelivr.net), is downloaded the same way, after you agree, by its button in the settings, or when you update a map that was made with it. It is kept in `models/paraphrase-multilingual-MiniLM-L12-v2/`.
- **Free PDFs**: when you ask to download one, it is fetched from the address a catalogue gave and saved in your vault.

Vectors are computed on your computer; the text of your notes is never sent anywhere.

**Files outside the vault**: only when you ask. **Import a bibliography file** can read a file anywhere on the computer; **Export the corpus** and **Send works** write to the folder you choose. This is why the plugin uses Node's file system, and is desktop only.

**The rest of the vault**: the plugin lists the vault's files to find your literature notes and, for an import, the bibliography files. The clipboard is only written, by the buttons that copy a reference or a citation; it is never read. The drawing library (Pixi.js) builds some of its own functions at run time (`new Function`); nothing downloaded or read from your notes is ever run as code.

## What is kept, and where

- `.sci-graph/works/`, `ghosts/`, `episodes/`: what you decided or wrote, and what agents and imported files added; `imports/`: what each imported bibliography file became.
- `.sci-graph/catalogues/`: what OpenAlex, Crossref and Semantic Scholar answered. It is kept for good, so that nothing is asked twice. Deleting it means asking again, from OpenAlex's free daily budget.
- `.sci-graph/vectors/`: the vectors of your works.
- `.sci-graph/cache/`: what is computed again from the notes and `catalogues/` without any network. It can be deleted at any time.

## Reading list

The button **Reading list** on the graph (or the command **Open the reading list**) opens a panel listing the publications you have no note for, linked to your notes. The score is the number of your notes that cite the work plus the number of your notes it cites, nothing else; equal scores go by year, the recent first. The filters **Cited by my notes** and **Cites my notes** rank by that count alone. A row can be removed from this list only (**Restore removed works** brings it back). An exported list carries the property `sci-graph: reading-list` and is never read as a publication. Works citing your notes are those OpenAlex listed. Reference-list entries with several possible works are under the command **Review ambiguous references**.

## Importing a bibliography file

The command **Import a bibliography file…** reads a RIS, BibTeX or CSL-JSON file. Each entry is laid on the work it certainly is (same DOI, or same first author, year and title), or becomes a ghost note; when several works fit, or only the title agrees, nothing is linked and the entry waits in **Review what sources added**, where you choose. One import is one session there, to accept, reject or undo as a whole (setting **Trust › Bibliography files** to skip the waiting). The file is remembered: importing it again treats only new and changed entries, and reports those gone from it without deleting anything. Its works form a collection, which a color group of the graph colors with the query `collection:name`.

## Sharing

**Export the corpus…** copies the literature notes (same paths) and the whole `.sci-graph/` folder, vectors and map included, to an empty folder outside the vault, with the plugin's files if you leave that on. The folder then opens as a vault: a colleague sees the graph and the map without computing anything. Nothing at the destination is overwritten. Abstracts that came from catalogues are left out unless you tick the box for them, since their publishers' terms may not allow passing them on. Attachments, other notes, your settings and the embedding models are not copied. If you sync your vault with git, note that the caches grow its history.

**Send works** packs the works you tick into one `.zip`: each note with its properties, its images, its metadata and vectors, and, if you ask, what agents extracted of it. **Receive works** takes such a file, says what it would do before writing anything, never replaces a file, and leaves alone what it is not sure of. You pass the file on as you like; open only packages from people you trust. The format is in `docs/spec/send-v1.md` (in French).

## Development

```
npm install
npm run build && npm run lint && npm test
npm run test-vault
```

`npm run test-vault` builds a small test vault in the system's temporary folder, with the plugin copied into it. Benchmarks of the reference engine: `bench/REPORT.md`.

## License

Sci-Graph is available under either of these licenses, at your choice:

- MIT License ([LICENSE-MIT](LICENSE-MIT))
- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))

Third-party code keeps its own license: see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
