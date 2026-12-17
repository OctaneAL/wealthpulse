import { describe, expect, it } from 'vitest';
import { analyzeRecurringAndMerchants } from '../shared/recurringDetector';
import type { Account, FxRates, PkoTransaction, Snapshot } from '../shared/schemas';
import {
  computeAdaptiveCashflowTrend,
  computeCategoryStackedMonthlySeries,
  computeLiquidRunway,
  computeMonthlyBurnCurve,
  computeMonthlySpendHeatmap,
  computeWealthSpendingBridge,
} from '../shared/spendingIntelligence';

const TEST_FX: FxRates = {
  USD: 1,
  PLN: 4.0,
  EUR: 0.92,
  UAH: 40.0,
};

function makeTx(
  overrides: Partial<PkoTransaction> & Pick<PkoTransaction, 'bookingDate' | 'amount'>
): PkoTransaction {
  const indicator =
    overrides.creditDebitIndicator ??
    (overrides.direction === 'income' || overrides.direction === 'offset'
      ? 'CRDT'
      : 'DBIT');
  const amt = Math.abs(overrides.amount);
  return {
    id: overrides.id ?? `pko_${overrides.bookingDate}_${Math.random().toString(36).slice(2, 7)}`,
    bookingDate: overrides.bookingDate,
    valueDate: overrides.valueDate ?? overrides.bookingDate,
    amount: amt,
    signedAmount: indicator === 'DBIT' ? -amt : amt,
    currency: 'PLN',
    creditDebitIndicator: indicator,
    direction: overrides.direction ?? (indicator === 'DBIT' ? 'expense' : 'income'),
    category: overrides.category ?? 'Groceries',
    merchantName: overrides.merchantName ?? 'Biedronka',
    rawCounterparty: overrides.rawCounterparty ?? null,
    rawRemittance: overrides.rawRemittance ?? 'Tytuł: Płatność kartą',
    counterpartyAccount: overrides.counterpartyAccount ?? null,
    balanceAfter: overrides.balanceAfter ?? null,
    isExcluded: overrides.isExcluded ?? false,
    isManualOverride: overrides.isManualOverride ?? false,
    isRecurring: overrides.isRecurring ?? false,
    aiConfidence: overrides.aiConfidence ?? 0.95,
    userNote: overrides.userNote ?? null,
    syncedAt: overrides.syncedAt ?? '2026-12-13T10:00:00.000Z',
  };
}

