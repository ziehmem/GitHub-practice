// #8 Figure lineage tracker: every thesis/manuscript figure panel is traced back to the
// notebook entries, raw data files, analysis and statistics that produced it.
import * as db from "./db.js";
import { renderMarkdown } from "./markdown.js";
import { $, $$, esc, nowIso, fmtTime, toast, debounce, download, slug, lightbox, readFile, verifyEntryHash } from "./util.js";

const N_UNITS = ["animals", "patients / donors", "independent cultures", "cells", "slices / sections", "wells", "fields of view", "technical replicates", "other"];
// Units where n alone usually does not represent independent biological replicates.
const NESTED_UNITS = ["cells", "slices / sections", "wells", "fields of view", "technical replicates"];
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const byNumber = (a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true });

function newPanel(label) {
  return {
    id: db.uid(), label, description: "", image: null, entryIds: [], fileRefs: [],
    analysis: { software: "", notes: "", file: null },
    stats: { test: "", n: "", nUnit: "", biologicalN: "", experiments: "", result: "", blinded: "unknown" },
  };
}

/** Lineage checks for one panel: [{ok, level, text}] where level is "error" | "warn". */
export function panelChecks(p, entries) {
  const linked = p.entryIds.map((id) => entries.find((e) => e.id === id)).filter(Boolean);
  const s = p.stats;
  const checks = [
    { ok: linked.length > 0, level: "error", text: "Linked to at least one notebook entry" },
    { ok: p.fileRefs.length > 0, level: "error", text: "Raw data file(s) selected" },
    { ok: linked.length > 0 && linked.every((e) => e.locked), level: "warn", text: "All linked entries are signed" },
    { ok: !!(p.analysis.software || p.analysis.notes || p.analysis.file), level: "error", text: "Analysis described (software, steps or script)" },
    { ok: !!s.test, level: "error", text: "Statistical test stated" },
    { ok: !!(s.n && s.nUnit), level: "error", text: "n and its unit stated" },
    { ok: s.blinded !== "unknown", level: "warn", text: "Blinding recorded" },
  ];
  if (NESTED_UNITS.includes(s.nUnit)) {
    checks.push({ ok: !!s.biologicalN, level: "error", text: `n is in ${s.nUnit}: number of animals / independent experiments given (pseudoreplication check)` });
  }
  return checks;
}

export function figureScore(fig, entries) {
  const all = fig.panels.flatMap((p) => panelChecks(p, entries));
  if (!all.length) return 0;
  return Math.round((100 * all.filter((c) => c.ok).length) / all.length);
}

// ---------------------------------------------------------------- thesis integration
/** List of figures assigned to a chapter, shown in the thesis editor. */
export async function chapterFigures(ctx, chapter, el) {
  if (!el) return;
  const figs = (await db.getAll("figures")).filter((f) => f.chapterId === chapter.id).sort(byNumber);
  el.innerHTML = `<div class="row spread"><h3>Figures in this chapter</h3><button class="btn small" id="cf-new">+ New figure</button></div>
    ${figs.length ? `<ul class="list">${figs.map((f) => `<li data-id="${f.id}"><span class="t">Figure ${esc(f.number)}. ${esc(f.title || "Untitled")}</span>
      <span class="m"> · ${f.panels.length} panel${f.panels.length === 1 ? "" : "s"} · lineage ${figureScore(f, ctx.state.entries)}% complete</span></li>`).join("")}</ul>`
      : `<p class="muted">No figures yet. Figures track which notebook entries, raw files, analysis and statistics each panel comes from.</p>`}`;
  $$("li[data-id]", el).forEach((li) => (li.onclick = () => ctx.openFigure(li.dataset.id)));
  $("#cf-new", el).onclick = async () => {
    const f = await createFigure(chapter.id);
    ctx.openFigure(f.id);
  };
}

async function createFigure(chapterId = "") {
  const figs = await db.getAll("figures");
  const nums = figs.map((f) => parseInt(f.number, 10)).filter((n) => !isNaN(n));
  const f = {
    id: db.uid(), number: String((nums.length ? Math.max(...nums) : 0) + 1), title: "", chapterId, legend: "",
    panels: [newPanel("A")], audits: [], createdAt: nowIso(), updatedAt: nowIso(),
  };
  await db.put("figures", f);
  return f;
}

