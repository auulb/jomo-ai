# JOMO

> 面向国内计算机专业学生与 AI 开发者的纯静态、零后端、全链路 **\$0/月** AI 技术动态月度追踪站。  
> 线上主站：**https://auulb.github.io/jomo-ai/**

- **`dsh.so` 风格横向导航 + `发现` 多栏总览 + 开阔双栏工作台**：单行顶部横向排布 **`发现`** 与 9 大精简 **Section**（`开源飙升`、`工具链发版`、`大模型评测`、`前沿论文`、`Agent/Skill`、`空间与数据集`、`博主与官方工程`、`硬核社区热议`、`风向标`），搭配原创内联 SVG 品牌 Logo 与 Favicon；首页 **`发现`** 按核心网站多列卡片并排预览当月真实 Top 5，各 **Section** 采用「左宽主榜单 + 右侧固定双语检视台」开阔两栏工作台。
- **纯月度视图（Monthly-Only Editions）+ 真实原生指标（Native Metric）**：摒弃跨平台合成打分，还原各平台真实 **Native Metric** 与月度 **Heat Delta**（后台仍每日持久化 **Snapshot** 精确累加月增量）；每个 **Section** 内默认按主 **Source** 网站分块排序（切换单个网站胶囊可召回跨源共现条目并展示该网站真实指标），栏内提供 `本月 / 上月 / 归档` 切换（`归档` 以单一纵向连续列表展开该栏目全部有效历史月份）。
- **100% 同源自托管（Zero-External-Assets）**：零 Google Fonts / jsDelivr / unpkg / `i.ytimg.com` / `avatars.githubusercontent.com` / `raw.githubusercontent.com`，高校校园网（CERNET2 原生 IPv6）免代理秒开。
- **全 TypeScript 单仓（Node 24 + Astro SSG + Preact）**：数据采集流水线、历史迁移引擎与静态前端共用 `shared/` 强类型契约与 20 个受控 **Tag** 白名单。
- **零 PAT 双工作流与 orphan `data` 分支**：运行期数据与 `main` 代码完全解耦，每日北京时间 **06:17** 自动采集并在 07:00 前发布。

---

## 一、零 Secret Day-1 冷启动（3 分钟上线）

本仓库在**不配置任何自定义 Secret** 的情况下即可完成端到端采集、L4 `pending` 兜底发布与静态站上线：

1. 将仓库设为 **Public**（享有免费无限标准 GitHub Actions 分钟数与免费 GitHub Pages）。
2. 进入仓库 **Settings → Pages → Build and deployment → Source**，选择 **GitHub Actions**。
3. 进入 **Actions → Daily Data Pipeline → Run workflow**（保持默认 `mode: full`），点击运行：
   - 流水线自动检测远端尚无 `data` 分支，调用 `scripts/data-branch.sh bootstrap` 初始化独立 orphan `data` 分支；
   - 抓取 9 大 **Section** 的匿名 **Source**，写入 `state/` 与 `editions/` 并推送至 `data` 分支；
   - 自动通过 `workflow_call`（仅使用内置 `GITHUB_TOKEN`，**零 PAT**）串联 `deploy-pages.yml` 构建 Astro SSG 静态产物并发布至 `https://auulb.github.io/jomo-ai/`。

> 如需解锁高质量 L1 免费 LLM 中文看点与受控标签，推荐至少配置下方任意一组 L1 翻译 Secret。

---

## 二、可选 Secret 配置清单（翻译密钥与镜像密钥严格隔离）

所有自定义 Secret 均为**可选**，未配置时自动跳过且零报错。**注意：`CF_AI_API_TOKEN`（翻译）与 `CF_PAGES_API_TOKEN`（镜像部署）严格分离，配置 Workers AI 翻译绝不会误触发 Cloudflare Pages 双发。**

### 1. 可选免费译介瀑布流 Secret（仅 `daily-pipeline.yml` 读取）

