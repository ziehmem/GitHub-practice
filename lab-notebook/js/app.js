import * as db from "./db.js";
import { renderMarkdown } from "./markdown.js";

// The AI module (and the bundled SDK) is loaded on first use so the notebook works offline.
let aiModule;
const ai = async () => (aiModule ??= await import("./ai.js"));

// ---------------------------------------------------------------- helpers
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const today = () => new Date().toISOString().slice(0, 10);
const nowIso = () => new Date().toISOString();
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString() : "");
const words = (s = "") => (s.trim() ? s.trim().split(/\s+/).length : 0);

function toast(msg, ms = 2600) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), ms);
}

function debounce(fn, ms = 600) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function download(name, text, type = "text/markdown") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const slug = (s) => (s || "untitled").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function lightbox(src) {
  const d = document.createElement("div");
  d.className = "lightbox";
  d.innerHTML = `<img alt="">`;
  d.firstChild.src = src;
  d.onclick = () => d.remove();
  document.body.append(d);
}

// ---------------------------------------------------------------- state
const state = {
  view: "notebook",
  entries: [],
  chapters: [],
  thesis: null,
  currentEntryId: null,
  currentChapterId: null,
  search: "",
  project: "",
  aiAbort: null,
};

const ENTRY_FIELDS = [
  ["objective", "Objective / hypothesis", "What question is this experiment answering? What do you expect?"],
  ["methods", "Materials & methods", "Protocol, reagents (lot #s), samples, instruments & settings, deviations from protocol…"],
  ["observations", "Observations & raw results", "What happened? Values, notes, timings, anything unexpected…"],
  ["conclusions", "Analysis & conclusions", "Your interpretation, statistics, and next steps…"],
];

const DEFAULT_CHAPTERS = ["Abstract", "Introduction", "Literature Review", "Materials & Methods", "Results", "Discussion", "Conclusions & Future Directions"];

async function load() {
  state.entries = (await db.getAll("entries")).sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.createdAt || "").localeCompare(a.createdAt || ""));
  state.chapters = (await db.getAll("chapters")).sort((a, b) => a.order - b.order);
  state.thesis = (await db.get("meta", "thesis")) || { id: "thesis", title: "", author: "", degree: "", targetWords: 60000 };
}

// ---------------------------------------------------------------- routing
function setView(v) {
  state.view = v;
  $$(".nav").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
  state.aiAbort?.abort();
  render();
}
$$(".nav").forEach((b) => (b.onclick = () => setView(b.dataset.view)));

function render() {
  if (state.view === "notebook") renderNotebook();
  else if (state.view === "thesis") renderThesis();
  else renderSettings();
}

// ================================================================= NOTEBOOK
function projects() {
  return [...new Set(state.entries.map((e) => e.project).filter(Boolean))].sort();
}

function filteredEntries() {
  const q = state.search.toLowerCase();
  return state.entries.filter((e) => {
    if (state.project && e.project !== state.project) return false;
    if (!q) return true;
    return [e.title, e.project, (e.tags || []).join(" "), e.objective, e.methods, e.observations, e.conclusions]
      .join(" ").toLowerCase().includes(q);
  });
}

