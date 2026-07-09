/**
 * Renewals Dashboard — Google Apps Script
 * ---------------------------------------
 * Runs in the report recipient's Google account (e.g. theiner@qumulo.com).
 * On a daily trigger it reads the latest Salesforce renewals report email,
 * turns it into the dashboard HTML, and stores it. The web app (doGet) serves
 * that HTML at a stable URL anyone in the domain can open.
 *
 * See SETUP.md for install steps. Configure the CONFIG block below.
 */

var CONFIG = {
  // --- Which email to read -------------------------------------------------
  // Gmail search for the Salesforce report-subscription email.
  REPORT_EMAIL_QUERY: 'from:(noreply@salesforce.com) newer_than:3d',
  // Only accept emails whose subject contains this (the report's name).
  REPORT_NAME_MATCH: 'UFR ARR for Managers',

  // --- Renewal window ------------------------------------------------------
  // Leave both null to auto-compute the CURRENT fiscal quarter (recommended —
  // it rolls forward on its own). Set explicit "YYYY-MM-DD" strings to pin it.
  WINDOW_START_OVERRIDE: null,
  WINDOW_END_OVERRIDE: null,
  FISCAL_START_MONTH: 2, // Qumulo FY starts February (Q2 FY27 = May–Jul 2026)

  // --- Behaviour -----------------------------------------------------------
  STALE_NEXT_STEP_DAYS: 14,
  RUN_DAYS: [0, 1, 2, 3, 4, 5], // Sun–Fri (0=Sun). Saturday (6) is skipped.
  RUN_HOUR: 8,                  // 8am in the script's timezone (America/New_York)
  CACHE_FILE_NAME: 'renewals-dashboard.generated.html',
  DASHBOARD_TITLE: 'Renewals Dashboard',
};

