// #7 Hypothesis collision detector ("Literature watch").
// Claude extracts claims from your notebook, Europe PMC is searched for new papers and preprints,
// and Claude flags papers that scoop, contradict, support or extend each claim.
import * as db from "./db.js";
import { $, $$, esc, nowIso, fmtTime, toast } from "./util.js";

const RELATIONS = {
  scoops: { label: "Scoops", icon: "🚨", cls: "rel-scoops", help: "Same finding already published" },
  contradicts: { label: "Contradicts", icon: "⚠️", cls: "rel-contradicts", help: "Incompatible result" },
  supports: { label: "Supports", icon: "✅", cls: "rel-supports", help: "Independent supporting evidence" },
  extends: { label: "Extends", icon: "➕", cls: "rel-extends", help: "Builds on the same question" },
  method: { label: "Method", icon: "🛠️", cls: "rel-method", help: "Relevant method or reagent" },
};
const REL_ORDER = ["scoops", "contradicts", "supports", "extends", "method"];
const CONF_RANK = { high: 0, medium: 1, low: 2 };

const EPMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";

const stripTags = (s = "") => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const isoDaysAgo = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);

/** Search Europe PMC (journals + bioRxiv/medRxiv and other preprints). Only the query terms leave the browser. */
export async function searchEuropePMC(query, { fromDate, pageSize = 15 } = {}) {
  const to = new Date().toISOString().slice(0, 10);
  const q = `(${query}) AND FIRST_PDATE:[${fromDate} TO ${to}]`;
  const url = `${EPMC}?query=${encodeURIComponent(q)}&format=json&resultType=core&pageSize=${pageSize}&sort=${encodeURIComponent("FIRST_PDATE_D desc")}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Europe PMC search failed (${res.status})`);
  const data = await res.json();
  return (data.resultList?.result || []).map((r) => {
    const preprint = r.source === "PPR" || (r.pubTypeList?.pubType || []).some((t) => /preprint/i.test(t));
    return {
      id: `${r.source}:${r.id}`,
      title: stripTags(r.title || ""),
      authors: r.authorString || "",
      venue: r.journalInfo?.journal?.title || r.bookOrReportDetails?.publisher || (preprint ? "Preprint" : r.source),
      date: r.firstPublicationDate || r.firstIndexDate || "",
      abstract: stripTags(r.abstractText || ""),
      doi: r.doi || "",
      url: r.doi ? `https://doi.org/${r.doi}` : `https://europepmc.org/article/${r.source}/${r.id}`,
      preprint,
    };
  });
}

// ---------------------------------------------------------------- data
async function loadAll() {
  const [claims, alerts, meta] = await Promise.all([db.getAll("claims"), db.getAll("alerts"), db.get("meta", "litwatch")]);
  return { claims, alerts, meta: meta || { id: "litwatch", lookbackDays: 180, perClaim: 15, lastScan: null, seen: {} } };
}

/** Banner shown on a notebook entry when papers have been flagged against its claims. */
export async function entryAlertBanner(ctx, entry, el) {
  if (!el) return;
  const alerts = (await db.getAll("alerts")).filter((a) => a.entryId === entry.id && !a.dismissed);
  if (!alerts.length) { el.innerHTML = ""; return; }
  const counts = REL_ORDER.map((r) => [r, alerts.filter((a) => a.relation === r).length]).filter(([, n]) => n);
  el.innerHTML = `<div class="alert-banner no-print">📚 Literature watch flagged ${alerts.length} paper${alerts.length > 1 ? "s" : ""} for this entry:
    ${counts.map(([r, n]) => `<span class="badge ${RELATIONS[r].cls}">${RELATIONS[r].icon} ${n} ${RELATIONS[r].label.toLowerCase()}</span>`).join(" ")}
    <button class="btn small" id="open-lit">View</button></div>`;
  $("#open-lit", el).onclick = () => { ctx.state.litFilterEntry = entry.id; document.querySelector('[data-view="literature"]')?.click(); };
}