function renderNotebook() {
  $("#app").innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="row spread"><strong>Entries</strong><button class="btn primary small" id="new-entry">+ New entry</button></div>
        <input type="text" id="search" placeholder="Search entries…" value="${esc(state.search)}" style="margin-top:10px">
        <select id="project-filter" style="margin-top:6px">
          <option value="">All projects</option>
          ${projects().map((p) => `<option ${p === state.project ? "selected" : ""}>${esc(p)}</option>`).join("")}
        </select>
        <ul class="list" id="entry-list"></ul>
      </aside>
      <section class="content" id="entry-pane"></section>
    </div>`;
  $("#new-entry").onclick = newEntry;
  $("#search").oninput = (e) => { state.search = e.target.value; renderEntryList(); };
  $("#project-filter").onchange = (e) => { state.project = e.target.value; renderEntryList(); };
  renderEntryList();
  renderEntry();
}

function renderEntryList() {
  const list = filteredEntries();
  $("#entry-list").innerHTML = list.length
    ? list.map((e) => `
      <li data-id="${e.id}" class="${e.id === state.currentEntryId ? "active" : ""}">
        <div class="t">${e.locked ? "🔒 " : ""}${esc(e.title || "Untitled entry")}</div>
        <div class="m">${esc(e.date || "")}${e.project ? " · " + esc(e.project) : ""}${(e.reviews || []).length ? ` · ${e.reviews.length} review${e.reviews.length > 1 ? "s" : ""}` : ""}</div>
      </li>`).join("")
    : `<li class="muted">No entries yet.</li>`;
  $$("#entry-list li[data-id]").forEach((li) => (li.onclick = () => { state.currentEntryId = li.dataset.id; renderEntryList(); renderEntry(); }));
}

async function newEntry() {
  const last = state.entries[0];
  const e = {
    id: db.uid(), title: "", date: today(), project: state.project || last?.project || "", tags: [],
    objective: "", methods: "", observations: "", conclusions: "",
    attachments: [], reviews: [], amendments: [], locked: null, createdAt: nowIso(), updatedAt: nowIso(),
  };
  await db.put("entries", e);
  state.entries.unshift(e);
  state.currentEntryId = e.id;
  renderNotebook();
  $("#e-title")?.focus();
}

const currentEntry = () => state.entries.find((e) => e.id === state.currentEntryId);

const saveEntry = debounce(async (e) => {
  e.updatedAt = nowIso();
  await db.put("entries", e);
  renderEntryList();
}, 500);

function renderEntry() {
  const pane = $("#entry-pane");
  const e = currentEntry();
  if (!e) {
    pane.innerHTML = `<div class="empty"><h2>Your lab notebook</h2>
      <p>Record experiments, attach results (images, gels, plots, CSV, PDF), then get an interpretation from a simulated PI or journal reviewer.</p>
      <button class="btn primary" id="empty-new">Create your first entry</button></div>`;
    $("#empty-new").onclick = newEntry;
    return;
  }
  const L = !!e.locked;
  pane.innerHTML = `
    <div class="row spread no-print">
      <div class="row">
        ${L ? `<span class="badge ok">🔒 Signed ${esc(fmtTime(e.locked.at))}</span>` : `<span class="badge warn">Draft — autosaved</span>`}
      </div>
      <div class="row">
        ${L ? `<button class="btn small" id="verify">Verify integrity</button>` : `<button class="btn small" id="lock">Sign &amp; lock</button>`}
        <button class="btn small" id="dup">Duplicate as template</button>
        <button class="btn small" id="export-md">Export .md</button>
        <button class="btn small" id="print">Print / PDF</button>
        ${L ? "" : `<button class="btn small danger" id="delete">Delete</button>`}
      </div>
    </div>
    <input class="title" id="e-title" type="text" placeholder="Experiment title" value="${esc(e.title)}" ${L ? "disabled" : ""}>
    <div class="grid3">
      <div><label class="field">Date</label><input type="date" id="e-date" value="${esc(e.date)}" ${L ? "disabled" : ""}></div>
      <div><label class="field">Project</label><input type="text" id="e-project" list="project-list" value="${esc(e.project)}" ${L ? "disabled" : ""}>
        <datalist id="project-list">${projects().map((p) => `<option value="${esc(p)}">`).join("")}</datalist></div>
      <div><label class="field">Tags (comma separated)</label><input type="text" id="e-tags" value="${esc((e.tags || []).join(", "))}" ${L ? "disabled" : ""}></div>
    </div>
    ${ENTRY_FIELDS.map(([k, label, ph]) => `
      <label class="field">${label}</label>
      ${L ? `<div class="locked-view">${esc(e[k] || "—")}</div>` : `<textarea data-field="${k}" placeholder="${esc(ph)}">${esc(e[k])}</textarea>`}
    `).join("")}

    <div class="card">
      <h3>Results &amp; files</h3>
      ${L ? "" : `<div class="drop no-print" id="drop">Drop files here or <label style="color:var(--accent);cursor:pointer">browse<input type="file" id="file-input" multiple hidden></label>
        <div class="muted">Images (gels, blots, micrographs, plots), PDFs and data files (CSV, TSV, TXT) can all be read by the AI reviewers.</div></div>`}
      <div class="files" id="files"></div>
    </div>

    ${L ? `<div class="card"><h3>Amendments</h3>
      <p class="muted">This entry is signed. Corrections are added as dated amendments; the original record is preserved.</p>
      ${(e.amendments || []).map((a) => `<div class="locked-view" style="margin-bottom:6px"><strong>${esc(fmtTime(a.at))}:</strong> ${esc(a.text)}</div>`).join("")}
      <div class="no-print"><textarea id="amend-text" placeholder="Add an amendment…" style="min-height:60px"></textarea>
      <button class="btn small" id="amend">Add amendment</button></div></div>` : ""}

    <div class="card" id="review-card">
      <h3>Interpretation &amp; review</h3>
      <p class="muted no-print">Get structured feedback on this entry and its results. Reviews are saved with the entry.</p>
      <div class="row no-print" id="persona-buttons"></div>
      <div class="no-print" style="margin-top:10px">
        <textarea id="ask" placeholder="Optional: a specific question or focus (e.g. “Is the band at 37 kDa my protein?” or “Is n=3 enough here?”)" style="min-height:56px"></textarea>
        <div class="row" style="margin-top:6px">
          <label class="row" style="gap:4px"><input type="checkbox" id="inc-files" checked> include attached files</label>
          <label class="row" style="gap:4px"><input type="checkbox" id="inc-project"> include other entries in this project (text only) for context</label>
        </div>
      </div>
      <div id="review-out"></div>
      <div id="review-history"></div>
    </div>`;

  // field bindings
  if (!L) {
    $("#e-title").oninput = (ev) => { e.title = ev.target.value; saveEntry(e); };
    $("#e-date").oninput = (ev) => { e.date = ev.target.value; saveEntry(e); };
    $("#e-project").oninput = (ev) => { e.project = ev.target.value.trim(); saveEntry(e); };
    $("#e-tags").oninput = (ev) => { e.tags = ev.target.value.split(",").map((t) => t.trim()).filter(Boolean); saveEntry(e); };
    $$("textarea[data-field]").forEach((ta) => (ta.oninput = () => { e[ta.dataset.field] = ta.value; saveEntry(e); }));
    $("#lock").onclick = () => lockEntry(e);
    $("#delete").onclick = async () => {
      if (!confirm("Delete this entry permanently?")) return;
      await db.del("entries", e.id);
      state.entries = state.entries.filter((x) => x.id !== e.id);
      state.currentEntryId = null;
      renderNotebook();
    };
    setupDrop(e);
  } else {
    $("#verify").onclick = () => verifyEntry(e);
    $("#amend").onclick = async () => {
      const text = $("#amend-text").value.trim();
      if (!text) return;
      e.amendments = [...(e.amendments || []), { at: nowIso(), text }];
      await db.put("entries", e);
      renderEntry();
    };
  }
  $("#dup").onclick = () => duplicateEntry(e);
  $("#export-md").onclick = () => download(`${e.date || "entry"}-${slug(e.title)}.md`, entryMarkdown(e));
  $("#print").onclick = () => window.print();

  renderFiles(e);
  renderReviewControls(e);
  renderReviewHistory(e);
}

async function duplicateEntry(src) {
  const e = {
    ...structuredClone(src), id: db.uid(), title: (src.title || "Untitled") + " (copy)", date: today(),
    observations: "", conclusions: "", attachments: [], reviews: [], amendments: [], locked: null,
    createdAt: nowIso(), updatedAt: nowIso(),
  };
  await db.put("entries", e);
  state.entries.unshift(e);
  state.currentEntryId = e.id;
  renderNotebook();
  toast("Copied objective & methods into a new entry.");
}

// ---- attachments
const TEXT_TYPES = /^text\/|json|xml|csv/;
const TEXT_EXT = /\.(csv|tsv|txt|md|json|tab|dat|xml|fasta|fa|log)$/i;

function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error);
    const isText = TEXT_TYPES.test(file.type) || TEXT_EXT.test(file.name);
    r.onload = () => resolve({
      id: db.uid(), name: file.name, type: file.type || "application/octet-stream", size: file.size,
      caption: "", addedAt: nowIso(), ...(isText ? { text: r.result } : { data: r.result }),
    });
    isText ? r.readAsText(file) : r.readAsDataURL(file);
  });
}

function setupDrop(e) {
  const drop = $("#drop");
  const add = async (files) => {
    for (const f of files) {
      if (f.size > 30 * 1024 * 1024) { toast(`${f.name} is over 30 MB — skipped.`); continue; }
      e.attachments.push(await readFile(f));
    }
    await db.put("entries", e);
    renderFiles(e);
    toast(`Added ${files.length} file${files.length > 1 ? "s" : ""}.`);
  };
  $("#file-input").onchange = (ev) => add([...ev.target.files]);
  drop.ondragover = (ev) => { ev.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (ev) => { ev.preventDefault(); drop.classList.remove("over"); add([...ev.dataTransfer.files]); };
}

function renderFiles(e) {
  const L = !!e.locked;
  const box = $("#files");
  box.innerHTML = (e.attachments || []).map((a) => {
    let preview;
    if (a.type.startsWith("image/") && a.data) preview = `<img data-full="${a.id}" alt="${esc(a.name)}">`;
    else if (a.text !== undefined) preview = `<pre>${esc(a.text.slice(0, 1500))}</pre>`;
    else preview = `<div class="ph">${a.type === "application/pdf" ? "📄" : "📎"}</div>`;
    return `<div class="file" data-id="${a.id}">
      ${preview}
      <div class="name" title="${esc(a.name)}">${esc(a.name)}</div>
      <div class="muted">${(a.size / 1024).toFixed(0)} KB</div>
      ${L ? (a.caption ? `<div>${esc(a.caption)}</div>` : "") : `<input type="text" placeholder="Caption / figure legend" value="${esc(a.caption)}">`}
      <div class="row no-print" style="margin-top:4px">
        <button class="btn small" data-act="dl">Download</button>
        ${L ? "" : `<button class="btn small danger" data-act="rm">Remove</button>`}
      </div>
    </div>`;
  }).join("") || `<div class="muted">No files attached.</div>`;

  $$(".file", box).forEach((el) => {
    const a = e.attachments.find((x) => x.id === el.dataset.id);
    const img = $("img", el);
    if (img) { img.src = a.data; img.onclick = () => lightbox(a.data); }
    const cap = $("input", el);
    if (cap) cap.oninput = () => { a.caption = cap.value; saveEntry(e); };
    $("[data-act=dl]", el).onclick = () => {
      const link = document.createElement("a");
      link.href = a.data ?? URL.createObjectURL(new Blob([a.text], { type: a.type }));
      link.download = a.name;
      link.click();
    };
    const rm = $("[data-act=rm]", el);
    if (rm) rm.onclick = async () => {
      if (!confirm(`Remove ${a.name}?`)) return;
      e.attachments = e.attachments.filter((x) => x.id !== a.id);
      await db.put("entries", e);
      renderFiles(e);
    };
  });
}

// ---- signing
function canonical(e) {
  return JSON.stringify({
    title: e.title, date: e.date, project: e.project, tags: e.tags,
    objective: e.objective, methods: e.methods, observations: e.observations, conclusions: e.conclusions,
    attachments: (e.attachments || []).map((a) => ({ name: a.name, type: a.type, size: a.size, caption: a.caption, content: a.data ?? a.text })),
  });
}

async function lockEntry(e) {
  const who = prompt("Sign this entry. Type your name to sign and lock it.\nAfter signing, the entry becomes read-only; corrections are added as dated amendments.");
  if (!who || !who.trim()) return;
  e.locked = { at: nowIso(), by: who.trim(), hash: await sha256(canonical(e)) };
  await db.put("entries", e);
  renderEntryList();
  renderEntry();
  toast("Entry signed and locked.");
}

async function verifyEntry(e) {
  const ok = (await sha256(canonical(e))) === e.locked.hash;
  alert(ok
    ? `✅ Integrity verified.\nSigned by ${e.locked.by} on ${fmtTime(e.locked.at)}.\nSHA-256: ${e.locked.hash}`
    : `⚠️ The entry content no longer matches the fingerprint recorded when it was signed.`);
}

function entryMarkdown(e) {
  const parts = [
    `# ${e.title || "Untitled entry"}`,
    `**Date:** ${e.date || ""}  \n**Project:** ${e.project || ""}  \n**Tags:** ${(e.tags || []).join(", ")}`,
    e.locked ? `**Signed:** ${e.locked.by}, ${e.locked.at}  \n**SHA-256:** \`${e.locked.hash}\`` : "_Draft (unsigned)_",
    ...ENTRY_FIELDS.map(([k, label]) => `## ${label}\n\n${e[k] || "—"}`),
    `## Files\n\n${(e.attachments || []).map((a) => `- ${a.name}${a.caption ? ` — ${a.caption}` : ""}`).join("\n") || "—"}`,
  ];
  if ((e.amendments || []).length) parts.push(`## Amendments\n\n${e.amendments.map((a) => `- **${a.at}:** ${a.text}`).join("\n")}`);
  if ((e.reviews || []).length) parts.push(`## Reviews\n\n${e.reviews.map((r) => `### ${r.label} — ${r.at}\n\n${r.question ? `> ${r.question}\n\n` : ""}${r.text}`).join("\n\n")}`);
  return parts.join("\n\n") + "\n";
}

