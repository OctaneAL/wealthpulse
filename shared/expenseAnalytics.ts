import {
  addDaysToDateString,
  diffCalendarDays,
  formatDisplayDate,
  isValidDateString,
  parseDateParts,
} from './dates';
import {
  CATEGORY_COLORS,
  getEffectiveTxDate,
  type ExpenseDateBasis,
  type TxDateFields,
} from './pkoRemittance';
import {
  analyzeRecurringAndMerchants,
  normalizeMerchantKey,
} from './recurringDetector';
import {
  EXPENSE_CATEGORIES,
  type ExpenseCategory,
  type PkoTransaction,
} from './schemas';

export type ExpenseTimelineMode =
  | 'month'
  | 'quarter'
  | 'year'
  | 'ytd'
  | 'all'
  | 'custom';

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface ExpenseMonthOption {
  key: string; // 'YYYY-MM'
  year: string; // 'YYYY'
  month: number; // 1..12
  label: string; // 'Dec 2026'
  shortLabel: string; // "Dec '26"
  monthOnlyLabel: string; // 'Dec'
  txCount: number;
}

export interface ExpenseQuarterOption {
  key: string; // 'YYYY-Q1'..'YYYY-Q4'
  year: string; // 'YYYY'
  quarter: 1 | 2 | 3 | 4;
  label: string; // 'Q4 2026'
  shortLabel: string; // "Q4 '26"
  quarterOnlyLabel: string; // 'Q4'
  txCount: number;
}

export interface ExpenseYearOption {
  key: string; // 'YYYY'
  label: string; // '2026'
  txCount: number;
}

export interface AvailableExpensePeriods {
  months: ExpenseMonthOption[];
  quarters: ExpenseQuarterOption[];
  years: ExpenseYearOption[];
  minDate: string | null;
  maxDate: string | null;
}

export interface ExpensePeriodWindow {
  mode: ExpenseTimelineMode;
  activeKey: string | null;
  activeLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  daysInPeriod: number;
  prevDateFrom: string | null;
  prevDateTo: string | null;
}

function lastDayNumOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0, 12, 0, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function lastDayOfMonth(year: number, month: number): string {
  const probe = new Date(Date.UTC(year, month, 0, 12, 0, 0));
  const y = String(probe.getUTCFullYear()).padStart(4, '0');
  const m = String(probe.getUTCMonth() + 1).padStart(2, '0');
  const d = String(probe.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatMonthLabels(yearStr: string, month: number) {
  const mName = SHORT_MONTH_NAMES[month - 1] ?? 'Jan';
  const shortYear = yearStr.slice(-2);
  return {
    label: `${mName} ${yearStr}`,
    shortLabel: `${mName} '${shortYear}`,
    monthOnlyLabel: mName,
  };
}

function formatQuarterLabels(yearStr: string, quarter: 1 | 2 | 3 | 4) {
  const shortYear = yearStr.slice(-2);
  return {
    label: `Q${quarter} ${yearStr}`,
    shortLabel: `Q${quarter} '${shortYear}`,
    quarterOnlyLabel: `Q${quarter}`,
  };
}

export function extractAvailableExpensePeriods(
  allTransactions: readonly TxDateFields[],
  dateBasis: ExpenseDateBasis = 'purchase'
): AvailableExpensePeriods {
  const monthCounts = new Map<string, number>();
  const quarterCounts = new Map<string, number>();
  const yearCounts = new Map<string, number>();

  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const tx of allTransactions) {
    const d = getEffectiveTxDate(tx, dateBasis);
    if (!isValidDateString(d)) continue;
    if (minDate === null || d < minDate) minDate = d;
    if (maxDate === null || d > maxDate) maxDate = d;

    const yearStr = d.slice(0, 4);
    const monthNum = Number(d.slice(5, 7));
    const monthKey = d.slice(0, 7);
    const quarterNum = (Math.floor((monthNum - 1) / 3) + 1) as 1 | 2 | 3 | 4;
    const quarterKey = `${yearStr}-Q${quarterNum}`;

    monthCounts.set(monthKey, (monthCounts.get(monthKey) ?? 0) + 1);
    quarterCounts.set(quarterKey, (quarterCounts.get(quarterKey) ?? 0) + 1);
    yearCounts.set(yearStr, (yearCounts.get(yearStr) ?? 0) + 1);
  }

  const months: ExpenseMonthOption[] = Array.from(monthCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, txCount]) => {
      const year = key.slice(0, 4);
      const month = Number(key.slice(5, 7));
      return {
        key,
        year,
        month,
        ...formatMonthLabels(year, month),
        txCount,
      };
    });

  const quarters: ExpenseQuarterOption[] = Array.from(quarterCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, txCount]) => {
      const year = key.slice(0, 4);
      const quarter = Number(key.slice(6, 7)) as 1 | 2 | 3 | 4;
      return {
        key,
        year,
        quarter,
        ...formatQuarterLabels(year, quarter),
        txCount,
      };
    });

  const years: ExpenseYearOption[] = Array.from(yearCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, txCount]) => ({
      key,
      label: key,
      txCount,
    }));

  return {
    months,
    quarters,
    years,
    minDate,
    maxDate,
  };
}