describe('Milestone 3 — Monthly Pace ("Burn Curve") Math', () => {
  it('computes day-of-month cumulative net spend, 3-month historical average curve, EOM projection & pace delta', () => {
    const txs: PkoTransaction[] = [
      // Sep 2026: Day 1 = 300, Day 10 = 600, Day 20 = 300 (total 1200)
      makeTx({ bookingDate: '2026-09-01', amount: 300, category: 'Groceries' }),
      makeTx({ bookingDate: '2026-09-10', amount: 600, category: 'Dining & Coffee' }),
      makeTx({ bookingDate: '2026-09-20', amount: 300, category: 'Shopping & Gear' }),

      // Oct 2026: Day 1 = 300, Day 10 = 900, Day 25 = 600 (total 1800)
      makeTx({ bookingDate: '2026-10-01', amount: 300, category: 'Groceries' }),
      makeTx({ bookingDate: '2026-10-10', amount: 900, category: 'Housing & Utilities' }),
      makeTx({ bookingDate: '2026-10-25', amount: 600, category: 'Shopping & Gear' }),

      // Nov 2026: Day 1 = 300, Day 10 = 300, Day 28 = 900 (total 1500)
      makeTx({ bookingDate: '2026-11-01', amount: 300, category: 'Groceries' }),
      makeTx({ bookingDate: '2026-11-10', amount: 300, category: 'Transport & Fuel' }),
      makeTx({ bookingDate: '2026-11-28', amount: 900, category: 'Entertainment & Travel' }),

      // Dec 2026 (in progress on Dec 10):
      // Day 2: 200 expense
      // Day 5: 300 Dining expense + 100 BLIK friend-split offset (= +200 net)
      // Day 6: 2000 excluded own savings transfer (ignored!)
      // Cumulative at Day 10 = 400 PLN (vs 3M historical avg at Day 10: (900 + 1200 + 600)/3 = 900 PLN)
      makeTx({ bookingDate: '2026-12-02', amount: 200, category: 'Groceries' }),
      makeTx({ bookingDate: '2026-12-05', amount: 300, category: 'Dining & Coffee' }),
      makeTx({
        bookingDate: '2026-12-05',
        amount: 100,
        direction: 'offset',
        category: 'Dining & Coffee',
      }),
      makeTx({
        bookingDate: '2026-12-06',
        amount: 2000,
        direction: 'transfer',
        category: 'Internal / Transfer',
        isExcluded: true,
      }),
    ];

    const curve = computeMonthlyBurnCurve(txs, '2026-12', '2026-12-10');

    expect(curve.daysInMonth).toBe(31);
    expect(curve.isInProgressMonth).toBe(true);
    expect(curve.cutoffDay).toBe(10);
    expect(curve.priorMonthsUsed).toEqual(['2026-09', '2026-10', '2026-11']);

    expect(curve.currentCumulativePln).toBe(400);
    expect(curve.historicalComparisonAtCutoffPln).toBe(900);
    expect(curve.paceDeltaPln).toBe(-500);
    expect(curve.paceStatus).toBe('below_usual');

    // Daily pace = 400 PLN / 10 days = 40 PLN/day -> Day 31 projected = 400 + 40 * 21 = 1240 PLN
    expect(curve.projectedEndOfMonthPln).toBe(1240);
    expect(curve.historicalEndOfMonthAvgPln).toBe(1500); // (1200 + 1800 + 1500) / 3

    // Future days after Dec 10 have null actualCumulativePln and non-null projectedCumulativePln
    const day10 = curve.points[9];
    const day11 = curve.points[10];
    expect(day10.day).toBe(10);
    expect(day10.actualCumulativePln).toBe(400);
    expect(day10.projectedCumulativePln).toBe(400);
    expect(day11.actualCumulativePln).toBeNull();
    expect(day11.projectedCumulativePln).toBe(440);
  });

  it('never drops backwards after day 25 when a large refund or roommate split arrives late in a prior month, and supports 3M / 6M / All lookbacks', () => {
    const txs: PkoTransaction[] = [
      // 7 prior months (May..Nov 2026)
      makeTx({ bookingDate: '2026-05-03', amount: 1000 }),
      makeTx({ bookingDate: '2026-06-03', amount: 1000 }),
      makeTx({ bookingDate: '2026-07-03', amount: 1000 }),
      makeTx({ bookingDate: '2026-08-03', amount: 1000 }),
      makeTx({ bookingDate: '2026-09-03', amount: 1000 }),
      makeTx({ bookingDate: '2026-10-03', amount: 1000 }),
      // Nov 2026: Paid 3,800 PLN rent on Nov 5, groceries 200 PLN on Nov 15,
      // then received +1,900 PLN roommate rent-split offset on Nov 26!
      makeTx({ bookingDate: '2026-11-05', amount: 3800, category: 'Housing & Utilities' }),
      makeTx({ bookingDate: '2026-11-15', amount: 200, category: 'Groceries' }),
      makeTx({
        bookingDate: '2026-11-26',
        amount: 1900,
        direction: 'offset',
        category: 'Housing & Utilities',
      }),
      // Dec 2026
      makeTx({ bookingDate: '2026-12-04', amount: 500 }),
    ];

    const curve6m = computeMonthlyBurnCurve(txs, '2026-12', '2026-12-17');
    const curve3m = computeMonthlyBurnCurve(txs, '2026-12', '2026-12-17', 3);
    const curveAll = computeMonthlyBurnCurve(txs, '2026-12', '2026-12-17', 'all');

    // Default lookback is 6 prior months (Jun..Nov)
    expect(curve6m.priorMonthsUsed).toHaveLength(6);
    expect(curve3m.priorMonthsUsed).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(curveAll.priorMonthsUsed).toHaveLength(7);

    // Historical average curve MUST be strictly monotonically non-decreasing across all 31 days (no drop on Day 26!)
    for (let i = 1; i < curve3m.points.length; i++) {
      const prev = curve3m.points[i - 1].historicalAvgCumulativePln!;
      const curr = curve3m.points[i].historicalAvgCumulativePln!;
      expect(curr).toBeGreaterThanOrEqual(prev);
    }

    // End-of-month historical average still equals exact net total: (1000 + 1000 + (4000 - 1900)) / 3 = 4100 / 3 = 1366.67
    expect(curve3m.historicalEndOfMonthAvgPln).toBe(1366.67);
  });
});

