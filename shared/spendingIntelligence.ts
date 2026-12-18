import { sortSnapshotsAsc } from './analytics';
import {
  addDaysToDateString,
  diffCalendarDays,
  formatDisplayDate,
  isValidDateString,
} from './dates';
import {
  computeFxAttribution,
  computeSnapshotValuation,
  convertCurrency,
} from './fx';
import { extractAvailableExpensePeriods } from './pko';
import {
  EXPENSE_CATEGORIES,
  type Account,
  type Currency,
  type ExpenseCategory,
  type FxRates,
  type PkoTransaction,
  type Snapshot,
} from './schemas';

function lastDayNumOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0, 12, 0, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

// ============================================================================
// 1. Monthly Pace ("Burn Curve") Chart Math
// ============================================================================

export type BurnLookbackWindow = 3 | 6 | 'all';

export interface BurnCurveDayPoint {
  day: number; // 1..31
  date: string; // 'YYYY-MM-DD'
  actualCumulativePln: number | null;
  projectedCumulativePln: number | null;
  historicalAvgCumulativePln: number | null;
  dailyNetSpendPln: number | null;
}

export type BurnPaceStatus =
  | 'below_usual'
  | 'above_usual'
  | 'on_track'
  | 'no_history';

export interface MonthlyBurnCurveResult {
  monthKey: string; // 'YYYY-MM'
  monthLabel: string; // 'Dec 2026'
  daysInMonth: number;
  cutoffDay: number;
  isInProgressMonth: boolean;
  lookbackWindow: BurnLookbackWindow;
  currentCumulativePln: number;
  projectedEndOfMonthPln: number;
  historicalComparisonAtCutoffPln: number | null;
  historicalEndOfMonthAvgPln: number | null;
  paceDeltaPln: number | null; // negative = below usual spend (good), positive = ahead of usual spend
  paceStatus: BurnPaceStatus;
  priorMonthsUsed: string[]; // e.g. ['2026-06', ..., '2026-11']
  points: BurnCurveDayPoint[];
}

/**
 * Builds a monotonically non-negative daily net spend array (`1..maxActiveDay`) for a month.
 *
 * Why carry-back normalization is essential:
 * If you pay a 2,000 PLN bill on Day 5 and receive a 1,000 PLN refund or roommate split (`direction === 'offset'`)
 * on Day 26, raw daily subtraction (`expense - offset`) makes Day 26 equal `-1,000 PLN`, causing cumulative
 * spending curves to artificially drop backwards late in the month.
 *
 * By netting same-day offsets first and carrying any excess daily offset (`offset > expense`) proportionally
 * back into prior spend days `1..d-1` (with forward fallback `d+1..maxActiveDay` for pre-reimbursements, floored at 0):
 * 1. Every day has `daily[d] >= 0`, guaranteeing strictly non-decreasing cumulative Burn Curves.
 * 2. Month-end cumulative spend still equals exact Real Net Spending (`max(0, Gross - Offsets)`).
 */
function buildMonotonicDailyNetSpendForMonth(
  txs: readonly Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  >[],
  monthKey: string,
  daysInMonth: number,
  maxActiveDay: number = daysInMonth
): number[] {
  const gross = new Array<number>(daysInMonth + 1).fill(0);
  const offsets = new Array<number>(daysInMonth + 1).fill(0);

  for (const tx of txs) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    if (!tx.bookingDate.startsWith(monthKey)) continue;
    const day = Number(tx.bookingDate.slice(8, 10));
    if (!Number.isInteger(day) || day < 1 || day > maxActiveDay) continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'expense') {
      gross[day] += amt;
    } else if (tx.direction === 'offset') {
      offsets[day] += amt;
    }
  }

  const net = new Array<number>(daysInMonth + 1).fill(0);
  const excessOffsets = new Array<number>(daysInMonth + 1).fill(0);

  for (let d = 1; d <= maxActiveDay; d++) {
    if (gross[d] >= offsets[d]) {
      net[d] = gross[d] - offsets[d];
    } else {
      net[d] = 0;
      excessOffsets[d] = offsets[d] - gross[d];
    }
  }

  for (let d = 1; d <= maxActiveDay; d++) {
    let rem = excessOffsets[d];
    if (rem <= 0) continue;

    // 1. Carry excess refund/split back proportionally across prior spend days 1..d-1
    let priorSum = 0;
    for (let k = 1; k < d; k++) priorSum += net[k];
    if (priorSum > 0) {
      const absorb = Math.min(priorSum, rem);
      const scale = (priorSum - absorb) / priorSum;
      for (let k = 1; k < d; k++) {
        net[k] *= scale;
      }
      rem -= absorb;
    }

    // 2. If pre-reimbursed before the expense settled, absorb across d+1..maxActiveDay
    if (rem > 0) {
      let futureSum = 0;
      for (let k = d + 1; k <= maxActiveDay; k++) futureSum += net[k];
      if (futureSum > 0) {
        const absorb = Math.min(futureSum, rem);
        const scale = (futureSum - absorb) / futureSum;
        for (let k = d + 1; k <= maxActiveDay; k++) {
          net[k] *= scale;
        }
        rem -= absorb;
      }
    }
  }

  return net;
}