function maxDateInWindow(
  allTransactions: readonly TxDateFields[],
  from: string,
  to: string,
  dateBasis: ExpenseDateBasis = 'purchase'
): string | null {
  let max: string | null = null;
  for (const tx of allTransactions) {
    const d = getEffectiveTxDate(tx, dateBasis);
    if (d >= from && d <= to) {
      if (max === null || d > max) max = d;
    }
  }
  return max;
}

export function computeExpenseTimelineWindow(
  mode: ExpenseTimelineMode,
  selectedKey: string | null,
  todayStr: string,
  allTransactions: readonly TxDateFields[],
  customFrom?: string | null,
  customTo?: string | null,
  dateBasis: ExpenseDateBasis = 'purchase'
): ExpensePeriodWindow {
  const { year: todayYear, month: todayMonth } = parseDateParts(todayStr);
  const todayYearStr = String(todayYear).padStart(4, '0');
  const available = extractAvailableExpensePeriods(allTransactions, dateBasis);

  if (mode === 'all') {
    if (!available.minDate || !available.maxDate) {
      return {
        mode,
        activeKey: null,
        activeLabel: 'All History',
        dateFrom: null,
        dateTo: null,
        daysInPeriod: 1,
        prevDateFrom: null,
        prevDateTo: null,
      };
    }
    const days = Math.max(1, diffCalendarDays(available.minDate, available.maxDate) + 1);
    return {
      mode,
      activeKey: 'all',
      activeLabel: 'All History',
      dateFrom: available.minDate,
      dateTo: available.maxDate,
      daysInPeriod: days,
      prevDateFrom: null,
      prevDateTo: null,
    };
  }

  if (mode === 'month') {
    const fallbackMonthKey = `${todayYearStr}-${String(todayMonth).padStart(2, '0')}`;
    const validOption =
      (selectedKey
        ? available.months.find((m) => m.key === selectedKey)
        : undefined) ?? available.months[available.months.length - 1];

    const activeKey = validOption?.key ?? fallbackMonthKey;
    const y = Number(activeKey.slice(0, 4));
    const m = Number(activeKey.slice(5, 7));
    const yStr = String(y).padStart(4, '0');
    const mStr = String(m).padStart(2, '0');

    const monthStart = `${yStr}-${mStr}-01`;
    const monthEndFull = lastDayOfMonth(y, m);
    const isCurrentInProgress = todayStr >= monthStart && todayStr < monthEndFull;
    const latestTx = maxDateInWindow(allTransactions, monthStart, monthEndFull, dateBasis);
    const dateTo = isCurrentInProgress
      ? latestTx && latestTx > todayStr
        ? latestTx
        : todayStr
      : monthEndFull;

    const prevY = m === 1 ? y - 1 : y;
    const prevM = m === 1 ? 12 : m - 1;
    const prevStart = `${String(prevY).padStart(4, '0')}-${String(prevM).padStart(2, '0')}-01`;
    const prevEndFull = lastDayOfMonth(prevY, prevM);
    const prevDateTo = isCurrentInProgress
      ? (() => {
          const elapsed = diffCalendarDays(monthStart, dateTo);
          const paced = addDaysToDateString(prevStart, elapsed);
          return paced < prevEndFull ? paced : prevEndFull;
        })()
      : prevEndFull;

    const burnStart =
      available.minDate && available.minDate > monthStart && available.minDate <= dateTo
        ? available.minDate
        : monthStart;

    return {
      mode,
      activeKey,
      activeLabel: validOption?.label ?? formatMonthLabels(yStr, m).label,
      dateFrom: monthStart,
      dateTo,
      daysInPeriod: Math.max(1, diffCalendarDays(burnStart, dateTo) + 1),
      prevDateFrom: prevStart,
      prevDateTo,
    };
  }

  if (mode === 'quarter') {
    const todayQ = (Math.floor((todayMonth - 1) / 3) + 1) as 1 | 2 | 3 | 4;
    const fallbackQKey = `${todayYearStr}-Q${todayQ}`;
    const validOption =
      (selectedKey
        ? available.quarters.find((q) => q.key === selectedKey)
        : undefined) ?? available.quarters[available.quarters.length - 1];

    const activeKey = validOption?.key ?? fallbackQKey;
    const y = Number(activeKey.slice(0, 4));
    const q = Number(activeKey.slice(6, 7)) as 1 | 2 | 3 | 4;
    const yStr = String(y).padStart(4, '0');

    const startMonth = (q - 1) * 3 + 1;
    const endMonth = q * 3;
    const qStart = `${yStr}-${String(startMonth).padStart(2, '0')}-01`;
    const qEndFull = lastDayOfMonth(y, endMonth);
    const isCurrentInProgress = todayStr >= qStart && todayStr < qEndFull;
    const latestTx = maxDateInWindow(allTransactions, qStart, qEndFull, dateBasis);
    const dateTo = isCurrentInProgress
      ? latestTx && latestTx > todayStr
        ? latestTx
        : todayStr
      : qEndFull;

    const prevQ = (q === 1 ? 4 : q - 1) as 1 | 2 | 3 | 4;
    const prevY = q === 1 ? y - 1 : y;
    const prevStartMonth = (prevQ - 1) * 3 + 1;
    const prevEndMonth = prevQ * 3;
    const prevStart = `${String(prevY).padStart(4, '0')}-${String(prevStartMonth).padStart(2, '0')}-01`;
    const prevEndFull = lastDayOfMonth(prevY, prevEndMonth);
    const prevDateTo = isCurrentInProgress
      ? (() => {
          const elapsed = diffCalendarDays(qStart, dateTo);
          const paced = addDaysToDateString(prevStart, elapsed);
          return paced < prevEndFull ? paced : prevEndFull;
        })()
      : prevEndFull;

    const burnStart =
      available.minDate && available.minDate > qStart && available.minDate <= dateTo
        ? available.minDate
        : qStart;

    return {
      mode,
      activeKey,
      activeLabel: validOption?.label ?? formatQuarterLabels(yStr, q).label,
      dateFrom: qStart,
      dateTo,
      daysInPeriod: Math.max(1, diffCalendarDays(burnStart, dateTo) + 1),
      prevDateFrom: prevStart,
      prevDateTo,
    };
  }

  if (mode === 'year') {
    const validOption =
      (selectedKey
        ? available.years.find((yr) => yr.key === selectedKey)
        : undefined) ?? available.years[available.years.length - 1];

    const activeKey = validOption?.key ?? todayYearStr;
    const y = Number(activeKey);
    const yStart = `${activeKey}-01-01`;
    const yEndFull = `${activeKey}-12-31`;
    const isCurrentInProgress = todayStr >= yStart && todayStr < yEndFull;
    const latestTx = maxDateInWindow(allTransactions, yStart, yEndFull, dateBasis);
    const dateTo = isCurrentInProgress
      ? latestTx && latestTx > todayStr
        ? latestTx
        : todayStr
      : yEndFull;

    const prevYStr = String(y - 1).padStart(4, '0');
    const prevStart = `${prevYStr}-01-01`;
    const prevEndFull = `${prevYStr}-12-31`;
    const prevDateTo = isCurrentInProgress
      ? (() => {
          const elapsed = diffCalendarDays(yStart, dateTo);
          const paced = addDaysToDateString(prevStart, elapsed);
          return paced < prevEndFull ? paced : prevEndFull;
        })()
      : prevEndFull;

    const burnStart =
      available.minDate && available.minDate > yStart && available.minDate <= dateTo
        ? available.minDate
        : yStart;

    return {
      mode,
      activeKey,
      activeLabel: activeKey,
      dateFrom: yStart,
      dateTo,
      daysInPeriod: Math.max(1, diffCalendarDays(burnStart, dateTo) + 1),
      prevDateFrom: prevStart,
      prevDateTo,
    };
  }

  if (mode === 'ytd') {
    const hasTodayYearData = available.years.some((yr) => yr.key === todayYearStr);
    const targetYearStr =
      hasTodayYearData || available.years.length === 0
        ? todayYearStr
        : available.years[available.years.length - 1].key;

    const y = Number(targetYearStr);
    const yStart = `${targetYearStr}-01-01`;
    const yEndFull = `${targetYearStr}-12-31`;
    const latestTx = maxDateInWindow(allTransactions, yStart, yEndFull, dateBasis);
    const dateTo =
      targetYearStr === todayYearStr
        ? latestTx && latestTx > todayStr
          ? latestTx
          : todayStr
        : latestTx ?? yEndFull;

    const elapsed = Math.max(0, diffCalendarDays(yStart, dateTo));
    const prevYStr = String(y - 1).padStart(4, '0');
    const prevStart = `${prevYStr}-01-01`;
    const prevEndFull = `${prevYStr}-12-31`;
    const pacedPrev = addDaysToDateString(prevStart, elapsed);
    const prevDateTo = pacedPrev < prevEndFull ? pacedPrev : prevEndFull;

    const burnStart =
      available.minDate && available.minDate > yStart && available.minDate <= dateTo
        ? available.minDate
        : yStart;

    return {
      mode,
      activeKey: `${targetYearStr}-YTD`,
      activeLabel: `${targetYearStr} YTD`,
      dateFrom: yStart,
      dateTo,
      daysInPeriod: Math.max(1, diffCalendarDays(burnStart, dateTo) + 1),
      prevDateFrom: prevStart,
      prevDateTo,
    };
  }

  const validFrom =
    customFrom && isValidDateString(customFrom)
      ? customFrom
      : addDaysToDateString(todayStr, -29);
  const validTo = customTo && isValidDateString(customTo) ? customTo : todayStr;
  const dateFrom = validFrom <= validTo ? validFrom : validTo;
  const dateTo = validFrom <= validTo ? validTo : validFrom;

  const daysInPeriod = Math.max(1, diffCalendarDays(dateFrom, dateTo) + 1);
  const prevDateTo = addDaysToDateString(dateFrom, -1);
  const prevDateFrom = addDaysToDateString(prevDateTo, -(daysInPeriod - 1));

  return {
    mode,
    activeKey: 'custom',
    activeLabel: `${dateFrom} → ${dateTo}`,
    dateFrom,
    dateTo,
    daysInPeriod,
    prevDateFrom,
    prevDateTo,
  };
}