// ============================================================================
// Web app entry point
// ============================================================================
function doGet(e) {
  if (e && e.parameter && e.parameter.refresh === '1') {
    try { refreshDashboard(); } catch (err) { /* fall through to serve last good */ }
  }
  var html = readCachedHtml_();
  if (!html) {
    html = '<div style="font-family:sans-serif;padding:40px;color:#334">' +
      '<h2>Renewals Dashboard</h2><p>No data has been generated yet. ' +
      'Run <b>refreshDashboard</b> once from the Apps Script editor, or wait for ' +
      'the next scheduled run.</p></div>';
  }
  return HtmlService.createHtmlOutput(html)
    .setTitle(CONFIG.DASHBOARD_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ============================================================================
// Main refresh: read email -> parse -> build HTML -> store
// ============================================================================
function refreshDashboard() {
  var now = new Date();
  // Respect Sun–Fri when run by the daily trigger.
  if (CONFIG.RUN_DAYS.indexOf(now.getDay()) === -1) {
    Logger.log('Skipping: today (%s) is not a run day.', now.getDay());
    return;
  }

  var source = fetchLatestReport_();
  if (!source) {
    throw new Error('No matching Salesforce report email found (query: ' +
      CONFIG.REPORT_EMAIL_QUERY + ', subject contains "' + CONFIG.REPORT_NAME_MATCH + '"). ' +
      'Left the previous dashboard in place.');
  }

  var table = source.headers
    ? { headers: source.headers, rows: source.rows }        // parsed HTML
    : csvToTable_(source.csv);                               // CSV attachment

  if (!table.headers.length || !table.rows.length) {
    throw new Error('Report contained no data rows — leaving previous dashboard in place.');
  }

  var payload = buildPayload_(table.headers, table.rows, now);
  if (!payload.rows.length) {
    throw new Error('No opportunities fell inside the renewal window (' +
      payload.windowLabel + ') — leaving previous dashboard in place.');
  }

  var html = buildHtml_(payload);
  writeCachedHtml_(html);

  var counts = { open: 0, renewed: 0, lost: 0 };
  payload.rows.forEach(function (r) { counts[r.status]++; });
  Logger.log('Refreshed via %s: %s opps (%s open / %s renewed / %s lost) for %s',
    source.via, payload.rows.length, counts.open, counts.renewed, counts.lost, payload.quarterLabel);
  return counts;
}

// ============================================================================
// Gmail: find the latest report email; prefer a CSV attachment, else parse HTML
// ============================================================================
function fetchLatestReport_() {
  var threads = GmailApp.search(CONFIG.REPORT_EMAIL_QUERY, 0, 15);
  var messages = [];
  threads.forEach(function (t) {
    t.getMessages().forEach(function (m) {
      var subj = m.getSubject() || '';
      if (subj.indexOf(CONFIG.REPORT_NAME_MATCH) !== -1) messages.push(m);
    });
  });
  if (!messages.length) return null;
  messages.sort(function (a, b) { return b.getDate() - a.getDate(); });
  var msg = messages[0];

  // 1) Prefer a CSV attachment (reliable, flat, encoding-safe).
  var atts = msg.getAttachments();
  for (var i = 0; i < atts.length; i++) {
    var name = (atts[i].getName() || '').toLowerCase();
    var type = (atts[i].getContentType() || '').toLowerCase();
    if (name.slice(-4) === '.csv' || type.indexOf('csv') !== -1) {
      return { via: 'csv-attachment', csv: decodeBlob_(atts[i]) };
    }
  }

  // 2) Fall back to parsing the inline HTML report table (best-effort).
  var parsed = parseSalesforceReportHtml_(msg.getBody());
  if (parsed.rows.length) {
    return { via: 'inline-html', headers: parsed.headers, rows: parsed.rows };
  }
  return null;
}

function decodeBlob_(blob) {
  var s = blob.getDataAsString('UTF-8');
  // Salesforce exports are often Windows-1252; the replacement char signals that.
  if (s.indexOf('�') !== -1) {
    try { s = blob.getDataAsString('windows-1252'); } catch (e) { /* keep UTF-8 */ }
  }
  return s;
}

// ============================================================================
// Parsing helpers (pure — mirror build.mjs, validated against the real export)
// ============================================================================
var COLUMNS = {
  account:     ['Account Name', 'Account'],
  opportunity: ['Opportunity Name'],
  owner:       ['Opportunity Owner', 'Owner'],
  csm:         ['Opportunity : Account Name : Assigned CSM-New', 'Assigned CSM-New', 'CSM', 'Assigned CSM'],
  region:      ['Qumulo Region', 'Region', 'Qumulo Territory', 'Territory'],
  stage:       ['Stage', 'Stage Name'],
  ufrArr:      ['Up for Renewal ARR', 'UFR ARR', 'Renewal ARR'],
  renewalDate: ['Up for Renewal Date', 'Renewal Date', 'Close Date'],
  quote:       ['Primary Quote', 'Primary Quote #', 'Quote #'],
  late:        ['Late?', 'Late'],
  nextStep:    ['Next Steps Last Edit Date', 'Next Step Last Modified Date', 'Last Activity'],
};

function normKey_(s) { return String(s).toLowerCase().replace(/[\s_#:↑↓]/g, ''); }

function colIndex_(header) {
  var normed = header.map(normKey_), idx = {};
  for (var f in COLUMNS) {
    idx[f] = -1;
    for (var i = 0; i < COLUMNS[f].length; i++) {
      var at = normed.indexOf(normKey_(COLUMNS[f][i]));
      if (at !== -1) { idx[f] = at; break; }
    }
  }
  return idx;
}

function csvToTable_(text) {
  var rows = [], row = [], field = '', inQ = false;
  text = text.replace(/^﻿/, '');
  for (var i = 0; i < text.length; i++) {
    var c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\r') { /* skip */ }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  rows = rows.filter(function (r) { return r.some(function (c) { return c.trim() !== ''; }); });
  return { headers: rows.length ? rows[0] : [], rows: rows.slice(1) };
}

function parseMoney_(s) {
  var n = parseFloat(String(s).replace(/[^0-9.\-]/g, ''));
  return isNaN(n) ? 0 : n;
}

function parseDate_(s) {
  if (!s) return null;
  s = String(s).trim();
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    var mo = m[1], da = m[2], yr = m[3];
    if (yr.length === 2) yr = '20' + yr;
    return yr + '-' + ('0' + mo).slice(-2) + '-' + ('0' + da).slice(-2);
  }
  return null;
}

function classify_(stage) {
  if (/closed\s*won|renewed/i.test(stage)) return 'renewed';
  if (/closed\s*lost|lost/i.test(stage)) return 'lost';
  return 'open';
}

function computeQuarterWindow_(today, fiscalStartMonth) {
  fiscalStartMonth = fiscalStartMonth || 2;
  var y = today.getFullYear(), m = today.getMonth() + 1;
  var fidx = ((m - fiscalStartMonth) + 12) % 12;
  var q = Math.floor(fidx / 3) + 1;
  var fy = (m >= fiscalStartMonth) ? y + 1 : y;
  var startCalMonth = ((fiscalStartMonth - 1) + (q - 1) * 3) % 12 + 1;
  var startYear = startCalMonth >= fiscalStartMonth ? (fy - 1) : fy;
  var start = new Date(Date.UTC(startYear, startCalMonth - 1, 1));
  var end = new Date(Date.UTC(startYear, startCalMonth - 1 + 3, 0));
  var iso = function (d) { return d.toISOString().slice(0, 10); };
  var lbl = function (d) {
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  };
  return { start: iso(start), end: iso(end), quarterLabel: 'FY' + (fy % 100) + ' Q' + q,
           windowLabel: lbl(start) + ' – ' + lbl(end) };
}

// Best-effort parser for Salesforce "Report results" inline HTML tables.
// Reliable for tabular (ungrouped) reports; grouped reports may misalign —
// prefer a CSV attachment.
function parseSalesforceReportHtml_(html) {
  if (!html) return { headers: [], rows: [] };
  function txt(s) {
    return s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ').trim();
  }
  var headers = [];
  var hm = html.match(/<tr[^>]*class="[^"]*headerRow[^"]*"[^>]*>([\s\S]*?)<\/tr>/i);
  if (hm) {
    var hc, hre = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi;
    while ((hc = hre.exec(hm[1]))) { var v = txt(hc[1]); if (v !== '') headers.push(v); }
  }
  var rows = [], rre = /<tr[^>]*class="[^"]*dataRow[^"]*"[^>]*>([\s\S]*?)<\/tr>/gi, rm;
  while ((rm = rre.exec(html))) {
    var cells = [], cre = /<(t[hd])\b([^>]*)>([\s\S]*?)<\/\1>/gi, cm;
    while ((cm = cre.exec(rm[1]))) {
      if (/groupingCell|grouping\d/.test(cm[2] || '')) continue; // skip group cells
      cells.push(txt(cm[3]));
    }
    if (cells.length) rows.push(cells);
  }
  return { headers: headers, rows: rows };
}

// ============================================================================
// Build the payload the dashboard template expects
// ============================================================================
function buildPayload_(headers, rows2d, today) {
  var idx = colIndex_(headers);
  var win = (CONFIG.WINDOW_START_OVERRIDE || CONFIG.WINDOW_END_OVERRIDE)
    ? null
    : computeQuarterWindow_(today, CONFIG.FISCAL_START_MONTH);
  var windowStart = CONFIG.WINDOW_START_OVERRIDE || (win && win.start);
  var windowEnd = CONFIG.WINDOW_END_OVERRIDE || (win && win.end);
  var quarterLabel = win ? win.quarterLabel : 'Custom window';
  var windowLabel = win ? win.windowLabel : (windowStart + ' – ' + windowEnd);

  var get = function (r, f) { return idx[f] === -1 ? '' : (r[idx[f]] || '').trim(); };

  var rows = rows2d.map(function (r) {
    var stage = get(r, 'stage');
    var lateRaw = get(r, 'late');
    return {
      account: get(r, 'account'),
      opportunity: get(r, 'opportunity'),
      owner: get(r, 'owner'),
      csm: get(r, 'csm'),
      region: get(r, 'region'),
      stage: stage,
      ufrArr: parseMoney_(get(r, 'ufrArr')),
      renewalDate: parseDate_(get(r, 'renewalDate')),
      hasQuote: get(r, 'quote') !== '',
      late: idx.late === -1 ? undefined : /late|yes|true|1/i.test(lateRaw),
      nextStep: parseDate_(get(r, 'nextStep')),
      status: classify_(stage),
    };
  }).filter(function (r) { return r.account || r.opportunity; });

  // Scope to the renewal window.
  rows = rows.filter(function (r) {
    if (!r.renewalDate) return false;
    if (windowStart && r.renewalDate < windowStart) return false;
    if (windowEnd && r.renewalDate > windowEnd) return false;
    return true;
  });

  var asOf = today.toISOString().slice(0, 10);
  var asOfLabel = today.toLocaleDateString('en-US',
    { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });

  return {
    windowLabel: windowLabel,
    quarterLabel: quarterLabel,
    fiscalStartMonth: CONFIG.FISCAL_START_MONTH,
    staleNextStepDays: CONFIG.STALE_NEXT_STEP_DAYS,
    refreshNote: 'Auto-refresh · Sun–Fri 8am ET',
    notesHtml: '<strong>Data notes:</strong> "Quoted" uses Primary Quote # as a proxy for ' +
      'quote created/sent. "Late" uses the report\'s Late? flag. "Next step updated" is the ' +
      'Next Steps Last Edit Date; opps untouched for ' + CONFIG.STALE_NEXT_STEP_DAYS +
      '+ days are flagged STALE.',
    sourceHtml: 'Source: Salesforce renewals report (auto-refreshed from email) · ' +
      'UFR $ = &quot;Up for Renewal ARR&quot; · Scoped to Up for Renewal Date within ' +
      windowLabel + '.',
    dataAsOf: asOf,
    dataAsOfLabel: asOfLabel,
    previewBanner: '',
    rows: rows,
  };
}

function buildHtml_(payload) {
  var template = HtmlService.createHtmlOutputFromFile('Dashboard').getContent();
  var dataScript = 'window.DASH = ' + JSON.stringify(payload) + ';';
  return template.replace('/*__DATA__*/', function () { return dataScript; });
}

// ============================================================================
// Storage (a single Drive file, id kept in Script Properties)
// ============================================================================
function cacheFile_(createIfMissing) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('CACHE_FILE_ID');
  if (id) {
    try { return DriveApp.getFileById(id); } catch (e) { /* recreate below */ }
  }
  if (!createIfMissing) return null;
  var file = DriveApp.createFile(CONFIG.CACHE_FILE_NAME, '', MimeType.HTML);
  props.setProperty('CACHE_FILE_ID', file.getId());
  return file;
}

function writeCachedHtml_(html) {
  var file = cacheFile_(true);
  file.setContent(html);
}

function readCachedHtml_() {
  var file = cacheFile_(false);
  if (!file) return null;
  try { return file.getBlob().getDataAsString('UTF-8'); } catch (e) { return null; }
}

// ============================================================================
// One-time setup helpers (run from the editor)
// ============================================================================
function installDailyTrigger() {
  // Remove existing triggers for this function, then install one daily run.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'refreshDashboard') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('refreshDashboard')
    .timeBased()
    .atHour(CONFIG.RUN_HOUR)      // interpreted in the manifest timezone (ET, DST-aware)
    .everyDays(1)
    .create();
  Logger.log('Installed daily trigger at %s:00 ET (Sun–Fri; Saturday is skipped in code).',
    CONFIG.RUN_HOUR);
}

// Handy for first run / debugging from the editor.
function testRefreshNow() {
  var saved = CONFIG.RUN_DAYS;
  CONFIG.RUN_DAYS = [0, 1, 2, 3, 4, 5, 6]; // allow any day for a manual test
  try { Logger.log(refreshDashboard()); } finally { CONFIG.RUN_DAYS = saved; }
}
