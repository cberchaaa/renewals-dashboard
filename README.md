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

Quick start:

```bash
node build.mjs sample.csv dist/dashboard.html
open dist/dashboard.html
```

Live artifact: https://claude.ai/code/artifact/0c75241b-e8bd-4145-befc-8fba27aedaae

See **[REFRESH.md](./REFRESH.md)** for how the daily refresh works and the
one-time Salesforce subscription you need to set up to feed it.
