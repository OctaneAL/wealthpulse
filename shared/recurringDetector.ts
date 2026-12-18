import { addDaysToDateString, diffCalendarDays, isValidDateString } from './dates';
import { isPaymentGatewayName } from './pko';
import type { ExpenseCategory, PkoTransaction } from './schemas';

export type RecurringDetectionReason =
  | 'manual_flag'
  | 'subscription_category'
  | 'monthly_cadence';

export interface DetectedRecurringItem {
  merchantKey: string;
  merchantName: string;
  category: ExpenseCategory;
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

function normalizeMerchantKey(name: string): string {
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
 * so double-swipes on the same day don't distort monthly cadence detection.
 */
function collapseByBookingDate(
  txs: readonly Pick<PkoTransaction, 'bookingDate' | 'amount'>[]
): Array<{ date: string; amount: number }> {
  const byDate = new Map<string, number>();
  for (const tx of txs) {
    if (!isValidDateString(tx.bookingDate)) continue;
    const prev = byDate.get(tx.bookingDate) ?? 0;
    byDate.set(tx.bookingDate, prev + Math.abs(Number(tx.amount) || 0));
  }
  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, amount]) => ({ date, amount: Number(amount.toFixed(2)) }));
}

/**
 * Identifies recurring merchants / subscriptions across `allTransactions` and computes
 * Fixed Monthly Baseline vs Discretionary Spend + Top Merchants for `periodTransactions`.
 *
 * Qualification criteria:
 * 1. Explicit `tx.isRecurring === true`
 * 2. Dominant category === `'Subscriptions & Digital'` (excluding generic payment gateways)
 * 3. Monthly cadence heuristic: 2+ occurrences with ~23–38 day spacing between adjacent charges,
 *    <= 2 charges per calendar month (guards against frequent grocery/coffee shops), and similar amounts
 *    (relative spread <= 25% or absolute spread <= 15 PLN).
 */
export function analyzeRecurringAndMerchants(
  allTransactions: readonly Pick<
    PkoTransaction,
    | 'bookingDate'
    | 'amount'
    | 'direction'
    | 'category'
    | 'merchantName'
    | 'isExcluded'
    | 'isRecurring'
  >[],
  periodTransactions: readonly Pick<
    PkoTransaction,
    | 'bookingDate'
    | 'amount'
    | 'direction'
    | 'category'
    | 'merchantName'
    | 'isExcluded'
    | 'isRecurring'
  >[],
  referenceTodayStr?: string
): RecurringIntelligenceResult {
  // Determine latest reference date in ledger for "active subscription" freshness (within 65 days)
  let latestLedgerDate = referenceTodayStr && isValidDateString(referenceTodayStr)
    ? referenceTodayStr
    : null;
  for (const tx of allTransactions) {
    if (isValidDateString(tx.bookingDate)) {
      if (!latestLedgerDate || tx.bookingDate > latestLedgerDate) {
        latestLedgerDate = tx.bookingDate;
      }
    }
  }

  // Group all historical non-excluded expenses by normalized merchantName
  const historyGroups = new Map<
    string,
    Array<
      Pick<
        PkoTransaction,
        'bookingDate' | 'amount' | 'category' | 'merchantName' | 'isRecurring'
      >
    >
  >();

  for (const tx of allTransactions) {
    if (tx.isExcluded || tx.direction !== 'expense') continue;
    if (!isValidDateString(tx.bookingDate)) continue;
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
      a.bookingDate.localeCompare(b.bookingDate)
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

    const dailyEvents = collapseByBookingDate(sortedAsc);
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

    // Cadence heuristic: 2+ daily events, median interval ~23..38d, at least one ~23..38d step, similar amounts
    let matchesMonthlyCadence = false;
    let avgCycleDays = 30;

    if (!isGateway && dailyEvents.length >= 2 && maxChargesInSingleMonth <= 2) {
      const medInterval = median(intervals);
      const monthlySteps = intervals.filter((d) => d >= 23 && d <= 38);
      if (
        monthlySteps.length >= 1 &&
        medInterval >= 23 &&
        medInterval <= 38
      ) {
        // Check amount similarity across the last up to 4 occurrences
        const recentAmounts = dailyEvents.slice(-4).map((e) => e.amount);
        const avgRecent =
          recentAmounts.reduce((s, x) => s + x, 0) / recentAmounts.length;
        const minAmt = Math.min(...recentAmounts);
        const maxAmt = Math.max(...recentAmounts);
        const spread = maxAmt - minAmt;
        const relSpread = avgRecent > 0 ? spread / avgRecent : 1;

        if (relSpread <= 0.25 || spread <= 15) {
          matchesMonthlyCadence = true;
          avgCycleDays = Math.round(medInterval);
        }
      }
    } else if (intervals.length > 0) {
      const med = median(intervals);
      if (med >= 20 && med <= 45) {
        avgCycleDays = Math.round(med);
      }
    }

    const isSubCategory =
      !isGateway &&
      dominantCategory === 'Subscriptions & Digital' &&
      dailyEvents.length >= 2;

    if (!hasManualRecurringFlag && !isSubCategory && !matchesMonthlyCadence) {
      continue;
    }

    const reason: RecurringDetectionReason = hasManualRecurringFlag
      ? 'manual_flag'
      : matchesMonthlyCadence
        ? 'monthly_cadence'
        : 'subscription_category';

    // Average monthly cost from recent up to 4 billing events
    const recentEvents = dailyEvents.slice(-4);
    const avgEventAmt =
      recentEvents.reduce((s, e) => s + e.amount, 0) /
      Math.max(1, recentEvents.length);
    const avgMonthlyAmountPln = Number(avgEventAmt.toFixed(2));
    const lastEvent = dailyEvents[dailyEvents.length - 1];
    const lastChargedDate = lastEvent.date;
    const estimatedNextDate = addDaysToDateString(lastChargedDate, avgCycleDays);

    const daysSinceLast = latestLedgerDate
      ? diffCalendarDays(lastChargedDate, latestLedgerDate)
      : 0;
    const isActiveSubscription = daysSinceLast <= 65;

    const pEntry = periodMerchantMap.get(key);
    const periodNet = pEntry
      ? Math.max(0, Number((pEntry.grossPln - pEntry.offsetPln).toFixed(2)))
      : 0;

    recurringByKey.set(key, {
      merchantKey: key,
      merchantName: displayName,
      category: dominantCategory,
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