describe('Milestone 3 — Recurring & Subscriptions Detector + Top Merchants', () => {
  it('detects ~30d cadence charges and subscriptions while rejecting high-frequency grocery stores', () => {
    const allTxs: PkoTransaction[] = [
      // 1. Zdrofit Gym: 3 monthly occurrences ~30 days apart (~159 PLN) under Health & Fitness
      makeTx({
        bookingDate: '2026-10-05',
        amount: 159,
        merchantName: 'Zdrofit',
        category: 'Health & Fitness',
      }),
      makeTx({
        bookingDate: '2026-11-05',
        amount: 159,
        merchantName: 'Zdrofit',
        category: 'Health & Fitness',
      }),
      makeTx({
        bookingDate: '2026-12-05',
        amount: 159,
        merchantName: 'Zdrofit',
        category: 'Health & Fitness',
      }),

      // 2. Netflix: Subscriptions & Digital category
      makeTx({
        bookingDate: '2026-11-12',
        amount: 60,
        merchantName: 'Netflix',
        category: 'Subscriptions & Digital',
      }),
      makeTx({
        bookingDate: '2026-12-12',
        amount: 60,
        merchantName: 'Netflix',
        category: 'Subscriptions & Digital',
      }),

      // 3. Rent: Manual isRecurring flag
      makeTx({
        bookingDate: '2026-12-01',
        amount: 3200,
        merchantName: 'Wspólnota Mieszkaniowa',
        category: 'Housing & Utilities',
        isRecurring: true,
      }),

      // 4. Biedronka: High-frequency grocery store (6 visits inside Dec) — MUST NOT be flagged as recurring!
      makeTx({ bookingDate: '2026-11-10', amount: 85, merchantName: 'Biedronka' }),
      makeTx({ bookingDate: '2026-12-02', amount: 90, merchantName: 'Biedronka' }),
      makeTx({ bookingDate: '2026-12-04', amount: 88, merchantName: 'Biedronka' }),
      makeTx({ bookingDate: '2026-12-07', amount: 92, merchantName: 'Biedronka' }),
      makeTx({ bookingDate: '2026-12-10', amount: 86, merchantName: 'Biedronka' }),

      // 5. Restaurant with BLIK friend split offset in Dec (300 - 150 = 150 net)
      makeTx({
        bookingDate: '2026-12-08',
        amount: 300,
        merchantName: 'Pizzeria Napoli',
        category: 'Dining & Coffee',
      }),
      makeTx({
        bookingDate: '2026-12-08',
        amount: 150,
        direction: 'offset',
        merchantName: 'Pizzeria Napoli',
        category: 'Dining & Coffee',
      }),
    ];

    const decTxs = allTxs.filter((t) => t.bookingDate.startsWith('2026-12'));
    const res = analyzeRecurringAndMerchants(allTxs, decTxs, '2026-12-13');

    const recurringNames = res.recurringItems.map((r) => r.merchantName);
    expect(recurringNames).toContain('Wspólnota Mieszkaniowa');
    expect(recurringNames).toContain('Zdrofit');
    expect(recurringNames).toContain('Netflix');
    expect(recurringNames).not.toContain('Biedronka');

    const zdrofit = res.recurringItems.find((r) => r.merchantName === 'Zdrofit')!;
    expect(zdrofit.reason).toBe('monthly_cadence');
    expect(zdrofit.avgMonthlyAmountPln).toBe(159);
    expect(zdrofit.estimatedNextDate).toBe('2027-01-05');

    // Fixed Monthly Baseline = 3200 + 159 + 60 = 3419 PLN/mo
    expect(res.fixedVsDiscretionary.estimatedFixedMonthlyBaselinePln).toBe(3419);

    // December total net spend = 3200 (Rent) + 159 (Zdrofit) + 60 (Netflix) + 356 (Biedronka) + 150 (Pizzeria net) = 3925
    expect(res.fixedVsDiscretionary.periodTotalNetSpendPln).toBe(3925);
    expect(res.fixedVsDiscretionary.periodFixedSpendPln).toBe(3419);
    expect(res.fixedVsDiscretionary.periodDiscretionarySpendPln).toBe(506);

    // Top Merchants nets Pizzeria Napoli to 150 PLN and ranks Wspólnota Mieszkaniowa #1
    expect(res.topMerchants[0].merchantName).toBe('Wspólnota Mieszkaniowa');
    const pizzeria = res.topMerchants.find((m) => m.merchantName === 'Pizzeria Napoli')!;
    expect(pizzeria.netSpendPln).toBe(150);
    expect(pizzeria.offsetPln).toBe(150);
  });
});

