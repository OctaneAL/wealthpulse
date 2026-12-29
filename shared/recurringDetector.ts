import { addDaysToDateString, diffCalendarDays, isValidDateString } from './dates';
import {
  getEffectiveTxDate,
  isPaymentGatewayName,
  type ExpenseDateBasis,
  type TxDateFields,
} from './pkoRemittance';
import type { ExpenseCategory, PkoTransaction } from './schemas';

export type RecurringCadence = 'weekly' | 'monthly' | 'quarterly' | 'annual';

export type RecurringDetectionReason =
  | 'manual_flag'
  | 'subscription_category'
  | 'monthly_cadence'
  | 'quarterly_cadence'
  | 'annual_cadence'
  | 'weekly_cadence';

export interface DetectedRecurringItem {
  merchantKey: string;
  merchantName: string;
  category: ExpenseCategory;
  cadence: RecurringCadence;
  avgMonthlyAmountPln: number;
  lastAmountPln: number;
  lastChargedDate: string;
  estimatedNextDate: string;
  avgCycleDays: number;
  occurrencesCount: number;
  isActiveSubscription: boolean;
  reason: RecurringDetectionReason;
  periodSpendPln: number;
}

export interface FixedVsDiscretionarySummary {
  estimatedFixedMonthlyBaselinePln: number;
  activeRecurringCount: number;
  periodTotalNetSpendPln: number;
  periodFixedSpendPln: number;
  periodDiscretionarySpendPln: number;
  fixedSharePct: number;
  discretionarySharePct: number;
}

export interface TopMerchantItem {
  merchantKey: string;
  merchantName: string;
  category: ExpenseCategory;
  netSpendPln: number;
  grossSpendPln: number;
  offsetPln: number;
  visitCount: number;
  avgTicketPln: number;
  shareOfTotalSpendPct: number;
  isRecurring: boolean;
}

export interface RecurringIntelligenceResult {
  recurringItems: DetectedRecurringItem[];
  fixedVsDiscretionary: FixedVsDiscretionarySummary;
  topMerchants: TopMerchantItem[];
}

export type RecurringInputTransaction = Pick<
  PkoTransaction,
  | 'bookingDate'
  | 'amount'
  | 'direction'
  | 'category'
  | 'merchantName'
  | 'isExcluded'
  | 'isRecurring'
> &
  Partial<Pick<PkoTransaction, 'valueDate' | 'rawRemittance'>>;

export function normalizeMerchantKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Collapses same-day charges for the same merchant into one daily charge event
 * so double-swipes on the same day don't distort cadence detection.
 */
function collapseByEffectiveDate(
  txs: readonly (TxDateFields & Pick<PkoTransaction, 'amount'>)[],
  dateBasis: ExpenseDateBasis
): Array<{ date: string; amount: number }> {
  const byDate = new Map<string, number>();
  for (const tx of txs) {
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (!isValidDateString(effDate)) continue;
    const prev = byDate.get(effDate) ?? 0;
    byDate.set(effDate, prev + Math.abs(Number(tx.amount) || 0));
  }
  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, amount]) => ({ date, amount: Number(amount.toFixed(2)) }));
}

function computeNormalizedMonthlyEquivalent(
  avgEventAmt: number,
  cadence: RecurringCadence,
  avgCycleDays: number
): number {
  if (cadence === 'annual') {
    return Number((avgEventAmt / 12).toFixed(2));
  }
  if (cadence === 'quarterly') {
    return Number((avgEventAmt / 3).toFixed(2));
  }
  if (cadence === 'weekly') {
    const safeCycle = Math.max(5, avgCycleDays);
    return Number((avgEventAmt * (30.4375 / safeCycle)).toFixed(2));
  }
  // Monthly recurring bill (12 charges/year)
  return Number(avgEventAmt.toFixed(2));
}

function getFreshnessWindowDays(cadence: RecurringCadence): number {
  if (cadence === 'annual') return 400;
  if (cadence === 'quarterly') return 120;
  if (cadence === 'weekly') return 21;
  return 65;
}