// ---------------------------------------------------------------- view
export async function renderLiterature(ctx) {
  const { state } = ctx;
  const { claims, alerts, meta } = await loadAll();
  const entryById = Object.fromEntries(state.entries.map((e) => [e.id, e]));
  const entriesWithoutClaims = state.entries.filter((e) => !claims.some((c) => c.entryId === e.id));
  const f = (state.litFilter ??= { relation: "", showDismissed: false });
  const filterEntry = state.litFilterEntry;

  let shown = alerts.filter((a) => (f.showDismissed || !a.dismissed) && (!f.relation || a.relation === f.relation) && (!filterEntry || a.entryId === filterEntry));
  shown.sort((a, b) => REL_ORDER.indexOf(a.relation) - REL_ORDER.indexOf(b.relation) || CONF_RANK[a.confidence] - CONF_RANK[b.confidence] || (b.paper.date || "").localeCompare(a.paper.date || ""));

  $("#app").innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <strong>How it works</strong>
        <ol class="muted" style="padding-left:18px">
          <li>Claude reads your notebook entries and writes down the claims each one makes, with a search query.</li>
          <li>Europe PMC is searched for papers and preprints (bioRxiv, medRxiv…) published in the lookback window.</li>
          <li>Claude compares each new abstract with your claims and flags papers that scoop, contradict, support or extend your work.</li>
        </ol>
        <p class="muted">Privacy: only the search queries go to Europe PMC. Your claims and notebook text go only to the Anthropic API.</p>
        <label class="field">Lookback window (days)</label>
        <input type="number" id="lw-days" min="7" max="3650" value="${meta.lookbackDays}">
        <label class="field">Max papers per claim per scan</label>
        <input type="number" id="lw-per" min="5" max="50" value="${meta.perClaim}">
        <button class="btn primary" id="lw-scan" style="margin-top:12px;width:100%" ${claims.some((c) => c.active) ? "" : "disabled"}>🔎 Scan literature now</button>
        <p class="muted">${meta.lastScan ? `Last scan: ${esc(fmtTime(meta.lastScan))}` : "Not scanned yet."}</p>
        <div id="lw-progress" class="muted"></div>
      </aside>
      <section class="content">
        <h2 style="margin-top:0">Literature watch</h2>

        <div class="card">
          <div class="row spread"><h3>Your claims (${claims.length})</h3>
            <div class="row">
              <button class="btn small" id="lw-extract" ${state.entries.length ? "" : "disabled"}>✨ Extract claims from notebook${entriesWithoutClaims.length ? ` (${entriesWithoutClaims.length} new entr${entriesWithoutClaims.length > 1 ? "ies" : "y"})` : ""}</button>
              <button class="btn small" id="lw-add">+ Add claim</button>
            </div>
          </div>
          <p class="muted">Edit the wording and search query freely — better queries mean fewer missed papers. Untick a claim to stop watching it.</p>
          <div id="claims">${claims.length ? "" : `<p class="muted">No claims yet. Write some notebook entries, then click “Extract claims from notebook”.</p>`}</div>
        </div>

        <div class="card">
          <div class="row spread">
            <h3>Flagged papers (${shown.length})</h3>
            <div class="row">
              ${filterEntry ? `<span class="badge">Entry: ${esc(entryById[filterEntry]?.title || "?")} <a href="#" id="lw-clear-entry">✕</a></span>` : ""}
              <select id="lw-rel" style="width:auto"><option value="">All relations</option>${REL_ORDER.map((r) => `<option value="${r}" ${f.relation === r ? "selected" : ""}>${RELATIONS[r].icon} ${RELATIONS[r].label}</option>`).join("")}</select>
              <label class="row" style="gap:4px"><input type="checkbox" id="lw-dismissed" ${f.showDismissed ? "checked" : ""}> show dismissed</label>
            </div>
          </div>
          <div id="alerts">${shown.length ? "" : `<p class="muted">Nothing flagged${alerts.length ? " with these filters" : " yet"}.</p>`}</div>
        </div>
      </section>
    </div>`;

  // ---- settings
  const saveMeta = async () => {
    meta.lookbackDays = Math.max(7, +$("#lw-days").value || 180);
    meta.perClaim = Math.min(50, Math.max(5, +$("#lw-per").value || 15));
    await db.put("meta", meta);
  };
  $("#lw-days").onchange = saveMeta;
  $("#lw-per").onchange = saveMeta;
  $("#lw-rel").onchange = (e) => { f.relation = e.target.value; renderLiterature(ctx); };
  $("#lw-dismissed").onchange = (e) => { f.showDismissed = e.target.checked; renderLiterature(ctx); };
  const clr = $("#lw-clear-entry");
  if (clr) clr.onclick = (e) => { e.preventDefault(); state.litFilterEntry = null; renderLiterature(ctx); };

  // ---- claims list
  const claimsBox = $("#claims");
  for (const c of claims.sort((a, b) => (entryById[b.entryId]?.date || "").localeCompare(entryById[a.entryId]?.date || ""))) {
    const el = document.createElement("div");
    el.className = "claim";
    const n = alerts.filter((a) => a.claimId === c.id && !a.dismissed).length;
    el.innerHTML = `
      <div class="row spread">
        <label class="row" style="gap:6px"><input type="checkbox" data-k="active" ${c.active ? "checked" : ""}> <span class="badge">${esc(c.kind)}</span>
          ${c.entryId && entryById[c.entryId] ? `<a href="#" data-k="entry" class="muted">${esc(entryById[c.entryId].date || "")} — ${esc(entryById[c.entryId].title || "Untitled")}</a>` : `<span class="muted">manual claim</span>`}</label>
        <div class="row">${n ? `<span class="badge">${n} flagged</span>` : ""}<button class="btn small danger" data-k="del">Delete</button></div>
      </div>
      <textarea data-k="claim" style="min-height:44px;margin-top:6px">${esc(c.claim)}</textarea>
      <div class="row" style="flex-wrap:nowrap"><span class="muted" style="white-space:nowrap">Search:</span><input type="text" data-k="query" value="${esc(c.query)}"></div>`;
    const save = async () => { await db.put("claims", c); };
    $("[data-k=active]", el).onchange = (e) => { c.active = e.target.checked; save(); };
    $("[data-k=claim]", el).onchange = (e) => { c.claim = e.target.value; save(); };
    $("[data-k=query]", el).onchange = (e) => { c.query = e.target.value; c.checked = []; save(); };
    $("[data-k=del]", el).onclick = async () => {
      if (!confirm("Delete this claim and its flagged papers?")) return;
      await db.del("claims", c.id);
      for (const a of alerts.filter((x) => x.claimId === c.id)) await db.del("alerts", a.id);
      renderLiterature(ctx);
    };
    const link = $("[data-k=entry]", el);
    if (link) link.onclick = (e) => { e.preventDefault(); ctx.openEntry(c.entryId); };
    claimsBox.append(el);
  }

  $("#lw-add").onclick = async () => {
    const text = prompt("Claim (a finding, hypothesis or method of yours):");
    if (!text) return;
    const query = prompt("Europe PMC search query (e.g. SPP1 AND (microglia OR macrophage) AND Alzheimer):", text.split(/\s+/).slice(0, 5).join(" AND "));
    if (!query) return;
    await db.put("claims", { id: db.uid(), entryId: null, claim: text, kind: "finding", query, active: true, createdAt: nowIso(), checked: [] });
    renderLiterature(ctx);
  };

  $("#lw-extract").onclick = () => extractClaims(ctx, entriesWithoutClaims.length ? entriesWithoutClaims : state.entries, claims);
  $("#lw-scan").onclick = async () => { await saveMeta(); scan(ctx); };

  // ---- alerts list
  const box = $("#alerts");
  for (const a of shown) {
    const R = RELATIONS[a.relation];
    const claim = claims.find((c) => c.id === a.claimId);
    const el = document.createElement("div");
    el.className = `alert ${R.cls}${a.dismissed ? " dismissed" : ""}${a.read ? "" : " unread"}`;
    el.innerHTML = `
      <div class="row spread">
        <div class="row"><span class="badge ${R.cls}" title="${esc(R.help)}">${R.icon} ${R.label}</span><span class="muted">${esc(a.confidence)} confidence</span>
          ${a.paper.preprint ? `<span class="badge warn">preprint — not peer reviewed</span>` : ""}</div>
        <span class="muted">${esc(a.paper.date)}</span>
      </div>
      <div class="paper-title"><a href="${esc(a.paper.url)}" target="_blank" rel="noopener noreferrer">${esc(a.paper.title)}</a></div>
      <div class="muted">${esc(a.paper.authors.slice(0, 180))}${a.paper.authors.length > 180 ? "…" : ""} · <em>${esc(a.paper.venue)}</em></div>
      <div class="vs"><strong>Your claim:</strong> ${esc(claim?.claim || "(deleted claim)")}</div>
      <div><strong>Why it was flagged:</strong> ${esc(a.rationale)}</div>
      ${a.evidence ? `<blockquote>“${esc(a.evidence)}”</blockquote>` : ""}
      <details><summary class="muted">Abstract</summary><p>${esc(a.paper.abstract || "No abstract available.")}</p></details>
      <div class="row no-print" style="margin-top:6px">
        ${a.entryId ? `<button class="btn small" data-k="entry">Open entry</button><button class="btn small" data-k="log">Log to entry</button>` : ""}
        <button class="btn small" data-k="read">${a.read ? "Mark unread" : "Mark read"}</button>
        <button class="btn small" data-k="dismiss">${a.dismissed ? "Restore" : "Dismiss"}</button>
      </div>`;
    const save = () => db.put("alerts", a);
    $("[data-k=read]", el).onclick = async () => { a.read = !a.read; await save(); renderLiterature(ctx); };
    $("[data-k=dismiss]", el).onclick = async () => { a.dismissed = !a.dismissed; a.read = true; await save(); renderLiterature(ctx); };
    const open = $("[data-k=entry]", el);
    if (open) open.onclick = () => ctx.openEntry(a.entryId);
    const log = $("[data-k=log]", el);
    if (log) log.onclick = async () => {
      const e = entryById[a.entryId];
      e.reviews = [{
        id: db.uid(), persona: "literature", label: `Literature watch: ${R.label.toLowerCase()}`, question: claim?.claim || "",
        text: `**[${a.paper.title}](${a.paper.url})**  \n${a.paper.authors.slice(0, 200)} — *${a.paper.venue}*, ${a.paper.date}${a.paper.preprint ? " (preprint)" : ""}\n\n${a.rationale}\n\n> ${a.evidence}`,
        model: "", at: nowIso(),
      }, ...(e.reviews || [])];
      await db.put("entries", e);
      a.read = true; await save();
      toast("Saved to the entry's review history.");
      renderLiterature(ctx);
    };
    box.append(el);
  }
}

// ---------------------------------------------------------------- actions
async function extractClaims(ctx, entries, existing) {
  const A = await ctx.ai();
  const btn = $("#lw-extract");
  const substantive = entries.filter((e) => [e.objective, e.methods, e.observations, e.conclusions].join("").trim().length > 40);
  if (!substantive.length) { toast("Those entries don't have enough written content to extract claims from."); return; }
  btn.disabled = true;
  const progress = $("#lw-progress");
  let added = 0;
  try {
    // Batch entries so each request stays small.
    for (let i = 0; i < substantive.length; i += 8) {
      const batch = substantive.slice(i, i + 8);
      btn.textContent = `Extracting… (${Math.min(i + 8, substantive.length)}/${substantive.length})`;
      const content = batch.map((e) => ({ type: "text", text: `<entry id="${e.id}">\n${A.entryToText(e)}\n</entry>` }));
      content.push({ type: "text", text: `Existing claims already being watched (do not duplicate):\n${existing.map((c) => `- ${c.claim}`).join("\n") || "(none)"}` });
      const out = await A.runJSON({ system: A.CLAIM_SYSTEM, content, schema: A.CLAIM_SCHEMA });
      const ids = new Set(batch.map((e) => e.id));
      for (const c of out.claims || []) {
        if (!ids.has(c.entry_id) || !c.claim.trim()) continue;
        await db.put("claims", { id: db.uid(), entryId: c.entry_id, claim: c.claim.trim(), kind: c.kind, query: c.search_query.trim(), active: true, createdAt: nowIso(), checked: [] });
        added++;
      }
    }
    toast(`Added ${added} claim${added === 1 ? "" : "s"}. Review the wording, then scan.`);
  } catch (err) {
    progress.textContent = `❌ ${err.message}`;
  }
  renderLiterature(ctx);
}

async function scan(ctx) {
  const A = await ctx.ai();
  const { claims, alerts, meta } = await loadAll();
  const active = claims.filter((c) => c.active && c.query.trim());
  const progress = $("#lw-progress");
  const btn = $("#lw-scan");
  btn.disabled = true;
  const fromDate = isoDaysAgo(meta.lookbackDays);
  const known = new Set(alerts.map((a) => `${a.claimId}|${a.paper.id}`));

  try {
    // 1. Search: collect papers per claim, skipping papers already judged for that claim.
    const papers = new Map(); // paperId -> paper
    const pairs = []; // [claim, paperId]
    for (const [i, c] of active.entries()) {
      progress.textContent = `Searching Europe PMC… (${i + 1}/${active.length})`;
      let results;
      try { results = await searchEuropePMC(c.query, { fromDate, pageSize: meta.perClaim }); }
      catch (err) { progress.textContent = `⚠️ Search failed for “${c.claim.slice(0, 60)}”: ${err.message}`; continue; }
      c.checked ??= [];
      for (const p of results) {
        if (c.checked.includes(p.id)) continue;
        papers.set(p.id, p);
        pairs.push([c, p.id]);
      }
    }
    if (!pairs.length) {
      meta.lastScan = nowIso(); await db.put("meta", meta);
      await renderLiterature(ctx);
      $("#lw-progress").textContent = "No new papers since the last scan.";
      return;
    }

    // 2. Judge: send claims + abstracts to Claude in batches of ~20 papers.
    const paperIds = [...papers.keys()];
    let flagged = 0;
    for (let i = 0; i < paperIds.length; i += 20) {
      const batchIds = paperIds.slice(i, i + 20);
      progress.textContent = `Claude is reading abstracts… (${Math.min(i + 20, paperIds.length)}/${paperIds.length} papers)`;
      const batchClaims = active.filter((c) => pairs.some(([pc, pid]) => pc === c && batchIds.includes(pid)));
      const content = [
        { type: "text", text: `Researcher's claims:\n${batchClaims.map((c) => `<claim id="${c.id}" kind="${c.kind}">${c.claim}</claim>`).join("\n")}` },
        { type: "text", text: `New papers:\n${batchIds.map((id) => { const p = papers.get(id); return `<paper id="${id}">\nTitle: ${p.title}\nVenue: ${p.venue}${p.preprint ? " (preprint)" : ""}, ${p.date}\nAbstract: ${p.abstract || "(no abstract)"}\n</paper>`; }).join("\n")}` },
        { type: "text", text: "Report every genuinely related (paper, claim) pair." },
      ];
      const out = await A.runJSON({ system: A.MATCH_SYSTEM, content, schema: A.MATCH_SCHEMA });
      for (const m of out.matches || []) {
        const p = papers.get(m.paper_id);
        const c = batchClaims.find((x) => x.id === m.claim_id);
        if (!p || !c || known.has(`${c.id}|${p.id}`)) continue;
        known.add(`${c.id}|${p.id}`);
        await db.put("alerts", {
          id: db.uid(), claimId: c.id, entryId: c.entryId, paper: p, relation: m.relation, confidence: m.confidence,
          rationale: m.rationale, evidence: m.evidence_quote, read: false, dismissed: false, at: nowIso(),
        });
        flagged++;
      }
      // Mark these papers as judged for their claims so they are not re-sent next scan.
      for (const [c, pid] of pairs) if (batchIds.includes(pid) && !c.checked.includes(pid)) c.checked.push(pid);
      for (const c of batchClaims) await db.put("claims", c);
    }
    meta.lastScan = nowIso();
    await db.put("meta", meta);
    toast(`Scan complete: ${paperIds.length} new papers read, ${flagged} flagged.`, 4000);
  } catch (err) {
    progress.textContent = `❌ ${err.message}`;
    btn.disabled = false;
    return;
  }
  renderLiterature(ctx);
}
