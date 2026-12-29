import {
  addDaysToDateString,
  dateToUtcNoonMs,
  diffCalendarDays,
  formatDisplayDate,
  isValidDateString,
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

function round2(n: number): number {
  const r = Number(n.toFixed(2));
  return Object.is(r, -0) ? 0 : r;
}

function nextYearMonth(ym: string): string {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  if (month >= 12) {
    return `${String(year + 1).padStart(4, '0')}-01`;
  }
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}`;
}

function endOfYearMonth(ym: string): string {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  const probe = new Date(Date.UTC(year, month, 0, 12, 0, 0));
  const y = String(probe.getUTCFullYear()).padStart(4, '0');
  const m = String(probe.getUTCMonth() + 1).padStart(2, '0');
  const d = String(probe.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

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

/**
 * Computes time-weighted, FX-neutral monthly real savings velocity over a trailing window (default 183d).
 * - Immune to clustered snapshot frequencies and skipped months (divides exact telescoped realGrowth by elapsed calendar days).
 * - Guards against early-month pre-payday dips when an uncompleted current month (< day 20) follows >= 25d of completed history.
 */
export function computeTrailingRealMonthlyVelocity(
  snapshots: readonly Snapshot[],
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates,
  options?: {
    todayDate?: string;
    lookbackDays?: number;
  }
): number {
  const sorted = sortSnapshotsAsc(snapshots);
  if (sorted.length < 2) return 0;

  const lookbackDays = Math.max(30, options?.lookbackDays ?? 183);
  const todayDate = options?.todayDate;

  let endIdx = sorted.length - 1;
  const latest = sorted[endIdx];

  // If latest snapshot is early (< day 20) inside the current in-progress month and we have >= 25d of completed prior history,
  // anchor the trailing velocity window to the end of the last completed month so pre-payday spending doesn't skew ETAs.
  if (
    todayDate &&
    isValidDateString(todayDate) &&
    latest.date.slice(0, 7) === todayDate.slice(0, 7) &&
    todayDate < endOfYearMonth(todayDate.slice(0, 7)) &&
    Number(latest.date.slice(8, 10)) < 20
  ) {
    const currentMonthStart = `${todayDate.slice(0, 7)}-01`;
    let prevCompletedIdx = -1;
    for (let i = sorted.length - 2; i >= 0; i--) {
      if (sorted[i].date < currentMonthStart) {
        prevCompletedIdx = i;
        break;
      }
    }
    if (
      prevCompletedIdx >= 1 &&
      diffCalendarDays(sorted[0].date, sorted[prevCompletedIdx].date) >= 25
    ) {
      endIdx = prevCompletedIdx;
    }
  }

  const endSnap = sorted[endIdx];
  const cutoffDate = addDaysToDateString(endSnap.date, -lookbackDays);

  let startIdx = 0;
  for (let i = endIdx - 1; i >= 0; i--) {
    if (sorted[i].date <= cutoffDate) {
      startIdx = i;
      break;
    }
  }

  if (startIdx >= endIdx) {
    startIdx = Math.max(0, endIdx - 1);
  }

  const spanDays = diffCalendarDays(sorted[startIdx].date, endSnap.date);
  if (spanDays <= 0) return 0;

  let totalRealGrowth = 0;
  for (let i = startIdx + 1; i <= endIdx; i++) {
    const stepAttr = computeFxAttribution(
      sorted[i - 1],
      sorted[i],
      accounts,
      baseCurrency,
      latestRates
    );
    totalRealGrowth += stepAttr.realGrowth;
  }

  return round2((totalRealGrowth / spanDays) * 30.4375);
}

export interface TimelineChartPoint {
  date: string;
  epochMs: number;
  note: string | null;
  netWorth?: number;
  constantFxNetWorth?: number;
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
    const constFxVal = computeSnapshotValuation(
      { balances: snap.balances, fxRates: latestRates },
      accounts,
      baseCurrency,
      latestRates
    );
    return {
      date: snap.date,
      epochMs: dateToUtcNoonMs(snap.date),
      note: snap.note && snap.note.trim() ? snap.note.trim() : null,
      netWorth: round2(val.netWorth),
      constantFxNetWorth: round2(constFxVal.netWorth),
      liquid: round2(val.pillars.liquid),
      investment: round2(val.pillars.investment),
      blocked: round2(val.pillars.blocked),
      isForecast: false,
    };
  });

  if (includeForecast && sorted.length >= 2 && points.length >= 1) {
    // Time-weighted, FX-neutral real savings slope over trailing ~90 days (immune to FX noise and clustered snapshot logs)
    const regWindowCutoff = addDaysToDateString(latestDate, -90);
    let startIdx = 0;
    for (let i = sorted.length - 2; i >= 0; i--) {
      if (sorted[i].date <= regWindowCutoff) {
        startIdx = i;
        break;
      }
    }

    const regSnaps = sorted.slice(startIdx);
    const totalDays =
      regSnaps.length >= 2
        ? diffCalendarDays(regSnaps[0].date, regSnaps[regSnaps.length - 1].date)
        : 0;

    let totalRealGrowth = 0;
    for (let i = 1; i < regSnaps.length; i++) {
      totalRealGrowth += computeFxAttribution(
        regSnaps[i - 1],
        regSnaps[i],
        accounts,
        baseCurrency,
        latestRates
      ).realGrowth;
    }

    const dailyRealSlope = totalDays > 0 ? totalRealGrowth / totalDays : 0;

    // Anchor forecastNetWorth on the final historical point so the dashed line connects cleanly
    const lastHist = points[points.length - 1];
    const lastNw = lastHist.netWorth ?? 0;
    lastHist.forecastNetWorth = lastNw;

    for (const stepDays of [15, 30, 45, 60, 75, 90]) {
      const futureDate = addDaysToDateString(lastHist.date, stepDays);
      const projected = round2(lastNw + dailyRealSlope * stepDays);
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
  rolling3mAvg: number; // FX-stripped 3-month rolling real savings average
  endNetWorth: number;
  elapsedDays: number;
  isPartialMonth: boolean;
  isInterpolated: boolean;
}

export function buildMonthlyVelocitySeries(
  snapshots: readonly Snapshot[],
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates,
  todayDate?: string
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
  const rawPoints: Omit<MonthlyVelocityPoint, 'rolling3mAvg' | 'isPartialMonth'>[] = [];

  // If all snapshots fall in a single month, still compare earliest vs latest in that month
  if (monthEntries.length === 1) {
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const attr = computeFxAttribution(first, last, accounts, baseCurrency, latestRates);
    const month = monthEntries[0][0];
    const isPartialMonth = Boolean(
      todayDate &&
        isValidDateString(todayDate) &&
        month === todayDate.slice(0, 7) &&
        todayDate < endOfYearMonth(month)
    );
    return [
      {
        month,
        monthLabel: formatDisplayDate(`${month}-01`, 'monthYear'),
        totalDelta: round2(attr.totalNetWorthDelta),
        realGrowth: round2(attr.realGrowth),
        fxImpact: round2(attr.fxImpact),
        rolling3mAvg: round2(attr.realGrowth),
        endNetWorth: round2(attr.currNetWorth),
        elapsedDays: Math.max(1, diffCalendarDays(first.date, last.date)),
        isPartialMonth,
        isInterpolated: false,
      },
    ];
  }

  // Capture first-month intra-month growth if multiple snapshots exist in the very first month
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
      totalDelta: round2(attr0.totalNetWorthDelta),
      realGrowth: round2(attr0.realGrowth),
      fxImpact: round2(attr0.fxImpact),
      endNetWorth: round2(attr0.currNetWorth),
      elapsedDays: Math.max(1, diffCalendarDays(firstMonthFirstSnap.date, firstMonthEndSnap.date)),
      isInterpolated: false,
    });
  }

  for (let i = 1; i < monthEntries.length; i++) {
    const [prevMonth, prevSnap] = monthEntries[i - 1];
    const [currMonth, currSnap] = monthEntries[i];
    const attr = computeFxAttribution(prevSnap, currSnap, accounts, baseCurrency, latestRates);

    // Enumerate all calendar months from prevMonth+1 .. currMonth so skipped months don't dump 2-3x growth into one bar
    const monthsInStep: string[] = [];
    let cursorYm = nextYearMonth(prevMonth);
    while (cursorYm <= currMonth && monthsInStep.length < 120) {
      monthsInStep.push(cursorYm);
      cursorYm = nextYearMonth(cursorYm);
    }

    if (monthsInStep.length <= 1) {
      rawPoints.push({
        month: currMonth,
        monthLabel: formatDisplayDate(`${currMonth}-01`, 'monthYear'),
        totalDelta: round2(attr.totalNetWorthDelta),
        realGrowth: round2(attr.realGrowth),
        fxImpact: round2(attr.fxImpact),
        endNetWorth: round2(attr.currNetWorth),
        elapsedDays: Math.max(1, diffCalendarDays(prevSnap.date, currSnap.date)),
        isInterpolated: false,
      });
      continue;
    }

    // Proportionally distribute realGrowth & fxImpact by calendar days in each sub-month interval
    const subSpans: Array<{ month: string; days: number }> = [];
    let cursorDate = prevSnap.date;
    for (let k = 0; k < monthsInStep.length; k++) {
      const mKey = monthsInStep[k];
      const subEnd = k === monthsInStep.length - 1 ? currSnap.date : endOfYearMonth(mKey);
      const dCount = Math.max(1, diffCalendarDays(cursorDate, subEnd));
      subSpans.push({ month: mKey, days: dCount });
      cursorDate = subEnd;
    }

    const totalSubDays = subSpans.reduce((s, x) => s + x.days, 0);
    const targetReal = round2(attr.realGrowth);
    const targetFx = round2(attr.fxImpact);
    let allocatedReal = 0;
    let allocatedFx = 0;
    let runningNw = attr.prevNetWorth;

    for (let k = 0; k < subSpans.length; k++) {
      const isLastSub = k === subSpans.length - 1;
      const ratio = subSpans[k].days / totalSubDays;
      const subReal = isLastSub
        ? round2(targetReal - allocatedReal)
        : round2(targetReal * ratio);
      const subFx = isLastSub
        ? round2(targetFx - allocatedFx)
        : round2(targetFx * ratio);

      allocatedReal = round2(allocatedReal + subReal);
      allocatedFx = round2(allocatedFx + subFx);
      const subTotal = round2(subReal + subFx);
      runningNw = isLastSub ? attr.currNetWorth : runningNw + subTotal;

      rawPoints.push({
        month: subSpans[k].month,
        monthLabel: formatDisplayDate(`${subSpans[k].month}-01`, 'monthYear'),
        totalDelta: subTotal,
        realGrowth: subReal,
        fxImpact: subFx,
        endNetWorth: round2(runningNw),
        elapsedDays: subSpans[k].days,
        isInterpolated: !isLastSub,
      });
    }
  }

  return rawPoints.map((pt, idx) => {
    const isPartialMonth = Boolean(
      todayDate &&
        isValidDateString(todayDate) &&
        pt.month === todayDate.slice(0, 7) &&
        todayDate < endOfYearMonth(pt.month)
    );

    // Base rolling 3M average on FX-stripped realGrowth; exclude an unfinished current month from dragging its own benchmark
    const slice =
      isPartialMonth && idx >= 1
        ? rawPoints.slice(Math.max(0, idx - 3), idx)
        : rawPoints.slice(Math.max(0, idx - 2), idx + 1);

    const avgReal =
      slice.reduce((sum, item) => sum + item.realGrowth, 0) / Math.max(1, slice.length);

    return {
      ...pt,
      isPartialMonth,
      rolling3mAvg: round2(avgReal),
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
      nativeAmount: round2(nativeAmount),
      baseAmount: round2(baseAmount),
      percentage: Number(percentage.toFixed(1)),
    };
  }).sort((a, b) => b.baseAmount - a.baseAmount);
}

export interface RangeAccountAttributionItem {
  accountId: string;
  accountName: string;
  currency: Currency;
  pillar: Account['pillar'];
  color: string;
  isArchived: boolean;
  startBalanceNative: number;
  endBalanceNative: number;
  startBalanceBase: number;
  endBalanceBase: number;
  realGrowthBase: number;
  fxImpactBase: number;
  totalDeltaBase: number;
}

export interface RangeAttributionSummary {
  range: TimeRangeKey;
  startDate: string | null;
  endDate: string | null;
  spanDays: number;
  snapshotCount: number;
  isExactWindow: boolean;
  startNetWorth: number;
  endNetWorth: number;
  totalNetWorthDelta: number;
  totalDeltaPct: number | null;
  cumulativeRealGrowth: number;
  cumulativeFxImpact: number;
  monthlyRealVelocity: number;
  perAccount: RangeAccountAttributionItem[];
}

/**
 * Computes telescoped step-by-step Real Growth vs. FX Impact attribution over `range` (`30D | 90D | 6M | 1Y | ALL`).
 * Guarantees exact telescoping identity (`cumulativeRealGrowth + cumulativeFxImpact === totalNetWorthDelta`)
 * both globally and for every individual account.
 */
export function computeRangeAttributionSummary(
  snapshots: readonly Snapshot[],
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates,
  range: TimeRangeKey
): RangeAttributionSummary {
  const sorted = sortSnapshotsAsc(snapshots);
  if (sorted.length === 0) {
    return {
      range,
      startDate: null,
      endDate: null,
      spanDays: 0,
      snapshotCount: 0,
      isExactWindow: false,
      startNetWorth: 0,
      endNetWorth: 0,
      totalNetWorthDelta: 0,
      totalDeltaPct: null,
      cumulativeRealGrowth: 0,
      cumulativeFxImpact: 0,
      monthlyRealVelocity: 0,
      perAccount: [],
    };
  }

  const latest = sorted[sorted.length - 1];
  if (sorted.length === 1) {
    const val = computeSnapshotValuation(latest, accounts, baseCurrency, latestRates);
    const nw = round2(val.netWorth);
    return {
      range,
      startDate: latest.date,
      endDate: latest.date,
      spanDays: 0,
      snapshotCount: 1,
      isExactWindow: range === 'ALL',
      startNetWorth: nw,
      endNetWorth: nw,
      totalNetWorthDelta: 0,
      totalDeltaPct: null,
      cumulativeRealGrowth: 0,
      cumulativeFxImpact: 0,
      monthlyRealVelocity: 0,
      perAccount: accounts
        .map((acc) => {
          const bal = Number(latest.balances[acc.id] ?? 0);
          const base = round2(val.byAccountBase[acc.id] ?? 0);
          return {
            accountId: acc.id,
            accountName: acc.name,
            currency: acc.currency,
            pillar: acc.pillar,
            color: acc.color,
            isArchived: acc.isArchived,
            startBalanceNative: bal,
            endBalanceNative: bal,
            startBalanceBase: base,
            endBalanceBase: base,
            realGrowthBase: 0,
            fxImpactBase: 0,
            totalDeltaBase: 0,
          };
        })
        .filter((a) => Math.abs(a.endBalanceBase) > 0.005),
    };
  }

  let anchorIdx = 0;
  let isExactWindow = true;
  if (range !== 'ALL') {
    const cutoffDate = addDaysToDateString(latest.date, -RANGE_DAYS[range]);
    let foundIdx = -1;
    for (let i = sorted.length - 2; i >= 0; i--) {
      if (sorted[i].date <= cutoffDate) {
        foundIdx = i;
        break;
      }
    }
    if (foundIdx >= 0) {
      anchorIdx = foundIdx;
      isExactWindow = true;
    } else {
      anchorIdx = 0;
      isExactWindow = false;
    }
  }

  const windowSnaps = sorted.slice(anchorIdx);
  const startSnap = windowSnaps[0];
  const endSnap = windowSnaps[windowSnaps.length - 1];
  const startVal = computeSnapshotValuation(startSnap, accounts, baseCurrency, latestRates);
  const endVal = computeSnapshotValuation(endSnap, accounts, baseCurrency, latestRates);

  const realByAccount = new Map<string, number>();
  let unroundedRealTotal = 0;

  for (let i = 1; i < windowSnaps.length; i++) {
    const step = computeFxAttribution(
      windowSnaps[i - 1],
      windowSnaps[i],
      accounts,
      baseCurrency,
      latestRates
    );
    unroundedRealTotal += step.realGrowth;
    for (const item of step.perAccount) {
      realByAccount.set(
        item.accountId,
        (realByAccount.get(item.accountId) ?? 0) + item.realGrowthBase
      );
    }
  }

  const startNetWorth = round2(startVal.netWorth);
  const endNetWorth = round2(endVal.netWorth);
  const totalNetWorthDelta = round2(endNetWorth - startNetWorth);
  const cumulativeRealGrowth = round2(unroundedRealTotal);
  const cumulativeFxImpact = round2(totalNetWorthDelta - cumulativeRealGrowth);
  const totalDeltaPct =
    Math.abs(startNetWorth) > 0.005
      ? round2((totalNetWorthDelta / Math.abs(startNetWorth)) * 100)
      : null;

  const spanDays = Math.max(0, diffCalendarDays(startSnap.date, endSnap.date));
  const monthlyRealVelocity =
    spanDays > 0 ? round2((cumulativeRealGrowth / spanDays) * 30.4375) : 0;

  const perAccount: RangeAccountAttributionItem[] = accounts
    .map((acc) => {
      const startBalanceNative = Number(startSnap.balances[acc.id] ?? 0);
      const endBalanceNative = Number(endSnap.balances[acc.id] ?? 0);
      const startBalanceBase = round2(startVal.byAccountBase[acc.id] ?? 0);
      const endBalanceBase = round2(endVal.byAccountBase[acc.id] ?? 0);
      const totalDeltaBase = round2(endBalanceBase - startBalanceBase);
      const realGrowthBase = round2(realByAccount.get(acc.id) ?? 0);
      const fxImpactBase = round2(totalDeltaBase - realGrowthBase);

      return {
        accountId: acc.id,
        accountName: acc.name,
        currency: acc.currency,
        pillar: acc.pillar,
        color: acc.color,
        isArchived: acc.isArchived,
        startBalanceNative: round2(startBalanceNative),
        endBalanceNative: round2(endBalanceNative),
        startBalanceBase,
        endBalanceBase,
        realGrowthBase,
        fxImpactBase,
        totalDeltaBase,
      };
    })
    .filter(
      (item) =>
        Math.abs(item.totalDeltaBase) > 0.005 ||
        Math.abs(item.realGrowthBase) > 0.005 ||
        Math.abs(item.fxImpactBase) > 0.005 ||
        Math.abs(item.endBalanceBase) > 0.005
    )
    .sort(
      (a, b) =>
        Math.abs(b.totalDeltaBase) - Math.abs(a.totalDeltaBase) ||
        b.endBalanceBase - a.endBalanceBase
    );

  return {
    range,
    startDate: startSnap.date,
    endDate: endSnap.date,
    spanDays,
    snapshotCount: windowSnaps.length,
    isExactWindow,
    startNetWorth,
    endNetWorth,
    totalNetWorthDelta,
    totalDeltaPct,
    cumulativeRealGrowth,
    cumulativeFxImpact,
    monthlyRealVelocity,
    perAccount,
  };
}

export interface AllocationDriftPoint {
  date: string;
  epochMs: number;
  netWorth: number;
  liquid: number;
  investment: number;
  blocked: number;
  liquidPct: number;
  investmentPct: number;
  blockedPct: number;
  PLN: number;
  USD: number;
  EUR: number;
  UAH: number;
  PLNPct: number;
  USDPct: number;
  EURPct: number;
  UAHPct: number;
}

/**
 * Builds time-scaled stacked allocation drift points (by Pillar and by Currency, both Absolute and 100% Share)
 * over the selected `range`.
 */
export function buildAllocationDriftSeries(
  snapshots: readonly Snapshot[],
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates,
  range: TimeRangeKey
): AllocationDriftPoint[] {
  const sorted = sortSnapshotsAsc(snapshots);
  if (sorted.length === 0) return [];

  const latestDate = sorted[sorted.length - 1].date;
  const filtered =
    range === 'ALL'
      ? sorted
      : sorted.filter((s) => s.date >= addDaysToDateString(latestDate, -RANGE_DAYS[range]));
  const source = filtered.length > 0 ? filtered : [sorted[sorted.length - 1]];

  return source.map((snap) => {
    const val = computeSnapshotValuation(snap, accounts, baseCurrency, latestRates);
    const liquid = round2(Math.max(0, val.pillars.liquid));
    const investment = round2(Math.max(0, val.pillars.investment));
    const blocked = round2(Math.max(0, val.pillars.blocked));
    const pillarSum = liquid + investment + blocked;

    const liqPct = pillarSum > 0 ? round2((liquid / pillarSum) * 100) : 0;
    const invPct = pillarSum > 0 ? round2((investment / pillarSum) * 100) : 0;
    const blkPct = pillarSum > 0 ? round2(Math.max(0, 100 - liqPct - invPct)) : 0;

    const pln = round2(Math.max(0, val.byCurrencyBase.PLN));
    const usd = round2(Math.max(0, val.byCurrencyBase.USD));
    const eur = round2(Math.max(0, val.byCurrencyBase.EUR));
    const uah = round2(Math.max(0, val.byCurrencyBase.UAH));
    const curSum = pln + usd + eur + uah;

    const plnPct = curSum > 0 ? round2((pln / curSum) * 100) : 0;
    const usdPct = curSum > 0 ? round2((usd / curSum) * 100) : 0;
    const eurPct = curSum > 0 ? round2((eur / curSum) * 100) : 0;
    const uahPct = curSum > 0 ? round2(Math.max(0, 100 - plnPct - usdPct - eurPct)) : 0;

    return {
      date: snap.date,
      epochMs: dateToUtcNoonMs(snap.date),
      netWorth: round2(val.netWorth),
      liquid,
      investment,
      blocked,
      liquidPct: liqPct,
      investmentPct: invPct,
      blockedPct: blkPct,
      PLN: pln,
      USD: usd,
      EUR: eur,
      UAH: uah,
      PLNPct: plnPct,
      USDPct: usdPct,
      EURPct: eurPct,
      UAHPct: uahPct,
    };
  });
}

export function filterMonthlyVelocityForRange(
  series: readonly MonthlyVelocityPoint[],
  snapshots: readonly Snapshot[],
  range: TimeRangeKey
): MonthlyVelocityPoint[] {
  if (range === 'ALL' || series.length === 0) {
    return [...series];
  }
  const sorted = sortSnapshotsAsc(snapshots);
  if (sorted.length === 0) return [...series];
  const latestDate = sorted[sorted.length - 1].date;
  const cutoffMonth = addDaysToDateString(latestDate, -RANGE_DAYS[range]).slice(0, 7);
  const filtered = series.filter((pt) => pt.month >= cutoffMonth);
  return filtered.length > 0 ? filtered : [series[series.length - 1]];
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
