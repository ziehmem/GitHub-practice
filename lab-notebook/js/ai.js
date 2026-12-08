// Claude integration: PI / journal-reviewer critique of notebook entries and thesis help.
// The API key is supplied by the user and kept in this browser's localStorage only.
import Anthropic from "../vendor/anthropic-sdk.js";

export const DEFAULT_MODEL = "claude-opus-5-5";

export function getSettings() {
  return {
    apiKey: localStorage.getItem("ln.apiKey") || "",
    model: localStorage.getItem("ln.model") || DEFAULT_MODEL,
    effort: localStorage.getItem("ln.effort") || "high",
    field: localStorage.getItem("ln.field") || "",
  };
}

export function saveSettings({ apiKey, model, effort, field }) {
  if (apiKey !== undefined) localStorage.setItem("ln.apiKey", apiKey.trim());
  if (model !== undefined) localStorage.setItem("ln.model", model);
  if (effort !== undefined) localStorage.setItem("ln.effort", effort);
  if (field !== undefined) localStorage.setItem("ln.field", field.trim());
}

const GROUND_RULES = `
Ground rules:
- Base every statement on the material provided. Never invent data, values, sample sizes, p-values or citations.
- Clearly separate (a) what the data show, (b) reasonable interpretation, and (c) speculation.
- If a figure, table or file is unreadable, ambiguous or missing key information (axes, units, n, error bars, statistical test), say so explicitly rather than guessing.
- Be direct and specific; point to the exact figure, sentence or value you are talking about.
- Use Markdown headings and bullet lists.`;

function fieldLine() {
  const { field } = getSettings();
  return field ? `\nThe research field is: ${field}.` : "";
}

export const REVIEWERS = {
  pi: {
    label: "Principal Investigator",
    short: "PI review",
    system: () => `You are the principal investigator (PI) of an academic research lab, reviewing a trainee's lab notebook entry and results during a one-on-one meeting. You are supportive but rigorous, and you care about reproducibility and about turning results into a publishable story.${fieldLine()}
${GROUND_RULES}

Structure your response as:
## What was done
## What the results show
## Do the data support the stated conclusions?
## Missing controls, caveats and possible artifacts
## Recommended next experiments (prioritized, with the reason for each)
## Notebook quality (could someone else reproduce this from the entry?)
## Bottom line`,
  },
  reviewer: {
    label: "Journal Reviewer",
    short: "Peer review",
    system: () => `You are an experienced, critical peer reviewer for a high-quality journal, evaluating whether these results would withstand peer review.${fieldLine()}
${GROUND_RULES}

Structure your response like a real referee report:
## Summary of the claims
## Major concerns
## Minor concerns
## Statistics, sample size and reproducibility
## Alternative explanations the authors must rule out
## Additional experiments or analyses required
## Assessment (Accept / Minor revision / Major revision / Reject at this stage) with justification`,
  },
  stats: {
    label: "Statistician",
    short: "Stats check",
    system: () => `You are a biostatistician reviewing the experimental design and analysis of these results.${fieldLine()}
${GROUND_RULES}

Cover: experimental unit and replication (biological vs technical), sample size and power, appropriateness of the statistical tests, multiple comparisons, assumptions (normality, variance, independence), how data are visualized, and exactly what should be reported. Finish with a concrete checklist of fixes.`,
  },
  reviewer2: {
    label: "\"Reviewer 2\" (skeptic)",
    short: "Skeptic",
    system: () => `You are the most skeptical reviewer on the panel ("Reviewer 2"). Your job is to stress-test the work: find every weakness, overclaim, confound and alternative explanation — but stay professional and constructive, and still acknowledge what is solid.${fieldLine()}
${GROUND_RULES}

Finish with "## What would convince me" listing the specific evidence that would address your concerns.`,
  },
};

export const THESIS_TOOLS = {
  feedback: {
    label: "Advisor feedback",
    system: () => `You are a thesis advisor giving written feedback on a draft thesis chapter.${fieldLine()}
${GROUND_RULES}
Comment on argument and structure, logical flow, whether claims are supported by evidence (including the linked notebook entries if provided), clarity, missing content expected in this kind of chapter, and figures/tables. Quote short phrases when pointing to specific places. End with a prioritized revision list.`,
    insertable: false,
  },
  draft: {
    label: "Draft from linked notebook entries",
    system: () => `You help a graduate student draft thesis text from their own lab notebook entries.${fieldLine()}
${GROUND_RULES}
Write polished academic prose suitable for the chapter named below, using ONLY the information in the provided notebook entries and existing chapter text. Where information is missing (e.g., catalog numbers, statistics, n), insert a clearly marked placeholder like [TODO: n per group]. Do not add citations; insert [CITE: topic] where a reference is needed. Output only the draft text in Markdown, no preamble.`,
    insertable: true,
  },
  tighten: {
    label: "Tighten & clarify prose",
    system: () => `You are a scientific editor. Revise the chapter text for clarity, concision and academic tone while preserving every claim, number and the author's meaning. Do not add new content or citations. Output only the revised text in Markdown, no preamble.${fieldLine()}`,
    insertable: true,
  },
  consistency: {
    label: "Check claims vs. notebook",
    system: () => `You are auditing a thesis chapter against the author's own lab notebook records.${fieldLine()}
${GROUND_RULES}
List each factual or quantitative claim in the chapter and mark it as Supported / Contradicted / Not found in the provided notebook entries, quoting the relevant evidence. Then list important results in the notebook entries that the chapter omits.`,
    insertable: false,
  },
  committee: {
    label: "Anticipate committee questions",
    system: () => `You are a member of a thesis defense committee who has just read this chapter.${fieldLine()}
${GROUND_RULES}
List the 10–15 most likely and most challenging questions the committee will ask, grouped by theme. For each, give a one-line note on what a strong answer would need to include.`,
    insertable: false,
  },
};