export function filterTransactionsByDateRange<T extends TxDateFields>(
  transactions: readonly T[],
  dateFrom: string | null,
  dateTo: string | null,
  dateBasis: ExpenseDateBasis = 'purchase'
): T[] {
  return transactions.filter((tx) => {
    const d = getEffectiveTxDate(tx, dateBasis);
    if (dateFrom && d < dateFrom) return false;
    if (dateTo && d > dateTo) return false;
    return true;
  });
}

export interface ExpenseCashflowKpis {
  grossSpending: number;
  offsetTotal: number;
  realNetSpending: number;
  dailyBurnRate: number;
  spendingDeltaPct: number | null;
  prevRealNetSpending: number | null;
  isPrevPeriodIncomplete: boolean;
  realIncome: number;
  netCashflow: number;
  savingsRatePct: number | null;
  excludedTotal: number;
  excludedCount: number;
  expenseCount: number;
  offsetCount: number;
  incomeCount: number;
}

function sumPeriodNetSpending(
  txs: readonly Pick<PkoTransaction, 'amount' | 'direction' | 'isExcluded'>[]
) {
  let grossSpending = 0;
  let offsetTotal = 0;
  let realIncome = 0;
  let excludedTotal = 0;
  let excludedCount = 0;
  let expenseCount = 0;
  let offsetCount = 0;
  let incomeCount = 0;

  for (const tx of txs) {
    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.isExcluded || tx.direction === 'transfer') {
      excludedTotal += amt;
      excludedCount++;
      continue;
    }

    if (tx.direction === 'expense') {
      grossSpending += amt;
      expenseCount++;
    } else if (tx.direction === 'offset') {
      offsetTotal += amt;
      offsetCount++;
    } else if (tx.direction === 'income') {
      realIncome += amt;
      incomeCount++;
    }
  }

  const realNetSpending = grossSpending - offsetTotal;

  return {
    grossSpending: Number(grossSpending.toFixed(2)),
    offsetTotal: Number(offsetTotal.toFixed(2)),
    realNetSpending: Number(realNetSpending.toFixed(2)),
    realIncome: Number(realIncome.toFixed(2)),
    excludedTotal: Number(excludedTotal.toFixed(2)),
    excludedCount,
    expenseCount,
    offsetCount,
    incomeCount,
  };
}

