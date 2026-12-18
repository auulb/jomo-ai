# JOMO

面向国内计算机专业学生与 AI 开发者的 AI 技术动态聚合站：每日抓取公开技术元数据，还原各平台真实原生热度增量，按主栏目与来源网站以克制、高密度的中文视图呈现。

## Language

**Source（数据源）**:
一个提供公开、匿名可访问内容的外部平台或订阅通道（如 GitHub、HuggingFace、魔搭 ModelScope、arXiv、Hacker News、YouTube 频道），在所属 **Section** 内作为独立分组维度展示其真实 **Native Metric**。
_Avoid_: 爬虫目标、接口、渠道

**Creator（追踪博主）**:
在配置清单中显式维护的重点技术作者或官方工程团队（如 Matt Pocock），其公开视频元数据与博客文章作为独立 **Source** 被追踪。
_Avoid_: UP主、KOL、订阅号

**Signal（信号条目）**:
从任意 **Source** 抓取并按规范主键去重合并后的一条独立技术动态（如一个开源仓库、一个模型、一篇论文、一次工具发版、一条视频元数据或一篇社区热帖），归属唯一 **Section**，保留原文链接、中文译介、各 **Source** 的真实 **Native Metric** 与跨源共现记录。
_Avoid_: 文章、帖子、数据项、News

**Section（主栏目）**:
**Edition** 中的一级内容板块（如「开源飙升」「前沿论文」「大模型评测」），在顶部横向排列；每条 **Signal** 归属唯一 **Section**，内部按 **Source** 分类展示，与可多选的 **Tag** 相互正交。
_Avoid_: 频道、Tab、分类组、Category

**Tag（主题标签）**:
来自受控固定词表的技术主题标签（如 `Agent`、`推理优化`、`评测基准`），每条 **Signal** 可打 1~3 个 **Tag**，用于在 **Section** 内按技术方向横向筛选动态。
_Avoid_: 关键词、自由标签、话题、Label

**Snapshot（每日快照）**:
每日定时抓取任务结束时持久化保存的一份全量 **Signal** 原始指标记录，用于与月初基线对比以计算 **Heat Delta**。
_Avoid_: 备份、缓存、历史库

**Native Metric（原生热度指标）**:
某条 **Signal** 在所属 **Source** 上的真实原始度量（如 GitHub Star、HuggingFace Likes、Papers Upvotes、Hacker News Points、Installs、正式版本号或发布日期），不经跨平台人工合成打分换算。
_Avoid_: JOMO Score、跨源飙升分、综合评分、推荐权重

**Heat Delta（月度净增量）**:
同一 **Signal** 在指定自然月内某项 **Native Metric** 的真实净增量（如本月新增 Star 数、Likes 增量或 Upvotes 增量）；当历史归档源缺失增量数据时如实保留观测总量，绝不编造增量。
_Avoid_: 总热度、日增量、流量

**Edition（月度榜单视图）**:
面向读者的自然月静态数据视图，每个 **Section** 内支持切换「本月」「上月」及全历史连续「归档」，按 **Source** 分类并以真实 **Native Metric** / **Heat Delta** 排序呈现精选 **Signal**。
_Avoid_: 信息流、Feed、推送、Daily Edition、今日新增