function addOneCalendarMonthClamped(dateStr: string): string {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  const nextYear = month >= 12 ? year + 1 : year;
  const nextMonth = month >= 12 ? 1 : month + 1;
  const maxDayInNext = new Date(Date.UTC(nextYear, nextMonth, 0, 12, 0, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInNext);
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Identifies recurring merchants / subscriptions across `allTransactions` and computes
 * Fixed Monthly Baseline vs Discretionary Spend + Top Merchants for `periodTransactions`.
 *
 * Qualification criteria:
 * 1. Explicit `tx.isRecurring === true` (infers weekly/monthly/quarterly/annual cycle when 2+ events exist)
 * 2. Multi-cadence detection (`monthly` ~23-38d, `quarterly` ~78-105d, `annual` ~345-385d, `weekly` ~6-8d with 3+ events)
 *    with amount consistency guards
 * 3. Dominant category === `'Subscriptions & Digital'` (excluding generic payment gateways) ONLY when
 *    2+ occurrences also exhibit subscription-consistent spacing (>=20d, <=2/month) and amount similarity (<=35% or <=20 PLN),
 *    preventing random one-off digital store purchases (Steam/Apple/PlayStation) from inflating fixed baseline.
 */
export function analyzeRecurringAndMerchants(
  allTransactions: readonly RecurringInputTransaction[],
  periodTransactions: readonly RecurringInputTransaction[],
  referenceTodayStr?: string,
  options?: { dateBasis?: ExpenseDateBasis }
): RecurringIntelligenceResult {
  const dateBasis: ExpenseDateBasis = options?.dateBasis ?? 'purchase';

  // Determine latest reference date in ledger for "active subscription" freshness
  let latestLedgerDate =
    referenceTodayStr && isValidDateString(referenceTodayStr)
      ? referenceTodayStr
      : null;
  for (const tx of allTransactions) {
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (isValidDateString(effDate)) {
      if (!latestLedgerDate || effDate > latestLedgerDate) {
        latestLedgerDate = effDate;
      }
    }
  }

  // Group all historical non-excluded expenses by normalized merchantName
  const historyGroups = new Map<string, RecurringInputTransaction[]>();

  for (const tx of allTransactions) {
    if (tx.isExcluded || tx.direction !== 'expense') continue;
    const effDate = getEffectiveTxDate(tx, dateBasis);
    if (!isValidDateString(effDate)) continue;
    const key = normalizeMerchantKey(tx.merchantName);
    if (!key) continue;

    let bucket = historyGroups.get(key);
    if (!bucket) {
      bucket = [];
      historyGroups.set(key, bucket);
    }
    bucket.push(tx);
  }

  // Compute period net spend per merchant (`expense - offset`)
  const periodMerchantMap = new Map<
    string,
    {
      displayName: string;
      categoryCounts: Map<ExpenseCategory, number>;
      grossPln: number;
      offsetPln: number;
      expenseVisits: number;
    }
  >();

  let periodGrossTotal = 0;
  let periodOffsetTotal = 0;

  for (const tx of periodTransactions) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    const amt = Math.abs(Number(tx.amount) || 0);
    const key = normalizeMerchantKey(tx.merchantName) || 'unknown';

    if (tx.direction === 'expense') {
      periodGrossTotal += amt;
    } else if (tx.direction === 'offset') {
      periodOffsetTotal += amt;
    } else {
      continue;
    }

    let entry = periodMerchantMap.get(key);
    if (!entry) {
      entry = {
        displayName: tx.merchantName.trim() || 'Unknown Merchant',
        categoryCounts: new Map(),
        grossPln: 0,
        offsetPln: 0,
        expenseVisits: 0,
      };
      periodMerchantMap.set(key, entry);
    }

    if (tx.direction === 'expense') {
      entry.grossPln += amt;
      entry.expenseVisits++;
      entry.categoryCounts.set(
        tx.category,
        (entry.categoryCounts.get(tx.category) ?? 0) + 1
      );
    } else if (tx.direction === 'offset') {
      entry.offsetPln += amt;
    }
  }

  const recurringByKey = new Map<string, DetectedRecurringItem>();

  for (const [key, list] of historyGroups.entries()) {
    const sortedAsc = [...list].sort((a, b) =>
      getEffectiveTxDate(a, dateBasis).localeCompare(
        getEffectiveTxDate(b, dateBasis)
      )
    );
    const latestTx = sortedAsc[sortedAsc.length - 1];
    const displayName = latestTx.merchantName.trim() || key;
    const isGateway = isPaymentGatewayName(displayName);

    // Dominant category
    const catCounts = new Map<ExpenseCategory, number>();
    let hasManualRecurringFlag = false;
    for (const row of sortedAsc) {
      if (row.isRecurring) hasManualRecurringFlag = true;
      catCounts.set(row.category, (catCounts.get(row.category) ?? 0) + 1);
    }
    let dominantCategory: ExpenseCategory = latestTx.category;
    let bestCatCount = -1;
    for (const [cat, cnt] of catCounts.entries()) {
      if (cnt > bestCatCount) {
        bestCatCount = cnt;
        dominantCategory = cat;
      }
    }

    const dailyEvents = collapseByEffectiveDate(sortedAsc, dateBasis);
    const intervals: number[] = [];
    for (let i = 1; i < dailyEvents.length; i++) {
      intervals.push(
        diffCalendarDays(dailyEvents[i - 1].date, dailyEvents[i].date)
      );
    }

    // Count max occurrences inside any single YYYY-MM month to reject frequent daily shops
    const perMonthCounts = new Map<string, number>();
    for (const ev of dailyEvents) {
      const mKey = ev.date.slice(0, 7);
      perMonthCounts.set(mKey, (perMonthCounts.get(mKey) ?? 0) + 1);
    }
    const maxChargesInSingleMonth = Math.max(0, ...perMonthCounts.values());

    // Amount similarity across the last up to 4 occurrences
    const recentEvents = dailyEvents.slice(-4);
    const recentAmounts = recentEvents.map((e) => e.amount);
    const avgRecent =
      recentAmounts.reduce((s, x) => s + x, 0) /
      Math.max(1, recentAmounts.length);
    const minAmt = recentAmounts.length > 0 ? Math.min(...recentAmounts) : 0;
    const maxAmt = recentAmounts.length > 0 ? Math.max(...recentAmounts) : 0;
    const spread = maxAmt - minAmt;
    const relSpread = avgRecent > 0 ? spread / avgRecent : 1;

    const medInterval = intervals.length > 0 ? median(intervals) : 0;

    // Discretionary retail categories (supermarkets, restaurants, retail shops) often have 2 visits ~30d apart by pure coincidence;
    // require >= 3 consistent charges and tight fixed-price similarity (<= 10% or <= 5 PLN) unless manually flagged.
    const isDiscretionaryRetailCat =
      dominantCategory === 'Groceries' ||
      dominantCategory === 'Dining & Coffee' ||
      dominantCategory === 'Shopping & Gear' ||
      dominantCategory === 'Entertainment & Travel' ||
      dominantCategory === 'Other';

    const minEventsForAutoCadence = isDiscretionaryRetailCat ? 3 : 2;
    const matchesAmountForMonthly = isDiscretionaryRetailCat
      ? relSpread <= 0.1 || spread <= 5
      : relSpread <= 0.25 || spread <= 15;

    let detectedCadence: RecurringCadence | null = null;
    let detectedReason: RecurringDetectionReason | null = null;
    let avgCycleDays = 30;

    if (!isGateway && dailyEvents.length >= minEventsForAutoCadence) {
      // 1. Monthly cadence (~23..38d)
      if (
        maxChargesInSingleMonth <= 2 &&
        medInterval >= 23 &&
        medInterval <= 38 &&
        intervals.some((d) => d >= 23 && d <= 38) &&
        matchesAmountForMonthly
      ) {
        detectedCadence = 'monthly';
        detectedReason = 'monthly_cadence';
        avgCycleDays = Math.round(medInterval);
      }
      // 2. Quarterly cadence (~78..105d)
      else if (
        maxChargesInSingleMonth <= 1 &&
        medInterval >= 78 &&
        medInterval <= 105 &&
        intervals.some((d) => d >= 78 && d <= 105) &&
        (isDiscretionaryRetailCat ? relSpread <= 0.1 : relSpread <= 0.25 || spread <= 25)
      ) {
        detectedCadence = 'quarterly';
        detectedReason = 'quarterly_cadence';
        avgCycleDays = Math.round(medInterval);
      }
      // 3. Annual cadence (~345..385d)
      else if (
        maxChargesInSingleMonth <= 1 &&
        medInterval >= 345 &&
        medInterval <= 385 &&
        intervals.some((d) => d >= 345 && d <= 385) &&
        (isDiscretionaryRetailCat ? relSpread <= 0.15 : relSpread <= 0.3 || spread <= 40)
      ) {
        detectedCadence = 'annual';
        detectedReason = 'annual_cadence';
        avgCycleDays = Math.round(medInterval);
      }
      // 4. Weekly cadence (~6..8d, requires >= 3 occurrences)
      else if (
        dailyEvents.length >= 3 &&
        medInterval >= 6 &&
        medInterval <= 8 &&
        intervals.filter((d) => d >= 5 && d <= 9).length >= 2 &&
        (isDiscretionaryRetailCat ? relSpread <= 0.1 || spread <= 5 : relSpread <= 0.25 || spread <= 15)
      ) {
        detectedCadence = 'weekly';
        detectedReason = 'weekly_cadence';
        avgCycleDays = Math.round(medInterval);
      }
    }

    // 5. Subscriptions & Digital fallback (allows slightly wider USD/EUR SaaS FX drift up to 35% and 20..45d spacing,
    //    while rejecting same-week or wildly different one-off game/app purchases)
    let matchesSubCategory = false;
    if (
      !detectedCadence &&
      !isGateway &&
      dominantCategory === 'Subscriptions & Digital' &&
      dailyEvents.length >= 2 &&
      maxChargesInSingleMonth <= 2 &&
      (relSpread <= 0.35 || spread <= 20)
    ) {
      if (medInterval >= 20 && medInterval <= 45) {
        matchesSubCategory = true;
        detectedCadence = 'monthly';
        avgCycleDays = Math.round(medInterval);
      } else if (medInterval >= 78 && medInterval <= 105) {
        matchesSubCategory = true;
        detectedCadence = 'quarterly';
        avgCycleDays = Math.round(medInterval);
      } else if (medInterval >= 345 && medInterval <= 385) {
        matchesSubCategory = true;
        detectedCadence = 'annual';
        avgCycleDays = Math.round(medInterval);
      }
    }

    if (!hasManualRecurringFlag && !detectedCadence && !matchesSubCategory) {
      continue;
    }

    // Resolve cadence & cycle days when qualified via manual flag without auto-cadence match
    let finalCadence: RecurringCadence = detectedCadence ?? 'monthly';
    if (!detectedCadence && intervals.length > 0) {
      if (medInterval >= 345 && medInterval <= 385) {
        finalCadence = 'annual';
        avgCycleDays = Math.round(medInterval);
      } else if (medInterval >= 78 && medInterval <= 105) {
        finalCadence = 'quarterly';
        avgCycleDays = Math.round(medInterval);
      } else if (medInterval >= 6 && medInterval <= 8 && dailyEvents.length >= 3) {
        finalCadence = 'weekly';
        avgCycleDays = Math.round(medInterval);
      } else if (medInterval >= 20 && medInterval <= 45) {
        finalCadence = 'monthly';
        avgCycleDays = Math.round(medInterval);
      }
    }

    const reason: RecurringDetectionReason = hasManualRecurringFlag
      ? 'manual_flag'
      : detectedReason ?? 'subscription_category';

    const avgMonthlyAmountPln = computeNormalizedMonthlyEquivalent(
      avgRecent,
      finalCadence,
      avgCycleDays
    );
    const lastEvent = dailyEvents[dailyEvents.length - 1];
    const prevEvent =
      dailyEvents.length >= 2 ? dailyEvents[dailyEvents.length - 2] : null;
    const lastChargedDate = lastEvent.date;
    const sharesFixedMonthlyDom =
      finalCadence === 'monthly' &&
      prevEvent !== null &&
      prevEvent.date.slice(8, 10) === lastChargedDate.slice(8, 10);
    const estimatedNextDate = sharesFixedMonthlyDom
      ? addOneCalendarMonthClamped(lastChargedDate)
      : addDaysToDateString(lastChargedDate, avgCycleDays);

    const daysSinceLast = latestLedgerDate
      ? diffCalendarDays(lastChargedDate, latestLedgerDate)
      : 0;
    const isActiveSubscription =
      daysSinceLast <= getFreshnessWindowDays(finalCadence);

    const pEntry = periodMerchantMap.get(key);
    const periodNet = pEntry
      ? Math.max(0, Number((pEntry.grossPln - pEntry.offsetPln).toFixed(2)))
      : 0;

    recurringByKey.set(key, {
      merchantKey: key,
      merchantName: displayName,
      category: dominantCategory,
      cadence: finalCadence,
      avgMonthlyAmountPln,
      lastAmountPln: lastEvent.amount,
      lastChargedDate,
      estimatedNextDate,
      avgCycleDays,
      occurrencesCount: sortedAsc.length,
      isActiveSubscription,
      reason,
      periodSpendPln: periodNet,
    });
  }

  const recurringItems = Array.from(recurringByKey.values()).sort(
    (a, b) =>
      Number(b.isActiveSubscription) - Number(a.isActiveSubscription) ||
      b.avgMonthlyAmountPln - a.avgMonthlyAmountPln
  );

  const estimatedFixedMonthlyBaselinePln = Number(
    recurringItems
      .filter((r) => r.isActiveSubscription)
      .reduce((sum, r) => sum + r.avgMonthlyAmountPln, 0)
      .toFixed(2)
  );

  const periodTotalNetSpendPln = Number(
    (periodGrossTotal - periodOffsetTotal).toFixed(2)
  );
  const rawPeriodFixedPln = Array.from(recurringByKey.values()).reduce(
    (sum, item) => sum + item.periodSpendPln,
    0
  );
  const clampedPeriodNet = Math.max(0, periodTotalNetSpendPln);
  const periodFixedSpendPln = Number(
    Math.min(clampedPeriodNet, Math.max(0, rawPeriodFixedPln)).toFixed(2)
  );
  const periodDiscretionarySpendPln = Number(
    Math.max(0, clampedPeriodNet - periodFixedSpendPln).toFixed(2)
  );

  const fixedSharePct =
    clampedPeriodNet > 0
      ? Number(((periodFixedSpendPln / clampedPeriodNet) * 100).toFixed(1))
      : 0;
  const discretionarySharePct =
    clampedPeriodNet > 0
      ? Number((100 - fixedSharePct).toFixed(1))
      : 0;

  // Build Top Merchants ranked by net spend inside the selected period
  const positiveMerchantEntries = Array.from(periodMerchantMap.entries())
    .map(([key, entry]) => {
      let domCat: ExpenseCategory = 'Other';
      let best = -1;
      for (const [cat, cnt] of entry.categoryCounts.entries()) {
        if (cnt > best) {
          best = cnt;
          domCat = cat;
        }
      }
      const netSpendPln = Number((entry.grossPln - entry.offsetPln).toFixed(2));
      return {
        merchantKey: key,
        merchantName: entry.displayName,
        category: domCat,
        netSpendPln,
        grossSpendPln: Number(entry.grossPln.toFixed(2)),
        offsetPln: Number(entry.offsetPln.toFixed(2)),
        visitCount: entry.expenseVisits,
        avgTicketPln:
          entry.expenseVisits > 0
            ? Number((netSpendPln / entry.expenseVisits).toFixed(2))
            : 0,
        isRecurring: recurringByKey.has(key),
      };
    })
    .filter((m) => m.netSpendPln > 0 && m.visitCount > 0)
    .sort((a, b) => b.netSpendPln - a.netSpendPln || b.visitCount - a.visitCount);

  const positiveMerchantsSum = positiveMerchantEntries.reduce(
    (s, m) => s + m.netSpendPln,
    0
  );

  const topMerchants: TopMerchantItem[] = positiveMerchantEntries
    .slice(0, 12)
    .map((m) => ({
      ...m,
      shareOfTotalSpendPct:
        positiveMerchantsSum > 0
          ? Number(((m.netSpendPln / positiveMerchantsSum) * 100).toFixed(1))
          : 0,
    }));

  return {
    recurringItems,
    fixedVsDiscretionary: {
      estimatedFixedMonthlyBaselinePln,
      activeRecurringCount: recurringItems.filter((r) => r.isActiveSubscription)
        .length,
      periodTotalNetSpendPln,
      periodFixedSpendPln,
      periodDiscretionarySpendPln,
      fixedSharePct,
      discretionarySharePct,
    },
    topMerchants,
  };
}