export function computeExpenseCashflowKpis(
  periodTransactions: readonly Pick<
    PkoTransaction,
    'amount' | 'direction' | 'isExcluded'
  >[],
  daysInPeriod: number,
  prevPeriodTransactions?: readonly Pick<
    PkoTransaction,
    'amount' | 'direction' | 'isExcluded'
  >[] | null,
  options?: {
    prevDateFrom?: string | null;
    minAvailableDate?: string | null;
  }
): ExpenseCashflowKpis {
  const curr = sumPeriodNetSpending(periodTransactions);
  const safeDays = Math.max(1, daysInPeriod);
  const dailyBurnRate = Number((curr.realNetSpending / safeDays).toFixed(2));
  const netCashflow = Number((curr.realIncome - curr.realNetSpending).toFixed(2));
  const savingsRatePct =
    curr.realIncome > 0.005
      ? Number((((curr.realIncome - curr.realNetSpending) / curr.realIncome) * 100).toFixed(1))
      : null;

  const isPrevPeriodIncomplete = Boolean(
    options?.prevDateFrom &&
      options?.minAvailableDate &&
      isValidDateString(options.prevDateFrom) &&
      isValidDateString(options.minAvailableDate) &&
      diffCalendarDays(options.prevDateFrom, options.minAvailableDate) > 5
  );

  let prevRealNetSpending: number | null = null;
  let spendingDeltaPct: number | null = null;

  if (prevPeriodTransactions && prevPeriodTransactions.length > 0) {
    const prev = sumPeriodNetSpending(prevPeriodTransactions);
    prevRealNetSpending = prev.realNetSpending;
    if (!isPrevPeriodIncomplete && Math.abs(prev.realNetSpending) > 0.005) {
      spendingDeltaPct = Number(
        (
          ((curr.realNetSpending - prev.realNetSpending) / Math.abs(prev.realNetSpending)) *
          100
        ).toFixed(1)
      );
    }
  }

  return {
    grossSpending: curr.grossSpending,
    offsetTotal: curr.offsetTotal,
    realNetSpending: curr.realNetSpending,
    dailyBurnRate,
    spendingDeltaPct,
    prevRealNetSpending,
    isPrevPeriodIncomplete,
    realIncome: curr.realIncome,
    netCashflow,
    savingsRatePct,
    excludedTotal: curr.excludedTotal,
    excludedCount: curr.excludedCount,
    expenseCount: curr.expenseCount,
    offsetCount: curr.offsetCount,
    incomeCount: curr.incomeCount,
  };
}