// ---- AI review
async function renderReviewControls(e) {
  const { REVIEWERS } = await ai().catch(() => ({ REVIEWERS: null }));
  const box = $("#persona-buttons");
  if (!box) return;
  if (!REVIEWERS) { box.innerHTML = `<span class="muted">AI module failed to load.</span>`; return; }
  box.innerHTML = Object.entries(REVIEWERS).map(([k, r]) => `<button class="btn" data-persona="${k}">${esc(r.label)}</button>`).join("")
    + `<button class="btn" id="stop-ai" hidden>Stop</button>`;
  $$("[data-persona]", box).forEach((b) => (b.onclick = () => runReview(e, b.dataset.persona)));
  $("#stop-ai").onclick = () => state.aiAbort?.abort();
}

async function runReview(e, persona) {
  const A = await ai();
  const r = A.REVIEWERS[persona];
  const question = $("#ask").value.trim();
  const incFiles = $("#inc-files").checked;
  const incProject = $("#inc-project").checked;
  const out = $("#review-out");
  const buttons = $$("[data-persona]");

  const { blocks, skipped } = await A.entryContentBlocks(e, { includeFiles: incFiles });
  const content = [];
  if (incProject && e.project) {
    const others = state.entries.filter((x) => x.project === e.project && x.id !== e.id)
      .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    if (others.length) content.push({ type: "text", text: `Context: other notebook entries from the same project ("${e.project}"), oldest first:\n\n${others.map(A.entryToText).join("\n\n---\n\n")}` });
  }
  content.push(...blocks);
  content.push({ type: "text", text: question
    ? `Review the notebook entry above. In particular, address this question from the researcher: ${question}`
    : "Review the notebook entry and results above." });

  out.innerHTML = `<div class="muted" style="margin-top:12px">${esc(r.label)} is reviewing…${skipped.length ? ` (not readable by AI: ${esc(skipped.join(", "))})` : ""}</div><div class="output md streaming"></div>`;
  const view = $(".output", out);
  buttons.forEach((b) => (b.disabled = true));
  $("#stop-ai").hidden = false;
  state.aiAbort = new AbortController();
  try {
    const res = await A.runClaude({
      system: r.system(), content, signal: state.aiAbort.signal,
      onText: (_d, full) => { view.innerHTML = renderMarkdown(full); },
    });
    const review = { id: db.uid(), persona, label: r.label, question, text: res.text, model: res.model, at: nowIso() };
    e.reviews = [review, ...(e.reviews || [])];
    await db.put("entries", e); // reviews may be added to signed entries; they are not part of the signed content
    out.innerHTML = "";
    renderReviewHistory(e, review.id);
    renderEntryList();
  } catch (err) {
    view.classList.remove("streaming");
    out.insertAdjacentHTML("beforeend", `<p style="color:var(--danger)">${esc(err.message)}</p>`);
  } finally {
    view.classList.remove("streaming");
    buttons.forEach((b) => (b.disabled = false));
    const stop = $("#stop-ai"); if (stop) stop.hidden = true;
    state.aiAbort = null;
  }
}

