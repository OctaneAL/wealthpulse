import {
  addDaysToDateString,
  dateToUtcNoonMs,
  diffCalendarDays,
  formatDisplayDate,
} from './dates';
import {
  computeFxAttribution,
  computeSnapshotValuation,
  convertCurrency,
  getEffectiveFxRates,
  type FxAttributionResult,
} from './fx';
import {
  CURRENCIES,
  type Account,
  type Currency,
  type FxRates,
  type Snapshot,
} from './schemas';

export type TimeRangeKey = '30D' | '90D' | '6M' | '1Y' | 'ALL';

const RANGE_DAYS: Record<Exclude<TimeRangeKey, 'ALL'>, number> = {
  '30D': 30,
  '90D': 90,
  '6M': 183,
  '1Y': 365,
};

export function sortSnapshotsAsc<T extends Pick<Snapshot, 'date'>>(snapshots: readonly T[]): T[] {
  return [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
}

export interface AccountStaleness {
  unchangedDays: number;
  sinceDate: string | null;
  currentBalance: number;
}

/**
 * Computes how many calendar days an account's balance has remained unchanged
 * up to `referenceDate` (defaults to the latest snapshot date).
 */
export function computeAccountStaleness(
  snapshots: readonly Snapshot[],
  accountId: string,
  referenceDate?: string
): AccountStaleness {
  const sorted = sortSnapshotsAsc(snapshots);
  if (sorted.length === 0) {
    return { unchangedDays: 0, sinceDate: null, currentBalance: 0 };
  }

  const eligible = referenceDate
    ? sorted.filter((s) => s.date <= referenceDate)
    : sorted;
  if (eligible.length === 0) {
    return { unchangedDays: 0, sinceDate: null, currentBalance: 0 };
  }

  const latest = eligible[eligible.length - 1];
  const latestBal = Number(latest.balances[accountId] ?? 0);
  let earliestSameDate = latest.date;

  for (let i = eligible.length - 2; i >= 0; i--) {
    const snap = eligible[i];
    if (!(accountId in snap.balances)) {
      break;
    }
    const bal = Number(snap.balances[accountId] ?? 0);
    if (Math.abs(bal - latestBal) < 0.005) {
      earliestSameDate = snap.date;
    } else {
      break;
    }
  }

  const endRef = referenceDate && referenceDate >= latest.date ? referenceDate : latest.date;
  const unchangedDays = Math.max(0, diffCalendarDays(earliestSameDate, endRef));

  return {
    unchangedDays,
    sinceDate: earliestSameDate,
    currentBalance: latestBal,
  };
}

export interface IntervalDeltaSummary {
  label: string;
  anchorDate: string | null;
  latestDate: string | null;
  isExactWindow: boolean;
  attribution: FxAttributionResult | null;
}

/**
 * Finds the comparison snapshot for Last Snap (targetDays = null) or N-day window (30D, 90D).
 * If history is shorter than targetDays but has >= 2 snapshots, falls back to earliest snapshot
 * and flags `isExactWindow: false` so UI can show "since YYYY-MM-DD".
 */
export function computeIntervalDelta(
  snapshots: readonly Snapshot[],
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates,
  label: string,
  targetDays: number | null
): IntervalDeltaSummary {
  const sorted = sortSnapshotsAsc(snapshots);
  if (sorted.length < 2) {
    return {
      label,
      anchorDate: null,
      latestDate: sorted[0]?.date ?? null,
      isExactWindow: false,
      attribution: null,
    };
  }

  const latest = sorted[sorted.length - 1];

  if (targetDays === null) {
    const prev = sorted[sorted.length - 2];
    return {
      label,
      anchorDate: prev.date,
      latestDate: latest.date,
      isExactWindow: true,
      attribution: computeFxAttribution(prev, latest, accounts, baseCurrency, latestRates),
    };
  }

  const cutoffDate = addDaysToDateString(latest.date, -targetDays);
  // Prefer the latest snapshot on or before cutoffDate
  let anchor: Snapshot | null = null;
  for (let i = sorted.length - 2; i >= 0; i--) {
    if (sorted[i].date <= cutoffDate) {
      anchor = sorted[i];
      break;
    }
  }

  const isExactWindow = anchor !== null;
  const chosenAnchor = anchor ?? sorted[0];

  return {
    label,
    anchorDate: chosenAnchor.date,
    latestDate: latest.date,
    isExactWindow,
    attribution: computeFxAttribution(chosenAnchor, latest, accounts, baseCurrency, latestRates),
  };
}

export interface TimelineChartPoint {
  date: string;
  epochMs: number;
  note: string | null;
  netWorth?: number;
  liquid?: number;
  investment?: number;
  blocked?: number;
  forecastNetWorth?: number;
  isForecast: boolean;
}

export function buildTimelineSeries(
  snapshots: readonly Snapshot[],
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates,
  range: TimeRangeKey,
  includeForecast: boolean
): TimelineChartPoint[] {
  const sorted = sortSnapshotsAsc(snapshots);
  if (sorted.length === 0) return [];

  const latestDate = sorted[sorted.length - 1].date;
  const filtered =
    range === 'ALL'
      ? sorted
      : sorted.filter((s) => s.date >= addDaysToDateString(latestDate, -RANGE_DAYS[range]));

  const source = filtered.length > 0 ? filtered : [sorted[sorted.length - 1]];

  const points: TimelineChartPoint[] = source.map((snap) => {
    const val = computeSnapshotValuation(snap, accounts, baseCurrency, latestRates);
    return {
      date: snap.date,
      epochMs: dateToUtcNoonMs(snap.date),
      note: snap.note && snap.note.trim() ? snap.note.trim() : null,
      netWorth: Number(val.netWorth.toFixed(2)),
      liquid: Number(val.pillars.liquid.toFixed(2)),
      investment: Number(val.pillars.investment.toFixed(2)),
      blocked: Number(val.pillars.blocked.toFixed(2)),
      isForecast: false,
    };
  });

  if (includeForecast && points.length >= 2) {
    // Fit linear regression over up to last 90 days of historical points (or all points in view if >= 2)
    const regWindowCutoff = addDaysToDateString(latestDate, -90);
    const allValued = sorted
      .filter((s) => s.date >= regWindowCutoff)
      .map((s) => ({
        date: s.date,
        epochMs: dateToUtcNoonMs(s.date),
        nw: computeSnapshotValuation(s, accounts, baseCurrency, latestRates).netWorth,
      }));
    const regPoints =
      allValued.length >= 2
        ? allValued
        : points.map((p) => ({ date: p.date, epochMs: p.epochMs, nw: p.netWorth ?? 0 }));

    const t0 = regPoints[0].epochMs;
    const xs = regPoints.map((p) => (p.epochMs - t0) / 86_400_000);
    const ys = regPoints.map((p) => p.nw);
    const n = xs.length;
    const meanX = xs.reduce((a, b) => a + b, 0) / n;
    const meanY = ys.reduce((a, b) => a + b, 0) / n;

    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - meanX) * (ys[i] - meanY);
      den += (xs[i] - meanX) * (xs[i] - meanX);
    }
    const dailySlope = den > 0 ? num / den : 0;

    // Anchor forecastNetWorth on the final historical point so the dashed line connects cleanly
    const lastHist = points[points.length - 1];
    const lastNw = lastHist.netWorth ?? 0;
    lastHist.forecastNetWorth = lastNw;

    for (const stepDays of [15, 30, 45, 60, 75, 90]) {
      const futureDate = addDaysToDateString(lastHist.date, stepDays);
      const projected = Number((lastNw + dailySlope * stepDays).toFixed(2));
      points.push({
        date: futureDate,
        epochMs: dateToUtcNoonMs(futureDate),
        note: null,
        forecastNetWorth: projected,
        isForecast: true,
      });
    }
  }

  return points;
}