export interface CategoryNetBreakdownItem {
  category: ExpenseCategory;
  color: string;
  grossExpense: number;
  offsetAmount: number;
  netExpense: number;
  sharePct: number;
  txCount: number;
}

export function computeCategoryBreakdown(
  transactions: readonly Pick<
    PkoTransaction,
    'amount' | 'direction' | 'category' | 'isExcluded'
  >[]
): CategoryNetBreakdownItem[] {
  const buckets = new Map<
    ExpenseCategory,
    { gross: number; offset: number; count: number }
  >();

  for (const cat of EXPENSE_CATEGORIES) {
    buckets.set(cat, { gross: 0, offset: 0, count: 0 });
  }

  for (const tx of transactions) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    const amt = Math.abs(Number(tx.amount) || 0);
    const entry = buckets.get(tx.category) ?? { gross: 0, offset: 0, count: 0 };

    if (tx.direction === 'expense') {
      entry.gross += amt;
      entry.count++;
      buckets.set(tx.category, entry);
    } else if (tx.direction === 'offset') {
      entry.offset += amt;
      entry.count++;
      buckets.set(tx.category, entry);
    }
  }

  const rawItems = Array.from(buckets.entries())
    .filter(([, b]) => b.count > 0 && (b.gross > 0 || b.offset > 0))
    .map(([category, b]) => {
      const net = Number((b.gross - b.offset).toFixed(2));
      return {
        category,
        color: CATEGORY_COLORS[category] ?? '#94a3b8',
        grossExpense: Number(b.gross.toFixed(2)),
        offsetAmount: Number(b.offset.toFixed(2)),
        netExpense: net,
        txCount: b.count,
      };
    });

  const positiveSum = rawItems.reduce(
    (sum, item) => sum + Math.max(0, item.netExpense),
    0
  );

  return rawItems
    .map((item) => ({
      ...item,
      sharePct:
        positiveSum > 0
          ? Number(((Math.max(0, item.netExpense) / positiveSum) * 100).toFixed(1))
          : 0,
    }))
    .sort((a, b) => b.netExpense - a.netExpense);
}

// ============================================================================
// Monthly Pace ("Burn Curve") Chart Math — Fixed-Bill-Aware & Purchase-Dated
// ============================================================================