function renderReviewHistory(e, openId) {
  const box = $("#review-history");
  if (!box) return;
  box.innerHTML = (e.reviews || []).map((r) => `
    <details class="review" data-id="${r.id}" ${r.id === openId ? "open" : ""}>
      <summary>${esc(r.label)} · <span class="muted">${esc(fmtTime(r.at))}</span></summary>
      ${r.question ? `<blockquote class="muted">Q: ${esc(r.question)}</blockquote>` : ""}
      <div class="md">${renderMarkdown(r.text)}</div>
      <div class="row no-print"><span class="muted">${esc(r.model || "")}</span>
        <button class="btn small" data-act="copy">Copy</button>
        <button class="btn small danger" data-act="del">Delete</button></div>
    </details>`).join("");
  $$("details.review", box).forEach((d) => {
    const r = e.reviews.find((x) => x.id === d.dataset.id);
    $("[data-act=copy]", d).onclick = () => navigator.clipboard.writeText(r.text).then(() => toast("Copied."));
    $("[data-act=del]", d).onclick = async () => {
      if (!confirm("Delete this review?")) return;
      e.reviews = e.reviews.filter((x) => x.id !== r.id);
      await db.put("entries", e);
      renderReviewHistory(e);
    };
  });
}

// ================================================================= THESIS
async function ensureChapters() {
  if (state.chapters.length) return;
  state.chapters = DEFAULT_CHAPTERS.map((title, i) => ({
    id: db.uid(), title, order: i, content: "", targetWords: title === "Abstract" ? 350 : 8000,
    linkedEntries: [], notes: [], updatedAt: nowIso(),
  }));
  for (const c of state.chapters) await db.put("chapters", c);
}

