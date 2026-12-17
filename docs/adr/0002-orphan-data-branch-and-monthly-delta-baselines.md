# Orphan Data Branch, Tiered Monthly Archives, and Newborn-vs-Existing Monthly Delta Baselines

We store all runtime **Snapshots**, state files, and published **Edition** JSON on a dedicated orphan `data` branch decoupled from `main`, separate the full internal monthly rollup ledger (`state/monthly-rollup/YYYY-MM.json`) from the slim frontend-published monthly archive (`editions/monthly/YYYY-MM.json`, capped at Top 60 per **Section** while preserving full-month KPI counts), and compute **Monthly Delta** using a `0` baseline for newborn **Signals** published within the current calendar month versus `first_seen - first_native_24h_delta` for pre-existing assets first observed mid-month.

## Considered Options

- **Commit daily snapshots directly to `main/data/`**: Rejected because 365+ automated daily JSON commits per year pollute code history and cause constant pull/rebase conflicts during human development.
- **Publish the entire unfiltered monthly pool (2,000–3,500 Signals) in a single frontend `YYYY-MM.json`**: Rejected because a 3–5 MB payload (600–900 KB gzipped) degrades first-paint performance over domestic campus networks accessing `auulb.github.io`, whereas Top 60 per **Section** (~70–100 KB gzipped) covers 4×–6× the default view while remaining fast.
- **Uniform `first_seen` baseline for all Signals**: Rejected because newly launched repos/papers/models debuting mid-month would lose their entire Day-1 surge, while a uniform `0` baseline would falsely attribute years of historical stars on an old repo to the current month.

## Consequences

- Daily raw **Snapshots** (`state/snapshots/YYYY-MM-DD.json`) roll over on a 45-day retention window and **Daily Editions** (`editions/daily/`) roll over on a 7-day window; internal full monthly ledgers (`state/monthly-rollup/YYYY-MM.json`) are pruned after 6 months once frozen, while slim frontend **Monthly Editions** (`editions/monthly/YYYY-MM.json`) remain permanently online (grouped by year in the UI once > 12 months).
- On the 4th of each month (after the 3-day cross-month translation backfill grace window closes), the daily pipeline performs a lossless orphan history squash on the `data` branch to a single root commit so daily JSON updates never bloat `.git` history toward GitHub's 1 GB soft limit.
- Mid-month drop-offs preserve their highest observed **Monthly Delta** within the calendar month instead of resetting to zero, and single-day API zero/missing glitches fall back to the last valid observation to prevent fake delta spikes.
- The GitHub Actions pipeline checks out `main` for code and `data` for state, updates `data`, and bundles static `editions/` into the GitHub Pages artifact without creating commits on `main`.