export type BurnLookbackWindow = 3 | 6 | 'all';

export interface BurnCurveDayPoint {
  day: number;
  date: string;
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
  monthKey: string;
  monthLabel: string;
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
  paceDeltaPln: number | null;
  paceStatus: BurnPaceStatus;
  priorMonthsUsed: string[];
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

  let priorMonthOptions = available.months
    .filter((m) => m.key < targetMonthKey)
    .map((m) => m.key);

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
// Category Stacked Monthly Series (Reconciled Net Total & Purchase-Dated)
// ============================================================================

export const STACKED_SPENDING_CATEGORIES: ExpenseCategory[] = EXPENSE_CATEGORIES.filter(
  (c) => c !== 'Salary & Income' && c !== 'Internal / Transfer'
);

export interface CategoryStackedMonthRow {
  monthKey: string;
  monthLabel: string;
  shortLabel: string;
  totalNetSpendingPln: number;
  netCategoryCreditPln: number;
  byCategoryPln: Record<ExpenseCategory, number>;
}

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
// Daily Spend Calendar Heatmap (Mon–Sun Grid + Zero-Spend Days)
// ============================================================================

export type HeatmapIntensity = 0 | 1 | 2 | 3 | 4 | 5;

export interface CalendarHeatmapDayCell {
  date: string;
  dayOfMonth: number;
  weekdayMon0: number;
  weekIndex: number;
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
  leadingEmptyCells: number;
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
// Monthly Income vs. Net Spending & Savings Rate % Series
// ============================================================================

export interface MonthlyCashflowSavingsRow {
  monthKey: string;
  monthLabel: string;
  shortLabel: string;
  realIncomePln: number;
  grossSpendingPln: number;
  offsetTotalPln: number;
  realNetSpendingPln: number;
  netCashflowPln: number;
  savingsRatePct: number | null;
  savingsRateClampedPct: number | null;
}

export function computeMonthlyCashflowAndSavingsSeries(
  transactions: readonly (Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  > &
    Partial<Pick<PkoTransaction, 'valueDate' | 'rawRemittance'>>)[],
  options?: { dateBasis?: ExpenseDateBasis }
): MonthlyCashflowSavingsRow[] {
  const dateBasis: ExpenseDateBasis = options?.dateBasis ?? 'purchase';
  const monthBuckets = new Map<
    string,
    { income: number; grossExpense: number; offset: number }
  >();

  for (const tx of transactions) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (!isValidDateString(effDate)) continue;

    const mKey = effDate.slice(0, 7);
    let bucket = monthBuckets.get(mKey);
    if (!bucket) {
      bucket = { income: 0, grossExpense: 0, offset: 0 };
      monthBuckets.set(mKey, bucket);
    }

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'income') {
      bucket.income += amt;
    } else if (tx.direction === 'expense') {
      bucket.grossExpense += amt;
    } else if (tx.direction === 'offset') {
      bucket.offset += amt;
    }
  }

  const rows: MonthlyCashflowSavingsRow[] = [];
  for (const [mKey, b] of Array.from(monthBuckets.entries()).sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    const realIncomePln = Number(b.income.toFixed(2));
    const grossSpendingPln = Number(b.grossExpense.toFixed(2));
    const offsetTotalPln = Number(b.offset.toFixed(2));
    const realNetSpendingPln = Number(
      Math.max(0, b.grossExpense - b.offset).toFixed(2)
    );
    const netCashflowPln = Number(
      (realIncomePln - realNetSpendingPln).toFixed(2)
    );
    const savingsRatePct =
      realIncomePln > 0.005
        ? Number(
            (((realIncomePln - realNetSpendingPln) / realIncomePln) * 100).toFixed(1)
          )
        : null;
    const savingsRateClampedPct =
      savingsRatePct !== null
        ? Math.max(-100, Math.min(100, savingsRatePct))
        : null;

    rows.push({
      monthKey: mKey,
      monthLabel: formatDisplayDate(`${mKey}-01`, 'monthYear'),
      shortLabel: formatDisplayDate(`${mKey}-01`, 'axis'),
      realIncomePln,
      grossSpendingPln,
      offsetTotalPln,
      realNetSpendingPln,
      netCashflowPln,
      savingsRatePct,
      savingsRateClampedPct,
    });
  }

  return rows;
}

// ============================================================================
// Weekday vs. Weekend (Mon–Sun) Spend Rhythm Distribution
// ============================================================================

export type WeekdayShortLabel = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

