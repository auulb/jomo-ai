# JOMO 错过AI不焦虑

面向国内计算机专业学生与 AI 开发者的每日 AI 动态聚合站：通过海外自动化任务抓取轻量英文元数据，计算增量热度并以克制、有品位的中文视图呈现。

## Language

**Source（数据源）**:
一个提供公开、匿名可访问内容的外部平台或订阅通道（如 GitHub Trending、HuggingFace、魔搭 ModelScope、arXiv、YouTube 频道 RSS）。
_Avoid_: 爬虫目标、网站、接口

**Creator（追踪博主）**:
在配置清单中显式维护的重点技术作者或官方工程团队（如 Matt Pocock），其公开视频元数据与博客文章作为独立 **Source** 被追踪。
_Avoid_: UP主、KOL、订阅号

**Signal（信号条目）**:
从任意 **Source** 抓取并按规范主键去重合并后的一条独立技术动态（如一个开源仓库、一个模型、一篇论文、一条视频元数据或一篇社区热帖），归属唯一 **Section**，保留原文链接、中文译介与跨源共现指标。
_Avoid_: 文章、帖子、数据项、News

**Section（主栏目）**:
**Edition** 中的一级内容板块（如「开源飙升」「前沿论文」「博主与官方工程」），每条 **Signal** 归属唯一 **Section**，与可多选的 **Tag** 相互正交。
_Avoid_: 频道、Tab、分类组、Category

**Tag（主题标签）**:
来自受控固定词表的技术主题标签（如 `Agent`、`推理优化`、`评测基准`），每条 **Signal** 可打 1~3 个 **Tag**，用于跨 **Section** 横向筛选同一技术方向动态。
_Avoid_: 关键词、自由标签、话题、Label

**Snapshot（每日快照）**:
每日定时抓取任务结束时持久化保存的一份全量 **Signal** 指标记录，用于与前一日记录对比以计算 **Heat Delta**。
_Avoid_: 备份、缓存、历史库

**Heat Delta（新增热度）**:
同一 **Signal** 在指定统计窗口内某项原生指标的净增量，包含相邻两次 **Snapshot** 之间的 **24h 日增量** 与整个自然月内的 **月度累计净增量（Monthly Delta）**（如新增 Star 数、Likes 增量、Upvotes 增量、下载增量或新发布标记）。
_Avoid_: 总热度、点赞数、流量

**JOMO Score（跨源飙升分）**:
将不同 **Source** 异构的 **Heat Delta** 归一化并叠加跨源共现加权后得到的统一排序分值，用于跨平台对比「本周期真正值得关注的变化」。
_Avoid_: 综合评分、推荐权重

**Edition（榜单视图）**:
网站面向读者的静态数据视图，包含默认首屏展示自然月累计净增最大的 **Monthly Edition（月度增长榜）**（支持按自然月切换历史归档）与展示近 24 小时新上榜变化的 **Daily Edition（今日增量榜）**，按 **Section** 高密度呈现精选 **Signal**。
_Avoid_: 信息流、Feed、推送