// ---- Building message content -------------------------------------------------

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const TEXT_EXT = /\.(csv|tsv|txt|md|json|tab|dat|xml|fasta|fa|log)$/i;

function dataUrlToBase64(dataUrl) {
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

export function entryToText(e) {
  return [
    `# Notebook entry: ${e.title || "(untitled)"}`,
    `Date: ${e.date || "n/a"} | Project: ${e.project || "n/a"} | Tags: ${(e.tags || []).join(", ") || "none"}`,
    e.locked ? `Status: signed/locked on ${e.locked.at}` : "Status: draft",
    `## Objective / hypothesis\n${e.objective || "(not recorded)"}`,
    `## Materials & methods\n${e.methods || "(not recorded)"}`,
    `## Observations & raw results\n${e.observations || "(not recorded)"}`,
    `## Analysis & conclusions\n${e.conclusions || "(not recorded)"}`,
    (e.amendments || []).length
      ? `## Amendments after signing\n${e.amendments.map((a) => `- ${a.at}: ${a.text}`).join("\n")}`
      : "",
    (e.attachments || []).length
      ? `## Attached files\n${e.attachments.map((a) => `- ${a.name}${a.caption ? ` — ${a.caption}` : ""}`).join("\n")}`
      : "",
  ].filter(Boolean).join("\n\n");
}

// Downscale large images before sending (the original stays untouched in the notebook).
async function shrinkImage(a, maxSide = 1568) {
  const img = new Image();
  img.src = a.data;
  await img.decode();
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale === 1 && a.data.length < 4_500_000) return { type: a.type, b64: dataUrlToBase64(a.data) };
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const type = a.type === "image/png" ? "image/png" : "image/jpeg";
  return { type, b64: dataUrlToBase64(c.toDataURL(type, 0.9)) };
}

/** Content blocks for an entry: its text plus attachments Claude can read. */
export async function entryContentBlocks(entry, { includeFiles = true } = {}) {
  const blocks = [];
  const skipped = [];
  if (includeFiles) {
    for (const a of entry.attachments || []) {
      const label = `Attachment "${a.name}"${a.caption ? ` (caption: ${a.caption})` : ""} from entry "${entry.title}":`;
      if (IMAGE_TYPES.includes(a.type)) {
        blocks.push({ type: "text", text: label });
        const { type, b64 } = await shrinkImage(a);
        blocks.push({ type: "image", source: { type: "base64", media_type: type, data: b64 } });
      } else if (a.type === "application/pdf") {
        blocks.push({ type: "text", text: label });
        blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: dataUrlToBase64(a.data) }, title: a.name });
      } else if (a.text !== undefined || TEXT_EXT.test(a.name)) {
        blocks.push({ type: "text", text: `${label}\n\`\`\`\n${a.text ?? ""}\n\`\`\`` });
      } else {
        skipped.push(a.name);
      }
    }
  }
  blocks.push({ type: "text", text: entryToText(entry) });
  return { blocks, skipped };
}

// ---- Calling Claude ------------------------------------------------------------

export class AIError extends Error {}

/**
 * Stream a response. onText(delta, fullSoFar) is called as text arrives.
 * Returns { text, model, stopReason }.
 */