/**
 * Computes the Day 1..31 cumulative "Burn Curve" for `targetMonthKey`,
 * a linear end-of-month projection (when the month is still in progress),
 * and the Rolling Historical Average cumulative curve (`6M` default, or `3M` / `'all'`) by day-of-month.
 */
export function computeMonthlyBurnCurve(
  allTransactions: readonly Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  >[],
  targetMonthKey: string,
  todayStr: string,
  lookbackWindow: BurnLookbackWindow = 6
): MonthlyBurnCurveResult {
  const available = extractAvailableExpensePeriods(allTransactions);
  const year = Number(targetMonthKey.slice(0, 4));
  const month = Number(targetMonthKey.slice(5, 7));
  const daysInMonth = lastDayNumOfMonth(year, month);
  const monthStart = `${targetMonthKey}-01`;
  const monthEnd = `${targetMonthKey}-${pad2(daysInMonth)}`;
  const monthLabel = formatDisplayDate(monthStart, 'monthYear');

  const isInProgressMonth = todayStr >= monthStart && todayStr < monthEnd;
  let maxTxDayInTarget = 0;
  for (const tx of allTransactions) {
    if (tx.bookingDate.startsWith(targetMonthKey)) {
      const d = Number(tx.bookingDate.slice(8, 10));
      if (d > maxTxDayInTarget && d <= daysInMonth) maxTxDayInTarget = d;
    }
  }

  const todayDay = Number(todayStr.slice(8, 10));
  const cutoffDay = isInProgressMonth
    ? Math.min(daysInMonth, Math.max(1, todayDay, maxTxDayInTarget))
    : daysInMonth;

  const targetDaily = buildMonotonicDailyNetSpendForMonth(
    allTransactions,
    targetMonthKey,
    daysInMonth,
    cutoffDay
  );

  // Select eligible prior months with data before targetMonthKey
  let priorMonthOptions = available.months
    .filter((m) => m.key < targetMonthKey)
    .map((m) => m.key);

  // If the very earliest month in history was a partial mid-month backfill (started after day 5)
  // and we have other full prior months, skip that partial first month so day 1..15 avg isn't skewed
  if (
    priorMonthOptions.length > 1 &&
    available.minDate &&
    available.minDate.startsWith(priorMonthOptions[0]) &&
    Number(available.minDate.slice(8, 10)) > 5
  ) {
    priorMonthOptions = priorMonthOptions.slice(1);
  }

  const priorMonthsUsed =
    lookbackWindow === 'all'
      ? priorMonthOptions
      : priorMonthOptions.slice(-lookbackWindow);

  const priorCumulativeCurves: number[][] = priorMonthsUsed.map((mKey) => {
    const pYear = Number(mKey.slice(0, 4));
    const pMonth = Number(mKey.slice(5, 7));
    const pDays = lastDayNumOfMonth(pYear, pMonth);
    const pDaily = buildMonotonicDailyNetSpendForMonth(
      allTransactions,
      mKey,
      pDays,
      pDays
    );
    const cum = new Array<number>(pDays + 1).fill(0);
    let run = 0;
    for (let d = 1; d <= pDays; d++) {
      run += pDaily[d];
      cum[d] = run;
    }
    return cum;
  });

  // Compute target cumulative up to cutoffDay
  const actualCumByDay = new Array<number>(daysInMonth + 1).fill(0);
  let runningTarget = 0;
  for (let d = 1; d <= cutoffDay; d++) {
    runningTarget += targetDaily[d];
    actualCumByDay[d] = Number(runningTarget.toFixed(2));
  }

  const currentCumulativePln = actualCumByDay[cutoffDay] ?? 0;

  // Daily burn rate for remaining days projection (account for partial backfill start inside targetMonth if any)
  const firstActiveDayInTarget =
    available.minDate &&
    available.minDate.startsWith(targetMonthKey) &&
    Number(available.minDate.slice(8, 10)) <= cutoffDay
      ? Number(available.minDate.slice(8, 10))
      : 1;
  const activeElapsedDays = Math.max(1, cutoffDay - firstActiveDayInTarget + 1);
  const dailyPacePln = currentCumulativePln / activeElapsedDays;

  const points: BurnCurveDayPoint[] = [];

  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${targetMonthKey}-${pad2(d)}`;
    const actualCumulativePln = d <= cutoffDay ? actualCumByDay[d] : null;

    let projectedCumulativePln: number | null = null;
    if (isInProgressMonth && cutoffDay < daysInMonth && d >= cutoffDay) {
      projectedCumulativePln = Number(
        (currentCumulativePln + dailyPacePln * (d - cutoffDay)).toFixed(2)
      );
    }

    let historicalAvgCumulativePln: number | null = null;
    if (priorCumulativeCurves.length > 0) {
      let sum = 0;
      for (const curve of priorCumulativeCurves) {
        const pMaxDay = curve.length - 1;
        const clampedDay = Math.min(d, pMaxDay);
        sum += curve[clampedDay] ?? 0;
      }
      historicalAvgCumulativePln = Number(
        (sum / priorCumulativeCurves.length).toFixed(2)
      );
    }

    points.push({
      day: d,
      date,
      actualCumulativePln,
      projectedCumulativePln,
      historicalAvgCumulativePln,
      dailyNetSpendPln:
        d <= cutoffDay ? Number(targetDaily[d].toFixed(2)) : null,
    });
  }

  const projectedEndOfMonthPln =
    isInProgressMonth && cutoffDay < daysInMonth
      ? points[daysInMonth - 1]?.projectedCumulativePln ?? currentCumulativePln
      : currentCumulativePln;

  const historicalComparisonAtCutoffPln =
    points[cutoffDay - 1]?.historicalAvgCumulativePln ?? null;
  const historicalEndOfMonthAvgPln =
    points[daysInMonth - 1]?.historicalAvgCumulativePln ?? null;

  let paceDeltaPln: number | null = null;
  let paceStatus: BurnPaceStatus = 'no_history';

  if (historicalComparisonAtCutoffPln !== null) {
    paceDeltaPln = Number(
      (currentCumulativePln - historicalComparisonAtCutoffPln).toFixed(2)
    );
    const tolerance = Math.max(25, Math.abs(historicalComparisonAtCutoffPln) * 0.03);
    if (paceDeltaPln < -tolerance) {
      paceStatus = 'below_usual';
    } else if (paceDeltaPln > tolerance) {
      paceStatus = 'above_usual';
    } else {
      paceStatus = 'on_track';
    }
  }

  return {
    monthKey: targetMonthKey,
    monthLabel,
    daysInMonth,
    cutoffDay,
    isInProgressMonth,
    lookbackWindow,
    currentCumulativePln,
    projectedEndOfMonthPln,
    historicalComparisonAtCutoffPln,
    historicalEndOfMonthAvgPln,
    paceDeltaPln,
    paceStatus,
    priorMonthsUsed,
    points,
  };
}

// ============================================================================
// 2. Cashflow Over Time (Daily <= 35d / Monthly > 35d) & Category Stacked Monthly
// ============================================================================

export interface CashflowTrendPoint {
  key: string; // 'YYYY-MM-DD' or 'YYYY-MM'
  label: string; // 'Dec 12' or 'Dec 2026'
  shortLabel: string; // '12 Dec' / "Dec '26"
  granularity: 'day' | 'month';
  realIncomePln: number;
  realNetSpendingPln: number;
  grossSpendingPln: number;
  offsetTotalPln: number;
  netCashflowPln: number;
  txCount: number;
}

export function computeAdaptiveCashflowTrend(
  periodTransactions: readonly Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  >[],
  dateFrom: string | null,
  dateTo: string | null
): { granularity: 'day' | 'month'; points: CashflowTrendPoint[] } {
  if (!dateFrom || !dateTo || !isValidDateString(dateFrom) || !isValidDateString(dateTo)) {
    return { granularity: 'month', points: [] };
  }

  const spanDays = diffCalendarDays(dateFrom, dateTo) + 1;

  if (spanDays <= 35) {
    const byDate = new Map<
      string,
      { income: number; gross: number; offset: number; txCount: number }
    >();

    for (let i = 0; i < spanDays; i++) {
      const d = addDaysToDateString(dateFrom, i);
      byDate.set(d, { income: 0, gross: 0, offset: 0, txCount: 0 });
    }

    for (const tx of periodTransactions) {
      const entry = byDate.get(tx.bookingDate);
      if (!entry) continue;
      entry.txCount++;
      if (tx.isExcluded || tx.direction === 'transfer') continue;

      const amt = Math.abs(Number(tx.amount) || 0);
      if (tx.direction === 'income') entry.income += amt;
      else if (tx.direction === 'expense') entry.gross += amt;
      else if (tx.direction === 'offset') entry.offset += amt;
    }

    const points: CashflowTrendPoint[] = Array.from(byDate.entries()).map(
      ([d, b]) => {
        const realIncomePln = Number(b.income.toFixed(2));
        const grossSpendingPln = Number(b.gross.toFixed(2));
        const offsetTotalPln = Number(b.offset.toFixed(2));
        const realNetSpendingPln = Number(
          (grossSpendingPln - offsetTotalPln).toFixed(2)
        );
        return {
          key: d,
          label: formatDisplayDate(d),
          shortLabel: formatDisplayDate(d, 'short'),
          granularity: 'day',
          realIncomePln,
          realNetSpendingPln,
          grossSpendingPln,
          offsetTotalPln,
          netCashflowPln: Number((realIncomePln - realNetSpendingPln).toFixed(2)),
          txCount: b.txCount,
        };
      }
    );

    return { granularity: 'day', points };
  }

  // Monthly buckets for periods > 35 days (only months with data)
  const byMonth = new Map<
    string,
    { income: number; gross: number; offset: number; txCount: number }
  >();

  for (const tx of periodTransactions) {
    if (!isValidDateString(tx.bookingDate)) continue;
    const mKey = tx.bookingDate.slice(0, 7);
    let entry = byMonth.get(mKey);
    if (!entry) {
      entry = { income: 0, gross: 0, offset: 0, txCount: 0 };
      byMonth.set(mKey, entry);
    }
    entry.txCount++;
    if (tx.isExcluded || tx.direction === 'transfer') continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'income') entry.income += amt;
    else if (tx.direction === 'expense') entry.gross += amt;
    else if (tx.direction === 'offset') entry.offset += amt;
  }

  const points: CashflowTrendPoint[] = Array.from(byMonth.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([mKey, b]) => {
      const realIncomePln = Number(b.income.toFixed(2));
      const grossSpendingPln = Number(b.gross.toFixed(2));
      const offsetTotalPln = Number(b.offset.toFixed(2));
      const realNetSpendingPln = Number(
        (grossSpendingPln - offsetTotalPln).toFixed(2)
      );
      return {
        key: mKey,
        label: formatDisplayDate(`${mKey}-01`, 'monthYear'),
        shortLabel: formatDisplayDate(`${mKey}-01`, 'axis'),
        granularity: 'month',
        realIncomePln,
        realNetSpendingPln,
        grossSpendingPln,
        offsetTotalPln,
        netCashflowPln: Number((realIncomePln - realNetSpendingPln).toFixed(2)),
        txCount: b.txCount,
      };
    });

  return { granularity: 'month', points };
}

export const STACKED_SPENDING_CATEGORIES: ExpenseCategory[] = EXPENSE_CATEGORIES.filter(
  (c) => c !== 'Salary & Income' && c !== 'Internal / Transfer'
);

export interface CategoryStackedMonthRow {
  monthKey: string; // 'YYYY-MM'
  monthLabel: string; // 'Dec 2026'
  shortLabel: string; // 'Dec 26'
  totalNetSpendingPln: number;
  byCategoryPln: Record<ExpenseCategory, number>;
}

/**
 * Computes month-over-month net spending broken down by category (netting `offset` splits against their category).
 * Returns only months that contain spending data.
 */
export function computeCategoryStackedMonthlySeries(
  transactions: readonly Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'category' | 'isExcluded'
  >[]
): { rows: CategoryStackedMonthRow[]; activeCategories: ExpenseCategory[] } {
  const monthBuckets = new Map<string, Map<ExpenseCategory, number>>();

  for (const tx of transactions) {
    if (tx.isExcluded || tx.direction === 'transfer' || tx.direction === 'income') {
      continue;
    }
    if (!isValidDateString(tx.bookingDate)) continue;

    const mKey = tx.bookingDate.slice(0, 7);
    let catMap = monthBuckets.get(mKey);
    if (!catMap) {
      catMap = new Map();
      monthBuckets.set(mKey, catMap);
    }

    const amt = Math.abs(Number(tx.amount) || 0);
    const delta = tx.direction === 'offset' ? -amt : amt;
    catMap.set(tx.category, (catMap.get(tx.category) ?? 0) + delta);
  }

  const categoryTotals = new Map<ExpenseCategory, number>();
  const rows: CategoryStackedMonthRow[] = [];

  for (const [mKey, catMap] of Array.from(monthBuckets.entries()).sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    const byCategoryPln = {} as Record<ExpenseCategory, number>;
    let totalNet = 0;

    for (const cat of EXPENSE_CATEGORIES) {
      const raw = catMap.get(cat) ?? 0;
      const clamped = Math.max(0, Number(raw.toFixed(2)));
      byCategoryPln[cat] = clamped;
      if (STACKED_SPENDING_CATEGORIES.includes(cat) && clamped > 0) {
        totalNet += clamped;
        categoryTotals.set(cat, (categoryTotals.get(cat) ?? 0) + clamped);
      }
    }

    rows.push({
      monthKey: mKey,
      monthLabel: formatDisplayDate(`${mKey}-01`, 'monthYear'),
      shortLabel: formatDisplayDate(`${mKey}-01`, 'axis'),
      totalNetSpendingPln: Number(totalNet.toFixed(2)),
      byCategoryPln,
    });
  }

  const activeCategories = STACKED_SPENDING_CATEGORIES.filter(
    (c) => (categoryTotals.get(c) ?? 0) > 0
  ).sort((a, b) => (categoryTotals.get(b) ?? 0) - (categoryTotals.get(a) ?? 0));

  return { rows, activeCategories };
}

// ============================================================================
// 3. Daily Spend Calendar Heatmap (Mon–Sun Grid + Zero-Spend Days)
// ============================================================================

export type HeatmapIntensity = 0 | 1 | 2 | 3 | 4 | 5;

export interface CalendarHeatmapDayCell {
  date: string; // 'YYYY-MM-DD'
  dayOfMonth: number; // 1..31
  weekdayMon0: number; // 0 = Mon .. 6 = Sun
  weekIndex: number; // 0..5
  netSpendPln: number;
  incomePln: number;
  txCount: number;
  expenseCount: number;
  isFuture: boolean;
  isBeforeHistory: boolean;
  isZeroSpendDay: boolean;
  intensity: HeatmapIntensity;
}

export interface MonthlySpendHeatmapResult {
  monthKey: string;
  monthLabel: string;
  daysInMonth: number;
  leadingEmptyCells: number; // 0..6 before day 1 (Monday-first)
  zeroSpendDaysCount: number;
  trackedDaysCount: number;
  typicalDailySpendPln: number;
  maxDailySpendPln: number;
  cells: CalendarHeatmapDayCell[];
}

export function computeMonthlySpendHeatmap(
  allTransactions: readonly Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  >[],
  monthKey: string,
  todayStr: string
): MonthlySpendHeatmapResult {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const daysInMonth = lastDayNumOfMonth(year, month);
  const monthLabel = formatDisplayDate(`${monthKey}-01`, 'monthYear');

  let minLedgerDate: string | null = null;
  const globalDailyNet = new Map<string, number>();

  for (const tx of allTransactions) {
    if (!isValidDateString(tx.bookingDate)) continue;
    if (!minLedgerDate || tx.bookingDate < minLedgerDate) {
      minLedgerDate = tx.bookingDate;
    }
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'expense') {
      globalDailyNet.set(tx.bookingDate, (globalDailyNet.get(tx.bookingDate) ?? 0) + amt);
    } else if (tx.direction === 'offset') {
      globalDailyNet.set(tx.bookingDate, (globalDailyNet.get(tx.bookingDate) ?? 0) - amt);
    }
  }

  // Compute robust historical median of positive spend days (floored at 60 PLN so micro-purchases
  // like 1–25 PLN always stay in the calm teal/minimal band even in sparse/early months)
  const globalPositiveDays = Array.from(globalDailyNet.values())
    .map((v) => Number(v.toFixed(2)))
    .filter((v) => v > 0.005)
    .sort((a, b) => a - b);

  let historicalMedian = 90;
  if (globalPositiveDays.length > 0) {
    const mid = Math.floor(globalPositiveDays.length / 2);
    historicalMedian =
      globalPositiveDays.length % 2 === 0
        ? (globalPositiveDays[mid - 1] + globalPositiveDays[mid]) / 2
        : globalPositiveDays[mid];
  }
  const typicalDailySpendPln = Math.max(60, Number(historicalMedian.toFixed(2)));

  // Gamma-proportioned thresholds around typical active daily spend
  const t1Minimal = Math.max(25, typicalDailySpendPln * 0.32); // e.g. <= ~25–30 PLN (coffee / ticket)
  const t2Light = Math.max(65, typicalDailySpendPln * 0.85); // e.g. <= ~75 PLN
  const t3Moderate = Math.max(135, typicalDailySpendPln * 1.65); // e.g. <= ~150 PLN
  const t4High = Math.max(270, typicalDailySpendPln * 3.0); // e.g. <= ~270 PLN (> t4 = major spike)

  const perDay = new Map<
    number,
    { gross: number; offset: number; income: number; txCount: number; expenseCount: number }
  >();
  for (let d = 1; d <= daysInMonth; d++) {
    perDay.set(d, { gross: 0, offset: 0, income: 0, txCount: 0, expenseCount: 0 });
  }

  for (const tx of allTransactions) {
    if (!tx.bookingDate.startsWith(monthKey)) continue;
    const d = Number(tx.bookingDate.slice(8, 10));
    const bucket = perDay.get(d);
    if (!bucket) continue;

    bucket.txCount++;
    if (tx.isExcluded || tx.direction === 'transfer') continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'expense') {
      bucket.gross += amt;
      bucket.expenseCount++;
    } else if (tx.direction === 'offset') {
      bucket.offset += amt;
    } else if (tx.direction === 'income') {
      bucket.income += amt;
    }
  }

  // First day of month weekday (JS getUTCDay: 0=Sun..6=Sat -> convert to 0=Mon..6=Sun)
  const firstUtcDay = new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)).getUTCDay();
  const leadingEmptyCells = (firstUtcDay + 6) % 7;

  let maxDailySpendPln = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const b = perDay.get(d)!;
    const net = Math.max(0, Number((b.gross - b.offset).toFixed(2)));
    if (net > maxDailySpendPln) maxDailySpendPln = net;
  }

  let zeroSpendDaysCount = 0;
  let trackedDaysCount = 0;
  const cells: CalendarHeatmapDayCell[] = [];

  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${monthKey}-${pad2(d)}`;
    const offsetIndex = leadingEmptyCells + (d - 1);
    const weekdayMon0 = offsetIndex % 7;
    const weekIndex = Math.floor(offsetIndex / 7);

    const b = perDay.get(d)!;
    const netSpendPln = Math.max(0, Number((b.gross - b.offset).toFixed(2)));
    const incomePln = Number(b.income.toFixed(2));

    const isFuture = date > todayStr && b.txCount === 0;
    const isBeforeHistory = Boolean(minLedgerDate && date < minLedgerDate);
    const isTracked = !isFuture && !isBeforeHistory;
    const isZeroSpendDay = isTracked && netSpendPln <= 0.005;

    if (isTracked) {
      trackedDaysCount++;
      if (isZeroSpendDay) zeroSpendDaysCount++;
    }

    let intensity: HeatmapIntensity = 0;
    if (netSpendPln > 0.005) {
      if (netSpendPln <= t1Minimal) intensity = 1;
      else if (netSpendPln <= t2Light) intensity = 2;
      else if (netSpendPln <= t3Moderate) intensity = 3;
      else if (netSpendPln <= t4High) intensity = 4;
      else intensity = 5;
    }

    cells.push({
      date,
      dayOfMonth: d,
      weekdayMon0,
      weekIndex,
      netSpendPln,
      incomePln,
      txCount: b.txCount,
      expenseCount: b.expenseCount,
      isFuture,
      isBeforeHistory,
      isZeroSpendDay,
      intensity,
    });
  }

  return {
    monthKey,
    monthLabel,
    daysInMonth,
    leadingEmptyCells,
    zeroSpendDaysCount,
    trackedDaysCount,
    typicalDailySpendPln,
    maxDailySpendPln,
    cells,
  };
}

