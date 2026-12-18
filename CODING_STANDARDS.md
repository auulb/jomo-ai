# CODING_STANDARDS.md

Review-stage judgement rules for this repository. Deterministic rules (unused locals/params, `VITEST` in production code, duplicate config feed URLs, adapter timeout budgets, forbidden external domains) are enforced automatically by `npm run lint`, `npm run typecheck`, and `npm run verify:zero-external-assets`; skip those here.

## Architecture & Module Boundaries

- **Prevent monolith sprawl**: When adding a distinct UI panel or pipeline mode, extract a focused module/component rather than growing `src/components/Workbench.tsx` or `pipeline/run-pipeline.ts` further.
- **Share cross-adapter utilities**: Reuse `pipeline/date-utils.ts`, `shared/forbidden-domains.json`, and shared parsers instead of copying date/number formatting helpers across parallel adapters.
- **Single-source-of-truth guardrails**: Any list enforced at both build/runtime and CI (e.g., forbidden domains, controlled Tags, Section metadata) lives in one file under `shared/`.

## Pipeline Correctness (Judgement Checks)

- **Cross-day carrier & metric transitions**: When a Signal can be observed first by a secondary source (`hacker_news`, `lobsters`, `arxiv_rss`) and later by its primary carrier (`github_trending`, `hf_daily_papers`), or when a source can switch `metric_kind` (e.g., ModelScope `downloads` vs `stars`), verify `pipeline/rollup.ts` upgrades/preserves carrier precedence and never subtracts or takes `max()` across incompatible metric kinds.
- **Honest legacy & native metrics**: Never fabricate `delta_month` when a historical or single-day source lacks a prior baseline (emit `delta_kind: 'total_only'` with `delta_month: 0` and honest `appearances`); in `pipeline/backfill/`, always enforce NSFW/AI filtering and cross-month canonical deduplication before calling LLM translation.
- **Mirror base-path safety**: Frontend asset links and same-origin `fetch` URLs must work cleanly under both `/jomo-ai` and root `/` (`JOMO_SITE_BASE=/`) with no double slashes (`//`).

## Frontend UX

- **Dual hot-zone fidelity**: Every row title, source badge, `Papers.cool ↗`, and co-occurrence badge opens its target URL in a new tab (`target="_blank" rel="noopener noreferrer"`), stops propagation so the responsive drawer does not hijack the click, and syncs the selected row.
- **Cross-item navigation**: Any jump action (`⌘K` search result, inspector `related_ids`) must clear an incompatible `activeTag` filter so the target Signal is never hidden after selection.
