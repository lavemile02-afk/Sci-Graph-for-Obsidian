# Correcting what Sci-Graph decides on its own

No script reads every reference list right. Each decision Sci-Graph takes by itself can be corrected by hand, in a few clicks, without touching the files of `.sci-graph/`. A correction is **your decision**: it is kept in `.sci-graph/works/` (for a work with a note) or `.sci-graph/ghosts/` (for a ghost note), and no later reading of the notes, import or catalogue answer undoes it.

## Where to act

- **The graph**: right click on a point.
  - **Edit metadata**: opens the note (its properties) or the ghost view, where every value can be typed.
  - **Merge with…**: choose the other work by its title, author or year; a preview says which work is kept and what follows; **Undo** in the notice.
  - **Remove from graph…**: either **Not a work** (an entry misread, a heading, a fragment: every citation of it is rejected and it leaves the graph for good), or **Reject** one wrong citation, or all of them. **Undo** in the notice.
  - **Split…**: takes back a merge made by mistake, by you or by a merge of copies, or **Separate** one entry that is another work into a work of its own. A split is never merged again.
- **The margin button** beside each entry of a reference list: **Open**, **Link to** a proposal, **Choose another work**, **Reject**.
- **The work sheet** (right sidebar): the entries' menu (**Choose another work**, **Reject**), **Attach a ghost note**, **Merge with another work**, **Review the metadata**, **Complete from catalogues**, **Same work** / **Not the same work**.
- **The ghost view**: every property can be typed (your value, source "You", comes first); **Discard changes**; **This work is in my vault**; **Create note**.
- **Commands**: **Find duplicate works**, **Find ghost notes of works in the vault**, **Merge copies of works**, **Undo the last merge of copies**, **Review what sources added**.

## Decision by decision

| What Sci-Graph decides | How to correct it |
|---|---|
| **Where a reference list is, and its entries** (a heading such as References or Bibliography, then lines holding a year or a DOI) | Edit the note. A line taken for an entry that is none: **Remove from graph… → Not a work** on its point, or **Reject** on its margin button. |
| **What an entry says** (authors, year, title, DOI) | On its ghost: type the right values in the ghost view. Or edit the entry in the note. |
| **Which work an entry cites** (DOI, then first author, year and title) | Margin button: **Link to** a proposal, **Choose another work**, **Reject**. From the graph: **Remove from graph… → Reject** a wrong citation. |
| **A ghost note made for an entry** | **Edit metadata**; **Merge with…** another work; **Not a work** if it is no work; **Create note**. |
| **Copies of a ghost merged** (same DOI, ISBN, or first author, year and title) | **Split…** on the point; **Find duplicate works → Not the same work** before; **Undo the last merge of copies**. |
| **Two works shown as two** that are one (a note whose authors were not read, an entry whose names were missed, as "Baird, 2009" and "Carbon cycling in northern peatlands, 2009") | **Find duplicate works** offers them (same year, title alike at 90 %, one without an author); or **Merge with…** from the graph. The entries' links are then kept as yours. |
| **A new note attached to its ghost** (same DOI or ISBN) | **Undo** in the notice; **Not the same work** in the sheet's proposals. |
| **The DOI of a work** (property, or the first doi.org link of the text; damaged DOIs left out) | Note: edit its `DOI` property. Ghost: type the DOI in the ghost view. Your DOI is the one shown, opened (**Open DOI**) and asked of the catalogues; the former DOI still recognizes the entries that write it. A DOI already another work's is told, with **Merge the two works…**. |
| **Year, type, name of a point** (the name comes from the first authors and the year; without authors, the title) | Type the author or the year (ghost view, or the note's properties): the name changes everywhere. The type is inferred for the reference only, and written nowhere. |
| **What a catalogue says** (OpenAlex, Crossref), and the citations it gives | **Review what sources added**: **Accept all**, **Reject all**, **Review a sample**, **Undo**, **Restore**. One wrong citation: **Remove from graph… → Reject**. One wrong value: type yours over it. |
| **A note renamed outside Obsidian** found again | **Same work** / **Not the same work** on the sheet. |

## What cannot be corrected by hand yet

- Where a reference list starts or ends, and two entries split or glued by the conversion: only by editing the note.
- An entry rejected stays without a link; it does not become a ghost of its own. **Split… → Separate** works for an entry linked to the wrong work, not for one without a link.
- The thresholds (60 % and 90 % of a title) are fixed.
- An attachment of a note to its ghost can be undone from its notice only; after a restart, there is no "detach".
- A DOI found unknown to every catalogue ("damaged by the conversion") cannot be declared good again.
- For a work with a note, a value is chosen among its sources only by editing the note's properties.
- A Better Citations link (a mention) is removed by editing the note, or by turning off **Read citation links**.