export interface MonthlyVelocityPoint {
  month: string; // 'YYYY-MM'
  monthLabel: string; // 'Mar 2026'
  totalDelta: number;
  realGrowth: number;
  fxImpact: number;
  rolling3mAvg: number;
  endNetWorth: number;
}

export function buildMonthlyVelocitySeries(
  snapshots: readonly Snapshot[],
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates
): MonthlyVelocityPoint[] {
  const sorted = sortSnapshotsAsc(snapshots);
  if (sorted.length < 2) return [];

  // Keep the latest snapshot for each YYYY-MM month
  const byMonth = new Map<string, Snapshot>();
  for (const snap of sorted) {
    const monthKey = snap.date.slice(0, 7);
    byMonth.set(monthKey, snap);
  }

  const monthEntries = Array.from(byMonth.entries()).sort(([a], [b]) => a.localeCompare(b));
  const rawPoints: Omit<MonthlyVelocityPoint, 'rolling3mAvg'>[] = [];

  // If all snapshots fall in a single month, still compare earliest vs latest in that month
  if (monthEntries.length === 1) {
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const attr = computeFxAttribution(first, last, accounts, baseCurrency, latestRates);
    const month = monthEntries[0][0];
    return [
      {
        month,
        monthLabel: formatDisplayDate(`${month}-01`, 'monthYear'),
        totalDelta: Number(attr.totalNetWorthDelta.toFixed(2)),
        realGrowth: Number(attr.realGrowth.toFixed(2)),
        fxImpact: Number(attr.fxImpact.toFixed(2)),
        rolling3mAvg: Number(attr.totalNetWorthDelta.toFixed(2)),
        endNetWorth: Number(attr.currNetWorth.toFixed(2)),
      },
    ];
  }

  // Also capture first-month intra-month growth if multiple snapshots exist in the very first month
  const firstMonthKey = monthEntries[0][0];
  const firstMonthFirstSnap = sorted[0];
  const firstMonthEndSnap = monthEntries[0][1];
  if (firstMonthFirstSnap.date < firstMonthEndSnap.date) {
    const attr0 = computeFxAttribution(
      firstMonthFirstSnap,
      firstMonthEndSnap,
      accounts,
      baseCurrency,
      latestRates
    );
    rawPoints.push({
      month: firstMonthKey,
      monthLabel: formatDisplayDate(`${firstMonthKey}-01`, 'monthYear'),
      totalDelta: Number(attr0.totalNetWorthDelta.toFixed(2)),
      realGrowth: Number(attr0.realGrowth.toFixed(2)),
      fxImpact: Number(attr0.fxImpact.toFixed(2)),
      endNetWorth: Number(attr0.currNetWorth.toFixed(2)),
    });
  }

  for (let i = 1; i < monthEntries.length; i++) {
    const [, prevSnap] = monthEntries[i - 1];
    const [currMonth, currSnap] = monthEntries[i];
    const attr = computeFxAttribution(prevSnap, currSnap, accounts, baseCurrency, latestRates);
    rawPoints.push({
      month: currMonth,
      monthLabel: formatDisplayDate(`${currMonth}-01`, 'monthYear'),
      totalDelta: Number(attr.totalNetWorthDelta.toFixed(2)),
      realGrowth: Number(attr.realGrowth.toFixed(2)),
      fxImpact: Number(attr.fxImpact.toFixed(2)),
      endNetWorth: Number(attr.currNetWorth.toFixed(2)),
    });
  }

  return rawPoints.map((pt, idx) => {
    const windowStart = Math.max(0, idx - 2);
    const slice = rawPoints.slice(windowStart, idx + 1);
    const avg = slice.reduce((sum, item) => sum + item.totalDelta, 0) / slice.length;
    return {
      ...pt,
      rolling3mAvg: Number(avg.toFixed(2)),
    };
  });
}