| 优先级 | Secret 名称 | 说明 |
| :--- | :--- | :--- |
| **L1 主力** | `CF_AI_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Workers AI 免费额度（`@cf/qwen/qwen3-30b-a3b-fp8` / `@cf/zai-org/glm-4.7-flash`），仅需 Workers AI Read/Run 权限 |
| **L1 主力** | `GEMINI_API_KEY` | Google Gemini API Free Tier（与 Workers AI 互为 L1 主力） |
| **L2 热备** | `OPENROUTER_API_KEY` | OpenRouter `:free` 免费通道 |
| **L2 热备** | `ZHIPU_API_KEY` | 智谱 BigModel `glm-4.7-flash`（单并发串行） |
| **L2 热备** | `GROQ_API_KEY` | Groq Free（自动按 8 条/批 + 55s 限速适配 8K TPM） |
| **L3 兜底** | `MYMEMORY_EMAIL` | MyMemory 匿名机翻联系邮箱（免费额度提升至 50,000 字符/天，仅翻标题绝不编造摘要） |

> 即使上述 Secret 全部未配置，流水线仍会通过 **L4 原文 `pending`** 正常发布（保留英文原文与本地受控标签，绝不阻断上线）；配置 `MYMEMORY_EMAIL` 后可解锁 **L3 免费 50,000 字符/天** 仅标题机翻兜底；并在后续配置任意 LLM 密钥或免费额度恢复后的次日自动补译升级。

### 2. 可选镜像部署 Secret（仅 `deploy-pages.yml` 读取）

| 目标平台 | Secret 名称 | 触发条件与说明 |
| :--- | :--- | :--- |
| **Cloudflare Pages** | `CF_PAGES_API_TOKEN` + `CF_PAGES_PROJECT` + `CLOUDFLARE_ACCOUNT_ID` | 三项同时配置时自动将 `./dist` 同步部署至 Cloudflare Pages（海外高速备站；默认 `*.pages.dev` 国内免代理不稳定） |
| **腾讯云 EdgeOne Pages** | `EDGEONE_API_TOKEN` + `EDGEONE_PROJECT_NAME` | 两项同时配置时自动通过 `npx edgeone pages deploy ./dist` 同步发布（适合未来绑定自定义域名后启用） |

---

## 三、手动触发模式与自动化运维机制

### 1. `Daily Data Pipeline` 手动运行模式（`workflow_dispatch`）

| `mode` 参数 | 作用 |
| :--- | :--- |
| `full`（默认） | 全量抓取启用 **Source** → 归一化合并 → 计算真实 **Native Metric** 与月度 **Heat Delta** → 四级译介与补译 → 提交 `data` 并串联部署 |
| `backfill-only` | 跳过抓取，仅对当月（及次月 1–3 日刚冻结的上月）`mt_fallback` / `pending` 条目补译并刷新静态榜单 |
| `rebuild-editions` | 跳过抓取与 LLM 译介，直接基于已有 `state/monthly-rollup/` 重新计算并输出当月 **Edition** 与索引 |

勾选 `force_squash: true` 可按需手动触发一次 `data` 分支无损历史压平。

### 2. 三层容错与静默单 Issue 告警

- **单源超时重试隔离**：每个 **Source** 均受独立 `try/catch` + 15 秒超时 + 2 次指数退避重试保护；状态与耗时持久化至 `state/source-health.json`，摘要写入 `editions/index.json` 并在前端顶部 KPI 卡片透明显示 `N/M 源正常`。
- **`> 70%` 全盘熔断保底**：若单次运行中超过 70% 核心源同时失败，自动中止覆写线上当月 `editions/monthly/YYYY-MM.json` 与 `editions/index.json`，保住前一日完整站点，仅持久化 `state/source-health.json` 累计连续失败天数。
- **单 Issue 滚动追踪**：仅当任意源**连续 3 天失败**或触发 **>70% 全盘熔断**时，自动创建或追加评论至唯一固定追踪 Issue（标题：`[Source Health] 数据源异常跟踪`）；所有异常源恢复后自动追加恢复记录并关闭该 Issue。

### 3. `data` 分支长期控体积治理（`< 50 MB`）

- 每日原始 **Snapshot**（`state/snapshots/`）滚动保留 **45 天**；
- 译文内容哈希缓存（`state/translation-cache.json`）滚动保留 **60 天**；
- 内部全量月账本（`state/monthly-rollup/YYYY-MM.json`）冻结满 **6 个月**自动清理；
- 前端精简月度归档（`editions/monthly/YYYY-MM.json`，每栏按 **Source** 均衡配额保留 Top 60，含历史 GitHub 冻结月刊）**永久在线保留**；
- **每月 4 日**（跨月 3 天补译宽限期结束后）自动对 orphan `data` 分支执行一次 100% 工作树无损的根提交压平（`scripts/data-branch.sh commit-and-push ... --squash`）。

### 4. 历史 GitHub 脏数据清洗迁移 CLI（`npm run backfill`）

内置可重复执行的离线+缓存清洗迁移流水线（`pipeline/backfill/`），用于将旧仓库 `jwj330/jwj330.github.io` 与 `auulb/todayJob` 的历史 GitHub 追踪数据高纯度清洗并入 **`开源飙升`** 月度归档：

- **多格式解析与首日假增量剔除**：优先采用结构化快照/增长 JSON（`gharchive_growth` / `github_top_1000` / `github_top_5000`），缺失段由 Markdown / ECharts 补齐，严格剔除首日全量假增量（如 `2025-12-29`）、NSFW/垃圾仓与非 AI 噪声；
- **零造假指标原则**：`todayJob` 同月多日上榜计算真实观测区间差分（`delta_kind: 'observed_diff'`），单日上榜如实展示当时总 Star 与上榜天数（`delta_kind: 'total_only'`），绝不编造增量；
- **元数据缓存与先筛后去重翻译**：复用 `gh auth token` / `GITHUB_TOKEN` 批量补全缺失简介与主题并持久化至本地缓存（二次运行零重复请求）；先执行严格 AI 筛选与月度 Top 60 截断，再跨全部历史月份按 `repo:<owner/repo>` 全局去重并复用 `state/translation-cache.json`；
- **当月无损融合**：冻结历史月（`frozen: true`），对当月实时月刊保留既有精确月增量与多源共现记录，仅按规范主键去重并入新增历史 AI 仓，同时自动更新 `editions/index.json` 的各月 `section_counts`。

```bash
# 指定本地已克隆的旧仓库与目标 data 目录（推荐）
npm run backfill -- \
  --jwj330=/tmp/jomo-legacy-repos/jwj330.github.io \
  --today-job=/tmp/jomo-legacy-repos/todayJob \
  --data-dir=./data \
  --metadata-cache=./data/state/github-metadata-cache.json

