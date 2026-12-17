# Unified TypeScript + Astro/Preact Zero-External-Assets SSG and PAT-Free Dual Workflows

We build both the daily ingestion/scoring/localization pipeline and the static frontend in a single TypeScript package (`Node 24` + `npm` + `Astro` + `Preact`), enforce a 100% same-origin Zero-External-Assets build for direct domestic access on `https://auulb.github.io/jomo-ai/`, and separate `daily-pipeline.yml` from `deploy-pages.yml` chained via `workflow_call` with built-in `GITHUB_TOKEN` only.

## Considered Options

- **Python pipeline + JS/TS frontend**: Rejected to avoid maintaining dual runtimes, duplicate dependency caches in GitHub Actions, and cross-language JSON schema drift when every verified **Source** uses lightweight HTTP/JSON/RSS/HTML without headless browsers.
- **Client-side Vite + React SPA**: Rejected because domestic campus users on high-latency links would wait for JS execution and a second JSON waterfall before seeing readable content, whereas Astro prerenders the default current-month **Monthly Edition** directly into initial HTML and hydrates Variant B interactions via ~4 KB Preact.
- **Using Netlify / Vercel / EdgeOne default domains as primary domestic mirrors**: Rejected under the zero-domain \$0/month constraint because Netlify's 300 credits/month cap halts daily builds around Day 20, EdgeOne's `*.edgeone.app` expires after 3 hours (`401`) in mainland China, and `*.vercel.app` / `*.pages.dev` suffer chronic domestic blocking.
- **Triggering `deploy-pages.yml` via `on: push` to `data` using a Personal Access Token (PAT)**: Rejected because long-lived PATs add rotation and security burden, whereas `workflow_call` works natively with least-privilege `GITHUB_TOKEN`.

## Consequences

- Frontend styling and scripts can be updated on `main` and redeployed in under a minute against existing `data` branch **Editions** without re-scraping sources or consuming free LLM quota.
- All fonts (system stacks), icons (inline SVG), and edition payloads (`./editions/...`) are served from the single `auulb.github.io` origin with zero Google Fonts, jsDelivr/unpkg, `i.ytimg.com`, or `raw.githubusercontent.com` requests.
- Optional mirror deployments (Cloudflare Pages, or Tencent EdgeOne CLI once a low-cost custom domain is purchased later) are wired as secret-gated optional steps using isolated token names (`CF_PAGES_API_TOKEN` distinct from `CF_AI_API_TOKEN`) that silently no-op when unconfigured.