const WEEKDAY_LABELS_MON0: readonly WeekdayShortLabel[] = [
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
  'Sun',
];

const FIXED_RHYTHM_CATEGORIES = new Set<ExpenseCategory>([
  'Housing & Utilities',
  'Taxes & Fees',
  'Subscriptions & Digital',
]);

export interface WeekdaySpendBucket {
  weekdayMon0: number;
  label: WeekdayShortLabel;
  isWeekend: boolean;
  trackedDays: number;
  activeSpendDays: number;
  totalNetSpendPln: number;
  avgDailySpendPln: number;
  sharePct: number;
  txCount: number;
}

export interface WeekdaySpendDistributionResult {
  buckets: WeekdaySpendBucket[];
  trackedTotalDays: number;
  totalNetSpendPln: number;
  weekdayAvgDailyPln: number;
  weekendAvgDailyPln: number;
  weekendVsWeekdayDeltaPct: number | null;
  peakWeekdayLabel: WeekdayShortLabel | null;
  fixedBillsInWindowPln: number;
}

export function computeWeekdaySpendDistribution(
  allTransactions: readonly (Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  > &
    Partial<
      Pick<
        PkoTransaction,
        'category' | 'isRecurring' | 'valueDate' | 'rawRemittance'
      >
    >)[],
  options: {
    dateFrom?: string | null;
    dateTo?: string | null;
    todayStr: string;
    dateBasis?: ExpenseDateBasis;
    excludeFixedBills?: boolean;
  }
): WeekdaySpendDistributionResult {
  const dateBasis: ExpenseDateBasis = options.dateBasis ?? 'purchase';
  const excludeFixedBills = options.excludeFixedBills ?? false;

  const emptyBuckets = (): WeekdaySpendBucket[] =>
    WEEKDAY_LABELS_MON0.map((label, idx) => ({
      weekdayMon0: idx,
      label,
      isWeekend: idx >= 5,
      trackedDays: 0,
      activeSpendDays: 0,
      totalNetSpendPln: 0,
      avgDailySpendPln: 0,
      sharePct: 0,
      txCount: 0,
    }));

  let minLedgerDate: string | null = null;
  let maxLedgerDate: string | null = null;

  for (const tx of allTransactions) {
    const d = getEffectiveTxDate(tx, dateBasis);
    if (!isValidDateString(d)) continue;
    if (!minLedgerDate || d < minLedgerDate) minLedgerDate = d;
    if (!maxLedgerDate || d > maxLedgerDate) maxLedgerDate = d;
  }

  if (!minLedgerDate || !maxLedgerDate) {
    return {
      buckets: emptyBuckets(),
      trackedTotalDays: 0,
      totalNetSpendPln: 0,
      weekdayAvgDailyPln: 0,
      weekendAvgDailyPln: 0,
      weekendVsWeekdayDeltaPct: null,
      peakWeekdayLabel: null,
      fixedBillsInWindowPln: 0,
    };
  }

  const requestedStart =
    options.dateFrom && isValidDateString(options.dateFrom)
      ? options.dateFrom
      : minLedgerDate;
  const requestedEnd =
    options.dateTo && isValidDateString(options.dateTo)
      ? options.dateTo
      : maxLedgerDate;

  const effStart =
    minLedgerDate > requestedStart && minLedgerDate <= requestedEnd
      ? minLedgerDate
      : requestedStart;

  // Cap end at todayStr unless there is an explicit transaction dated later inside requestedEnd
  let maxTxInWindow: string | null = null;
  for (const tx of allTransactions) {
    const d = getEffectiveTxDate(tx, dateBasis);
    if (d >= effStart && d <= requestedEnd) {
      if (!maxTxInWindow || d > maxTxInWindow) maxTxInWindow = d;
    }
  }
  const latestTrackedCap =
    maxTxInWindow && maxTxInWindow > options.todayStr
      ? maxTxInWindow
      : options.todayStr;
  const effEnd =
    requestedEnd > latestTrackedCap ? latestTrackedCap : requestedEnd;

  if (effStart > effEnd) {
    return {
      buckets: emptyBuckets(),
      trackedTotalDays: 0,
      totalNetSpendPln: 0,
      weekdayAvgDailyPln: 0,
      weekendAvgDailyPln: 0,
      weekendVsWeekdayDeltaPct: null,
      peakWeekdayLabel: null,
      fixedBillsInWindowPln: 0,
    };
  }

  const perDate = new Map<
    string,
    { gross: number; offset: number; txCount: number }
  >();
  let fixedBillsInWindowPln = 0;

  for (const tx of allTransactions) {
    if (tx.isExcluded || tx.direction === 'transfer' || tx.direction === 'income') {
      continue;
    }
    const d = getEffectiveTxDate(tx, dateBasis);
    if (d < effStart || d > effEnd) continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    const isFixedBill =
      Boolean(tx.isRecurring) ||
      (tx.category !== undefined && FIXED_RHYTHM_CATEGORIES.has(tx.category));

    if (isFixedBill) {
      if (tx.direction === 'expense') fixedBillsInWindowPln += amt;
      else if (tx.direction === 'offset') fixedBillsInWindowPln -= amt;
      if (excludeFixedBills) continue;
    }

    let entry = perDate.get(d);
    if (!entry) {
      entry = { gross: 0, offset: 0, txCount: 0 };
      perDate.set(d, entry);
    }
    entry.txCount++;
    if (tx.direction === 'expense') entry.gross += amt;
    else if (tx.direction === 'offset') entry.offset += amt;
  }

  const rawBuckets = emptyBuckets();
  const totalSpanDays = diffCalendarDays(effStart, effEnd) + 1;

  for (let offset = 0; offset < totalSpanDays && offset < 4000; offset++) {
    const dStr = addDaysToDateString(effStart, offset);
    const utcDay = new Date(`${dStr}T12:00:00Z`).getUTCDay();
    const weekdayMon0 = (utcDay + 6) % 7;
    const b = rawBuckets[weekdayMon0];
    b.trackedDays++;

    const dayEntry = perDate.get(dStr);
    if (dayEntry) {
      const dayNet = Math.max(0, dayEntry.gross - dayEntry.offset);
      b.totalNetSpendPln += dayNet;
      b.txCount += dayEntry.txCount;
      if (dayNet > 0.005) {
        b.activeSpendDays++;
      }
    }
  }

  const grandTotal = rawBuckets.reduce((s, b) => s + b.totalNetSpendPln, 0);
  let peakBucket: WeekdaySpendBucket | null = null;

  const buckets: WeekdaySpendBucket[] = rawBuckets.map((b) => {
    const totalNetSpendPln = Number(b.totalNetSpendPln.toFixed(2));
    const avgDailySpendPln =
      b.trackedDays > 0
        ? Number((b.totalNetSpendPln / b.trackedDays).toFixed(2))
        : 0;
    const sharePct =
      grandTotal > 0
        ? Number(((b.totalNetSpendPln / grandTotal) * 100).toFixed(1))
        : 0;

    const finalized: WeekdaySpendBucket = {
      ...b,
      totalNetSpendPln,
      avgDailySpendPln,
      sharePct,
    };

    if (
      avgDailySpendPln > 0.005 &&
      (!peakBucket || avgDailySpendPln > peakBucket.avgDailySpendPln)
    ) {
      peakBucket = finalized;
    }

    return finalized;
  });

  const weekdayTracked = buckets
    .slice(0, 5)
    .reduce((s, b) => s + b.trackedDays, 0);
  const weekdaySpend = buckets
    .slice(0, 5)
    .reduce((s, b) => s + b.totalNetSpendPln, 0);
  const weekdayAvgDailyPln =
    weekdayTracked > 0 ? Number((weekdaySpend / weekdayTracked).toFixed(2)) : 0;

  const weekendTracked = buckets
    .slice(5, 7)
    .reduce((s, b) => s + b.trackedDays, 0);
  const weekendSpend = buckets
    .slice(5, 7)
    .reduce((s, b) => s + b.totalNetSpendPln, 0);
  const weekendAvgDailyPln =
    weekendTracked > 0 ? Number((weekendSpend / weekendTracked).toFixed(2)) : 0;

  const weekendVsWeekdayDeltaPct =
    weekdayAvgDailyPln > 0.005 && weekendTracked > 0
      ? Number(
          (
            ((weekendAvgDailyPln - weekdayAvgDailyPln) / weekdayAvgDailyPln) *
            100
          ).toFixed(1)
        )
      : null;

  return {
    buckets,
    trackedTotalDays: buckets.reduce((s, b) => s + b.trackedDays, 0),
    totalNetSpendPln: Number(grandTotal.toFixed(2)),
    weekdayAvgDailyPln,
    weekendAvgDailyPln,
    weekendVsWeekdayDeltaPct,
    peakWeekdayLabel: (peakBucket as WeekdaySpendBucket | null)?.label ?? null,
    fixedBillsInWindowPln: Number(Math.max(0, fixedBillsInWindowPln).toFixed(2)),
  };
}