const saveChapter = debounce(async (c) => { c.updatedAt = nowIso(); await db.put("chapters", c); renderChapterList(); }, 600);
const saveThesisMeta = debounce(() => db.put("meta", state.thesis), 600);

async function renderThesis() {
  await ensureChapters();
  if (!state.currentChapterId) state.currentChapterId = state.chapters[0]?.id;
  const t = state.thesis;
  $("#app").innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <label class="field" style="margin-top:0">Thesis title</label>
        <input type="text" id="t-title" value="${esc(t.title)}" placeholder="Working title">
        <div class="grid3" style="grid-template-columns:1fr 1fr">
          <div><label class="field">Author</label><input type="text" id="t-author" value="${esc(t.author)}"></div>
          <div><label class="field">Degree</label><input type="text" id="t-degree" value="${esc(t.degree)}" placeholder="PhD, MS…"></div>
        </div>
        <label class="field">Word target (whole thesis)</label>
        <input type="number" id="t-target" min="0" step="1000" value="${t.targetWords || 0}">
        <div id="t-progress"></div>
        <div class="row spread" style="margin-top:14px"><strong>Chapters</strong><button class="btn small" id="add-ch">+ Add</button></div>
        <ul class="list" id="ch-list"></ul>
        <div class="row" style="margin-top:12px">
          <button class="btn small" id="export-thesis">Export thesis .md</button>
          <button class="btn small" id="print-thesis">Print / PDF</button>
        </div>
      </aside>
      <section class="content" id="ch-pane"></section>
    </div>`;
  $("#t-title").oninput = (ev) => { t.title = ev.target.value; saveThesisMeta(); };
  $("#t-author").oninput = (ev) => { t.author = ev.target.value; saveThesisMeta(); };
  $("#t-degree").oninput = (ev) => { t.degree = ev.target.value; saveThesisMeta(); };
  $("#t-target").oninput = (ev) => { t.targetWords = +ev.target.value || 0; saveThesisMeta(); renderChapterList(); };
  $("#add-ch").onclick = async () => {
    const title = prompt("Chapter title:");
    if (!title) return;
    const c = { id: db.uid(), title, order: Math.max(-1, ...state.chapters.map((x) => x.order)) + 1, content: "", targetWords: 5000, linkedEntries: [], notes: [], updatedAt: nowIso() };
    await db.put("chapters", c);
    state.chapters.push(c);
    state.currentChapterId = c.id;
    renderThesis();
  };
  $("#export-thesis").onclick = () => download(`${slug(t.title || "thesis")}.md`, thesisMarkdown());
  $("#print-thesis").onclick = printThesis;
  renderChapterList();
  renderChapter();
}

function renderChapterList() {
  const total = state.chapters.reduce((n, c) => n + words(c.content), 0);
  const target = state.thesis.targetWords || 0;
  $("#t-progress").innerHTML = `<div class="progress"><div style="width:${target ? Math.min(100, (100 * total) / target) : 0}%"></div></div>
    <div class="muted">${total.toLocaleString()} words${target ? ` of ${target.toLocaleString()}` : ""}</div>`;
  $("#ch-list").innerHTML = state.chapters.map((c, i) => {
    const w = words(c.content);
    return `<li data-id="${c.id}" class="${c.id === state.currentChapterId ? "active" : ""}">
      <div class="t">${i + 1}. ${esc(c.title)}</div>
      <div class="progress" style="height:4px"><div style="width:${c.targetWords ? Math.min(100, (100 * w) / c.targetWords) : 0}%"></div></div>
      <div class="m">${w.toLocaleString()} / ${(c.targetWords || 0).toLocaleString()} words</div></li>`;
  }).join("");
  $$("#ch-list li").forEach((li) => (li.onclick = () => { state.currentChapterId = li.dataset.id; renderChapterList(); renderChapter(); }));
}

const currentChapter = () => state.chapters.find((c) => c.id === state.currentChapterId);

async function renderChapter() {
  const c = currentChapter();
  const pane = $("#ch-pane");
  if (!c) { pane.innerHTML = `<div class="empty">Add a chapter to begin.</div>`; return; }
  const idx = state.chapters.indexOf(c);
  pane.innerHTML = `
    <div class="row spread">
      <input class="title" id="c-title" type="text" value="${esc(c.title)}" style="flex:1">
      <div class="row">
        <button class="btn small" id="up" ${idx === 0 ? "disabled" : ""}>↑</button>
        <button class="btn small" id="down" ${idx === state.chapters.length - 1 ? "disabled" : ""}>↓</button>
        <button class="btn small danger" id="del-ch">Delete</button>
      </div>
    </div>
    <div class="row muted">Target words: <input type="number" id="c-target" value="${c.targetWords || 0}" step="500" style="width:110px"> · <span id="wc"></span></div>
    <div class="tabs" style="margin-top:10px"><button class="active" data-tab="write">Write</button><button data-tab="preview">Preview</button></div>
    <textarea class="tall" id="c-content" placeholder="Write in Markdown. Use [CITE: …] and [TODO: …] markers freely.">${esc(c.content)}</textarea>
    <div class="md card" id="c-preview" hidden></div>

    <div class="card">
      <h3>Linked notebook entries</h3>
      <p class="muted">Link the experiments this chapter draws on. The AI tools use them as evidence.</p>
      <div class="checklist">${state.entries.length ? state.entries.map((e) => `
        <label><input type="checkbox" value="${e.id}" ${(c.linkedEntries || []).includes(e.id) ? "checked" : ""}>
          ${esc(e.date || "")} — ${esc(e.title || "Untitled")} ${e.project ? `<span class="muted">(${esc(e.project)})</span>` : ""}</label>`).join("")
        : `<span class="muted">No notebook entries yet.</span>`}</div>
    </div>

    <div class="card">
      <h3>Writing assistant</h3>
      <div class="row" id="tool-buttons"></div>
      <textarea id="t-ask" placeholder="Optional instructions (e.g. “focus on the Western blot results”, “aim for ~800 words”)" style="min-height:50px;margin-top:8px"></textarea>
      <div id="tool-out"></div>
      <div id="notes"></div>
    </div>`;

  const ta = $("#c-content");
  const wc = () => ($("#wc").textContent = `${words(ta.value).toLocaleString()} words`);
  wc();
  $("#c-title").oninput = (ev) => { c.title = ev.target.value; saveChapter(c); };
  $("#c-target").oninput = (ev) => { c.targetWords = +ev.target.value || 0; saveChapter(c); };
  ta.oninput = () => { c.content = ta.value; wc(); saveChapter(c); };
  $$(".tabs button", pane).forEach((b) => (b.onclick = () => {
    $$(".tabs button", pane).forEach((x) => x.classList.toggle("active", x === b));
    const prev = b.dataset.tab === "preview";
    ta.hidden = prev;
    $("#c-preview").hidden = !prev;
    if (prev) $("#c-preview").innerHTML = renderMarkdown(c.content) || `<p class="muted">Nothing written yet.</p>`;
  }));
  $$(".checklist input", pane).forEach((cb) => (cb.onchange = () => {
    c.linkedEntries = $$(".checklist input:checked", pane).map((x) => x.value);
    saveChapter(c);
  }));
  const move = async (d) => {
    const other = state.chapters[idx + d];
    [c.order, other.order] = [other.order, c.order];
    await db.put("chapters", c); await db.put("chapters", other);
    state.chapters.sort((a, b) => a.order - b.order);
    renderChapterList(); renderChapter();
  };
  $("#up").onclick = () => move(-1);
  $("#down").onclick = () => move(1);
  $("#del-ch").onclick = async () => {
    if (!confirm(`Delete chapter “${c.title}” and its text?`)) return;
    await db.del("chapters", c.id);
    state.chapters = state.chapters.filter((x) => x.id !== c.id);
    state.currentChapterId = state.chapters[0]?.id;
    renderThesis();
  };

  const A = await ai().catch(() => null);
  if (!A) { $("#tool-buttons").innerHTML = `<span class="muted">AI module failed to load.</span>`; return; }
  $("#tool-buttons").innerHTML = Object.entries(A.THESIS_TOOLS).map(([k, t]) => `<button class="btn" data-tool="${k}">${esc(t.label)}</button>`).join("")
    + `<button class="btn" id="stop-tool" hidden>Stop</button>`;
  $$("[data-tool]").forEach((b) => (b.onclick = () => runThesisTool(c, b.dataset.tool)));
  $("#stop-tool").onclick = () => state.aiAbort?.abort();
  renderNotes(c);
}

async function runThesisTool(c, key) {
  const A = await ai();
  const tool = A.THESIS_TOOLS[key];
  const linked = state.entries.filter((e) => (c.linkedEntries || []).includes(e.id));
  if ((key === "draft" || key === "consistency") && !linked.length) { toast("Link at least one notebook entry first."); return; }
  if ((key === "tighten" || key === "feedback" || key === "consistency" || key === "committee") && !c.content.trim()) { toast("Write some chapter text first."); return; }

  const content = [];
  const t = state.thesis;
  content.push({ type: "text", text: `Thesis: "${t.title || "(untitled)"}"${t.degree ? ` (${t.degree})` : ""}. Chapter outline: ${state.chapters.map((x) => x.title).join(" → ")}.` });
  for (const e of linked) {
    // Drafting/consistency benefit from seeing figures; other tools use text only to keep requests light.
    const { blocks } = await A.entryContentBlocks(e, { includeFiles: key === "draft" || key === "consistency" });
    content.push(...blocks);
  }
  content.push({ type: "text", text: `## Current text of the chapter "${c.title}"\n\n${c.content || "(empty)"}` });
  const ask = $("#t-ask").value.trim();
  content.push({ type: "text", text: `Task: ${tool.label} for the chapter "${c.title}".${ask ? `\nAdditional instructions: ${ask}` : ""}` });

  const out = $("#tool-out");
  out.innerHTML = `<div class="output md streaming"></div>`;
  const view = $(".output", out);
  const btns = $$("[data-tool]");
  btns.forEach((b) => (b.disabled = true));
  $("#stop-tool").hidden = false;
  state.aiAbort = new AbortController();
  try {
    const res = await A.runClaude({ system: tool.system(), content, signal: state.aiAbort.signal, onText: (_d, full) => (view.innerHTML = renderMarkdown(full)) });
    view.classList.remove("streaming");
    const actions = document.createElement("div");
    actions.className = "row";
    actions.style.marginTop = "8px";
    actions.innerHTML = `${tool.insertable ? `<button class="btn small primary" data-a="append">Append to chapter</button><button class="btn small" data-a="replace">Replace chapter text</button>` : ""}
      <button class="btn small" data-a="copy">Copy</button><button class="btn small" data-a="save">Save to notes</button>`;
    out.append(actions);
    const ta = $("#c-content");
    $$("button", actions).forEach((b) => (b.onclick = async () => {
      const a = b.dataset.a;
      if (a === "append") { c.content = (c.content.trim() ? c.content.trimEnd() + "\n\n" : "") + res.text; }
      if (a === "replace") {
        if (!confirm("Replace the chapter text? The previous version will be saved to notes.")) return;
        c.notes = [{ id: db.uid(), label: "Previous version (before replace)", text: c.content, at: nowIso() }, ...(c.notes || [])];
        c.content = res.text;
      }
      if (a === "copy") { await navigator.clipboard.writeText(res.text); toast("Copied."); return; }
      if (a === "save") { c.notes = [{ id: db.uid(), label: tool.label, text: res.text, at: nowIso() }, ...(c.notes || [])]; }
      ta.value = c.content;
      ta.dispatchEvent(new Event("input"));
      await db.put("chapters", c);
      renderNotes(c);
      toast(a === "save" ? "Saved to notes." : "Chapter updated.");
    }));
  } catch (err) {
    view.classList.remove("streaming");
    out.insertAdjacentHTML("beforeend", `<p style="color:var(--danger)">${esc(err.message)}</p>`);
  } finally {
    btns.forEach((b) => (b.disabled = false));
    const s = $("#stop-tool"); if (s) s.hidden = true;
    state.aiAbort = null;
  }
}

