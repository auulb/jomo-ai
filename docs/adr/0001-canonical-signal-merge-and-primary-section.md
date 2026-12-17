# Canonical Cross-Source Signal Merge and Primary Section Ownership

When the same AI project, paper, or article surfaces across multiple **Sources** (e.g., an arXiv paper trending on HuggingFace Daily Papers, AlphaXiv, and Hacker News simultaneously, or a tracked **Creator** post discussed on Lobste.rs), we merge all appearances into a single **Signal** keyed by a canonical identity (bare `arXiv ID`, GitHub `owner/repo`, or normalized URL) and assign it to **exactly one primary Section** based on original carrier precedence (Papers > Open Source / Releases / Models / Agent Ecosystem > Creators > Community), surfacing secondary community appearances as co-occurrence badges and **JOMO Score** boosts rather than duplicate entries.

## Considered Options

- **Per-Source Siloed Entries**: Keep each appearance separate inside its originating **Section** (so the same paper could occupy slots in both "前沿论文" and "硬核社区热议"). Rejected because it creates repetitive visual fatigue across sections—directly contradicting the JOMO anti-anxiety goal—and double-counts items in top-level monthly KPI totals.
- **Multi-Section Membership**: Store one **Signal** but display it under multiple **Sections**. Rejected because monthly section counts would no longer sum cleanly and high-density side-by-side ranking tables would repeatedly show identical titles.

## Consequences

- Items originally discovered in Hacker News or Lobste.rs that link directly to a tracked GitHub repo, arXiv paper, or Creator blog will appear in their primary carrier **Section** with a community co-occurrence badge (e.g., `HN +320`) instead of occupying a duplicate slot in "硬核社区热议".
- Canonical identities use explicit carrier namespaces so distinct artifacts never swallow each other: `paper:<bare_arxiv_id>` and `repo:<owner/repo>` remain separate **Signals** in their respective **Sections** (cross-linked via `related_ids`), and `release:<owner/repo>@<tag>` stays independent from `repo:<owner/repo>` so formal releases never collide with repository star tracking or cooldowns.
- Snapshot storage and monthly rollup aggregation must preserve canonical IDs and source-level metric maps per **Signal** so cross-source deltas can be merged cleanly without losing raw platform numbers.
