export interface ShanghaiDateParts {
  dateStr: string;
  monthStr: string;
  isoStr: string;
}

/**
 * Formats a Date into Asia/Shanghai calendar date (`YYYY-MM-DD`), month (`YYYY-MM`),
 * and full ISO-8601 timestamp with `+08:00` offset.
 */
export function formatDateInShanghai(date: Date): ShanghaiDateParts {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value]),
  );
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const monthStr = `${parts.year}-${parts.month}`;
  const isoStr = `${dateStr}T${parts.hour}:${parts.minute}:${parts.second}+08:00`;
  return { dateStr, monthStr, isoStr };
}
