# JOMO

> 面向国内计算机专业学生与 AI 开发者的 AI 技术动态月度追踪站：**Vercel 完整版主站（静态 CDN + Serverless Pro）**（https://jomo-ai.vercel.app）+ **GitHub Pages 纯免费零后端只读镜像**（https://auulb.github.io/jomo-ai/），基础设施全链路 **\$0/月**。

- **在线入口**：
  - **Vercel 主站（含 JOMO Pro 归档/导出/订阅）**：https://jomo-ai.vercel.app
  - **GitHub Pages 只读镜像（本月/上月免登直达）**：https://auulb.github.io/jomo-ai/
  - **爱发电官方电铺（JOMO Pro 年付 / 终身早鸟兑换码）**：https://ifdian.net/a/joy101

- **`dsh.so` 风格单行横向导航 + `发现` 多栏总览 + 开阔双栏工作台**：顶栏精简为 **`发现`** 与 **8 大高信噪比 Section**（`开源飙升`、`大模型评测`、`前沿论文`、`Agent/Skill`、`空间与数据集`、`YouTube / 博客`、`社区`、`风向标`），搭配原创内联 SVG 品牌 Logo 与 Favicon；首页 **`发现`** 按核心网站多列卡片并排预览当月真实 Top 5，各 **Section** 采用「左宽主榜单 + 右侧固定双语检视台」开阔两栏工作台，4 格 KPI 指标栏仅置于末栏 `风向标`。
- **纯月度视图（Monthly-Only Editions）+ 真实原生指标（Native Metric）**：摒弃跨平台合成打分，还原各平台真实 **Native Metric** 与月度 **Heat Delta**（后台仍每日持久化 **Snapshot** 精确累加月增量）；每个 **Section** 内默认按主 **Source** 网站分块排序，支持 `本月 / 上月 / 归档` 切换（`本月` 与 `上月` 全站 8 栏目永久免费免登录完整浏览）。
- **JOMO Pro 商业闭环与服务端真防绕过**：
  - **免费版（¥0，永久免费）**：全站 8 栏目 `本月` + `上月` 完整榜单、真实原生指标、双语详情检视、`归档` 每栏前 3 条真实预览；
  - **Pro 年付（¥49，原价 ¥69，不自动续费）** & **终身早鸟版（¥129，原价 ¥199，前 500 名专属创始编号，30 天内年付升级全额抵扣 ¥49）**：解锁 ① 全部 12 个月完整历史 `归档`（旧月份仅打包至 Vercel 服务端私有目录 `.jomo-private-archives/`，未授权仅由服务端截断返回前 3 条预览，彻底杜绝静态 JSON 抓包绕过）；② 一键导出 `Markdown` / `JSON` / `llms.txt` 与个人只读 RSS / MCP Bearer Token；③ 飞书 / 企业微信 / 钉钉 Webhook 与邮件每日爆款异动推送。
  - **免预先注册与极简运维**：基于 Neon Postgres 免费层（未配置时自动降级内存 `InMemoryVipStore` 零依赖开发测试）与 Resend 免费层，支持爱发电兑换码一步建号激活与邮箱 6 位验证码免密登录；提供仓内安全 CLI（`npm run vip:mint`）发码/查账/作废，零公网管理后台。
- **100% 同源自托管（Zero-External-Assets）**：零 Google Fonts / jsDelivr / unpkg / `i.ytimg.com` / `avatars.githubusercontent.com` / `raw.githubusercontent.com`，高校校园网（CERNET2 原生 IPv6）免代理秒开，Vercel 与 GitHub Pages 双模式构建均严格通过零外部阻塞域名门禁。
- **全 TypeScript 单仓（Node 24 + Astro 5 + Preact）**：数据采集流水线、历史迁移引擎、Serverless VIP API 与前端共用 `shared/` 强类型契约与 20 个受控 **Tag** 白名单；每日北京时间 **06:17** 自动采集、更新 orphan `data` 分支并同步触发部署。

---

## 一、零 Secret Day-1 冷启动（GitHub Pages 免费只读镜像）

