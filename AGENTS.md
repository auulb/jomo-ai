# AGENTS.md — JOMO

## Context Pointers

- **Domain naming (types, tests, UI copy, config)**: read [GLOSSARY.md](GLOSSARY.md) to match canonical vocabulary (`Signal`, `Source`, `Creator`, `Section`, `Tag`, `Snapshot`, `Native Metric`, `Heat Delta`, `Edition`).
- **Canonical merge, cross-source deduplication, or `related_ids`**: read [docs/adr/0001-canonical-signal-merge-and-primary-section.md](docs/adr/0001-canonical-signal-merge-and-primary-section.md).
- **Orphan `data` branch, monthly baselines, retention, or Day-4 squash**: read [docs/adr/0002-orphan-data-branch-and-monthly-delta-baselines.md](docs/adr/0002-orphan-data-branch-and-monthly-delta-baselines.md).
- **Astro/Preact SSG build, zero-external-assets, or GitHub Actions workflows**: read [docs/adr/0003-ts-astro-ssg-zero-external-assets-and-dual-workflows.md](docs/adr/0003-ts-astro-ssg-zero-external-assets-and-dual-workflows.md).
- **Native per-source metrics, website-grouped Sections, monthly-only Editions, or legacy GitHub backfill**: read [docs/adr/0004-native-source-metrics-and-monthly-only-editions.md](docs/adr/0004-native-source-metrics-and-monthly-only-editions.md).
- **Vercel hybrid static+Serverless deployment, public/private archive tiering, pluggable VIP Pro stack, and 8-Section simplification**: read [docs/adr/0005-vercel-hybrid-private-archives-and-8-sections.md](docs/adr/0005-vercel-hybrid-private-archives-and-8-sections.md).
- **Code review**: read [CODING_STANDARDS.md](CODING_STANDARDS.md) during review (skip during implementation to preserve context budget).

## Testing Seams

Write tests strictly at the four top-level seams (never mock internal pipeline or server modules against each other):
1. **Pipeline Seam** (`pipeline/run-pipeline.ts`): inject `httpClient`, `clock`, `sleep`, `env`, and a temp `dataDir` (use `tests/helpers/pipeline-seam.ts`; covers 8-Section ingestion and non-blocking end-of-run alert dispatch).
2. **Static Build & Workbench Seam**: run real `astro build` (both pure-static `dist/` and Vercel hybrid `.vercel/output/` via `JOMO_DEPLOY_TARGET=vercel` / `scripts/vercel-build.mjs`) verifying public-only `editions/` (`index.json`, `本月`, `上月`), private server archives, and zero forbidden external domains (`shared/forbidden-domains.json`), and mount `src/components/Workbench.tsx` in happy-dom with stubbed `fetch`.
3. **Legacy GitHub Backfill Seam** (`pipeline/backfill/index.ts`): inject local legacy repo fixture directories (`jwj330Dir`, `todayJobDir`), a temp `dataDir`, `metadataCachePath`, and stubbed `httpClient` / `clock` / `sleep` / `env` (`tests/seam3-legacy-backfill.test.ts`).
4. **Vercel VIP API & Admin Mint CLI Seam** (`src/server/api/*`, `scripts/vip-mint.ts`): invoke standard Web `Request` → `Response` handlers and `runVipMintCli` directly with injected `InMemoryVipStore`, `FileSystemArchiveRepository`, `InMemoryEmailSender`, stubbed `webhookFetch`, `clock`, and signing secret (`tests/seam4-vip-api.test.ts`, `tests/seam4-vip-auth-mint.test.ts`, `tests/seam4-vip-workflows-alerts.test.ts`).

## Environment Gotchas

- `package.json` keeps `"overrides": { "rollup": "npm:@rollup/wasm-node@^4.71.1" }` intentionally to avoid macOS hardened Node 24 `dlopen` signature rejections on native Rollup binaries; keep it intact.
- Pure-static mirror build defaults to `JOMO_SITE_BASE=/jomo-ai` (`npm run build && npm run verify:zero-external-assets`); Vercel hybrid build uses `JOMO_DEPLOY_TARGET=vercel JOMO_SITE_BASE=/` (or `npm run build:vercel`, which also runs `node scripts/verify-zero-external-assets.mjs .vercel/output/static`).
- Use `npm run pipeline -- --source=<id> --dry-run` for live read-only adapter debugging without mutating `data/`.
- Use `npm run backfill -- --jwj330=<dir> --today-job=<dir> --data-dir=<dir> --metadata-cache=<path>` to run or re-run the idempotent legacy GitHub archive migration (`--auto-clone` shallow-clones both legacy repos into a temp directory automatically).
- Use `npm run vip:mint -- --plan=annual|lifetime --count=<N> --batch=<label>` (with `DATABASE_URL` set for Neon Postgres persistence; plus `--list` and `--revoke=<code>`) to mint, inspect, or revoke Afdian redeem codes without exposing any public admin UI.
- Run `npm run lint && npm run typecheck && npm test` before committing.
