# AGENTS.md — JOMO

## Context Pointers

- **Domain naming (types, tests, UI copy, config)**: read [GLOSSARY.md](GLOSSARY.md) to match canonical vocabulary (`Signal`, `Source`, `Creator`, `Section`, `Tag`, `Snapshot`, `Native Metric`, `Heat Delta`, `Edition`).
- **Canonical merge, cross-source deduplication, or `related_ids`**: read [docs/adr/0001-canonical-signal-merge-and-primary-section.md](docs/adr/0001-canonical-signal-merge-and-primary-section.md).
- **Orphan `data` branch, monthly baselines, retention, or Day-4 squash**: read [docs/adr/0002-orphan-data-branch-and-monthly-delta-baselines.md](docs/adr/0002-orphan-data-branch-and-monthly-delta-baselines.md).
- **Astro/Preact SSG build, zero-external-assets, or GitHub Actions workflows**: read [docs/adr/0003-ts-astro-ssg-zero-external-assets-and-dual-workflows.md](docs/adr/0003-ts-astro-ssg-zero-external-assets-and-dual-workflows.md).
- **Native per-source metrics, website-grouped Sections, monthly-only Editions, or legacy GitHub backfill**: read [docs/adr/0004-native-source-metrics-and-monthly-only-editions.md](docs/adr/0004-native-source-metrics-and-monthly-only-editions.md).
- **Code review**: read [CODING_STANDARDS.md](CODING_STANDARDS.md) during review (skip during implementation to preserve context budget).

## Testing Seams

Write tests strictly at the three top-level seams (never mock internal pipeline modules against each other):
1. **Pipeline Seam** (`pipeline/run-pipeline.ts`): inject `httpClient`, `clock`, `sleep`, `env`, and a temp `dataDir` (use `tests/helpers/pipeline-seam.ts`).
2. **Static Build & Workbench Seam**: run real `astro build` scanning `dist/` for SSG HTML and zero forbidden external domains (`shared/forbidden-domains.json`), and mount `src/components/Workbench.tsx` in happy-dom with stubbed `fetch`.
3. **Legacy GitHub Backfill Seam** (`pipeline/backfill/index.ts`): inject local legacy repo fixture directories (`jwj330Dir`, `todayJobDir`), a temp `dataDir`, `metadataCachePath`, and stubbed `httpClient` / `clock` / `sleep` / `env` (`tests/seam3-legacy-backfill.test.ts`).

## Environment Gotchas

- `package.json` keeps `"overrides": { "rollup": "npm:@rollup/wasm-node@^4.71.1" }` intentionally to avoid macOS hardened Node 24 `dlopen` signature rejections on native Rollup binaries; keep it intact.
- Use `npm run pipeline -- --source=<id> --dry-run` for live read-only adapter debugging without mutating `data/`.
- Use `npm run backfill -- --jwj330=<dir> --today-job=<dir> --data-dir=<dir> --metadata-cache=<path>` to run or re-run the idempotent legacy GitHub archive migration (`--auto-clone` shallow-clones both legacy repos into a temp directory automatically).
- Run `npm run lint && npm run typecheck && npm test` before committing.