// ============================================================================
// 4. Cross-Wealth Bridge #1: Liquid Runway KPI (Zero DB Coupling)
// ============================================================================

export interface LiquidRunwayResult {
  hasEnoughHistory: boolean;
  historySpanDays: number;
  windowStart: string | null;
  windowEnd: string | null;
  windowDays: number;
  liquidPillarBase: number;
  avgMonthlyBurnPln: number;
  avgMonthlyBurnBase: number;
  runwayMonths: number | null;
  isInfiniteRunway: boolean;
}

/**
 * Computes Liquid Runway (`Liquid Pillar Total ÷ Trailing Avg Monthly Real Net Spending`)
 * when at least 30 days of PKO expense history exist.
 * Defaults to a 180-day (6-month) trailing window to smooth out irregular quarterly/one-off expenses.
 */
export function computeLiquidRunway(params: {
  liquidPillarBase: number;
  baseCurrency: Currency;
  latestRates: FxRates;
  pkoTransactions: readonly Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  >[];
  todayStr: string;
  maxLookbackDays?: number;
}): LiquidRunwayResult {
  const {
    liquidPillarBase,
    baseCurrency,
    latestRates,
    pkoTransactions,
    todayStr,
    maxLookbackDays = 180,
  } = params;

  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const tx of pkoTransactions) {
    if (!isValidDateString(tx.bookingDate)) continue;
    if (!minDate || tx.bookingDate < minDate) minDate = tx.bookingDate;
    if (!maxDate || tx.bookingDate > maxDate) maxDate = tx.bookingDate;
  }

  if (!minDate || !maxDate) {
    return {
      hasEnoughHistory: false,
      historySpanDays: 0,
      windowStart: null,
      windowEnd: null,
      windowDays: 0,
      liquidPillarBase,
      avgMonthlyBurnPln: 0,
      avgMonthlyBurnBase: 0,
      runwayMonths: null,
      isInfiniteRunway: false,
    };
  }

  // Anchor trailing window end to todayStr if maxDate is within last 30d, else maxDate
  const daysSinceMax = isValidDateString(todayStr)
    ? diffCalendarDays(maxDate, todayStr)
    : 0;
  const windowEnd =
    daysSinceMax >= 0 && daysSinceMax <= 30 ? todayStr : maxDate;
  const historySpanDays = diffCalendarDays(minDate, windowEnd) + 1;

  if (historySpanDays < 30) {
    return {
      hasEnoughHistory: false,
      historySpanDays: Math.max(0, historySpanDays),
      windowStart: minDate,
      windowEnd,
      windowDays: Math.max(0, historySpanDays),
      liquidPillarBase,
      avgMonthlyBurnPln: 0,
      avgMonthlyBurnBase: 0,
      runwayMonths: null,
      isInfiniteRunway: false,
    };
  }

  const lookbackCutoff = addDaysToDateString(
    windowEnd,
    -(Math.max(30, maxLookbackDays) - 1)
  );
  const windowStart = lookbackCutoff > minDate ? lookbackCutoff : minDate;
  const windowDays = Math.max(30, diffCalendarDays(windowStart, windowEnd) + 1);

  let grossExpensePln = 0;
  let offsetPln = 0;

  for (const tx of pkoTransactions) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    if (tx.bookingDate < windowStart || tx.bookingDate > windowEnd) continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'expense') grossExpensePln += amt;
    else if (tx.direction === 'offset') offsetPln += amt;
  }

  const netSpendPln = grossExpensePln - offsetPln;
  const avgMonthlyBurnPln = Number(
    ((netSpendPln / windowDays) * 30.4375).toFixed(2)
  );
  const avgMonthlyBurnBase = Number(
    convertCurrency(
      avgMonthlyBurnPln,
      'PLN',
      baseCurrency,
      null,
      latestRates
    ).toFixed(2)
  );

  if (avgMonthlyBurnBase <= 0.01) {
    return {
      hasEnoughHistory: true,
      historySpanDays,
      windowStart,
      windowEnd,
      windowDays,
      liquidPillarBase: Number(liquidPillarBase.toFixed(2)),
      avgMonthlyBurnPln,
      avgMonthlyBurnBase,
      runwayMonths: null,
      isInfiniteRunway: liquidPillarBase > 0,
    };
  }

  const runwayMonths = Number(
    (Math.max(0, liquidPillarBase) / avgMonthlyBurnBase).toFixed(1)
  );

  return {
    hasEnoughHistory: true,
    historySpanDays,
    windowStart,
    windowEnd,
    windowDays,
    liquidPillarBase: Number(liquidPillarBase.toFixed(2)),
    avgMonthlyBurnPln,
    avgMonthlyBurnBase,
    runwayMonths,
    isInfiniteRunway: false,
  };
}