export interface CurrencyExposureItem {
  currency: Currency;
  nativeAmount: number;
  baseAmount: number;
  percentage: number;
}

export function computeCurrencyExposure(
  snapshot: Pick<Snapshot, 'balances' | 'fxRates'> | null,
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates
): CurrencyExposureItem[] {
  if (!snapshot) {
    return CURRENCIES.map((c) => ({
      currency: c,
      nativeAmount: 0,
      baseAmount: 0,
      percentage: 0,
    }));
  }

  const val = computeSnapshotValuation(snapshot, accounts, baseCurrency, latestRates);
  const totalAbs = CURRENCIES.reduce(
    (sum, c) => sum + Math.max(0, val.byCurrencyBase[c]),
    0
  );

  return CURRENCIES.map((currency) => {
    const baseAmount = val.byCurrencyBase[currency];
    const nativeAmount = val.byCurrencyNative[currency];
    const percentage = totalAbs > 0 ? (Math.max(0, baseAmount) / totalAbs) * 100 : 0;
    return {
      currency,
      nativeAmount: Number(nativeAmount.toFixed(2)),
      baseAmount: Number(baseAmount.toFixed(2)),
      percentage: Number(percentage.toFixed(1)),
    };
  }).sort((a, b) => b.baseAmount - a.baseAmount);
}

