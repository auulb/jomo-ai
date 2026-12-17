import type { SourceHealth, SourceHealthSummary } from '@shared/index';
import type { HealthAlertResult, HttpClient } from './types';

export const HEALTH_ALERT_ISSUE_TITLE = '[Source Health] 数据源异常跟踪';
export const CONSECUTIVE_FAILURE_ALERT_THRESHOLD = 3;

interface GitHubIssueDto {
  number: number;
  title: string;
  state?: string;
  html_url?: string;
  pull_request?: unknown;
}

export interface ReconcileHealthAlertParams {
  dateStr: string;
  isoStr: string;
  sourceHealth: readonly SourceHealth[];
  healthSummary: SourceHealthSummary;
  circuitBreakerTriggered: boolean;
  httpClient: HttpClient;
  env: Record<string, string | undefined>;
}

function buildHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'user-agent': 'jomo-ai-tracker',
    'x-github-api-version': '2022-11-28',
  };
}

function formatAlertMarkdown(params: {
  dateStr: string;
  isoStr: string;
  circuitBreakerTriggered: boolean;
  healthSummary: SourceHealthSummary;
  chronicFailures: readonly SourceHealth[];
  allFailures: readonly SourceHealth[];
}): string {
  const { dateStr, isoStr, circuitBreakerTriggered, healthSummary, chronicFailures, allFailures } =
    params;

  const lines: string[] = [
    `## 数据源健康告警（${dateStr}）`,
    '',
    `- **检测时间**：\`${isoStr}\``,
    `- **整体状态**：\`${healthSummary.ok_count}/${healthSummary.total_count} 源正常\`（降级 ${healthSummary.degraded_count}，失败 ${healthSummary.failed_count}）`,
  ];

  if (circuitBreakerTriggered) {
    lines.push(
      `- **全盘熔断**：已触发（超过 70% 核心 Source 同时失败），已中止覆写线上 \`editions/daily/latest.json\` 与当月月榜，保留前一日完整静态站点。`,
    );
  }

  if (chronicFailures.length > 0) {
    lines.push(
      `- **连续 >= ${CONSECUTIVE_FAILURE_ALERT_THRESHOLD} 天失败源**：${chronicFailures
        .map((s) => `\`${s.source_id}\`（连续 ${s.consecutive_failures} 天）`)
        .join('、')}`,
    );
  }

  const rows = circuitBreakerTriggered ? allFailures : chronicFailures;
  if (rows.length > 0) {
    lines.push('', '| Source ID | 名称 | 连续失败天数 | 错误摘要 |', '| :--- | :--- | :---: | :--- |');
    for (const src of rows) {
      const safeError = (src.error ?? 'Unknown error').replace(/\|/g, '\\|').slice(0, 180);
      lines.push(`| \`${src.source_id}\` | ${src.name} | ${src.consecutive_failures} | ${safeError} |`);
    }
  }

  lines.push(
    '',
    '> 本 Issue 由每日流水线自动滚动维护；所有异常数据源恢复正常后将自动追加恢复记录并关闭。',
  );

  return lines.join('\n');
}

function formatRecoveryMarkdown(
  dateStr: string,
  isoStr: string,
  healthSummary: SourceHealthSummary,
): string {
  return [
    `## 数据源已全部恢复（${dateStr}）`,
    '',
    `- **检测时间**：\`${isoStr}\``,
    `- **整体状态**：\`${healthSummary.ok_count}/${healthSummary.total_count} 源正常\`（失败 0）`,
    '',
    '所有异常数据源已恢复正常，流水线自动关闭本追踪 Issue。',
  ].join('\n');
}