// ============================================================================
// 5. Cross-Wealth Bridge #2: Wealth ↔ Spending Reconciliation Bridge
// ============================================================================

export interface WealthSpendingBridgeResult {
  available: boolean;
  monthKey: string;
  monthLabel: string;
  unavailableReason: string | null;
  startSnapshotDate: string | null;
  endSnapshotDate: string | null;
  pkoRealIncomeBase: number;
  pkoRealNetSpendingBase: number;
  pkoNetCashflowBase: number;
  pkoNetCashflowPln: number;
  realNetWorthGrowthBase: number;
  fxImpactBase: number;
  totalNetWorthDeltaBase: number;
  nonPkoDeltaBase: number; // realNetWorthGrowthBase - pkoNetCashflowBase
  explanation: string;
}

/**
 * Reconciles PKO Net Cashflow (`Real Income - Real Net Spending`) against FX-adjusted
 * Real Net Worth Growth from `snapshots` over a selected/completed calendar month `'YYYY-MM'`.
 */
export function computeWealthSpendingBridge(params: {
  monthKey: string;
  snapshots: readonly Snapshot[];
  accounts: readonly Account[];
  pkoTransactions: readonly Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  >[];
  baseCurrency: Currency;
  latestRates: FxRates;
}): WealthSpendingBridgeResult {
  const {
    monthKey,
    snapshots,
    accounts,
    pkoTransactions,
    baseCurrency,
    latestRates,
  } = params;

  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const daysInMonth = lastDayNumOfMonth(year, month);
  const monthStart = `${monthKey}-01`;
  const monthEnd = `${monthKey}-${pad2(daysInMonth)}`;
  const monthLabel = formatDisplayDate(monthStart, 'monthYear');

  const emptyBase = (reason: string): WealthSpendingBridgeResult => ({
    available: false,
    monthKey,
    monthLabel,
    unavailableReason: reason,
    startSnapshotDate: null,
    endSnapshotDate: null,
    pkoRealIncomeBase: 0,
    pkoRealNetSpendingBase: 0,
    pkoNetCashflowBase: 0,
    pkoNetCashflowPln: 0,
    realNetWorthGrowthBase: 0,
    fxImpactBase: 0,
    totalNetWorthDeltaBase: 0,
    nonPkoDeltaBase: 0,
    explanation: reason,
  });

  if (pkoTransactions.length === 0) {
    return emptyBase('Sync PKO Bank Polski transactions to unlock Wealth ↔ Spending reconciliation.');
  }

  const sortedSnaps = sortSnapshotsAsc(snapshots);
  if (sortedSnaps.length < 2) {
    return emptyBase('Log at least 2 Net Worth snapshots to compare wealth growth against PKO cashflow.');
  }

  // Sum PKO cashflow inside target month
  let pkoIncomePln = 0;
  let pkoGrossExpensePln = 0;
  let pkoOffsetPln = 0;
  let monthTxCount = 0;

  for (const tx of pkoTransactions) {
    if (!tx.bookingDate.startsWith(monthKey)) continue;
    monthTxCount++;
    if (tx.isExcluded || tx.direction === 'transfer') continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'income') pkoIncomePln += amt;
    else if (tx.direction === 'expense') pkoGrossExpensePln += amt;
    else if (tx.direction === 'offset') pkoOffsetPln += amt;
  }

  if (monthTxCount === 0) {
    return emptyBase(`No PKO transactions recorded in ${monthLabel}.`);
  }

  // Find start & end snapshots bracketing or spanning this month
  const snapsInMonth = sortedSnaps.filter(
    (s) => s.date >= monthStart && s.date <= monthEnd
  );
  const snapsOnOrBeforeStart = sortedSnaps.filter(
    (s) => s.date <= monthStart && diffCalendarDays(s.date, monthStart) <= 15
  );
  const snapsSoonAfterEnd = sortedSnaps.filter(
    (s) => s.date > monthEnd && diffCalendarDays(monthEnd, s.date) <= 10
  );

  const endSnap =
    snapsInMonth[snapsInMonth.length - 1] ?? snapsSoonAfterEnd[0] ?? null;
  const startSnap =
    snapsOnOrBeforeStart[snapsOnOrBeforeStart.length - 1] ??
    snapsInMonth[0] ??
    null;

  if (!startSnap || !endSnap || startSnap.date >= endSnap.date) {
    return emptyBase(
      `Need at least 2 snapshots spanning ${monthLabel} to compute Net Worth growth.`
    );
  }

  const attribution = computeFxAttribution(
    startSnap,
    endSnap,
    accounts,
    baseCurrency,
    latestRates
  );

  const pkoNetSpendPln = pkoGrossExpensePln - pkoOffsetPln;
  const pkoNetCashflowPln = Number((pkoIncomePln - pkoNetSpendPln).toFixed(2));

  // Match computeFxAttribution's ratePrev basis (startSnap.fxRates) so PLN cashflow and PLN balance realGrowth use identical FX
  const cashflowFxBasis = startSnap.fxRates ?? endSnap.fxRates;
  const pkoRealIncomeBase = Number(
    convertCurrency(
      pkoIncomePln,
      'PLN',
      baseCurrency,
      cashflowFxBasis,
      latestRates
    ).toFixed(2)
  );
  const pkoRealNetSpendingBase = Number(
    convertCurrency(
      pkoNetSpendPln,
      'PLN',
      baseCurrency,
      cashflowFxBasis,
      latestRates
    ).toFixed(2)
  );
  const pkoNetCashflowBase = Number(
    (pkoRealIncomeBase - pkoRealNetSpendingBase).toFixed(2)
  );

  const realNetWorthGrowthBase = Number(attribution.realGrowth.toFixed(2));
  const fxImpactBase = Number(attribution.fxImpact.toFixed(2));
  const totalNetWorthDeltaBase = Number(
    attribution.totalNetWorthDelta.toFixed(2)
  );
  const nonPkoDeltaBase = Number(
    (realNetWorthGrowthBase - pkoNetCashflowBase).toFixed(2)
  );

  const alignmentThreshold = Math.max(
    10,
    convertCurrency(75, 'PLN', baseCurrency, endSnap.fxRates, latestRates)
  );

  let explanation: string;
  if (Math.abs(nonPkoDeltaBase) <= alignmentThreshold) {
    explanation = `Closely aligned — PKO net cashflow accounts for nearly all FX-adjusted wealth change (${startSnap.date} → ${endSnap.date}).`;
  } else if (nonPkoDeltaBase > 0) {
    explanation = `Real wealth grew above PKO cashflow — driven by investment market returns, non-PKO inflows (USD/EUR/RSUs), or cash savings (${startSnap.date} → ${endSnap.date}).`;
  } else {
    explanation = `Real wealth trailed PKO cashflow — attributable to investment market pullbacks, non-PKO/cash spending, or snapshot timing (${startSnap.date} → ${endSnap.date}).`;
  }

  return {
    available: true,
    monthKey,
    monthLabel,
    unavailableReason: null,
    startSnapshotDate: startSnap.date,
    endSnapshotDate: endSnap.date,
    pkoRealIncomeBase,
    pkoRealNetSpendingBase,
    pkoNetCashflowBase,
    pkoNetCashflowPln,
    realNetWorthGrowthBase,
    fxImpactBase,
    totalNetWorthDeltaBase,
    nonPkoDeltaBase,
    explanation,
  };
}

/**
 * Helper used on Overview & Charts pages to compute current Liquid Pillar total in baseCurrency.
 */
export function getLatestLiquidPillarBase(
  snapshots: readonly Snapshot[],
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates: FxRates
): number {
  const sorted = sortSnapshotsAsc(snapshots);
  const latest = sorted[sorted.length - 1];
  if (!latest) return 0;
  return computeSnapshotValuation(latest, accounts, baseCurrency, latestRates)
    .pillars.liquid;
}
