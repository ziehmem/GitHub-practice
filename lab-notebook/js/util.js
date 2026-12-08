// Shared helpers used by every view.
import { uid } from "./db.js";

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const today = () => new Date().toISOString().slice(0, 10);
export const nowIso = () => new Date().toISOString();
export const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString() : "");
export const words = (s = "") => (s.trim() ? s.trim().split(/\s+/).length : 0);
export const slug = (s) => (s || "untitled").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

export function toast(msg, ms = 2600) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), ms);
}

export function debounce(fn, ms = 600) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function download(name, text, type = "text/markdown") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The content of a notebook entry that is covered by its signature. */
export function canonicalEntry(e) {
  return JSON.stringify({
    title: e.title, date: e.date, project: e.project, tags: e.tags,
    objective: e.objective, methods: e.methods, observations: e.observations, conclusions: e.conclusions,
    attachments: (e.attachments || []).map((a) => ({ name: a.name, type: a.type, size: a.size, caption: a.caption, content: a.data ?? a.text })),
  });
}

export async function verifyEntryHash(e) {
  return !!e.locked && (await sha256(canonicalEntry(e))) === e.locked.hash;
}

export function lightbox(src) {
  const d = document.createElement("div");
  d.className = "lightbox";
  d.innerHTML = `<img alt="">`;
  d.firstChild.src = src;
  d.onclick = () => d.remove();
  document.body.append(d);
}

const TEXT_TYPES = /^text\/|json|xml|csv/;
export const TEXT_EXT = /\.(csv|tsv|txt|md|json|tab|dat|xml|fasta|fa|log|py|r|m|ijm|ipynb|sh)$/i;

/** Read a File into an attachment record (text files as text, everything else as a data URL). */
export function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error);
    const isText = TEXT_TYPES.test(file.type) || TEXT_EXT.test(file.name);
    r.onload = () => resolve({
      id: uid(), name: file.name, type: file.type || "application/octet-stream", size: file.size,
      caption: "", addedAt: nowIso(), ...(isText ? { text: r.result } : { data: r.result }),
    });
    isText ? r.readAsText(file) : r.readAsDataURL(file);
  });
}
