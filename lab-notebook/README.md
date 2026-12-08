# Lab Notebook & Thesis Studio

A private, browser-based electronic lab notebook with AI interpretation of results (simulated PI and journal reviewers) and a thesis-writing workspace. No server, no account, no build step: everything is stored in your browser on your device.

## Features

**Lab notebook**
- Structured entries: title, date, project, tags, objective/hypothesis, materials & methods, observations & raw results, analysis & conclusions
- Attach results: images (gels, blots, micrographs, plots), PDFs, and data files (CSV/TSV/TXT…), with captions/figure legends
- Search and filter by project; autosave
- **Sign & lock**: freezes an entry and records a SHA-256 fingerprint; later corrections are added as dated amendments; "Verify integrity" re-checks the fingerprint
- "Duplicate as template" to reuse a protocol; export each entry as Markdown or print to PDF

**Interpretation & review (Claude)**
- One click to get a review from a **Principal Investigator**, a **Journal Reviewer**, a **Statistician**, or a skeptical **"Reviewer 2"**
- Reviewers read the entry text *and* the attached figures, PDFs and data files
- Optionally include the other entries in the same project as context, and ask a specific question
- Reviews are saved with the entry (they are not part of the signed content)

**Literature watch (hypothesis collision detector)**
- Claude reads your notebook entries and extracts the claims each one makes (findings, hypotheses, methods), each with an editable search query
- One click searches Europe PMC (journals plus bioRxiv/medRxiv preprints) for papers in a lookback window you choose
- Claude reads every new abstract against your claims and flags papers that **scoop**, **contradict**, **support**, **extend** or offer a **method** relevant to your work, with the quoted sentence that triggered the flag
- Flags appear on the matching notebook entry; "Log to entry" saves a flag to the entry's history. Papers already checked are not re-sent on later scans
- Privacy: only the search queries go to Europe PMC; claims and notebook text go only to the Anthropic API

**Figure lineage tracker**
- Each thesis/manuscript figure has panels; each panel links to the notebook entries and the specific raw data files behind it, plus analysis (software, steps, script/macro) and statistics (test, n and its unit, animals/independent experiments, result, blinding)
- Live lineage checks per panel, including a **pseudoreplication check** (n given in cells/slices/wells without the number of animals or experiments)
- "Trace lineage" view: panel → statistics → analysis → signed notebook entries (with signature verification) → raw files
- Export a lineage report (.md) for your committee, reviewers or a data-availability request; AI audit compares legend, statistics and records
- Figures are assigned to thesis chapters and their legends are included in the thesis export

**Thesis writing**
- Chapters (pre-filled with a standard outline) with Markdown editor, preview, word counts and targets, reordering
- Link notebook entries to each chapter as evidence
- Writing assistant: advisor feedback, draft text from linked entries (with `[TODO]`/`[CITE]` placeholders instead of invented details), tighten prose, check claims against the notebook, anticipate committee questions
- Append/replace chapter text from AI output (previous version is kept in notes); export the whole thesis as Markdown or print to PDF

## Running it

Browsers block ES modules from `file://`, so serve the folder with any static server:

```bash
cd lab-notebook
python3 -m http.server 8000
# open http://localhost:8000
```

It also works as-is on GitHub Pages or any static host.

Then open **Settings**, paste an Anthropic API key (from console.anthropic.com), and optionally your research field. The default model is Claude Opus 5.5; you can pick another model and the review depth (effort) there.

## Data & privacy

- Entries, files and chapters are stored in your browser's IndexedDB on this device only. **Export a backup regularly** (Settings → Export full backup); you can import it on another computer.
- Your API key is stored in this browser's localStorage and sent only to `api.anthropic.com`. Don't use the app on a shared computer.
- Literature watch sends only search queries to Europe PMC (www.ebi.ac.uk).
- When you request a review, that entry's content (and attachments, if selected) is sent to the Anthropic API.
- This is a personal tool. It is not a validated 21 CFR Part 11 / GLP system; follow your institution's record-keeping requirements.

## Project layout

```
lab-notebook/
  index.html
  css/styles.css
  js/app.js        UI: notebook, review, thesis, settings
  js/ai.js         Claude prompts (reviewer personas, thesis tools) and API calls
  js/db.js         IndexedDB storage, backup/restore
  js/literature.js  literature watch (Europe PMC search, claim/paper matching)
  js/figures.js    figure lineage tracker
  js/util.js       shared helpers
  js/markdown.js   small, safe Markdown renderer
  vendor/anthropic-sdk.js   bundled @anthropic-ai/sdk (v1.18.0, ESM)
```

To customize reviewer behaviour, edit the prompts in `js/ai.js` (`REVIEWERS` and `THESIS_TOOLS`).
