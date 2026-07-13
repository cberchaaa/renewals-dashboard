# Renewals Dashboard — refresh pipeline

This repo reproduces the Cowork "Renewals Dashboard" artifact from a Salesforce
report export, and refreshes it automatically **Sunday–Friday at 8:00 a.m. ET**.

Live artifact (updated in place each run):
**https://claude.ai/code/artifact/0c75241b-e8bd-4145-befc-8fba27aedaae**

---

## How it works

```
Salesforce report ──(scheduled subscription, CSV)──► Gmail inbox
        │
        ▼  (scheduled Claude session, Sun–Fri 8am ET)
   read latest CSV attachment
        │
        ▼
   node build.mjs <csv> dist/dashboard.html      (deterministic, zero-dependency)
        │
        ▼
   re-publish dist/dashboard.html to the fixed artifact URL
```

Three pieces:

1. **The generator** (`build.mjs` + `template.html`) — turns a CSV export into a
   self-contained `dist/dashboard.html`. Pure Node, no `npm install` needed.
2. **The data feed** — a Salesforce report subscription that emails the report as
   a CSV each morning. **This is the one piece that must be set up in Salesforce**
   (Claude has no Salesforce access; see below).
3. **The schedule** — a Claude Code Remote trigger that fires Sun–Fri at 8am ET,
   runs the generator on the latest CSV, and re-publishes the artifact.

---

## One-time setup you must do in Salesforce

Claude cannot reach Salesforce (no connector exists), so the fresh data has to be
pushed to a place Claude *can* read. Recommended: **email the report as a CSV.**

1. Open the report:
   `https://qumulo.lightning.force.com/lightning/r/Report/00ORM0000063hGH2AY/view`
2. Click **Subscribe** (dropdown next to Edit).
3. Set the schedule to **daily, ~7:45 a.m. ET** (so the CSV is waiting before the
   8:00 refresh), on the days you want (Sun–Fri).
4. Under **Attach results**, choose **Formatted report** → **CSV** (or "Details
   only" CSV). This attaches machine-readable data, not just an HTML snapshot.
5. Set the recipient to the mailbox connected to Claude's **Gmail** connector
   (currently `cbercha@qumulo.com`), or a shared inbox that connector can read.

> **Getting a "couldn't render your subscribed report … `<id>` (`<id>`)" email
> instead of the report?** That's a Salesforce-side render failure (usually the
> report grown too large for a subscription) — the CSV never sends, so nothing in
> this repo runs. Shrink the report's date filter and use CSV → Details Only. See
> the Troubleshooting section in [appsscript/SETUP.md](./appsscript/SETUP.md).

> If your org can't attach CSVs to subscriptions, the alternatives are a
> Salesforce→Google Sheets sync (Coefficient, a Zap, or native) read via the
> Google Drive connector, or dropping the CSV into Drive manually each morning.
> Point `build.mjs` at whichever file the refresh job fetches.

---

## Per-quarter maintenance

Edit the `CONFIG` block at the top of `build.mjs` when the quarter rolls over:

- `windowLabel` — e.g. `"Apr 30, 2026 – Jul 31, 2026"`
- `quarterLabel` — e.g. `"FY27 Q2"`
- `fiscalStartMonth` — `2` (February) for Qumulo's fiscal calendar

If the report's column headers differ from what the generator expects, edit
`CONFIG.columns` — each field lists candidate header names (case/space
insensitive, first match wins). No other code changes are needed.

Required columns: account, stage, UFR ARR. Everything else is optional and
degrades gracefully.

---

## Running it by hand

```bash
node build.mjs path/to/report.csv dist/dashboard.html
# data-as-of defaults to today; override with:
DATA_AS_OF=2026-07-09 node build.mjs report.csv dist/dashboard.html
```

Then publish `dist/dashboard.html` via the Artifact tool, passing
`url: https://claude.ai/code/artifact/0c75241b-e8bd-4145-befc-8fba27aedaae`
so it updates the existing link instead of minting a new one.

`sample.csv` is included so you can run the generator immediately; it produces a
clearly-labelled **SAMPLE DATA** preview.

---

## Metric definitions (matches the original artifact)

- **Up for renewal (open)** — opportunities whose stage is not Closed Won/Lost.
- **Late (open)** — open opps whose renewal date is already past the data date.
- **Quoted (open)** — open opps that have a Primary Quote # (sent-proxy).
- **Not yet quoted (open)** — open opps with no Primary Quote #.
- **Renewed (closed won)** / **Closed lost** — by stage.
- **Chart** — UFR ARR by period (quarter/month/week), stacked on-track vs late.

---

## The schedule

- Trigger fires **Sun–Fri, 8:00 a.m. ET** (`0 12 * * 0-5` UTC during EDT).
- **DST note:** the cron is in UTC. `12:00 UTC = 8am ET` in summer (EDT). In
  winter (EST) 8am ET is `13:00 UTC` — bump the cron to `0 13 * * 0-5` at the
  November DST change, and back to `0 12` in March. (Or leave it and accept a
  7am ET run in winter.)
- Managed via the Claude Code Remote `create_trigger` / `update_trigger` /
  `delete_trigger` tools.

### First-run validation (do this once the CSV feed is live)

Fire the trigger manually and confirm the run can (1) read the latest CSV from
Gmail and (2) re-publish to the artifact URL. Scheduled ("headless") runs may not
inherit interactive connector logins the same way an interactive session does; if
the fired run can't reach Gmail or publish the artifact, run the refresh from an
interactive session on a schedule instead. Validate before relying on it.