export interface TypoGuardCulprit {
  accountId: string;
  accountName: string;
  currency: Currency;
  prevBalance: number;
  newBalance: number;
  deltaNative: number;
  deltaBase: number;
}

export interface TypoGuardResult {
  triggered: boolean;
  prevNetWorth: number;
  newNetWorth: number;
  deltaBase: number;
  deltaPct: number;
  culprits: TypoGuardCulprit[];
}

export function evaluateTypoGuard(
  prevSnapshot: Snapshot | null,
  newBalances: Record<string, number>,
  accounts: readonly Account[],
  baseCurrency: Currency,
  todayRates: FxRates,
  latestRates: FxRates,
  thresholdRatio = 0.15
): TypoGuardResult {
  const newValuation = computeSnapshotValuation(
    { balances: newBalances, fxRates: todayRates },
    accounts,
    baseCurrency,
    latestRates
  );

  if (!prevSnapshot) {
    return {
      triggered: false,
      prevNetWorth: 0,
      newNetWorth: newValuation.netWorth,
      deltaBase: newValuation.netWorth,
      deltaPct: 0,
      culprits: [],
    };
  }

  const prevValuation = computeSnapshotValuation(
    prevSnapshot,
    accounts,
    baseCurrency,
    latestRates
  );

  const prevNW = prevValuation.netWorth;
  const newNW = newValuation.netWorth;
  if (Math.abs(prevNW) < 0.01) {
    return {
      triggered: false,
      prevNetWorth: prevNW,
      newNetWorth: newNW,
      deltaBase: newNW - prevNW,
      deltaPct: 0,
      culprits: [],
    };
  }

  const deltaBase = newNW - prevNW;
  const ratio = Math.abs(deltaBase) / Math.abs(prevNW);
  const { rates: prevRates } = getEffectiveFxRates(prevSnapshot.fxRates, latestRates);

  const culprits: TypoGuardCulprit[] = accounts
    .map((acc) => {
      const prevBal = Number(prevSnapshot.balances[acc.id] ?? 0);
      const newBal = Number(newBalances[acc.id] ?? 0);
      const prevAccBase = convertCurrency(prevBal, acc.currency, baseCurrency, prevRates, latestRates);
      const newAccBase = convertCurrency(newBal, acc.currency, baseCurrency, todayRates, latestRates);
      return {
        accountId: acc.id,
        accountName: acc.name,
        currency: acc.currency,
        prevBalance: prevBal,
        newBalance: newBal,
        deltaNative: newBal - prevBal,
        deltaBase: newAccBase - prevAccBase,
      };
    })
    .filter((c) => Math.abs(c.deltaBase) > 0.01)
    .sort((a, b) => Math.abs(b.deltaBase) - Math.abs(a.deltaBase));

  return {
    triggered: ratio > thresholdRatio,
    prevNetWorth: prevNW,
    newNetWorth: newNW,
    deltaBase,
    deltaPct: (deltaBase / Math.abs(prevNW)) * 100,
    culprits,
  };
}