export async function runClaude({ system, content, onText, signal, schema, maxTokens = 32000 }) {
  const { apiKey, model, effort } = getSettings();
  if (!apiKey) throw new AIError("Add your Anthropic API key in Settings first.");

  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const params = {
    model,
    max_tokens: maxTokens,
    thinking: { type: "adaptive" },
    output_config: schema ? { effort, format: { type: "json_schema", schema } } : { effort },
    system,
    messages: [{ role: "user", content }],
  };
  // Server-side refusal fallback (supported on the current Opus/Sonnet/Fable models).
  if (/^claude-(opus-5|sonnet-5-5|fable-5)/.test(model)) {
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }

  let full = "";
  try {
    const stream = client.beta.messages.stream(params, { signal });
    stream.on("text", (delta) => {
      full += delta;
      onText?.(delta, full);
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") {
      const why = msg.stop_details?.explanation ? ` (${msg.stop_details.explanation})` : "";
      throw new AIError(`Claude declined this request${why}.`);
    }
    if (msg.stop_reason === "max_tokens") full += "\n\n*[Response truncated at the output limit.]*";
    return { text: full, model: msg.model, stopReason: msg.stop_reason };
  } catch (err) {
    if (err instanceof AIError) throw err;
    if (err instanceof Anthropic.AuthenticationError) throw new AIError("Your API key was rejected. Check it in Settings.");
    if (err instanceof Anthropic.RateLimitError) throw new AIError("Rate limited by the API. Wait a moment and try again.");
    if (err instanceof Anthropic.BadRequestError) throw new AIError(`The API rejected the request: ${err.message}`);
    if (err instanceof Anthropic.APIUserAbortError) throw new AIError("Stopped.");
    if (err instanceof Anthropic.APIConnectionError) throw new AIError("Could not reach the Anthropic API. Check your connection.");
    if (err instanceof Anthropic.APIError) throw new AIError(`API error ${err.status ?? ""}: ${err.message}`);
    throw err;
  }
}

/** Run a request whose answer must match a JSON schema; returns the parsed object. */
export async function runJSON({ system, content, schema, signal }) {
  const res = await runClaude({ system, content, schema, signal });
  try {
    return JSON.parse(res.text);
  } catch {
    throw new AIError("Claude's answer could not be read as JSON (it may have been cut off). Try again with fewer items.");
  }
}

// ---- #7 Literature watch: claims and paper matching ----------------------------

export const CLAIM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["claims"],
  properties: {
    claims: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["entry_id", "claim", "kind", "search_query"],
        properties: {
          entry_id: { type: "string" },
          claim: { type: "string" },
          kind: { type: "string", enum: ["finding", "hypothesis", "method"] },
          search_query: { type: "string" },
        },
      },
    },
  },
};

export const CLAIM_SYSTEM = `You extract the key scientific claims from a researcher's unpublished lab notebook entries so that new literature can be checked against them.${fieldLine()}
For each entry, extract 1-3 claims:
- "finding": a specific result the data show (include model, cell type, readout and direction of effect, e.g. "SPP1 is upregulated in border-associated macrophages of 6-month 5xFAD mice").
- "hypothesis": what the researcher is testing or proposing.
- "method": a novel technique or protocol that someone could publish first.
Only extract claims actually present in the entry; skip entries with no substantive content.
For each claim write a search_query for the Europe PMC search engine: 3-6 key terms or quoted phrases joined with AND / OR (gene or protein names with common synonyms, cell type, disease/model). Make it specific enough to return under ~200 papers, not so narrow that it misses papers using different wording. No field tags, no date filters.`;

export const MATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["matches"],
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["paper_id", "claim_id", "relation", "confidence", "rationale", "evidence_quote"],
        properties: {
          paper_id: { type: "string" },
          claim_id: { type: "string" },
          relation: { type: "string", enum: ["scoops", "contradicts", "supports", "extends", "method"] },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
          rationale: { type: "string" },
          evidence_quote: { type: "string" },
        },
      },
    },
  },
};

export const MATCH_SYSTEM = `You monitor new scientific papers for a PhD researcher and flag the ones that bear directly on their unpublished claims.${fieldLine()}
For each (paper, claim) pair that is genuinely related, report one match with relation:
- "scoops": the paper reports essentially the same finding (same model/cell type/readout and direction) — the researcher's result is no longer novel.
- "contradicts": the paper reports an opposite or incompatible result in a comparable system.
- "supports": independent evidence consistent with the claim in a different system or with a different method.
- "extends": builds on the same question in a way the researcher should cite or follow up.
- "method": introduces a method/reagent relevant to how the claim was tested.
Rules: judge only from the title and abstract given; quote the exact sentence from the abstract as evidence_quote; explain in one or two sentences in rationale what overlaps and what differs (species, model, age, cell type, technique). Use confidence "high" only when the overlap is explicit in the abstract. Most papers will be irrelevant: return no match for them. Never invent paper or claim ids.`;

export const FIGURE_AUDIT_SYSTEM = () => `You audit a thesis/manuscript figure for a PhD candidate before it goes to their committee or a journal. You are given the figure legend, each panel's description, statistics and analysis notes, and the lab notebook entries and raw data files that each panel is linked to.${fieldLine()}
${GROUND_RULES}

Check and report under these headings:
## Traceability gaps (panels with no linked raw data, unsigned entries, missing analysis description)
## Statistics & replication (test appropriate? n and unit of replication stated? pseudoreplication, e.g. cells or slices treated as independent instead of animals? multiple comparisons?)
## Does the legend match the records? (values, n, conditions, ages, genotypes stated in the legend vs. the notebook entries)
## Image & quantification concerns (only if images are provided)
## What to fix before submission (prioritized checklist)`;