function renderNotes(c) {
  const box = $("#notes");
  if (!box) return;
  box.innerHTML = (c.notes || []).length ? `<h3 style="margin-top:16px">Saved notes</h3>` + c.notes.map((n) => `
    <details class="review" data-id="${n.id}"><summary>${esc(n.label)} · <span class="muted">${esc(fmtTime(n.at))}</span></summary>
      <div class="md">${renderMarkdown(n.text)}</div>
      <div class="row"><button class="btn small" data-a="copy">Copy</button><button class="btn small danger" data-a="del">Delete</button></div>
    </details>`).join("") : "";
  $$("details", box).forEach((d) => {
    const n = c.notes.find((x) => x.id === d.dataset.id);
    $("[data-a=copy]", d).onclick = () => navigator.clipboard.writeText(n.text).then(() => toast("Copied."));
    $("[data-a=del]", d).onclick = async () => { c.notes = c.notes.filter((x) => x.id !== n.id); await db.put("chapters", c); renderNotes(c); };
  });
}

function thesisMarkdown() {
  const t = state.thesis;
  return [
    `# ${t.title || "Untitled thesis"}`,
    [t.author, t.degree].filter(Boolean).join(" — "),
    ...state.chapters.map((c, i) => `## ${c.title === "Abstract" ? "" : `Chapter ${i}: `}${c.title}\n\n${c.content}`),
  ].filter(Boolean).join("\n\n") + "\n";
}