describe('Milestone 3 — Heatmap, Adaptive Cashflow & Category Stacked Monthly Series', () => {
  it('counts zero-spend days only across lived tracked days and switches daily/monthly cashflow adaptively', () => {
    const txs: PkoTransaction[] = [
      makeTx({ bookingDate: '2026-12-01', amount: 120, category: 'Groceries' }),
      makeTx({ bookingDate: '2026-12-04', amount: 80, category: 'Dining & Coffee' }),
      makeTx({
        bookingDate: '2026-12-05',
        amount: 10000,
        direction: 'income',
        category: 'Salary & Income',
      }),
    ];

    // On Dec 05 (5 tracked days: Dec 1..5): spending occurred on Dec 1 & Dec 4 -> 3 zero-spend days (Dec 2, 3, 5)
    const heatmap = computeMonthlySpendHeatmap(txs, '2026-12', '2026-12-05');
    expect(heatmap.trackedDaysCount).toBe(5);
    expect(heatmap.zeroSpendDaysCount).toBe(3);
    expect(heatmap.cells[10].isFuture).toBe(true); // Dec 11 is future -> not counted as zero-spend

    // <= 35 days -> daily granularity
    const dailyTrend = computeAdaptiveCashflowTrend(txs, '2026-12-01', '2026-12-31');
    expect(dailyTrend.granularity).toBe('day');
    expect(dailyTrend.points).toHaveLength(31);

    // > 35 days -> monthly granularity
    const monthlyTrend = computeAdaptiveCashflowTrend(txs, '2026-10-01', '2026-12-31');
    expect(monthlyTrend.granularity).toBe('month');
    expect(monthlyTrend.points).toHaveLength(1);
    expect(monthlyTrend.points[0].netCashflowPln).toBe(9800);

    // Stacked monthly series nets category offsets
    const stacked = computeCategoryStackedMonthlySeries([
      ...txs,
      makeTx({
        bookingDate: '2026-12-04',
        amount: 30,
        direction: 'offset',
        category: 'Dining & Coffee',
      }),
    ]);
    expect(stacked.rows).toHaveLength(1);
    expect(stacked.rows[0].byCategoryPln['Groceries']).toBe(120);
    expect(stacked.rows[0].byCategoryPln['Dining & Coffee']).toBe(50);
    expect(stacked.rows[0].totalNetSpendingPln).toBe(170);

    // 6-stop heatmap gamma: 1 PLN and 12 PLN micro-spends stay at intensity 1 (calm green-teal), NOT high/peak!
    const microHeatmap = computeMonthlySpendHeatmap(
      [
        makeTx({ bookingDate: '2026-12-01', amount: 1, category: 'Transport & Fuel' }),
        makeTx({ bookingDate: '2026-12-02', amount: 12, category: 'Dining & Coffee' }),
      ],
      '2026-12',
      '2026-12-03'
    );
    expect(microHeatmap.cells[0].intensity).toBe(1); // Dec 1 (1 PLN) -> Minimal teal
    expect(microHeatmap.cells[1].intensity).toBe(1); // Dec 2 (12 PLN) -> Minimal teal
    expect(microHeatmap.cells[2].intensity).toBe(0); // Dec 3 (0 PLN) -> Zero emerald
  });
});