// ---------------------------------------------------------------- main view
export async function renderFigures(ctx) {
  const { state } = ctx;
  const figs = (await db.getAll("figures")).sort(byNumber);
  if (!figs.some((f) => f.id === state.currentFigureId)) state.currentFigureId = figs[0]?.id ?? null;
  $("#app").innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="row spread"><strong>Figures</strong><button class="btn primary small" id="fg-new">+ New figure</button></div>
        <p class="muted">Trace every panel back to its notebook entries, raw files, analysis and statistics — so any reviewer or committee question can be answered in seconds.</p>
        <ul class="list" id="fg-list"></ul>
        ${figs.length ? `<button class="btn small" id="fg-export-all" style="margin-top:10px">Export lineage report (all figures)</button>` : ""}
      </aside>
      <section class="content" id="fg-pane"></section>
    </div>`;
  state.figs = figs;
  renderFigList(ctx);
  $("#fg-new").onclick = async () => { const f = await createFigure(); state.currentFigureId = f.id; renderFigures(ctx); };
  const ex = $("#fg-export-all");
  if (ex) ex.onclick = async () => download("figure-lineage-report.md", (await Promise.all(figs.map((f) => lineageMarkdown(f, state)))).join("\n\n---\n\n"));

  const fig = figs.find((f) => f.id === state.currentFigureId);
  if (!fig) {
    $("#fg-pane").innerHTML = `<div class="empty"><h2>Figure lineage</h2><p>Create a figure, add its panels, and link each panel to the notebook entries and raw data behind it.</p></div>`;
    return;
  }
  state.figureMode ??= "edit";
  renderFigure(ctx, fig);
}

function renderFigList(ctx) {
  const { state } = ctx;
  const list = $("#fg-list");
  if (!list) return;
  const chapters = Object.fromEntries(state.chapters.map((c) => [c.id, c.title]));
  list.innerHTML = [...state.figs].sort(byNumber).map((f) => {
    const sc = figureScore(f, state.entries);
    return `<li data-id="${f.id}" class="${f.id === state.currentFigureId ? "active" : ""}">
      <div class="t">Figure ${esc(f.number)}. ${esc(f.title || "Untitled")}</div>
      <div class="progress" style="height:4px"><div style="width:${sc}%;background:${sc === 100 ? "var(--ok)" : "var(--accent)"}"></div></div>
      <div class="m">${f.chapterId && chapters[f.chapterId] ? esc(chapters[f.chapterId]) + " · " : ""}${f.panels.length} panel${f.panels.length === 1 ? "" : "s"} · ${sc}% traced</div></li>`;
  }).join("") || `<li class="muted">No figures yet.</li>`;
  $$("li[data-id]", list).forEach((li) => (li.onclick = () => { state.currentFigureId = li.dataset.id; renderFigures(ctx); }));
}

function renderFigure(ctx, fig) {
  const { state } = ctx;
  const pane = $("#fg-pane");
  const save = debounce(async () => { fig.updatedAt = nowIso(); await db.put("figures", fig); renderFigList(ctx); }, 500);
  const saveNow = async () => { fig.updatedAt = nowIso(); await db.put("figures", fig); renderFigList(ctx); };

  pane.innerHTML = `
    <div class="row spread no-print">
      <div class="tabs" style="margin:0"><button data-mode="edit" class="${state.figureMode === "edit" ? "active" : ""}">Edit</button><button data-mode="trace" class="${state.figureMode === "trace" ? "active" : ""}">Trace lineage</button></div>
      <div class="row">
        <button class="btn small" id="fg-audit">🔍 AI audit</button>
        <button class="btn small" id="fg-export">Export lineage .md</button>
        <button class="btn small" id="fg-print">Print / PDF</button>
        <button class="btn small danger" id="fg-del">Delete</button>
      </div>
    </div>
    <div class="row" style="flex-wrap:nowrap;margin-top:10px">
      <span style="font-size:22px;font-weight:700;white-space:nowrap">Figure</span>
      <input type="text" id="fg-num" value="${esc(fig.number)}" style="width:70px;font-size:20px;font-weight:700">
      <input class="title" id="fg-title" type="text" placeholder="Figure title" value="${esc(fig.title)}">
    </div>
    <div class="grid3" style="grid-template-columns:1fr 2fr">
      <div><label class="field">Thesis chapter</label><select id="fg-ch"><option value="">— none —</option>${state.chapters.map((c) => `<option value="${c.id}" ${c.id === fig.chapterId ? "selected" : ""}>${esc(c.title)}</option>`).join("")}</select></div>
      <div><label class="field">Lineage status</label><div id="fg-score"></div></div>
    </div>
    <label class="field">Legend</label>
    <textarea id="fg-legend" placeholder="(A) Representative images of… (B) Quantification of… n = … mice per group; two-way ANOVA with…">${esc(fig.legend)}</textarea>
    <div id="fg-body"></div>
    <div id="fg-audit-out"></div>
    <div id="fg-audits"></div>`;

  const updateScore = () => {
    const sc = figureScore(fig, state.entries);
    $("#fg-score").innerHTML = `<div class="progress"><div style="width:${sc}%;background:${sc === 100 ? "var(--ok)" : "var(--accent)"}"></div></div><span class="muted">${sc}% of lineage checks pass across ${fig.panels.length} panel${fig.panels.length === 1 ? "" : "s"}</span>`;
  };
  updateScore();
  $("#fg-num").oninput = (e) => { fig.number = e.target.value.trim(); save(); };
  $("#fg-title").oninput = (e) => { fig.title = e.target.value; save(); };
  $("#fg-ch").onchange = (e) => { fig.chapterId = e.target.value; saveNow(); };
  $("#fg-legend").oninput = (e) => { fig.legend = e.target.value; save(); };
  $$("[data-mode]", pane).forEach((b) => (b.onclick = () => { state.figureMode = b.dataset.mode; renderFigure(ctx, fig); }));
  $("#fg-export").onclick = async () => download(`figure-${slug(fig.number)}-lineage.md`, await lineageMarkdown(fig, state));
  $("#fg-print").onclick = () => { state.figureMode = "trace"; renderFigure(ctx, fig); setTimeout(() => window.print(), 300); };
  $("#fg-del").onclick = async () => {
    if (!confirm(`Delete Figure ${fig.number} and its lineage records? (Notebook entries are not affected.)`)) return;
    await db.del("figures", fig.id);
    state.currentFigureId = null;
    renderFigures(ctx);
  };
  $("#fg-audit").onclick = () => auditFigure(ctx, fig);
  renderAudits(fig);

  if (state.figureMode === "trace") renderTrace(ctx, fig);
  else renderPanels(ctx, fig, { save, saveNow, updateScore });
}

// ---------------------------------------------------------------- edit mode
function renderPanels(ctx, fig, { save, saveNow, updateScore }) {
  const { state } = ctx;
  const body = $("#fg-body");
  body.innerHTML = "";
  const rerender = () => renderPanels(ctx, fig, { save, saveNow, updateScore });

  fig.panels.forEach((p, idx) => {
    const card = document.createElement("div");
    card.className = "card panel";
    const linked = p.entryIds.map((id) => state.entries.find((e) => e.id === id)).filter(Boolean);
    const checks = panelChecks(p, state.entries);
    card.innerHTML = `
      <div class="row spread">
        <div class="row"><span class="panel-label">${esc(p.label)}</span><input type="text" data-k="label" value="${esc(p.label)}" style="width:60px" title="Panel label"></div>
        <div class="row"><button class="btn small" data-k="up" ${idx === 0 ? "disabled" : ""}>↑</button><button class="btn small" data-k="down" ${idx === fig.panels.length - 1 ? "disabled" : ""}>↓</button><button class="btn small danger" data-k="del">Remove panel</button></div>
      </div>
      <div class="panel-grid">
        <div>
          <label class="field">What this panel shows</label>
          <textarea data-k="description" style="min-height:60px" placeholder="e.g. Iba1+ cell density in dura of 6-mo 5xFAD vs WT">${esc(p.description)}</textarea>
          <label class="field">Panel image (optional)</label>
          ${p.image ? `<img class="panel-img" alt="">` : ""}
          <div class="row"><label class="btn small">${p.image ? "Replace" : "Upload"} image<input type="file" data-k="image" accept="image/*" hidden></label>${p.image ? `<button class="btn small" data-k="rmimg">Remove</button>` : ""}</div>
        </div>
        <div>
          <label class="field">Lineage checks</label>
          <ul class="checks">${checks.map((c) => `<li class="${c.ok ? "ok" : c.level}">${c.ok ? "✔" : c.level === "error" ? "✖" : "!"} ${esc(c.text)}</li>`).join("")}</ul>
        </div>
      </div>

      <label class="field">Source notebook entries</label>
      <div class="checklist">${state.entries.length ? state.entries.map((e) => `<label><input type="checkbox" data-entry="${e.id}" ${p.entryIds.includes(e.id) ? "checked" : ""}>
        ${e.locked ? "🔒" : "📝"} ${esc(e.date || "")} — ${esc(e.title || "Untitled")} ${e.project ? `<span class="muted">(${esc(e.project)})</span>` : ""}</label>`).join("") : `<span class="muted">No notebook entries yet.</span>`}</div>

      ${linked.length ? `<label class="field">Raw data files used</label>
        <div class="checklist">${linked.map((e) => `<div class="muted" style="margin-top:4px">${esc(e.title || "Untitled")}</div>${(e.attachments || []).map((a) => `
          <label style="padding-left:14px"><input type="checkbox" data-file="${e.id}|${a.id}" ${p.fileRefs.some((r) => r.entryId === e.id && r.attId === a.id) ? "checked" : ""}> ${esc(a.name)}${a.caption ? ` <span class="muted">— ${esc(a.caption)}</span>` : ""}</label>`).join("") || `<span class="muted" style="padding-left:14px">no files attached to this entry</span>`}`).join("")}</div>` : ""}

      <label class="field">Analysis</label>
      <div class="grid3" style="grid-template-columns:1fr 2fr">
        <input type="text" data-a="software" placeholder="Software & version (e.g. Fiji 2.14, Prism 10)" value="${esc(p.analysis.software)}">
        <div class="row" style="flex-wrap:nowrap">
          ${p.analysis.file ? `<span class="badge">📎 ${esc(p.analysis.file.name)}</span><button class="btn small" data-k="rmscript">✕</button>` : ""}
          <label class="btn small">${p.analysis.file ? "Replace" : "Attach"} script / macro / settings<input type="file" data-k="script" hidden></label>
        </div>
      </div>
      <textarea data-a="notes" style="min-height:56px;margin-top:6px" placeholder="Processing steps: thresholding method, ROI selection, normalization, exclusions and why…">${esc(p.analysis.notes)}</textarea>

      <label class="field">Statistics</label>
      <div class="stats-grid">
        <input type="text" data-s="test" placeholder="Test (e.g. unpaired t-test, two-way ANOVA + Šidák)" value="${esc(p.stats.test)}">
        <input type="text" data-s="n" placeholder="n per group" value="${esc(p.stats.n)}">
        <select data-s="nUnit"><option value="">n unit…</option>${N_UNITS.map((u) => `<option ${u === p.stats.nUnit ? "selected" : ""}>${u}</option>`).join("")}</select>
        <input type="text" data-s="biologicalN" placeholder="From how many animals / independent experiments?" value="${esc(p.stats.biologicalN)}">
        <input type="text" data-s="result" placeholder="Result (e.g. p = 0.003, effect size)" value="${esc(p.stats.result)}">
        <select data-s="blinded">${[["unknown", "Blinding: not recorded"], ["yes", "Analysis blinded"], ["no", "Not blinded"]].map(([v, l]) => `<option value="${v}" ${v === p.stats.blinded ? "selected" : ""}>${l}</option>`).join("")}</select>
      </div>`;

    const img = $(".panel-img", card);
    if (img) { img.src = p.image.data; img.onclick = () => lightbox(p.image.data); }
    const refreshChecks = () => {
      const cs = panelChecks(p, state.entries);
      $(".checks", card).innerHTML = cs.map((c) => `<li class="${c.ok ? "ok" : c.level}">${c.ok ? "✔" : c.level === "error" ? "✖" : "!"} ${esc(c.text)}</li>`).join("");
      updateScore();
    };
    $("[data-k=label]", card).oninput = (e) => { p.label = e.target.value; $(".panel-label", card).textContent = p.label; save(); };
    $("[data-k=description]", card).oninput = (e) => { p.description = e.target.value; save(); };
    $$("[data-a]", card).forEach((el) => (el.oninput = () => { p.analysis[el.dataset.a] = el.value; save(); refreshChecks(); }));
    $$("[data-s]", card).forEach((el) => {
      const h = async () => {
        const unitChanged = el.dataset.s === "nUnit";
        p.stats[el.dataset.s] = el.value;
        if (unitChanged) { await saveNow(); rerender(); } else { save(); refreshChecks(); }
      };
      el.oninput = h;
      if (el.tagName === "SELECT") { el.oninput = null; el.onchange = h; }
    });
    $$("[data-entry]", card).forEach((cb) => (cb.onchange = async () => {
      const id = cb.dataset.entry;
      p.entryIds = cb.checked ? [...p.entryIds, id] : p.entryIds.filter((x) => x !== id);
      if (!cb.checked) p.fileRefs = p.fileRefs.filter((r) => r.entryId !== id);
      await saveNow(); rerender();
    }));
    $$("[data-file]", card).forEach((cb) => (cb.onchange = async () => {
      const [entryId, attId] = cb.dataset.file.split("|");
      p.fileRefs = cb.checked ? [...p.fileRefs, { entryId, attId }] : p.fileRefs.filter((r) => !(r.entryId === entryId && r.attId === attId));
      await saveNow(); refreshChecks();
    }));
    $("[data-k=image]", card).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      p.image = await readFile(f);
      await saveNow(); rerender();
    };
    const rmimg = $("[data-k=rmimg]", card);
    if (rmimg) rmimg.onclick = async () => { p.image = null; await saveNow(); rerender(); };
    $("[data-k=script]", card).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      p.analysis.file = await readFile(f);
      await saveNow(); rerender();
    };
    const rms = $("[data-k=rmscript]", card);
    if (rms) rms.onclick = async () => { p.analysis.file = null; await saveNow(); rerender(); };
    const move = async (d) => { const j = idx + d; [fig.panels[idx], fig.panels[j]] = [fig.panels[j], fig.panels[idx]]; await saveNow(); rerender(); };
    $("[data-k=up]", card).onclick = () => move(-1);
    $("[data-k=down]", card).onclick = () => move(1);
    $("[data-k=del]", card).onclick = async () => {
      if (!confirm(`Remove panel ${p.label}?`)) return;
      fig.panels.splice(idx, 1);
      await saveNow(); rerender();
    };
    body.append(card);
  });

  const add = document.createElement("button");
  add.className = "btn no-print";
  add.textContent = "+ Add panel";
  add.onclick = async () => {
    const used = new Set(fig.panels.map((p) => p.label));
    fig.panels.push(newPanel([...LETTERS].find((l) => !used.has(l)) || String(fig.panels.length + 1)));
    await saveNow(); rerender();
  };
  body.append(add);
}

// ---------------------------------------------------------------- trace mode
async function renderTrace(ctx, fig) {
  const { state } = ctx;
  const body = $("#fg-body");
  body.innerHTML = `<div class="row no-print" style="margin:12px 0"><button class="btn small" id="tr-verify">Verify signatures of all linked entries</button><span class="muted" id="tr-verify-out"></span></div>`;
  for (const p of fig.panels) {
    const linked = p.entryIds.map((id) => state.entries.find((e) => e.id === id)).filter(Boolean);
    const checks = panelChecks(p, state.entries);
    const failing = checks.filter((c) => !c.ok);
    const el = document.createElement("div");
    el.className = "card trace";
    el.innerHTML = `
      <div class="row spread"><h3>Panel ${esc(p.label)}${p.description ? ` — ${esc(p.description)}` : ""}</h3>
        ${failing.length ? `<span class="badge warn">${failing.length} gap${failing.length > 1 ? "s" : ""}</span>` : `<span class="badge ok">fully traced</span>`}</div>
      ${p.image ? `<img class="panel-img" alt="">` : ""}
      <div class="tree">
        <div class="node"><strong>📊 Statistics:</strong> ${esc(p.stats.test || "— test not stated —")}; n = ${esc(p.stats.n || "?")} ${esc(p.stats.nUnit || "")}${p.stats.biologicalN ? ` (from ${esc(p.stats.biologicalN)})` : ""}${p.stats.result ? `; ${esc(p.stats.result)}` : ""}; blinding: ${esc(p.stats.blinded)}</div>
        <div class="node"><strong>🧮 Analysis:</strong> ${esc(p.analysis.software || "— software not stated —")}${p.analysis.file ? ` · script <a href="#" data-dl-script>${esc(p.analysis.file.name)}</a>` : ""}
          ${p.analysis.notes ? `<div class="muted" style="white-space:pre-wrap">${esc(p.analysis.notes)}</div>` : ""}</div>
        ${linked.map((e) => `
          <div class="node"><strong>${e.locked ? "🔒" : "📝"} Notebook:</strong> <a href="#" data-open="${e.id}">${esc(e.date || "")} — ${esc(e.title || "Untitled")}</a>
            ${e.locked ? `<span class="muted">signed by ${esc(e.locked.by || "?")}, ${esc(fmtTime(e.locked.at))} · SHA-256 ${esc(e.locked.hash.slice(0, 12))}…</span> <span class="verify" data-entry="${e.id}"></span>` : `<span class="badge warn">unsigned draft</span>`}
            <div class="files">${p.fileRefs.filter((r) => r.entryId === e.id).map((r) => {
              const a = (e.attachments || []).find((x) => x.id === r.attId);
              if (!a) return `<div class="file"><div class="ph">❓</div><div class="name">missing file</div></div>`;
              return `<div class="file">${a.type.startsWith("image/") && a.data ? `<img data-att="${e.id}|${a.id}" alt="">` : `<div class="ph">${a.type === "application/pdf" ? "📄" : "📈"}</div>`}
                <div class="name" title="${esc(a.name)}">${esc(a.name)}</div>${a.caption ? `<div class="muted">${esc(a.caption)}</div>` : ""}</div>`;
            }).join("")}</div>
          </div>`).join("") || `<div class="node"><span class="badge warn">No notebook entries linked</span></div>`}
      </div>
      ${failing.length ? `<ul class="checks">${failing.map((c) => `<li class="${c.level}">${c.level === "error" ? "✖" : "!"} ${esc(c.text)}</li>`).join("")}</ul>` : ""}`;
    const img = $(".panel-img", el);
    if (img) { img.src = p.image.data; img.onclick = () => lightbox(p.image.data); }
    $$("img[data-att]", el).forEach((im) => {
      const [eid, aid] = im.dataset.att.split("|");
      const a = state.entries.find((x) => x.id === eid).attachments.find((x) => x.id === aid);
      im.src = a.data; im.onclick = () => lightbox(a.data);
    });
    $$("[data-open]", el).forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); ctx.openEntry(a.dataset.open); }));
    const dl = $("[data-dl-script]", el);
    if (dl) dl.onclick = (ev) => { ev.preventDefault(); const f = p.analysis.file; download(f.name, f.text ?? "", f.type); };
    body.append(el);
  }
  $("#tr-verify").onclick = async () => {
    let ok = 0, bad = 0;
    for (const span of $$(".verify", body)) {
      const e = state.entries.find((x) => x.id === span.dataset.entry);
      const good = await verifyEntryHash(e);
      span.textContent = good ? "✅ verified" : "⚠️ content changed since signing";
      good ? ok++ : bad++;
    }
    $("#tr-verify-out").textContent = `${ok} verified${bad ? `, ${bad} failed` : ""}.`;
  };
}

// ---------------------------------------------------------------- report
export async function lineageMarkdown(fig, state) {
  const out = [`# Figure ${fig.number}. ${fig.title || "Untitled"}`, `**Legend:** ${fig.legend || "—"}`, `Lineage completeness: ${figureScore(fig, state.entries)}% · report generated ${new Date().toISOString()}`];
  for (const p of fig.panels) {
    const linked = p.entryIds.map((id) => state.entries.find((e) => e.id === id)).filter(Boolean);
    const lines = [`## Panel ${p.label}${p.description ? ` — ${p.description}` : ""}`];
    lines.push(`- **Statistics:** ${p.stats.test || "not stated"}; n = ${p.stats.n || "?"} ${p.stats.nUnit || ""}${p.stats.biologicalN ? ` (from ${p.stats.biologicalN})` : ""}${p.stats.result ? `; ${p.stats.result}` : ""}; blinding: ${p.stats.blinded}`);
    lines.push(`- **Analysis:** ${p.analysis.software || "not stated"}${p.analysis.file ? `; script: \`${p.analysis.file.name}\`` : ""}${p.analysis.notes ? `\n  - ${p.analysis.notes.replace(/\n/g, "\n  - ")}` : ""}`);
    for (const e of linked) {
      const sig = e.locked ? `signed by ${e.locked.by || "?"} on ${e.locked.at}, SHA-256 \`${e.locked.hash}\` (${(await verifyEntryHash(e)) ? "verified" : "VERIFICATION FAILED"})` : "UNSIGNED draft";
      lines.push(`- **Notebook entry:** ${e.date || ""} — ${e.title || "Untitled"} (${sig})`);
      for (const r of p.fileRefs.filter((x) => x.entryId === e.id)) {
        const a = (e.attachments || []).find((x) => x.id === r.attId);
        lines.push(`  - Raw file: \`${a ? a.name : "MISSING"}\`${a?.caption ? ` — ${a.caption}` : ""}`);
      }
    }
    const gaps = panelChecks(p, state.entries).filter((c) => !c.ok);
    if (gaps.length) lines.push(`- **Open gaps:** ${gaps.map((g) => g.text).join("; ")}`);
    out.push(lines.join("\n"));
  }
  return out.join("\n\n") + "\n";
}

