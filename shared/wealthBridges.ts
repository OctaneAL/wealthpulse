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
  getEffectiveTxDate,
  type ExpenseDateBasis,
} from './pkoRemittance';
import type {
  Account,
  CreditDebitIndicator,
  Currency,
  ExpenseCategory,
  FxRates,
  PkoTransaction,
  Snapshot,
} from './schemas';

function lastDayNumOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0, 12, 0, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const ESSENTIAL_RUNWAY_CATEGORIES = new Set<ExpenseCategory>([
  'Housing & Utilities',
  'Groceries',
  'Health & Fitness',
  'Taxes & Fees',
  'Transport & Fuel',
]);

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
  nonPkoDeltaBase: number;
  explanation: string;
}

/**
 * Reconciles PKO Net Cashflow (`Real Income - Real Net Spending`) against FX-adjusted
 * Real Net Worth Growth from `snapshots` over the exact `(startSnap.date, endSnap.date]` interval.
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