本仓库在**不配置任何自定义 Secret** 的情况下即可完成端到端采集、L4 `pending` 兜底发布与免费只读镜像上线：

1. 将仓库设为 **Public**（享有免费无限标准 GitHub Actions 分钟数与免费 GitHub Pages）。
2. 进入仓库 **Settings → Pages → Build and deployment → Source**，选择 **GitHub Actions**。
3. 进入 **Actions → Daily Data Pipeline → Run workflow**（保持默认 `mode: full`），点击运行：
   - 流水线自动检测远端尚无 `data` 分支，调用 `scripts/data-branch.sh bootstrap` 初始化独立 orphan `data` 分支；
   - 抓取 8 大 **Section** 的匿名 **Source**，写入 `state/` 与 `editions/` 并推送至 `data` 分支；
   - 自动通过 `workflow_call`（仅使用内置 `GITHUB_TOKEN`，**零 PAT**）串联 `deploy-pages.yml` 构建 Astro 纯静态产物（公网目录仅含 `index.json`、`本月` 与 `上月`）并发布至 `https://auulb.github.io/jomo-ai/`。

> 纯静态镜像下前端探测 `/api/vip/me` 失败会自动优雅降级为免费只读态，零报错秒开 `本月` 与 `上月`。

---

## 二、Vercel 混合部署与 JOMO Pro 生产上线配置清单

仓库内置 `vercel.json`（`framework: "astro"`, `buildCommand: "npm run build:vercel"`）与 `scripts/vercel-build.mjs`：Vercel 构建时自动浅克隆 orphan `data` 分支（不存在时优雅回退至 `fixtures/editions/`），以 `JOMO_DEPLOY_TARGET=vercel JOMO_SITE_BASE=/` 生成 **CDN 静态页 + `/api/*` Serverless Functions + 私有 `.jomo-private-archives/`**，并自动校验零外部阻塞域名。

### 1. Vercel 环境变量清单（Project Settings → Environment Variables）

| 环境变量 | 必填 | 用途与获取方式 |
| :--- | :--- | :--- |
| `DATABASE_URL` | **Pro 生产必填** | **Neon Postgres** 免费层连接串（`postgresql://...?sslmode=require`）；首次请求自动幂等建表，未配置时回退内存 `InMemoryVipStore` |
| `VIP_SESSION_SECRET` | **Pro 生产必填** | 强随机 32+ 字节密钥（如 `openssl rand -hex 32`），用于签发与校验 `HttpOnly` HMAC-SHA256 会话 Cookie |
| `RESEND_API_KEY` | **推荐** | **Resend** 免费层 API Key（每月 3,000 封 / 每日 100 封），用于发送 6 位免密登录验证码与 Pro 每日邮件推送 |
| `RESEND_FROM_EMAIL` | **推荐** | 已在 Resend 验证的发信地址，如 `JOMO <no-reply@your-domain.com>`（默认 `JOMO <no-reply@jomo.dev>`） |
| `JOMO_SITE_URL` | **推荐** | 自有生产域名（如 `https://jomo.your-domain.com`），用于生成的个人 RSS / MCP 链接与 canonical URL |
| `JOMO_CONTACT_EMAIL` | **推荐** | 构建期注入到 4 份同源法律页（`/legal/terms`、`/legal/privacy`、`/legal/vip`、`/legal/disclaimer`）的联系/退款/版权纠错邮箱（未配置时默认占位 `hello@jomo-ai.dev`） |
| `ALERT_DISPATCH_SECRET` | **推送必填** | 共享 Bearer 密钥（需与 GitHub Actions 同名 Secret 一致），保护 `POST /api/cron/dispatch-alerts` |
| `AFDIAN_WEBHOOK_SECRET` | 可选 | 若启用爱发电订单 Webhook 自动开通（`POST /api/vip/webhooks/afdian`），用于校验请求签名/密钥 |
| `AFDIAN_ANNUAL_PLAN_ID` / `AFDIAN_LIFETIME_PLAN_ID` | 可选 | 爱发电年付/终身商品 `plan_id` 精确映射（未设时按订单金额自动识别） |
| `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` | 可选 | 启用 GitHub OAuth 一键登录（仅当两项均非空时 `/api/vip/me` 返回 `github_oauth_enabled: true` 并在登录弹窗显示按钮）；在 GitHub OAuth App 中将回调地址配置为 `<SITE_URL>/api/vip/auth/github/callback`（也可按需用 `GITHUB_OAUTH_REDIRECT_URI` 显式覆写） |
| `JOMO_DATA_REPO_URL` | 可选 | 自定义 orphan `data` 分支拉取地址（默认从 Vercel Git 元数据自动推导当前仓库） |

