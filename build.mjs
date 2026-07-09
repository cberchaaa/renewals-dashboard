#!/usr/bin/env node
/**
 * Renewals Dashboard generator.
 *
 * Reads a Salesforce renewals report CSV export and renders a self-contained
 * dashboard.html that reproduces the Cowork "Renewals Dashboard" artifact.
 *
 *   node build.mjs <input.csv> [output.html]
 *
 * Everything the generator needs to interpret the export lives in CONFIG below.
 * When the real report's column headers differ from the defaults, edit the
 * `columns` map — nothing else has to change. Column matching is
 * case-insensitive and ignores spaces/underscores, and each field accepts a
 * list of candidate header names (first match wins).
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

const CONFIG = {
  // ----- Report framing (shown in the header / notes). Adjust per quarter. -----
  windowLabel: "Apr 30, 2026 – Jul 31, 2026",
  quarterLabel: "FY27 Q2",
  // Fiscal year starts in February at Qumulo (Q2 FY27 = May–Jul 2026).
  fiscalStartMonth: 2,
  refreshNote: "Auto-refresh · Sun–Fri 8am ET",

  // Only opportunities whose Up for Renewal Date falls in this window are shown
  // (the export spans the whole fiscal year; the dashboard scopes to the quarter).
  // Set either bound to null to disable that side of the filter.
  windowStart: "2026-04-30",
  windowEnd: "2026-07-31",

  // Flag an open opp whose next steps haven't been touched in this many days.
  staleNextStepDays: 14,

  notesHtml:
    '<strong>Data notes:</strong> "Quoted" uses Primary Quote # as a proxy for quote created/sent — ' +
    'the report has no quote-sent status. "Late" uses the report\'s own Late? flag. ' +
    '"Next step updated" is the Next Steps Last Edit Date.',
  sourceHtml:
    "Source: Salesforce renewals report export · UFR $ = &quot;Up for Renewal ARR&quot; · " +
    "Scoped to Up for Renewal Date " +
    "Apr 30 – Jul 31, 2026 (FY27 Q2) — window configurable in build.mjs.",

  // ----- Column mapping: field -> candidate header names in the CSV. -----
  // Matching is case-insensitive and ignores spaces/underscores/#; first hit wins.
  columns: {
    account:     ["Account Name", "Account"],
    opportunity: ["Opportunity Name", "Opportunity"],
    owner:       ["Opportunity Owner", "Owner"],
    // NOTE: in this report the CSM lives under this oddly-named column.
    csm:         ["Opportunity : Account Name : Assigned CSM-New", "Assigned CSM-New", "CSM", "Assigned CSM"],
    region:      ["Qumulo Region", "Region", "Qumulo Territory", "Territory"],
    stage:       ["Stage", "Opportunity Stage", "Stage Name"],
    ufrArr:      ["Up for Renewal ARR", "UFR ARR", "Renewal ARR"],
    renewalDate: ["Up for Renewal Date", "Renewal Date", "Close Date"],
    quote:       ["Primary Quote", "Primary Quote #", "Primary Quote Number", "Quote #"],
    late:        ["Late?", "Late"],
    nextStep:    ["Next Steps Last Edit Date", "Next Step Last Modified Date", "Last Activity"],
  },

  // ----- Stage -> status classification (regex, case-insensitive). -----
  status: {
    renewed: /closed\s*won|renewed/i,
    lost: /closed\s*lost|lost/i,
    // anything else is treated as "open"
  },
};

// ---------- read + decode (Salesforce exports are often Windows-1252) ----------
function readCsv(path) {
  const buf = readFileSync(path);
  try {
    // Strict UTF-8: throws on invalid bytes, so we can detect a non-UTF-8 file.
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    console.warn("  note: input is not valid UTF-8 — decoding as Windows-1252.");
    return new TextDecoder("windows-1252").decode(buf);
  }
}

// ---------- tiny CSV parser (handles quotes, commas, newlines) ----------
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQ = false;
  text = text.replace(/^﻿/, ""); // strip BOM
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\r") { /* skip */ }
      else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const normKey = (s) => s.toLowerCase().replace(/[\s_#]/g, "");

function buildColumnIndex(header) {
  const idx = {};
  const normed = header.map(normKey);
  for (const [field, candidates] of Object.entries(CONFIG.columns)) {
    let found = -1;
    for (const cand of candidates) {
      const k = normKey(cand);
      const at = normed.indexOf(k);
      if (at !== -1) { found = at; break; }
    }
    idx[field] = found;
  }
  return idx;
}

function parseMoney(s) {
  if (s == null) return 0;
  const n = parseFloat(String(s).replace(/[^0-9.\-]/g, ""));
  return isNaN(n) ? 0 : n;
}

function parseDate(s) {
  if (!s) return null;
  const t = String(s).trim();
  if (!t) return null;
  // ISO
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  // M/D/YYYY or MM/DD/YYYY
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    let [, mo, da, yr] = m;
    if (yr.length === 2) yr = "20" + yr;
    return `${yr}-${mo.padStart(2, "0")}-${da.padStart(2, "0")}`;
  }
  const d = new Date(t);
  return isNaN(+d) ? null : d.toISOString().slice(0, 10);
}

function classify(stage) {
  if (CONFIG.status.renewed.test(stage)) return "renewed";
  if (CONFIG.status.lost.test(stage)) return "lost";
  return "open";
}

function main() {
  const [, , inPath, outPathArg] = process.argv;
  if (!inPath) {
    console.error("Usage: node build.mjs <input.csv> [output.html]");
    process.exit(1);
  }
  const outPath = outPathArg || join(__dirname, "dist", "dashboard.html");

  const csv = readCsv(inPath);
  const table = parseCSV(csv);
  if (table.length < 2) { console.error("CSV has no data rows."); process.exit(1); }

  const header = table[0];
  const idx = buildColumnIndex(header);

  const missing = ["account", "stage", "ufrArr"].filter((f) => idx[f] === -1);
  if (missing.length) {
    console.error("Could not find required column(s): " + missing.join(", "));
    console.error("Header seen: " + header.join(" | "));
    console.error("Edit CONFIG.columns in build.mjs to map them.");
    process.exit(1);
  }
  Object.entries(idx).forEach(([f, i]) => {
    if (i === -1) console.warn(`  note: optional column "${f}" not found — will be blank.`);
  });

  const get = (r, f) => (idx[f] === -1 ? "" : (r[idx[f]] || "").trim());

  let rows = table.slice(1).map((r) => {
    const stage = get(r, "stage");
    const lateRaw = get(r, "late");
    return {
      account: get(r, "account"),
      opportunity: get(r, "opportunity"),
      owner: get(r, "owner"),
      csm: get(r, "csm"),
      region: get(r, "region"),
      stage,
      ufrArr: parseMoney(get(r, "ufrArr")),
      renewalDate: parseDate(get(r, "renewalDate")),
      hasQuote: get(r, "quote") !== "",
      // Explicit Late? flag when the column exists (e.g. "LATE"); else undefined
      // so the front-end falls back to a date-based test.
      late: idx.late === -1 ? undefined : /late|yes|true|1/i.test(lateRaw),
      nextStep: parseDate(get(r, "nextStep")),
      status: classify(stage),
    };
  }).filter((r) => r.account || r.opportunity);

  // Scope to the up-for-renewal window (by renewal date).
  const totalBeforeWindow = rows.length;
  const { windowStart, windowEnd } = CONFIG;
  if (windowStart || windowEnd) {
    rows = rows.filter((r) => {
      if (!r.renewalDate) return false;
      if (windowStart && r.renewalDate < windowStart) return false;
      if (windowEnd && r.renewalDate > windowEnd) return false;
      return true;
    });
    console.log(`  windowed ${totalBeforeWindow} -> ${rows.length} rows ` +
      `(Up for Renewal Date ${windowStart || "…"} … ${windowEnd || "…"})`);
  }

  // Data-as-of = today (the day the refresh runs), unless overridden.
  const asOf = process.env.DATA_AS_OF || new Date().toISOString().slice(0, 10);
  const asOfDate = new Date(asOf + "T00:00:00Z");
  const dataAsOfLabel = asOfDate.toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });

  const payload = {
    windowLabel: CONFIG.windowLabel,
    quarterLabel: CONFIG.quarterLabel,
    fiscalStartMonth: CONFIG.fiscalStartMonth,
    staleNextStepDays: CONFIG.staleNextStepDays,
    refreshNote: CONFIG.refreshNote,
    notesHtml: CONFIG.notesHtml,
    sourceHtml: CONFIG.sourceHtml,
    dataAsOf: asOf,
    dataAsOfLabel,
    previewBanner: process.env.PREVIEW_BANNER || "",
    rows,
  };

  const template = readFileSync(join(__dirname, "template.html"), "utf8");
  const dataScript = "window.DASH = " + JSON.stringify(payload) + ";";
  const html = template.replace("/*__DATA__*/", () => dataScript);

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html);

  console.log(`Wrote ${outPath}`);
  console.log(`  ${rows.length} opportunities · ` +
    `${rows.filter((r) => r.status === "open").length} open, ` +
    `${rows.filter((r) => r.status === "renewed").length} renewed, ` +
    `${rows.filter((r) => r.status === "lost").length} lost`);
}

main();
