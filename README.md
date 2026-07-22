# renewals-dashboard

A self-contained **Renewals Dashboard** that lives at a persistent link. Open it,
**drag a Salesforce renewals report (CSV) onto the page**, and it populates —
KPIs, an interactive chart, and a filterable opportunity table. No Gmail, no
scheduled jobs, no backend: the CSV is parsed **entirely in your browser** and
never leaves your machine.

- **`dashboard.html`** — the whole app in one file. Drop-to-populate, client-side
  parsing, fiscal-quarter selector, light/dark themes. This is what gets
  published as the shared link.
- **`sample.csv`** — an example export so you can try it immediately.

## Using it

1. Open the dashboard link (or `dashboard.html` locally).
2. In Salesforce, open the renewals report → **Export** → **CSV**.
3. Drag the `.csv` onto the dashboard (or click **Choose a CSV file**).
4. It populates. Use the **Quarter** selector to scope to any fiscal quarter
   present in the file (defaults to the quarter containing today), or pick
   **All periods**.

The last file you dropped is remembered **in that browser only** (via
`localStorage`) so a refresh doesn't lose it. **Clear** removes it. Because
persistence is per-browser, each viewer drops their own copy of the report —
the link is a shared *tool*, not a shared *datastore*.

### What the report needs

The dashboard expects the standard Salesforce renewals report. Required columns:
**Account Name**, **Stage**, **Up for Renewal ARR**. Optional (used when present,
skipped gracefully otherwise): Opportunity Name, Opportunity Owner, CSM, Region,
Up for Renewal Date, Primary Quote #, Late?, Next Steps Last Edit Date.

Header matching is case-insensitive and ignores spaces/underscores/`#`, and each
field accepts several candidate names. If the report's columns are ever renamed,
edit the `CONFIG.columns` map near the top of the `<script>` in `dashboard.html`
— nothing else changes.

## Metric definitions

- **Up for renewal (open)** — opportunities whose stage is not Closed Won/Lost.
- **Late (open)** — open opps flagged `Late?` in the report, or (if that column
  is absent) whose renewal date is already past today.
- **Quoted (open)** — open opps that have a Primary Quote # (sent-proxy).
- **Not yet quoted (open)** — open opps with no Primary Quote #.
- **Renewed (closed won)** / **Closed lost** — by stage.
- **Chart** — UFR ARR by period (quarter/month/week), stacked on-track vs late.

All metrics are computed over the **selected quarter window**. Fiscal quarters
start in February (Qumulo's calendar), set via `CONFIG.fiscalStartMonth`.

## Publishing / updating the link

`dashboard.html` is self-contained (all CSS/JS inline, no external requests), so
it publishes as a Claude Artifact as-is. To update the existing link, republish
the same file to the same artifact URL rather than minting a new one.

---

## Legacy: the emailed-CSV auto-refresh pipeline

The earlier design pulled the report from Gmail and **baked** the data into the
HTML at build time on a schedule. Those pieces are kept for reference but are
superseded by the drop-to-populate app above:

- **`build.mjs`** + **`template.html`** — Node generator that injects a CSV into a
  `window.DASH` blob and writes `dist/dashboard.html`.
- **`appsscript/`** — a Google Apps Script that read the report email and
  re-published the dashboard daily.
- **`REFRESH.md`** — the Salesforce subscription + scheduling notes for that path.

Use these only if you specifically want an unattended, always-current link with
no human dropping a file. Otherwise, prefer `dashboard.html`.