### 2. GitHub Actions 每日联动 Secret（Repository Settings → Secrets → Actions）

以下 Secret 均由 `daily-pipeline.yml` 读取，**未配置时自动跳过且绝不阻断 `data` 分支推送或 GitHub Pages 镜像构建**：

| Secret 名称 | 作用 |
| :--- | :--- |
| `VERCEL_DEPLOY_HOOK_URL` | 在 Vercel 项目 **Settings → Git → Deploy Hooks** 创建指向 `main` 的 Hook URL；每日 `data` 分支推送完成后非阻塞 POST 触发 Vercel 拉取最新数据重建 |
| `JOMO_ALERT_DISPATCH_URL` | Vercel 每日推送派发端点，如 `https://jomo.your-domain.com/api/cron/dispatch-alerts` |
| `ALERT_DISPATCH_SECRET` | 与 Vercel 端一致的共享密钥；流水线完成后携带 `Authorization: Bearer <secret>` 非阻塞触发 Pro 每日推送 |

### 3. 爱发电发码与安全运维（`npm run vip:mint`）

无需暴露公网 `/admin` 页面，直接在本地终端配置生产 `DATABASE_URL` 即可批量铸造防重兑换码、核对批次核销状态或作废泄露码：

```bash
# 批量铸造 20 个年付兑换码（stdout 纯文本清单可直接粘贴进爱发电自动发货池）
DATABASE_URL="postgresql://..." npm run vip:mint -- --plan=annual --count=20 --batch=afdian-2026-12

# 批量铸造 10 个终身早鸟兑换码（前 500 名按原子序号分配创始编号 #001~#500）
DATABASE_URL="postgresql://..." npm run vip:mint -- --plan=lifetime --count=10 --batch=founder-wave-1

# 查询批次核销与剩余状态
DATABASE_URL="postgresql://..." npm run vip:mint -- --list --batch=founder-wave-1

# 立即作废泄露的未使用兑换码
DATABASE_URL="postgresql://..." npm run vip:mint -- --revoke=JOMO-A-XXXX-XXXX
```

---

## 三、可选翻译与静态镜像 Secret 清单（严格隔离）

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

> 即使上述 Secret 全部未配置，流水线仍会通过 **L4 原文 `pending`** 正常发布（保留英文原文与本地受控标签，绝不阻断上线）；并在后续配置任意 LLM 密钥或免费额度恢复后的次日自动补译升级。

### 2. 可选纯静态镜像部署 Secret（仅 `deploy-pages.yml` 读取）

| 目标平台 | Secret 名称 | 触发条件与说明 |
| :--- | :--- | :--- |
| **Cloudflare Pages** | `CF_PAGES_API_TOKEN` + `CF_PAGES_PROJECT` + `CLOUDFLARE_ACCOUNT_ID` | 三项同时配置时自动将 `./dist` 同步部署至 Cloudflare Pages |
| **腾讯云 EdgeOne Pages** | `EDGEONE_API_TOKEN` + `EDGEONE_PROJECT_NAME` | 两项同时配置时自动通过 `npx edgeone pages deploy ./dist` 同步发布（适合绑定自定义域名后启用国内近岸免备案节点） |

---

## 四、手动触发模式、容错治理与历史迁移

### 1. `Daily Data Pipeline` 手动运行模式（`workflow_dispatch`）

