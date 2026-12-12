const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isValidDateString(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  const probe = new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

export function parseDateParts(dateStr: string): { year: number; month: number; day: number } {
  if (!isValidDateString(dateStr)) {
    throw new Error(`Invalid YYYY-MM-DD date string: "${dateStr}"`);
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  return { year, month, day };
}

/**
 * Converts a strict 'YYYY-MM-DD' string to UTC noon epoch milliseconds.
 * Using UTC noon (12:00:00Z) guarantees zero timezone or DST off-by-one shifts
 * across any timezone from UTC-11 to UTC+14.
 */
export function dateToUtcNoonMs(dateStr: string): number {
  const { year, month, day } = parseDateParts(dateStr);
  return Date.UTC(year, month - 1, day, 12, 0, 0, 0);
}

/**
 * Converts UTC epoch milliseconds back to a strict 'YYYY-MM-DD' string using UTC calendar fields.
 */
export function utcNoonMsToDate(epochMs: number): string {
  if (!Number.isFinite(epochMs)) {
    throw new Error(`Invalid epoch milliseconds: ${epochMs}`);
  }
  const d = new Date(epochMs);
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDaysToDateString(dateStr: string, deltaDays: number): string {
  const baseMs = dateToUtcNoonMs(dateStr);
  return utcNoonMsToDate(baseMs + Math.round(deltaDays) * MS_PER_DAY);
}

export function diffCalendarDays(startDateStr: string, endDateStr: string): number {
  const startMs = dateToUtcNoonMs(startDateStr);
  const endMs = dateToUtcNoonMs(endDateStr);
  return Math.round((endMs - startMs) / MS_PER_DAY);
}

/**
 * Returns today's calendar date as 'YYYY-MM-DD' in the requested IANA timezone (defaults to Europe/Warsaw).
 */
export function getTodayInTimeZone(timeZone = 'Europe/Warsaw', now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    return utcNoonMsToDate(now.getTime());
  }
  return `${year}-${month}-${day}`;
}

/**
 * Normalizes legacy Firestore dates (YYYY-MM-DD strings, ISO timestamps, Date instances,
 * Firestore Timestamps, or epoch numbers) strictly into 'YYYY-MM-DD' in Europe/Warsaw.
 */
export function normalizeToDateString(
  raw: unknown,
  timeZone = 'Europe/Warsaw'
): string | null {
  if (raw == null) return null;

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (isValidDateString(trimmed)) {
      return trimmed;
    }
    // Plain date with slashes or single-digit month/day without time component (e.g. "2025/3/5")
    const slashMatch = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(trimmed);
    if (slashMatch) {
      const candidate = `${slashMatch[1]}-${slashMatch[2].padStart(2, '0')}-${slashMatch[3].padStart(2, '0')}`;
      return isValidDateString(candidate) ? candidate : null;
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return getTodayInTimeZone(timeZone, parsed);
    }
    return null;
  }

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return getTodayInTimeZone(timeZone, raw);
  }

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e11 ? raw * 1000 : raw;
    return getTodayInTimeZone(timeZone, new Date(ms));
  }

  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.toDate === 'function') {
      const d = (obj.toDate as () => Date)();
      if (d instanceof Date && !Number.isNaN(d.getTime())) {
        return getTodayInTimeZone(timeZone, d);
      }
    }
    const seconds =
      typeof obj._seconds === 'number'
        ? obj._seconds
        : typeof obj.seconds === 'number'
          ? obj.seconds
          : null;
    if (seconds !== null && Number.isFinite(seconds)) {
      return getTodayInTimeZone(timeZone, new Date(seconds * 1000));
    }
  }

  return null;
}

export function formatDisplayDate(
  dateStr: string,
  style: 'short' | 'medium' | 'monthYear' | 'axis' = 'medium'
): string {
  if (!isValidDateString(dateStr)) return dateStr;
  const ms = dateToUtcNoonMs(dateStr);
  const d = new Date(ms);

  if (style === 'short') {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
    }).format(d);
  }

  if (style === 'axis') {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: '2-digit',
    }).format(d);
  }

  if (style === 'monthYear') {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      year: 'numeric',
    }).format(d);
  }

  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(d);
}
