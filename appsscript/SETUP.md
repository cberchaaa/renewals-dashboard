# Renewals Dashboard — Apps Script setup

This runs the dashboard entirely inside a Google account (e.g. Tara's,
`theiner@qumulo.com`). A daily trigger reads the Salesforce renewals report
email from that account's inbox, regenerates the dashboard, and serves it at a
stable Web App URL that anyone in the qumulo.com domain can open. No manual
export, no Claude in the loop, DST handled automatically.

```
Salesforce report ──(subscription email, CSV attachment)──► Tara's Gmail
        │
        ▼  Apps Script daily trigger (Sun–Fri 8am ET, as Tara)
   read newest report email → parse CSV → build dashboard HTML → store in Drive
        │
        ▼
   Web App doGet() serves the HTML at a stable URL (shared with the team)
```

## 0. Prerequisite on the Salesforce side (important)

The script reads a **CSV attachment** on the report-subscription email — that is
the reliable path (flat data, no grouping/rendering issues). In the report
subscription, turn on **"Attach results"** and choose **CSV** (Details Only).

- Keep the report small enough to render/attach — the earlier "Couldn't render
  report" error was from the full ~958-row report. The current May 1 2026 –
  Jan 2027 filter should be fine.
- A **tabular (ungrouped)** report is best. If the subscription can only send
  inline HTML (no attachment), the script will still try to parse the emailed
  table, but grouped reports can misalign — CSV attachment avoids all of that.
- The email must arrive **before 8am ET**; schedule the SF subscription a bit
  earlier (e.g. 7:30am ET / your equivalent).

## 1. Create the Apps Script project (in Tara's account)

Two ways — pick one.

### Option A — clasp (fastest, from this repo)

```bash
npm install -g @google/clasp
clasp login                       # log in as the account that owns the inbox
clasp create --title "Renewals Dashboard" --type webapp --rootDir appsscript
clasp push                        # uploads Code.gs, Dashboard.html, appsscript.json
```

### Option B — by hand at script.google.com

1. Go to https://script.google.com → **New project**.
2. Paste `appsscript/Code.gs` into the `Code.gs` file.
3. **+ → HTML** → name it exactly **`Dashboard`** → paste `appsscript/Dashboard.html`.
4. **Project Settings → “Show appsscript.json manifest”**, then paste
   `appsscript/appsscript.json` over the manifest (sets timezone = America/New_York
   and the OAuth scopes).

## 2. Configure

Open `Code.gs` and check the `CONFIG` block at the top:

- `REPORT_NAME_MATCH` — must appear in the subscription email subject. Preset to
  `"UFR ARR for Managers"`. Adjust if the report is renamed.
- Window auto-computes the **current fiscal quarter** (FY starts Feb) — no
  quarterly edits needed. To pin a fixed range, set `WINDOW_START_OVERRIDE` /
  `WINDOW_END_OVERRIDE` to `"YYYY-MM-DD"`.

## 3. First run + authorize

In the editor, select **`testRefreshNow`** → **Run**. Approve the OAuth prompts
(Gmail read-only, Drive file, triggers). Check **Executions / Logs** — you should
see e.g. `Refreshed via csv-attachment: 183 opps (74 open / 89 renewed / 20 lost)`.

If it says "No matching Salesforce report email found," confirm the report email
is in this inbox and `REPORT_NAME_MATCH` matches the subject.

## 4. Install the daily trigger

Select **`installDailyTrigger`** → **Run**. This schedules `refreshDashboard`
daily at **8am ET** (the manifest timezone makes it DST-aware). Saturday is
skipped in code, so it effectively runs **Sun–Fri**.

## 5. Deploy the Web App

**Deploy → New deployment → Web app.**
- **Execute as:** *Me* (Tara) — so it can read the inbox.
- **Who has access:** *Anyone at qumulo.com* (or "Anyone with the link").

Copy the Web App URL and share it with the team. That URL always serves the
latest generated dashboard. (Append `?refresh=1` to force a rebuild on load —
handy for testing.)

## Notes

- **Where the HTML lives:** one Drive file (`renewals-dashboard.generated.html`)
  in Tara's Drive; its id is stored in Script Properties. `doGet` serves it.
- **Failure-safe:** if no fresh email is found (or it has no rows), the script
  throws and leaves the previous dashboard in place — it never publishes blanks.
- **Metrics** match the original artifact: open/late/quoted/not-quoted/renewed/
  lost, monthly on-track-vs-late chart, and the opportunity table with LATE /
  NO QUOTE / STALE flags. Definitions are in the repo's `REFRESH.md`.
- **Changing the look/logic:** `Dashboard.html` here is the same template as the
  repo root `template.html`; edit once and copy across (or keep them in sync via
  clasp).

## Troubleshooting

### "We tried to render your subscribed report … but couldn't for this reason: `<id>` (`<id>`)"

Example seen in Tara's inbox:

> We tried to render your subscribed report, UFR ARR for Managers TARA, but
> couldn't for this reason: 1899835909-90756 (-267541323)

**This is a Salesforce-side failure, not a bug in this pipeline.** Salesforce
could not render the report for the subscription, so it sent this error email
*instead of* the report. No CSV attachment was produced, so the Apps Script (and
`build.mjs`) never ran — there is nothing to fix in this repo, and re-running the
refresh job will not help until Salesforce can render the report again. The
`<number>-<number> (<negative>)` string is a Salesforce internal error reference
("Gack" id); a Salesforce admin can look it up.

**Most likely cause: the report is too big to render for a subscription.** This
already happened once — the full **~958-row** report failed the same way, and
narrowing the "Up for Renewal Date" filter fixed it. If the window has since
rolled forward (or more opportunities landed), the report can drift back past the
limit.

**Fix (all on the Salesforce side, in this order):**

1. **Shrink the report.** Tighten the "Up for Renewal Date" filter toward the
   current quarter and remove unused columns. This is the proven fix.
2. **Attach as CSV, Details Only.** In the subscription's **Attach results**,
   prefer **CSV → Details Only** over a formatted/grouped render — fewer things
   can fail, and it's also what the parser here prefers.
3. **Re-run the subscription** (Subscribe ▸ run now, or wait for the next
   scheduled send) and confirm the CSV lands in the inbox.
4. **If it still fails after shrinking**, the cause is likely a formula/bucket
   field erroring on the current data, or the subscription's *running user*
   having lost field-level access to a report column. Hand the error id to a
   Salesforce admin to confirm.
