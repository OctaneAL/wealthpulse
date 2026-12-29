import { sortSnapshotsAsc } from './analytics';
import {
  addDaysToDateString,
  diffCalendarDays,
  formatDisplayDate,
  isValidDateString,
  normalizeToDateString,
} from './dates';
import {
  computeFxAttribution,
  convertCurrency,
} from './fx';
import {
  extractAvailableExpensePeriods,
  getEffectiveTxDate,
  type ExpenseDateBasis,
} from './pko';
import {
  analyzeRecurringAndMerchants,
  normalizeMerchantKey,
} from './recurringDetector';
import {
  EXPENSE_CATEGORIES,
  type Account,
  type CreditDebitIndicator,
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
// 1. Monthly Pace ("Burn Curve") Chart Math — Fixed-Bill-Aware & Purchase-Dated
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
  fixedPaidPln: number;
  projectedUpcomingFixedPln: number;
  discretionaryDailyPacePln: number;
  historicalComparisonAtCutoffPln: number | null;
  historicalEndOfMonthAvgPln: number | null;
  paceDeltaPln: number | null; // negative = below usual spend (good), positive = ahead of usual spend
  paceStatus: BurnPaceStatus;
  priorMonthsUsed: string[]; // e.g. ['2026-06', ..., '2026-11']
  points: BurnCurveDayPoint[];
}

export type BurnCurveInputTransaction = Pick<
  PkoTransaction,
  'bookingDate' | 'amount' | 'direction' | 'isExcluded'
> &
  Partial<
    Pick<
      PkoTransaction,
      | 'category'
      | 'merchantName'
      | 'isRecurring'
      | 'valueDate'
      | 'rawRemittance'
    >
  >;

const LUMP_SUM_FIXED_CATEGORIES = new Set<ExpenseCategory>([
  'Housing & Utilities',
  'Taxes & Fees',
]);

const ESSENTIAL_RUNWAY_CATEGORIES = new Set<ExpenseCategory>([
  'Housing & Utilities',
  'Groceries',
  'Health & Fitness',
  'Taxes & Fees',
  'Transport & Fuel',
]);

/**
 * Builds a monotonically non-negative daily net spend array (`1..maxActiveDay`) for a month.
 *
 * Nets same-day offsets first and carries any excess daily offset (`offset > expense`) proportionally
 * back into prior spend days `1..d-1` (with forward fallback `d+1..maxActiveDay` for pre-reimbursements):
 * 1. Every day has `daily[d] >= 0`, guaranteeing strictly non-decreasing cumulative Burn Curves.
 * 2. Month-end cumulative spend equals exact Real Net Spending (`max(0, Gross - Offsets)`).
 */