| `mode` 参数 | 作用 |
| :--- | :--- |
| `full`（默认） | 全量抓取 8 栏目启用 **Source** → 归一化合并 → 计算真实 **Native Metric** 与月度 **Heat Delta** → 四级译介与补译 → 提交 `data` → 非阻塞触发 Vercel Deploy Hook 与 Pro 每日推送 → 串联更新 GitHub Pages 镜像 |
| `backfill-only` | 跳过抓取，仅对当月（及次月 1–3 日刚冻结的上月）`mt_fallback` / `pending` 条目补译并刷新榜单 |
| `rebuild-editions` | 跳过抓取与 LLM 译介，直接基于已有 `state/monthly-rollup/` 重新计算并输出当月 **Edition** 与索引 |

勾选 `force_squash: true` 可按需手动触发一次 `data` 分支无损历史压平。

### 2. 三层容错、静默单 Issue 告警与 `data` 分支控体积（`< 50 MB`）

- **单源超时重试隔离**：每个 **Source** 均受独立 `try/catch` + 15 秒超时 + 2 次指数退避重试保护；状态与耗时持久化至 `state/source-health.json`，摘要写入 `editions/index.json` 并在末栏 `风向标` KPI 卡片透明展示 `N/M 源正常`。
- **`> 70%` 全盘熔断保底**：若单次运行中超过 70% 核心源同时失败，自动中止覆写线上当月 `editions/monthly/YYYY-MM.json` 与 `editions/index.json`，保住前一日完整站点；同时单 Issue（`[Source Health] 数据源异常跟踪`）追踪连续 3 天异常源并在恢复后自动关闭。
- **分层保留与每月 4 日压平**：原始每日 **Snapshot** 留 45 天、译文缓存留 60 天、月账本留 6 个月、精简月度 **Edition**（每栏均衡配额 Top 60）永久保留；每月 4 日自动执行无损根提交压平。

### 3. 历史 GitHub 脏数据清洗迁移 CLI（`npm run backfill`）

内置可重复执行的离线+缓存清洗迁移流水线（`pipeline/backfill/`），将旧仓库 `jwj330/jwj330.github.io` 与 `auulb/todayJob` 的历史 GitHub 追踪数据高纯度清洗并入 **`开源飙升`** 月度归档（严格剔除首日假增量、零造假指标、先 AI 筛选与 Top 60 截断再跨月去重翻译）：

```bash
npm run backfill -- \
  --jwj330=/tmp/jomo-legacy-repos/jwj330.github.io \
  --today-job=/tmp/jomo-legacy-repos/todayJob \
  --data-dir=./data \
  --metadata-cache=./data/state/github-metadata-cache.json

# 或自动浅克隆两个旧仓库到临时目录后执行
npm run backfill -- --auto-clone --data-dir=./data
```

---

## 五、本地开发与验证命令

```bash
npm ci                                                     # 安装依赖（要求 Node.js >= 24）
npm run dev                                                # 本地启动（同时挂载 /api/* 内存 VIP 服务；无 data/ 时自动使用 fixtures/editions/）
npm run lint                                               # 运行静态不变量门禁（配置唯一性/超时预算/8 栏目与 ADR-0004 契约/禁止测试分支）
npm run typecheck                                          # Astro + TypeScript 严格类型检查
npm test                                                   # 运行全量 Vitest 测试（Seam 1 + Seam 2 + Seam 3 + Seam 4）
npm run build                                              # 执行纯静态 GitHub Pages 镜像构建（默认 JOMO_SITE_BASE=/jomo-ai）
npm run verify:zero-external-assets                        # 扫描 dist/ 确认零被禁外部阻塞域名
npm run build:vercel                                       # 执行 Vercel 混合根路径构建（JOMO_DEPLOY_TARGET=vercel, /）并自动校验零外部域名
npm run vip:mint -- --plan=annual --count=5 --batch=demo   # 铸造/查询/作废爱发电兑换码（配 DATABASE_URL 持久化至 Neon Postgres）
npm run pipeline -- --source=github_trending --dry-run     # 单源只读诊断试跑（不写 data/、不调 LLM）
npm run backfill -- --auto-clone --data-dir=./data         # 清洗并迁移历史 GitHub 追踪数据至月度归档
npm run resolve:youtube-channels                           # 匿名解析 config/creators.yaml 中缺失的 youtube_channel_id 并自动回填
```
