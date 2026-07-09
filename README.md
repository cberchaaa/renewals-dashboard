# renewals-dashboard

Reproducible generator for the Qumulo **Renewals Dashboard** artifact, built from
a Salesforce report CSV export and refreshed automatically Sunday–Friday at
8 a.m. ET.

- **`build.mjs`** — turns a Salesforce report CSV into `dist/dashboard.html`
  (pure Node, no dependencies).
- **`template.html`** — the self-contained dashboard (KPIs, interactive chart,
  filterable opportunity table; light/dark themes).
- **`sample.csv`** — example export so the generator runs out of the box.
- **`REFRESH.md`** — full pipeline: Salesforce setup, scheduling, maintenance.

Quick start (local generator):

```bash
node build.mjs sample.csv dist/dashboard.html
open dist/dashboard.html
```

Live artifact: https://claude.ai/code/artifact/0c75241b-e8bd-4145-befc-8fba27aedaae

## Automated daily refresh → **`appsscript/`**

The production, hands-off path is a **Google Apps Script** that runs in the
report recipient's Google account: a daily trigger (Sun–Fri 8am ET, DST-aware)
reads the Salesforce renewals report email, regenerates the dashboard, and
serves it at a stable Web App URL for the team. See
**[appsscript/SETUP.md](./appsscript/SETUP.md)**.

Why Apps Script rather than a scheduled Claude job: it runs *as the recipient*
(so it can read their own inbox), runs truly unattended for free, and handles
DST automatically — none of which a headless Claude run can do (those lack the
Gmail and Artifact tools).

See **[REFRESH.md](./REFRESH.md)** for metric definitions and the local
generator details.