function buildMonotonicDailyNetSpendForMonth(
  txs: readonly BurnCurveInputTransaction[],
  monthKey: string,
  daysInMonth: number,
  maxActiveDay: number = daysInMonth,
  dateBasis: ExpenseDateBasis = 'purchase'
): number[] {
  const gross = new Array<number>(daysInMonth + 1).fill(0);
  const offsets = new Array<number>(daysInMonth + 1).fill(0);

  for (const tx of txs) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (!effDate.startsWith(monthKey)) continue;
    const day = Number(effDate.slice(8, 10));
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
 * a Fixed-Bill-Aware end-of-month projection (when the month is still in progress, so Day-2 rent
 * isn't multiplied 15x across the month), and the Rolling Historical Average cumulative curve.
 */
export function computeMonthlyBurnCurve(
  allTransactions: readonly BurnCurveInputTransaction[],
  targetMonthKey: string,
  todayStr: string,
  lookbackWindow: BurnLookbackWindow = 6,
  options?: { dateBasis?: ExpenseDateBasis }
): MonthlyBurnCurveResult {
  const dateBasis: ExpenseDateBasis = options?.dateBasis ?? 'purchase';
  const available = extractAvailableExpensePeriods(allTransactions, dateBasis);
  const year = Number(targetMonthKey.slice(0, 4));
  const month = Number(targetMonthKey.slice(5, 7));
  const daysInMonth = lastDayNumOfMonth(year, month);
  const monthStart = `${targetMonthKey}-01`;
  const monthEnd = `${targetMonthKey}-${pad2(daysInMonth)}`;
  const monthLabel = formatDisplayDate(monthStart, 'monthYear');

  const isInProgressMonth = todayStr >= monthStart && todayStr < monthEnd;
  let maxTxDayInTarget = 0;
  for (const tx of allTransactions) {
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (effDate.startsWith(targetMonthKey)) {
      const d = Number(effDate.slice(8, 10));
      if (d > maxTxDayInTarget && d <= daysInMonth) maxTxDayInTarget = d;
    }
  }

  const todayDay = Number(todayStr.slice(8, 10));
  const cutoffDay = isInProgressMonth
    ? Math.min(daysInMonth, Math.max(1, todayDay, maxTxDayInTarget))
    : daysInMonth;
  const cutoffDateStr = `${targetMonthKey}-${pad2(cutoffDay)}`;

  const targetDaily = buildMonotonicDailyNetSpendForMonth(
    allTransactions,
    targetMonthKey,
    daysInMonth,
    cutoffDay,
    dateBasis
  );

  // Select eligible prior months with data before targetMonthKey
  let priorMonthOptions = available.months
    .filter((m) => m.key < targetMonthKey)
    .map((m) => m.key);

  // Skip partial mid-month initial backfill (started after day 5) when full prior months exist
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
      pDays,
      dateBasis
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

  const firstActiveDayInTarget =
    available.minDate &&
    available.minDate.startsWith(targetMonthKey) &&
    Number(available.minDate.slice(8, 10)) <= cutoffDay
      ? Number(available.minDate.slice(8, 10))
      : 1;
  const activeElapsedDays = Math.max(1, cutoffDay - firstActiveDayInTarget + 1);

  // Separate non-repeating monthly fixed bills (recurring subscriptions, rent, taxes) from daily discretionary burn
  const richHistoryUpToCutoff = allTransactions
    .filter((tx) => {
      const d = getEffectiveTxDate(tx, dateBasis);
      return isValidDateString(d) && d <= cutoffDateStr && Boolean(tx.merchantName);
    })
    .map((tx) => ({
      bookingDate: tx.bookingDate,
      valueDate: tx.valueDate ?? null,
      rawRemittance: tx.rawRemittance ?? '',
      amount: tx.amount,
      direction: tx.direction,
      category: tx.category ?? 'Other',
      merchantName: tx.merchantName ?? '',
      isExcluded: tx.isExcluded,
      isRecurring: Boolean(tx.isRecurring),
    }));

  const recurringAnalysis =
    richHistoryUpToCutoff.length > 0
      ? analyzeRecurringAndMerchants(
          richHistoryUpToCutoff,
          [],
          cutoffDateStr,
          { dateBasis }
        )
      : null;

  const activeNonWeeklyRecurring = (recurringAnalysis?.recurringItems ?? []).filter(
    (r) => r.isActiveSubscription && r.cadence !== 'weekly'
  );
  const activeFixedMerchantKeys = new Set(
    activeNonWeeklyRecurring.map((r) => r.merchantKey)
  );

  const isFixedObligationTx = (tx: BurnCurveInputTransaction): boolean => {
    if (tx.isRecurring) return true;
    if (tx.merchantName) {
      const key = normalizeMerchantKey(tx.merchantName);
      if (key && activeFixedMerchantKeys.has(key)) return true;
    }
    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.category && LUMP_SUM_FIXED_CATEGORIES.has(tx.category) && amt >= 500) {
      return true;
    }
    return false;
  };

  let fixedGrossTarget = 0;
  let fixedOffsetTarget = 0;
  const paidMerchantsInTarget = new Set<string>();

  for (const tx of allTransactions) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (!effDate.startsWith(targetMonthKey)) continue;
    const d = Number(effDate.slice(8, 10));
    if (!Number.isInteger(d) || d < 1 || d > cutoffDay) continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'expense') {
      if (tx.merchantName) {
        const key = normalizeMerchantKey(tx.merchantName);
        if (key) paidMerchantsInTarget.add(key);
      }
      if (isFixedObligationTx(tx)) {
        fixedGrossTarget += amt;
      }
    } else if (tx.direction === 'offset') {
      const matchesFixedMerchant =
        Boolean(tx.merchantName) &&
        activeFixedMerchantKeys.has(normalizeMerchantKey(tx.merchantName!));
      const matchesFixedCat =
        Boolean(tx.category) &&
        LUMP_SUM_FIXED_CATEGORIES.has(tx.category!) &&
        fixedGrossTarget > 0;
      if (tx.isRecurring || matchesFixedMerchant || matchesFixedCat) {
        fixedOffsetTarget += amt;
      }
    }
  }

  const fixedPaidPln = Math.min(
    currentCumulativePln,
    Math.max(0, Number((fixedGrossTarget - fixedOffsetTarget).toFixed(2)))
  );
  const discretionaryPaidPln = Math.max(
    0,
    Number((currentCumulativePln - fixedPaidPln).toFixed(2))
  );

  // Schedule unpaid active monthly recurring charges expected after cutoffDay
  const upcomingFixedByDay = new Array<number>(daysInMonth + 1).fill(0);
  let projectedUpcomingFixedPln = 0;

  if (isInProgressMonth && cutoffDay < daysInMonth) {
    for (const rec of activeNonWeeklyRecurring) {
      if (rec.cadence !== 'monthly') continue;
      if (paidMerchantsInTarget.has(rec.merchantKey)) continue;
      if (rec.estimatedNextDate > monthEnd) continue;

      const rawDom = rec.estimatedNextDate.startsWith(targetMonthKey)
        ? Number(rec.estimatedNextDate.slice(8, 10))
        : Number(rec.lastChargedDate.slice(8, 10));
      const expectedDom = Math.min(daysInMonth, Math.max(1, rawDom));

      if (expectedDom > cutoffDay) {
        upcomingFixedByDay[expectedDom] += rec.avgMonthlyAmountPln;
        projectedUpcomingFixedPln += rec.avgMonthlyAmountPln;
      }
    }
  }
  projectedUpcomingFixedPln = Number(projectedUpcomingFixedPln.toFixed(2));

  // Discretionary daily burn pace (shrink gently toward prior-months discretionary pace on Days 1..6 when lump-sum rent hit early)
  const observedDiscPace = discretionaryPaidPln / activeElapsedDays;
  let discretionaryDailyPacePln = observedDiscPace;

  if (
    isInProgressMonth &&
    fixedPaidPln > 0 &&
    priorMonthsUsed.length > 0 &&
    activeElapsedDays < 7
  ) {
    const priorSet = new Set(priorMonthsUsed);
    let priorDiscGross = 0;
    let priorDiscOffset = 0;
    for (const tx of allTransactions) {
      if (tx.isExcluded || tx.direction === 'transfer') continue;
      const effDate = getEffectiveTxDate(tx, dateBasis);
      const mKey = effDate.slice(0, 7);
      if (!priorSet.has(mKey)) continue;
      if (isFixedObligationTx(tx)) continue;

      const amt = Math.abs(Number(tx.amount) || 0);
      if (tx.direction === 'expense') priorDiscGross += amt;
      else if (tx.direction === 'offset') priorDiscOffset += amt;
    }
    const priorTotalDays = priorMonthsUsed.reduce((sum, mKey) => {
      const py = Number(mKey.slice(0, 4));
      const pm = Number(mKey.slice(5, 7));
      return sum + lastDayNumOfMonth(py, pm);
    }, 0);
    if (priorTotalDays > 0) {
      const histDiscPace = Math.max(0, priorDiscGross - priorDiscOffset) / priorTotalDays;
      const weightObs = activeElapsedDays / 7;
      discretionaryDailyPacePln =
        weightObs * observedDiscPace + (1 - weightObs) * histDiscPace;
    }
  }

  const projectedByDay = new Array<number | null>(daysInMonth + 1).fill(null);
  if (isInProgressMonth && cutoffDay < daysInMonth) {
    let runningProj = currentCumulativePln;
    projectedByDay[cutoffDay] = currentCumulativePln;
    for (let d = cutoffDay + 1; d <= daysInMonth; d++) {
      runningProj += discretionaryDailyPacePln + upcomingFixedByDay[d];
      projectedByDay[d] = Number(runningProj.toFixed(2));
    }
  }

  const points: BurnCurveDayPoint[] = [];

  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${targetMonthKey}-${pad2(d)}`;
    const actualCumulativePln = d <= cutoffDay ? actualCumByDay[d] : null;
    const projectedCumulativePln = projectedByDay[d];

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
    fixedPaidPln,
    projectedUpcomingFixedPln,
    discretionaryDailyPacePln: Number(discretionaryDailyPacePln.toFixed(2)),
    historicalComparisonAtCutoffPln,
    historicalEndOfMonthAvgPln,
    paceDeltaPln,
    paceStatus,
    priorMonthsUsed,
    points,
  };
}

// ============================================================================
// 2. Category Stacked Monthly Series (Reconciled Net Total & Purchase-Dated)
// ============================================================================

export const STACKED_SPENDING_CATEGORIES: ExpenseCategory[] = EXPENSE_CATEGORIES.filter(
  (c) => c !== 'Salary & Income' && c !== 'Internal / Transfer'
);

export interface CategoryStackedMonthRow {
  monthKey: string; // 'YYYY-MM'
  monthLabel: string; // 'Dec 2026'
  shortLabel: string; // 'Dec 26'
  totalNetSpendingPln: number;
  netCategoryCreditPln: number;
  byCategoryPln: Record<ExpenseCategory, number>;
}

/**
 * Computes month-over-month net spending broken down by category (netting `offset` splits against their category).
 * Reconciles `totalNetSpendingPln` with exact month-level `Real Net Spending` even when a single category
 * has net negative spend (e.g. refunding a prior-month purchase).
 */
export function computeCategoryStackedMonthlySeries(
  transactions: readonly (Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'category' | 'isExcluded'
  > &
    Partial<Pick<PkoTransaction, 'valueDate' | 'rawRemittance'>>)[],
  options?: { dateBasis?: ExpenseDateBasis }
): { rows: CategoryStackedMonthRow[]; activeCategories: ExpenseCategory[] } {
  const dateBasis: ExpenseDateBasis = options?.dateBasis ?? 'purchase';
  const monthBuckets = new Map<string, Map<ExpenseCategory, number>>();

  for (const tx of transactions) {
    if (tx.isExcluded || tx.direction === 'transfer' || tx.direction === 'income') {
      continue;
    }
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (!isValidDateString(effDate)) continue;

    const mKey = effDate.slice(0, 7);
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
    let positiveSegmentsSum = 0;
    let rawNetSum = 0;

    for (const cat of EXPENSE_CATEGORIES) {
      const raw = catMap.get(cat) ?? 0;
      const clamped = Math.max(0, Number(raw.toFixed(2)));
      byCategoryPln[cat] = clamped;
      if (STACKED_SPENDING_CATEGORIES.includes(cat)) {
        rawNetSum += raw;
        if (clamped > 0) {
          positiveSegmentsSum += clamped;
          categoryTotals.set(cat, (categoryTotals.get(cat) ?? 0) + clamped);
        }
      }
    }

    const totalNetSpendingPln = Number(Math.max(0, rawNetSum).toFixed(2));
    const netCategoryCreditPln = Number(
      Math.max(0, positiveSegmentsSum - totalNetSpendingPln).toFixed(2)
    );

    rows.push({
      monthKey: mKey,
      monthLabel: formatDisplayDate(`${mKey}-01`, 'monthYear'),
      shortLabel: formatDisplayDate(`${mKey}-01`, 'axis'),
      totalNetSpendingPln,
      netCategoryCreditPln,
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
  allTransactions: readonly (Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  > &
    Partial<Pick<PkoTransaction, 'valueDate' | 'rawRemittance'>>)[],
  monthKey: string,
  todayStr: string,
  options?: { dateBasis?: ExpenseDateBasis }
): MonthlySpendHeatmapResult {
  const dateBasis: ExpenseDateBasis = options?.dateBasis ?? 'purchase';
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const daysInMonth = lastDayNumOfMonth(year, month);
  const monthLabel = formatDisplayDate(`${monthKey}-01`, 'monthYear');

  let minLedgerDate: string | null = null;
  const globalDailyNet = new Map<string, number>();

  for (const tx of allTransactions) {
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (!isValidDateString(effDate)) continue;
    if (!minLedgerDate || effDate < minLedgerDate) {
      minLedgerDate = effDate;
    }
    if (tx.isExcluded || tx.direction === 'transfer') continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'expense') {
      globalDailyNet.set(effDate, (globalDailyNet.get(effDate) ?? 0) + amt);
    } else if (tx.direction === 'offset') {
      globalDailyNet.set(effDate, (globalDailyNet.get(effDate) ?? 0) - amt);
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
  const t1Minimal = Math.max(25, typicalDailySpendPln * 0.32);
  const t2Light = Math.max(65, typicalDailySpendPln * 0.85);
  const t3Moderate = Math.max(135, typicalDailySpendPln * 1.65);
  const t4High = Math.max(270, typicalDailySpendPln * 3.0);

  const perDay = new Map<
    number,
    { gross: number; offset: number; income: number; txCount: number; expenseCount: number }
  >();
  for (let d = 1; d <= daysInMonth; d++) {
    perDay.set(d, { gross: 0, offset: 0, income: 0, txCount: 0, expenseCount: 0 });
  }

  for (const tx of allTransactions) {
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (!effDate.startsWith(monthKey)) continue;
    const d = Number(effDate.slice(8, 10));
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
// 4. Cross-Wealth Bridge #1: Stale-Sync-Safe Liquid Runway (+ Essential Runway)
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
  avgMonthlyEssentialBurnPln: number;
  avgMonthlyEssentialBurnBase: number;
  runwayMonths: number | null;
  essentialRunwayMonths: number | null;
  isInfiniteRunway: boolean;
}

/**
 * Computes Liquid Runway (`Liquid Pillar Total ÷ Trailing Avg Monthly Real Net Spending`)
 * when at least 30 days of PKO expense history exist.
 * - Caps `windowEnd` at `lastSyncAt` when provided so unsynced weeks never dilute daily burn.
 * - Also computes `essentialRunwayMonths` based on recurring obligations + core essential categories.
 */
export function computeLiquidRunway(params: {
  liquidPillarBase: number;
  baseCurrency: Currency;
  latestRates: FxRates;
  pkoTransactions: readonly (Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  > &
    Partial<
      Pick<
        PkoTransaction,
        'category' | 'isRecurring' | 'valueDate' | 'rawRemittance'
      >
    >)[];
  todayStr: string;
  lastSyncAt?: string | null;
  maxLookbackDays?: number;
  dateBasis?: ExpenseDateBasis;
}): LiquidRunwayResult {
  const {
    liquidPillarBase,
    baseCurrency,
    latestRates,
    pkoTransactions,
    todayStr,
    lastSyncAt,
    maxLookbackDays = 180,
    dateBasis = 'purchase',
  } = params;

  let minDate: string | null = null;
  let maxDate: string | null = null;
  let anyHasCategory = false;

  for (const tx of pkoTransactions) {
    const d = getEffectiveTxDate(tx, dateBasis);
    if (!isValidDateString(d)) continue;
    if (!minDate || d < minDate) minDate = d;
    if (!maxDate || d > maxDate) maxDate = d;
    if (tx.category !== undefined) anyHasCategory = true;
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
      avgMonthlyEssentialBurnPln: 0,
      avgMonthlyEssentialBurnBase: 0,
      runwayMonths: null,
      essentialRunwayMonths: null,
      isInfiniteRunway: false,
    };
  }

  // When lastSyncAt is known, cap reference date so unsynced offline weeks aren't counted as 0-spend days
  const parsedSyncDate = lastSyncAt
    ? normalizeToDateString(lastSyncAt, 'Europe/Warsaw')
    : null;
  const rawAnchorToday =
    parsedSyncDate && isValidDateString(todayStr) && parsedSyncDate < todayStr
      ? parsedSyncDate
      : todayStr;
  const effectiveRefToday =
    isValidDateString(rawAnchorToday) && rawAnchorToday < maxDate
      ? maxDate
      : rawAnchorToday;

  const daysSinceMax = isValidDateString(effectiveRefToday)
    ? diffCalendarDays(maxDate, effectiveRefToday)
    : 0;
  const windowEnd =
    daysSinceMax >= 0 && daysSinceMax <= 30 ? effectiveRefToday : maxDate;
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
      avgMonthlyEssentialBurnPln: 0,
      avgMonthlyEssentialBurnBase: 0,
      runwayMonths: null,
      essentialRunwayMonths: null,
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
  let essentialGrossPln = 0;
  let essentialOffsetPln = 0;

  for (const tx of pkoTransactions) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    const d = getEffectiveTxDate(tx, dateBasis);
    if (d < windowStart || d > windowEnd) continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    const isEssential = anyHasCategory
      ? Boolean(tx.isRecurring) ||
        (tx.category !== undefined && ESSENTIAL_RUNWAY_CATEGORIES.has(tx.category))
      : true;

    if (tx.direction === 'expense') {
      grossExpensePln += amt;
      if (isEssential) essentialGrossPln += amt;
    } else if (tx.direction === 'offset') {
      offsetPln += amt;
      if (isEssential) essentialOffsetPln += amt;
    }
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

  const essentialNetPln = Math.min(
    Math.max(0, netSpendPln),
    Math.max(0, essentialGrossPln - essentialOffsetPln)
  );
  const avgMonthlyEssentialBurnPln = Number(
    ((essentialNetPln / windowDays) * 30.4375).toFixed(2)
  );
  const avgMonthlyEssentialBurnBase = Number(
    convertCurrency(
      avgMonthlyEssentialBurnPln,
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
      avgMonthlyEssentialBurnPln,
      avgMonthlyEssentialBurnBase,
      runwayMonths: null,
      essentialRunwayMonths: null,
      isInfiniteRunway: liquidPillarBase > 0,
    };
  }

  const clampedLiquid = Math.max(0, liquidPillarBase);
  const runwayMonths = Number((clampedLiquid / avgMonthlyBurnBase).toFixed(1));
  const essentialRunwayMonths =
    avgMonthlyEssentialBurnBase > 0.01
      ? Number((clampedLiquid / avgMonthlyEssentialBurnBase).toFixed(1))
      : null;

  return {
    hasEnoughHistory: true,
    historySpanDays,
    windowStart,
    windowEnd,
    windowDays,
    liquidPillarBase: Number(liquidPillarBase.toFixed(2)),
    avgMonthlyBurnPln,
    avgMonthlyBurnBase,
    avgMonthlyEssentialBurnPln,
    avgMonthlyEssentialBurnBase,
    runwayMonths,
    essentialRunwayMonths,
    isInfiniteRunway: false,
  };
}

// ============================================================================
// 5. Cross-Wealth Bridge #2: Exact Snapshot-Interval Wealth ↔ Spending Bridge
// ============================================================================

export interface WealthSpendingBridgeResult {
  available: boolean;
  monthKey: string;
  monthLabel: string;
  unavailableReason: string | null;
  startSnapshotDate: string | null;
  endSnapshotDate: string | null;
  pkoWindowStart: string | null;
  pkoWindowEnd: string | null;
  pkoRealIncomeBase: number;
  pkoRealNetSpendingBase: number;
  pkoNetCashflowBase: number;
  pkoNetCashflowPln: number;
  pkoNetTransfersOutBase: number;
  pkoAccountSnapshotDeltaBase: number | null;
  pkoTimingOrHoldDriftBase: number | null;
  externalAndMarketDeltaBase: number;
  realNetWorthGrowthBase: number;
  fxImpactBase: number;
  totalNetWorthDeltaBase: number;
  nonPkoDeltaBase: number; // realNetWorthGrowthBase - pkoNetCashflowBase
  explanation: string;
}

/**
 * Reconciles PKO Net Cashflow (`Real Income - Real Net Spending`) against FX-adjusted
 * Real Net Worth Growth from `snapshots` over the EXACT `(startSnap.date, endSnap.date]`
 * interval bracketing `monthKey`, using accounting settlement `bookingDate`.
 */
export function computeWealthSpendingBridge(params: {
  monthKey: string;
  snapshots: readonly Snapshot[];
  accounts: readonly Account[];
  pkoTransactions: readonly (Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  > &
    Partial<
      Pick<PkoTransaction, 'signedAmount' | 'creditDebitIndicator'>
    >)[];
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
    pkoWindowStart: null,
    pkoWindowEnd: null,
    pkoRealIncomeBase: 0,
    pkoRealNetSpendingBase: 0,
    pkoNetCashflowBase: 0,
    pkoNetCashflowPln: 0,
    pkoNetTransfersOutBase: 0,
    pkoAccountSnapshotDeltaBase: null,
    pkoTimingOrHoldDriftBase: null,
    externalAndMarketDeltaBase: 0,
    realNetWorthGrowthBase: 0,
    fxImpactBase: 0,
    totalNetWorthDeltaBase: 0,
    nonPkoDeltaBase: 0,
    explanation: reason,
  });

  if (pkoTransactions.length === 0) {
    return emptyBase(
      'Sync PKO Bank Polski transactions to unlock Wealth ↔ Spending reconciliation.'
    );
  }

  const sortedSnaps = sortSnapshotsAsc(snapshots);
  if (sortedSnaps.length < 2) {
    return emptyBase(
      'Log at least 2 Net Worth snapshots to compare wealth growth against PKO cashflow.'
    );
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

  const anyTxInTargetMonth = pkoTransactions.some((tx) =>
    tx.bookingDate.startsWith(monthKey)
  );

  if (!startSnap || !endSnap || startSnap.date >= endSnap.date) {
    if (!anyTxInTargetMonth) {
      return emptyBase(`No PKO transactions recorded in ${monthLabel}.`);
    }
    return emptyBase(
      `Need at least 2 snapshots spanning ${monthLabel} to compute Net Worth growth.`
    );
  }

  // Sum PKO cashflow strictly over the half-open snapshot interval (startSnap.date, endSnap.date]
  let pkoIncomePln = 0;
  let pkoGrossExpensePln = 0;
  let pkoOffsetPln = 0;
  let pkoNetTransfersOutPln = 0;
  let pkoBookedSignedSumPln = 0;
  let intervalTxCount = 0;

  for (const tx of pkoTransactions) {
    if (tx.bookingDate <= startSnap.date || tx.bookingDate > endSnap.date) {
      continue;
    }
    intervalTxCount++;
    const amt = Math.abs(Number(tx.amount) || 0);
    const indicator: CreditDebitIndicator =
      tx.creditDebitIndicator ??
      (tx.direction === 'income' || tx.direction === 'offset' ? 'CRDT' : 'DBIT');
    const signedPln =
      typeof tx.signedAmount === 'number' && Number.isFinite(tx.signedAmount)
        ? tx.signedAmount
        : indicator === 'DBIT'
          ? -amt
          : amt;

    pkoBookedSignedSumPln += signedPln;

    if (tx.isExcluded || tx.direction === 'transfer') {
      pkoNetTransfersOutPln += -signedPln;
      continue;
    }

    if (tx.direction === 'income') pkoIncomePln += amt;
    else if (tx.direction === 'expense') pkoGrossExpensePln += amt;
    else if (tx.direction === 'offset') pkoOffsetPln += amt;
  }

  if (intervalTxCount === 0) {
    return emptyBase(
      anyTxInTargetMonth
        ? `No PKO transactions booked between snapshots ${startSnap.date} and ${endSnap.date}.`
        : `No PKO transactions recorded in ${monthLabel}.`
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
  const toBaseAtStartFx = (pln: number) =>
    Number(
      convertCurrency(
        pln,
        'PLN',
        baseCurrency,
        cashflowFxBasis,
        latestRates
      ).toFixed(2)
    );

  const pkoRealIncomeBase = toBaseAtStartFx(pkoIncomePln);
  const pkoRealNetSpendingBase = toBaseAtStartFx(pkoNetSpendPln);
  const pkoNetCashflowBase = Number(
    (pkoRealIncomeBase - pkoRealNetSpendingBase).toFixed(2)
  );
  const pkoNetTransfersOutBase = toBaseAtStartFx(pkoNetTransfersOutPln);

  const realNetWorthGrowthBase = Number(attribution.realGrowth.toFixed(2));
  const fxImpactBase = Number(attribution.fxImpact.toFixed(2));
  const totalNetWorthDeltaBase = Number(
    attribution.totalNetWorthDelta.toFixed(2)
  );
  const nonPkoDeltaBase = Number(
    (realNetWorthGrowthBase - pkoNetCashflowBase).toFixed(2)
  );

  // If an account is explicitly linked to PKO (`isPkoLinked`), separate unbooked card holds / timing drift on PKO
  // from true market returns & external non-PKO cashflows
  const pkoLinkedAccount =
    accounts.find((a) => a.isPkoLinked && a.currency === 'PLN') ?? null;

  let pkoAccountSnapshotDeltaBase: number | null = null;
  let pkoTimingOrHoldDriftBase: number | null = null;
  let externalAndMarketDeltaBase = nonPkoDeltaBase;

  if (pkoLinkedAccount) {
    const prevPkoBal = Number(startSnap.balances[pkoLinkedAccount.id] ?? 0);
    const currPkoBal = Number(endSnap.balances[pkoLinkedAccount.id] ?? 0);
    const pkoSnapDeltaPln = currPkoBal - prevPkoBal;
    const pkoDriftPln = pkoSnapDeltaPln - pkoBookedSignedSumPln;

    pkoAccountSnapshotDeltaBase = toBaseAtStartFx(pkoSnapDeltaPln);
    pkoTimingOrHoldDriftBase = toBaseAtStartFx(pkoDriftPln);
    externalAndMarketDeltaBase = Number(
      (nonPkoDeltaBase - pkoTimingOrHoldDriftBase).toFixed(2)
    );
  }

  const alignmentThreshold = Math.max(
    10,
    convertCurrency(75, 'PLN', baseCurrency, endSnap.fxRates, latestRates)
  );

  let explanation: string;
  if (Math.abs(nonPkoDeltaBase) <= alignmentThreshold) {
    explanation = `Closely aligned — PKO net cashflow (${startSnap.date} → ${endSnap.date}) accounts for nearly all FX-adjusted wealth change.`;
  } else if (nonPkoDeltaBase > 0) {
    explanation = `Real wealth grew above PKO cashflow — driven by investment market returns, non-PKO inflows (USD/EUR/RSUs), or cash savings (${startSnap.date} → ${endSnap.date}).`;
  } else {
    explanation = `Real wealth trailed PKO cashflow — attributable to investment market pullbacks, non-PKO/cash spending, or pending card holds (${startSnap.date} → ${endSnap.date}).`;
  }

  return {
    available: true,
    monthKey,
    monthLabel,
    unavailableReason: null,
    startSnapshotDate: startSnap.date,
    endSnapshotDate: endSnap.date,
    pkoWindowStart: addDaysToDateString(startSnap.date, 1),
    pkoWindowEnd: endSnap.date,
    pkoRealIncomeBase,
    pkoRealNetSpendingBase,
    pkoNetCashflowBase,
    pkoNetCashflowPln,
    pkoNetTransfersOutBase,
    pkoAccountSnapshotDeltaBase,
    pkoTimingOrHoldDriftBase,
    externalAndMarketDeltaBase,
    realNetWorthGrowthBase,
    fxImpactBase,
    totalNetWorthDeltaBase,
    nonPkoDeltaBase,
    explanation,
  };
}