// ---------------------------------------------------------------- AI audit
async function auditFigure(ctx, fig) {
  const { state } = ctx;
  const A = await ctx.ai();
  const out = $("#fg-audit-out");
  const btn = $("#fg-audit");
  const content = [{ type: "text", text: await lineageMarkdown(fig, state) }];
  // Panel images, then the linked entries with their raw files, so Claude can compare legend vs. records.
  for (const p of fig.panels) {
    if (p.image?.data) {
      content.push({ type: "text", text: `Image of panel ${p.label} as it appears in the figure:` });
      const { blocks } = await A.entryContentBlocks({ title: `Figure ${fig.number}`, attachments: [{ ...p.image, name: `panel ${p.label}` }] });
      content.push(...blocks.slice(0, -1)); // drop the synthetic entry text
    }
  }
  const entryIds = [...new Set(fig.panels.flatMap((p) => p.entryIds))];
  for (const id of entryIds) {
    const e = state.entries.find((x) => x.id === id);
    if (!e) continue;
    const used = new Set(fig.panels.flatMap((p) => p.fileRefs.filter((r) => r.entryId === id).map((r) => r.attId)));
    const { blocks } = await A.entryContentBlocks({ ...e, attachments: (e.attachments || []).filter((a) => used.has(a.id)) });
    content.push(...blocks);
  }
  content.push({ type: "text", text: `Audit Figure ${fig.number} as described above.` });

  out.innerHTML = `<div class="card"><h3>AI audit</h3><div class="output md streaming"></div></div>`;
  const view = $(".output", out);
  btn.disabled = true;
  try {
    const res = await A.runClaude({ system: A.FIGURE_AUDIT_SYSTEM(), content, onText: (_d, full) => (view.innerHTML = renderMarkdown(full)) });
    fig.audits = [{ id: db.uid(), text: res.text, model: res.model, at: nowIso() }, ...(fig.audits || [])];
    await db.put("figures", fig);
    out.innerHTML = "";
    renderAudits(fig, fig.audits[0].id);
    toast("Audit saved with the figure.");
  } catch (err) {
    view.classList.remove("streaming");
    out.insertAdjacentHTML("beforeend", `<p style="color:var(--danger)">${esc(err.message)}</p>`);
  } finally {
    view.classList.remove("streaming");
    btn.disabled = false;
  }
}

function renderAudits(fig, openId) {
  const box = $("#fg-audits");
  if (!box) return;
  box.innerHTML = (fig.audits || []).map((a) => `
    <details class="review" data-id="${a.id}" ${a.id === openId ? "open" : ""}><summary>AI audit · <span class="muted">${esc(fmtTime(a.at))}</span></summary>
      <div class="md">${renderMarkdown(a.text)}</div>
      <div class="row no-print"><button class="btn small danger" data-del>Delete</button></div></details>`).join("");
  $$("details", box).forEach((d) => ($("[data-del]", d).onclick = async () => {
    fig.audits = fig.audits.filter((x) => x.id !== d.dataset.id);
    await db.put("figures", fig);
    renderAudits(fig);
  }));
}