# 或自动浅克隆两个旧仓库到临时目录后执行
npm run backfill -- --auto-clone --data-dir=./data
```

---

## 四、未来低成本购域名无缝升级 EdgeOne Pages 路径

当前零预算零域名阶段，**GitHub Pages (`https://auulb.github.io/jomo-ai/`) + 100% 零外链自托管** 是国内免代理直连最稳妥的免费组合。若未来愿意投入极低年费进一步提升国内三网稳定性，**无需修改一行前端代码**：

1. **Level 1（仅购普通域名，约 10–60 元/年，免 ICP 备案，托管费仍 \$0/月）**：
   - 在腾讯云 **EdgeOne Pages（Makers）免费版** 创建项目，加速区域选择 **「全球可用区（不含中国大陆）」**（走港/新/日/韩近岸节点，免备案），绑定自定义域名（规避默认 `*.edgeone.app` 3 小时 `401` 限制）；
   - 在本仓库配置 `EDGEONE_API_TOKEN` 与 `EDGEONE_PROJECT_NAME` 两个 Secret，即可自动每日同步发布。
2. **Level 2（可备案域名 + 个人非经营性 ICP 备案，托管费仍 \$0/月）**：
   - 通过入门级中国大陆轻量应用服务器获取备案服务号完成个人非经营性 ICP 备案后，直接在 EdgeOne Pages 控制台将加速区域切换为 **「中国大陆可用区」**，解锁大陆境内边缘节点毫秒级直连。

---

## 五、本地开发与验证命令

```bash
npm ci                                                     # 安装依赖（要求 Node.js >= 24）
npm run dev                                                # 本地启动（无 data/ 时自动使用 fixtures/editions/）
npm run lint                                               # 运行静态不变量门禁（配置唯一性/超时预算/ADR-0004 契约/禁止测试分支）
npm run typecheck                                          # Astro + TypeScript 严格类型检查
npm test                                                   # 运行全量 Vitest 测试（Seam 1 + Seam 2 + Seam 3）
npm run build                                              # 执行 Astro SSG 静态构建（支持 JOMO_SITE_BASE=/ 根路径镜像构建）
npm run verify:zero-external-assets                        # 扫描 dist/ 确认零被禁外部阻塞域名
npm run pipeline -- --source=github_trending --dry-run     # 单源只读诊断试跑（不写 data/、不调 LLM）
npm run backfill -- --auto-clone --data-dir=./data         # 清洗并迁移历史 GitHub 追踪数据至月度归档
npm run resolve:youtube-channels                           # 匿名解析 config/creators.yaml 中缺失的 youtube_channel_id 并自动回填
```