describe('Milestone 3 — Cross-Wealth Liquid Runway & Wealth ↔ Spending Reconciliation Bridge', () => {
  it('computes Liquid Runway accurately in PLN & USD and guards <30d or empty PKO history', () => {
    // Empty history -> hasEnoughHistory = false
    const emptyRes = computeLiquidRunway({
      liquidPillarBase: 50000,
      baseCurrency: 'PLN',
      latestRates: TEST_FX,
      pkoTransactions: [],
      todayStr: '2026-12-13',
    });
    expect(emptyRes.hasEnoughHistory).toBe(false);
    expect(emptyRes.runwayMonths).toBeNull();

    // Only 10 days of history -> hasEnoughHistory = false
    const shortRes = computeLiquidRunway({
      liquidPillarBase: 50000,
      baseCurrency: 'PLN',
      latestRates: TEST_FX,
      pkoTransactions: [makeTx({ bookingDate: '2026-12-05', amount: 400 })],
      todayStr: '2026-12-13',
    });
    expect(shortRes.hasEnoughHistory).toBe(false);
    expect(shortRes.historySpanDays).toBe(9);

    // Full 60-day window (2026-10-15 .. 2026-12-13 inclusive = 60 days):
    // Net spend = 8000 PLN - 2000 offset = 6000 PLN -> 100 PLN/day -> 3043.75 PLN/month
    const history60d: PkoTransaction[] = [
      makeTx({ bookingDate: '2026-10-15', amount: 4000, category: 'Housing & Utilities' }),
      makeTx({ bookingDate: '2026-11-15', amount: 4000, category: 'Groceries' }),
      makeTx({
        bookingDate: '2026-11-20',
        amount: 2000,
        direction: 'offset',
        category: 'Housing & Utilities',
      }),
    ];

    const plnRunway = computeLiquidRunway({
      liquidPillarBase: 30437.5,
      baseCurrency: 'PLN',
      latestRates: TEST_FX,
      pkoTransactions: history60d,
      todayStr: '2026-12-13',
    });
    expect(plnRunway.hasEnoughHistory).toBe(true);
    expect(plnRunway.windowDays).toBe(60);
    expect(plnRunway.avgMonthlyBurnPln).toBe(3043.75);
    expect(plnRunway.runwayMonths).toBe(10.0);

    // Same burn evaluated when user switches baseCurrency to USD (1 USD = 4.0 PLN)
    // Liquid = $7,609.38, Monthly Burn = 3043.75 / 4 = $760.94 -> 10.0 months runway!
    const usdRunway = computeLiquidRunway({
      liquidPillarBase: 7609.38,
      baseCurrency: 'USD',
      latestRates: TEST_FX,
      pkoTransactions: history60d,
      todayStr: '2026-12-13',
    });
    expect(usdRunway.hasEnoughHistory).toBe(true);
    expect(usdRunway.avgMonthlyBurnBase).toBe(760.94);
    expect(usdRunway.runwayMonths).toBe(10.0);
  });

  it('reconciles PKO Net Cashflow vs FX-adjusted Real Net Worth Growth and handles <2 snapshots / 0 PKO txs gracefully', () => {
    const accounts: Account[] = [
      {
        id: 'acc_pko',
        name: 'PKO Konto',
        type: 'bank',
        pillar: 'liquid',
        currency: 'PLN',
        color: '#38bdf8',
        isPkoLinked: true,
        isArchived: false,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'acc_ibkr',
        name: 'Interactive Brokers',
        type: 'investment',
        pillar: 'investment',
        currency: 'USD',
        color: '#fbbf24',
        isPkoLinked: false,
        isArchived: false,
        sortOrder: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    // Nov 1: PKO = 10,000 PLN; IBKR = $10,000 @ 4.00 PLN/USD (= 40,000 PLN) -> Total = 50,000 PLN
    const snapStart: Snapshot = {
      id: '2026-11-01',
      date: '2026-11-01',
      note: null,
      debtsTotalBase: null,
      baseCurrency: 'PLN',
      fxRates: { USD: 1, PLN: 4.0, EUR: 0.92, UAH: 40 },
      balances: { acc_pko: 10000, acc_ibkr: 10000 },
      createdAt: '2026-11-01T12:00:00.000Z',
    };

    // Nov 30:
    // - PKO grew by +5,000 PLN (15,000 PLN)
    // - IBKR grew by +$500 market gain ($10,500), AND USD rose from 4.00 -> 4.20 PLN!
    //   * Real growth at prev FX (4.00): +5,000 PLN + ($500 * 4.00 = +2,000 PLN) = +7,000 PLN
    //   * FX impact: $10,500 * (4.20 - 4.00) = +2,100 PLN
    const snapEnd: Snapshot = {
      id: '2026-11-30',
      date: '2026-11-30',
      note: 'End of Nov',
      debtsTotalBase: null,
      baseCurrency: 'PLN',
      fxRates: { USD: 1, PLN: 4.2, EUR: 0.92, UAH: 40 },
      balances: { acc_pko: 15000, acc_ibkr: 10500 },
      createdAt: '2026-11-30T12:00:00.000Z',
    };

    const novPkoTxs: PkoTransaction[] = [
      makeTx({
        bookingDate: '2026-11-10',
        amount: 12000,
        direction: 'income',
        category: 'Salary & Income',
      }),
      makeTx({
        bookingDate: '2026-11-15',
        amount: 7200,
        direction: 'expense',
        category: 'Housing & Utilities',
      }),
      makeTx({
        bookingDate: '2026-11-16',
        amount: 200,
        direction: 'offset',
        category: 'Housing & Utilities',
      }),
    ];

    // Graceful empty state #1: 0 PKO transactions
    const noPko = computeWealthSpendingBridge({
      monthKey: '2026-11',
      snapshots: [snapStart, snapEnd],
      accounts,
      pkoTransactions: [],
      baseCurrency: 'PLN',
      latestRates: TEST_FX,
    });
    expect(noPko.available).toBe(false);

    // Graceful empty state #2: < 2 snapshots
    const oneSnap = computeWealthSpendingBridge({
      monthKey: '2026-11',
      snapshots: [snapStart],
      accounts,
      pkoTransactions: novPkoTxs,
      baseCurrency: 'PLN',
      latestRates: TEST_FX,
    });
    expect(oneSnap.available).toBe(false);

    // Full reconciliation for Nov 2026:
    // PKO Net Cashflow = 12,000 - (7,200 - 200) = +5,000 PLN
    // Real Net Worth Growth (FX-stripped) = +7,000 PLN (excluding +2,100 PLN FX impact)
    // Non-PKO / Market Delta = 7,000 - 5,000 = +2,000 PLN (exact IBKR market return!)
    const bridge = computeWealthSpendingBridge({
      monthKey: '2026-11',
      snapshots: [snapStart, snapEnd],
      accounts,
      pkoTransactions: novPkoTxs,
      baseCurrency: 'PLN',
      latestRates: TEST_FX,
    });

    expect(bridge.available).toBe(true);
    expect(bridge.pkoRealIncomeBase).toBe(12000);
    expect(bridge.pkoRealNetSpendingBase).toBe(7000);
    expect(bridge.pkoNetCashflowBase).toBe(5000);
    expect(bridge.realNetWorthGrowthBase).toBe(7000);
    expect(bridge.fxImpactBase).toBe(2100);
    expect(bridge.nonPkoDeltaBase).toBe(2000);
    expect(bridge.explanation).toContain('grew above PKO cashflow');
  });
});