export async function reconcileHealthAlertIssue(
  params: ReconcileHealthAlertParams,
): Promise<HealthAlertResult> {
  const {
    dateStr,
    isoStr,
    sourceHealth,
    healthSummary,
    circuitBreakerTriggered,
    httpClient,
    env,
  } = params;

  const allFailures = sourceHealth.filter((h) => !h.ok);
  const chronicFailures = allFailures.filter(
    (h) => h.consecutive_failures >= CONSECUTIVE_FAILURE_ALERT_THRESHOLD,
  );
  const shouldAlert = circuitBreakerTriggered || chronicFailures.length > 0;
  const allHealthy = !circuitBreakerTriggered && sourceHealth.length > 0 && allFailures.length === 0;

  const token = env.GITHUB_TOKEN?.trim();
  const repo = env.GITHUB_REPOSITORY?.trim();
  if (!token || !repo) {
    return {
      action: 'skipped',
      triggered: shouldAlert,
      reason: 'missing_github_credentials',
    };
  }

  // Day 1-2 transient single-source failures (<3 days, no breaker): stay completely silent
  if (!shouldAlert && !allHealthy) {
    return {
      action: 'none',
      triggered: false,
    };
  }

  const apiBase = `https://api.github.com/repos/${repo}`;
  const headers = buildHeaders(token);

  try {
    const listRes = await httpClient.request({
      url: `${apiBase}/issues?state=open&per_page=100`,
      method: 'GET',
      headers,
    });
    if (!listRes.ok) {
      return {
        action: 'error',
        triggered: shouldAlert,
        error: `Failed to list open issues: HTTP ${listRes.status}`,
      };
    }

    const openIssues = JSON.parse(listRes.text) as GitHubIssueDto[];
    const existing = openIssues.find(
      (issue) => !issue.pull_request && issue.title === HEALTH_ALERT_ISSUE_TITLE,
    );

    if (shouldAlert) {
      const body = formatAlertMarkdown({
        dateStr,
        isoStr,
        circuitBreakerTriggered,
        healthSummary,
        chronicFailures,
        allFailures,
      });

      if (!existing) {
        const createRes = await httpClient.request({
          url: `${apiBase}/issues`,
          method: 'POST',
          headers,
          body: JSON.stringify({
            title: HEALTH_ALERT_ISSUE_TITLE,
            body,
          }),
        });
        if (!createRes.ok) {
          return {
            action: 'error',
            triggered: true,
            error: `Failed to create alert issue: HTTP ${createRes.status}`,
          };
        }
        const created = JSON.parse(createRes.text) as GitHubIssueDto;
        return {
          action: 'created',
          triggered: true,
          issueNumber: created.number,
          ...(created.html_url ? { issueUrl: created.html_url } : {}),
        };
      }

      const commentRes = await httpClient.request({
        url: `${apiBase}/issues/${existing.number}/comments`,
        method: 'POST',
        headers,
        body: JSON.stringify({ body }),
      });
      if (!commentRes.ok) {
        return {
          action: 'error',
          triggered: true,
          issueNumber: existing.number,
          error: `Failed to comment on alert issue #${existing.number}: HTTP ${commentRes.status}`,
        };
      }
      return {
        action: 'commented',
        triggered: true,
        issueNumber: existing.number,
        ...(existing.html_url ? { issueUrl: existing.html_url } : {}),
      };
    }

    // All sources healthy: auto-close existing open health alert issue if present
    if (!existing) {
      return {
        action: 'none',
        triggered: false,
      };
    }

    const recoveryBody = formatRecoveryMarkdown(dateStr, isoStr, healthSummary);
    await httpClient.request({
      url: `${apiBase}/issues/${existing.number}/comments`,
      method: 'POST',
      headers,
      body: JSON.stringify({ body: recoveryBody }),
    });

    const closeRes = await httpClient.request({
      url: `${apiBase}/issues/${existing.number}`,
      method: 'PATCH',
      headers,
      body: JSON.stringify({ state: 'closed' }),
    });
    if (!closeRes.ok) {
      return {
        action: 'error',
        triggered: false,
        issueNumber: existing.number,
        error: `Failed to close alert issue #${existing.number}: HTTP ${closeRes.status}`,
      };
    }

    return {
      action: 'closed',
      triggered: false,
      issueNumber: existing.number,
      ...(existing.html_url ? { issueUrl: existing.html_url } : {}),
    };
  } catch (err) {
    return {
      action: 'error',
      triggered: shouldAlert,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