function printThesis() {
  const w = window.open("", "_blank");
  if (!w) { toast("Allow pop-ups to print the thesis."); return; }
  w.document.write(`<!DOCTYPE html><html><head><title>${esc(state.thesis.title || "Thesis")}</title>
    <style>body{font-family:Georgia,serif;max-width:720px;margin:40px auto;line-height:1.7;font-size:12pt} h2{page-break-before:always} table{border-collapse:collapse} td,th{border:1px solid #999;padding:4px}</style>
    </head><body>${renderMarkdown(thesisMarkdown()).replace(/<h2>/, "<h1>").replace(/<\/h2>/, "</h1>")}</body></html>`);
  w.document.close();
  w.focus();
  w.print();
}

// ================================================================= SETTINGS
async function renderSettings() {
  const A = await ai().catch(() => null);
  const s = A ? A.getSettings() : { apiKey: "", model: "claude-opus-5-5", effort: "high", field: "" };
  const models = [
    ["claude-opus-5-5", "Claude Opus 5.5 (recommended)"],
    ["claude-sonnet-5-5", "Claude Sonnet 5.5 (faster, cheaper)"],
    ["claude-fable-5-2", "Claude Fable 5.2 (most capable, most expensive)"],
    ["claude-haiku-5-5", "Claude Haiku 5.5 (fastest, cheapest)"],
  ];
  $("#app").innerHTML = `<section class="content" style="margin:0 auto">
    <h2>Settings</h2>
    <div class="card">
      <h3>AI reviewers (Claude)</h3>
      <p class="muted">The PI, journal-reviewer and thesis tools use the Anthropic API. Your key is stored only in this browser (localStorage) and is sent only to api.anthropic.com. Get a key at console.anthropic.com. Don't use this on a shared computer.</p>
      <label class="field">Anthropic API key</label>
      <input type="password" id="s-key" value="${esc(s.apiKey)}" placeholder="sk-ant-…" autocomplete="off">
      <div class="grid3" style="grid-template-columns:1fr 1fr">
        <div><label class="field">Model</label><select id="s-model">${models.map(([id, l]) => `<option value="${id}" ${id === s.model ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div><label class="field">Review depth (effort)</label><select id="s-effort">${["low", "medium", "high", "xhigh", "max"].map((x) => `<option ${x === s.effort ? "selected" : ""}>${x}</option>`).join("")}</select></div>
      </div>
      <label class="field">Your research field (helps reviewers calibrate)</label>
      <input type="text" id="s-field" value="${esc(s.field)}" placeholder="e.g. neuroimmunology, Alzheimer's disease mouse models">
      <div class="row" style="margin-top:12px"><button class="btn primary" id="s-save">Save settings</button><button class="btn" id="s-test">Test connection</button></div>
      <div id="s-test-out" class="muted" style="margin-top:8px"></div>
    </div>
    <div class="card">
      <h3>Data &amp; backup</h3>
      <p class="muted">All notebook entries, files and thesis chapters live in this browser's storage (IndexedDB) on this device. Export a backup regularly and keep it somewhere safe; your institution may also require a formal ELN for regulated work.</p>
      <div class="row">
        <button class="btn" id="b-export">Export full backup (.json)</button>
        <label class="btn">Import backup…<input type="file" id="b-import" accept="application/json,.json" hidden></label>
        <button class="btn danger" id="b-wipe">Erase all data</button>
      </div>
      <p class="muted" id="b-stats"></p>
    </div>
  </section>`;

  const files = state.entries.reduce((n, e) => n + (e.attachments || []).length, 0);
  $("#b-stats").textContent = `${state.entries.length} entries · ${files} files · ${state.chapters.length} chapters`;
  if (navigator.storage?.estimate) navigator.storage.estimate().then((est) => {
    $("#b-stats").textContent += ` · using ${(est.usage / 1048576).toFixed(1)} MB of ~${(est.quota / 1048576).toFixed(0)} MB`;
  });

  const save = () => A?.saveSettings({ apiKey: $("#s-key").value, model: $("#s-model").value, effort: $("#s-effort").value, field: $("#s-field").value });
  $("#s-save").onclick = () => { save(); toast("Settings saved."); };
  $("#s-test").onclick = async () => {
    save();
    const o = $("#s-test-out");
    o.textContent = "Testing…";
    try {
      const r = await A.runClaude({ system: "Reply with exactly: Connection OK", content: [{ type: "text", text: "ping" }] });
      o.textContent = `✅ ${r.text.trim()} (${r.model})`;
    } catch (err) { o.textContent = `❌ ${err.message}`; }
  };
  $("#b-export").onclick = async () => {
    download(`lab-notebook-backup-${today()}.json`, JSON.stringify(await db.exportAll()), "application/json");
    localStorage.setItem("ln.lastBackup", nowIso());
  };
  $("#b-import").onchange = async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const replace = confirm("Replace ALL current data with this backup?\n\nOK = replace everything · Cancel = merge (backup entries overwrite ones with the same ID)");
      await db.importAll(data, { replace });
      await load();
      toast("Backup imported.");
      renderSettings();
    } catch (err) { alert("Import failed: " + err.message); }
  };
  $("#b-wipe").onclick = async () => {
    if (prompt('This permanently deletes every entry, file and chapter in this browser. Type ERASE to confirm.') !== "ERASE") return;
    for (const s of db.STORES) await db.clear(s);
    await load();
    state.currentEntryId = state.currentChapterId = null;
    toast("All data erased.");
    renderSettings();
  };
}

// ---------------------------------------------------------------- boot
(async () => {
  if (navigator.storage?.persist) navigator.storage.persist(); // ask the browser not to evict our data
  await load();
  state.currentEntryId = state.entries[0]?.id ?? null;
  render();
  const last = localStorage.getItem("ln.lastBackup");
  if (state.entries.length >= 5 && (!last || Date.now() - Date.parse(last) > 14 * 864e5)) {
    toast("Reminder: export a backup in Settings — your data lives only in this browser.", 6000);
  }
})();
