import { describe, expect, it } from 'vitest';
import {
  buildMonthlyVelocitySeries,
  buildTimelineSeries,
  computeTrailingRealMonthlyVelocity,
} from '../shared/analytics';
import {
  computeExpenseCashflowKpis,
  extractAvailableExpensePeriods,
  filterTransactionsByDateRange,
  getEffectiveTxDate,
} from '../shared/pko';
import { analyzeRecurringAndMerchants } from '../shared/recurringDetector';
import type {
  Account,
  FxRates,
  Milestone,
  PkoTransaction,
  Snapshot,
} from '../shared/schemas';
import {
  computeCategoryStackedMonthlySeries,
  computeLiquidRunway,
  computeMonthlyBurnCurve,
  computeMonthlySpendHeatmap,
  computeWealthSpendingBridge,
} from '../shared/spendingIntelligence';
import { computeDeterministicMilestoneAnalysis } from '../server/src/milestones-ai';

const BASE_FX: FxRates = {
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
    signedAmount: overrides.signedAmount ?? (indicator === 'DBIT' ? -amt : amt),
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
    syncedAt: overrides.syncedAt ?? '2026-12-29T10:00:00.000Z',
  };
}

describe('Phase 1 — Effective Purchase Date vs Booking Date Analytics Basis', () => {
  it('places Friday/Saturday card purchases booked on Monday into their true purchase day & month by default, with toggle back to booking', () => {
    const fridayLateJanCardSwipe = makeTx({
      bookingDate: '2026-02-02', // Monday settlement in Feb!
      valueDate: '2026-02-02',
      amount: 185,
      category: 'Dining & Coffee',
      merchantName: 'Restauracja Warszawa',
      rawRemittance:
        'Lokalizacja: Kraj: POLSKA Miasto: WARSZAWA Adres: RESTAURACJA Tytuł: 00049 Płatność kartą 30.01.2026',
    });

    expect(getEffectiveTxDate(fridayLateJanCardSwipe, 'purchase')).toBe('2026-01-30');
    expect(getEffectiveTxDate(fridayLateJanCardSwipe, 'booking')).toBe('2026-02-02');

    // Period extraction & range filter keep Jan 30 purchase inside January under default 'purchase' basis
    const periodsPurchase = extractAvailableExpensePeriods([fridayLateJanCardSwipe]);
    expect(periodsPurchase.months.map((m) => m.key)).toEqual(['2026-01']);

    const periodsBooking = extractAvailableExpensePeriods([fridayLateJanCardSwipe], 'booking');
    expect(periodsBooking.months.map((m) => m.key)).toEqual(['2026-02']);

    expect(
      filterTransactionsByDateRange([fridayLateJanCardSwipe], '2026-01-01', '2026-01-31')
    ).toHaveLength(1);
    expect(
      filterTransactionsByDateRange(
        [fridayLateJanCardSwipe],
        '2026-01-01',
        '2026-01-31',
        'booking'
      )
    ).toHaveLength(0);

    // Calendar Heatmap: Jan 30 gets 185 PLN; Feb 2 is zero-spend under 'purchase' basis
    const janHeatmap = computeMonthlySpendHeatmap(
      [fridayLateJanCardSwipe],
      '2026-01',
      '2026-02-05'
    );
    expect(janHeatmap.cells[29].date).toBe('2026-01-30');
    expect(janHeatmap.cells[29].netSpendPln).toBe(185);

    const febHeatmapPurchase = computeMonthlySpendHeatmap(
      [fridayLateJanCardSwipe],
      '2026-02',
      '2026-02-05',
      { dateBasis: 'purchase' }
    );
    expect(febHeatmapPurchase.cells[1].date).toBe('2026-02-02');
    expect(febHeatmapPurchase.cells[1].netSpendPln).toBe(0);

    const febHeatmapBooking = computeMonthlySpendHeatmap(
      [fridayLateJanCardSwipe],
      '2026-02',
      '2026-02-05',
      { dateBasis: 'booking' }
    );
    expect(febHeatmapBooking.cells[1].netSpendPln).toBe(185);
  });
});

describe('Phase 1 — Fixed-Bill-Aware Burn Curve, Multi-Cadence Subscriptions & Partial-Backfill Guards', () => {
  it('does not extrapolate Day-2 rent 15x across the month and schedules unpaid active monthly subscriptions on their expected billing day', () => {
    const txs: PkoTransaction[] = [
      // Prior months: Oct & Nov each had 4,000 PLN Rent on Day 2, 200 PLN Gym on Day 18, and ~1,500 PLN groceries
      makeTx({
        bookingDate: '2026-10-02',
        amount: 4000,
        merchantName: 'Wspólnota Mieszkaniowa',
        category: 'Housing & Utilities',
      }),
      makeTx({
        bookingDate: '2026-10-12',
        amount: 1500,
        merchantName: 'Lidl',
        category: 'Groceries',
      }),
      makeTx({
        bookingDate: '2026-10-18',
        amount: 200,
        merchantName: 'Zdrofit',
        category: 'Health & Fitness',
      }),
      makeTx({
        bookingDate: '2026-11-02',
        amount: 4000,
        merchantName: 'Wspólnota Mieszkaniowa',
        category: 'Housing & Utilities',
      }),
      makeTx({
        bookingDate: '2026-11-14',
        amount: 1550,
        merchantName: 'Lidl',
        category: 'Groceries',
      }),
      makeTx({
        bookingDate: '2026-11-18',
        amount: 200,
        merchantName: 'Zdrofit',
        category: 'Health & Fitness',
      }),

      // Dec 2026 in progress on Dec 03: Paid 4,000 PLN rent on Dec 2 + 150 PLN groceries on Dec 3
      // Old naive linear extrapolation predicted: (4,150 / 3) * 31 = 42,883 PLN!
      makeTx({
        bookingDate: '2026-12-02',
        amount: 4000,
        merchantName: 'Wspólnota Mieszkaniowa',
        category: 'Housing & Utilities',
      }),
      makeTx({
        bookingDate: '2026-12-03',
        amount: 150,
        merchantName: 'Biedronka',
        category: 'Groceries',
      }),
    ];

    const curve = computeMonthlyBurnCurve(txs, '2026-12', '2026-12-03');
    expect(curve.currentCumulativePln).toBe(4150);
    expect(curve.fixedPaidPln).toBe(4000);
    expect(curve.projectedUpcomingFixedPln).toBe(200); // Zdrofit expected ~Dec 18!

    // Realistic EOM projection (~5,750 PLN), nowhere near the old broken 42,883 PLN explosion
    expect(curve.projectedEndOfMonthPln).toBeGreaterThan(5000);
    expect(curve.projectedEndOfMonthPln).toBeLessThan(6500);

    // Zdrofit's 200 PLN step lands on its expected mid-month billing date (Dec 18)
    const jumpOnDay18 =
      curve.points[17].projectedCumulativePln! -
      curve.points[16].projectedCumulativePln!;
    expect(jumpOnDay18).toBeCloseTo(200 + curve.discretionaryDailyPacePln, 1);
  });

  it('rejects random one-off digital store purchases while normalizing annual, quarterly, and weekly recurring charges to monthly baseline', () => {
    const txs: PkoTransaction[] = [
      // False-positive trap: 2 Steam purchases 4 days apart with wildly different amounts -> MUST BE REJECTED
      makeTx({
        bookingDate: '2026-12-02',
        amount: 39,
        merchantName: 'Steam Games',
        category: 'Subscriptions & Digital',
      }),
      makeTx({
        bookingDate: '2026-12-06',
        amount: 259,
        merchantName: 'Steam Games',
        category: 'Subscriptions & Digital',
      }),

      // Annual subscription: 600 PLN/yr -> 50.00 PLN/mo (stays active 200 days after last renewal!)
      makeTx({
        bookingDate: '2025-06-10',
        amount: 600,
        merchantName: 'JetBrains Annual',
        category: 'Subscriptions & Digital',
      }),
      makeTx({
        bookingDate: '2026-06-10',
        amount: 600,
        merchantName: 'JetBrains Annual',
        category: 'Subscriptions & Digital',
      }),

      // Quarterly bill: 300 PLN every ~91d -> 100.00 PLN/mo
      makeTx({
        bookingDate: '2026-06-15',
        amount: 300,
        merchantName: 'Kwartalny Serwis',
        category: 'Housing & Utilities',
      }),
      makeTx({
        bookingDate: '2026-09-15',
        amount: 300,
        merchantName: 'Kwartalny Serwis',
        category: 'Housing & Utilities',
      }),
      makeTx({
        bookingDate: '2026-12-15',
        amount: 300,
        merchantName: 'Kwartalny Serwis',
        category: 'Housing & Utilities',
      }),

      // Weekly recurring class: 100 PLN every 7 days (4 occurrences) -> 100 * (30.4375 / 7) = 434.82 PLN/mo
      makeTx({
        bookingDate: '2026-12-01',
        amount: 100,
        merchantName: 'Weekly Swim Coach',
        category: 'Health & Fitness',
      }),
      makeTx({
        bookingDate: '2026-12-08',
        amount: 100,
        merchantName: 'Weekly Swim Coach',
        category: 'Health & Fitness',
      }),
      makeTx({
        bookingDate: '2026-12-15',
        amount: 100,
        merchantName: 'Weekly Swim Coach',
        category: 'Health & Fitness',
      }),
      makeTx({
        bookingDate: '2026-12-22',
        amount: 100,
        merchantName: 'Weekly Swim Coach',
        category: 'Health & Fitness',
      }),
    ];

    const res = analyzeRecurringAndMerchants(txs, txs, '2026-12-28');
    const byName = new Map(res.recurringItems.map((r) => [r.merchantName, r]));

    expect(byName.has('Steam Games')).toBe(false);

    const annual = byName.get('JetBrains Annual')!;
    expect(annual.cadence).toBe('annual');
    expect(annual.isActiveSubscription).toBe(true);
    expect(annual.avgMonthlyAmountPln).toBe(50);

    const quarterly = byName.get('Kwartalny Serwis')!;
    expect(quarterly.cadence).toBe('quarterly');
    expect(quarterly.avgMonthlyAmountPln).toBe(100);

    const weekly = byName.get('Weekly Swim Coach')!;
    expect(weekly.cadence).toBe('weekly');
    expect(weekly.avgMonthlyAmountPln).toBe(434.82);

    // Fixed monthly baseline = 50 + 100 + 434.82 = 584.82 PLN/mo (NOT 600 + 300 + 100 + 149!)
    expect(res.fixedVsDiscretionary.estimatedFixedMonthlyBaselinePln).toBe(584.82);
  });

  it('suppresses fake +800% spendingDeltaPct when prior period was a partial mid-month backfill and reconciles cross-category refund totals', () => {
    const octTxs = [makeTx({ bookingDate: '2026-10-12', amount: 4500 })];
    const partialSepTxs = [makeTx({ bookingDate: '2026-09-27', amount: 400 })];

    const partialKpis = computeExpenseCashflowKpis(octTxs, 31, partialSepTxs, {
      prevDateFrom: '2026-09-01',
      minAvailableDate: '2026-09-26', // Backfill started Sept 26 (25 days missing in Sept!)
    });
    expect(partialKpis.isPrevPeriodIncomplete).toBe(true);
    expect(partialKpis.spendingDeltaPct).toBeNull();

    const fullKpis = computeExpenseCashflowKpis(octTxs, 31, partialSepTxs, {
      prevDateFrom: '2026-09-01',
      minAvailableDate: '2026-09-02', // Full September synced (Sept 1 was just a 0-spend day)
    });
    expect(fullKpis.isPrevPeriodIncomplete).toBe(false);
    expect(fullKpis.spendingDeltaPct).toBe(1025);

    // Cross-category net credit reconciliation:
    // Groceries = +1,000 PLN; Shopping & Gear = 100 PLN purchase - 300 PLN prior-month jacket refund = -200 PLN
    // Month Real Net Spending MUST equal 800 PLN (not 1,000 PLN!)
    const crossCatTxs: PkoTransaction[] = [
      makeTx({ bookingDate: '2026-12-05', amount: 1000, category: 'Groceries' }),
      makeTx({ bookingDate: '2026-12-10', amount: 100, category: 'Shopping & Gear' }),
      makeTx({
        bookingDate: '2026-12-14',
        amount: 300,
        direction: 'offset',
        category: 'Shopping & Gear',
      }),
    ];
    const stacked = computeCategoryStackedMonthlySeries(crossCatTxs);
    const kpiCheck = computeExpenseCashflowKpis(crossCatTxs, 31);
    expect(stacked.rows[0].totalNetSpendingPln).toBe(800);
    expect(stacked.rows[0].totalNetSpendingPln).toBe(kpiCheck.realNetSpending);
    expect(stacked.rows[0].netCategoryCreditPln).toBe(200);
  });
});

describe('Phase 1 — Stale-Sync Runway, Exact Snapshot-Interval Bridge & Time-Weighted FX-Neutral Wealth Math', () => {
  it('caps Liquid Runway windowEnd at lastSyncAt so unsynced weeks never inflate runway, and computes Essential Runway', () => {
    const txs: PkoTransaction[] = [
      makeTx({ bookingDate: '2026-10-01', amount: 3000, category: 'Housing & Utilities' }),
      makeTx({ bookingDate: '2026-10-20', amount: 1500, category: 'Entertainment & Travel' }),
      makeTx({ bookingDate: '2026-11-01', amount: 3000, category: 'Housing & Utilities' }),
      makeTx({ bookingDate: '2026-11-18', amount: 1500, category: 'Dining & Coffee' }),
    ];

    // User last synced on Nov 20 (51-day synced span Oct 1..Nov 20), but today is Dec 15 (25 unsynced days!)
    const staleSyncRunway = computeLiquidRunway({
      liquidPillarBase: 54000,
      baseCurrency: 'PLN',
      latestRates: BASE_FX,
      pkoTransactions: txs,
      todayStr: '2026-12-15',
      lastSyncAt: '2026-11-20T05:30:00.000Z',
    });

    expect(staleSyncRunway.windowEnd).toBe('2026-11-20');
    expect(staleSyncRunway.windowDays).toBe(51);
    // Essential spend (6,000 Housing) < Total spend (9,000) -> Essential Runway > Total Runway!
    expect(staleSyncRunway.essentialRunwayMonths!).toBeGreaterThan(
      staleSyncRunway.runwayMonths!
    );
  });

  it('aligns WealthSpendingBridge strictly to (startSnap.date, endSnap.date] and separates transfers, holds & market returns', () => {
    const accounts: Account[] = [
      {
        id: 'acc_pko',
        name: 'PKO Main',
        type: 'bank',
        pillar: 'liquid',
        currency: 'PLN',
        color: '#38bdf8',
        isPkoLinked: true,
        isArchived: false,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'acc_xtb',
        name: 'XTB Brokerage',
        type: 'investment',
        pillar: 'investment',
        currency: 'PLN',
        color: '#fbbf24',
        isPkoLinked: false,
        isArchived: false,
        sortOrder: 1,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];

    // User took snapshots mid-month: Oct 25 -> Nov 20 (BEFORE Nov 28 salary!)
    // Between Oct 25 and Nov 20:
    // - Oct 28 salary: +10,000 PLN (INSIDE snapshot window, even though in Oct!)
    // - Nov 05 expenses: -3,000 PLN (INSIDE snapshot window -> PKO Net Cashflow = +7,000 PLN)
    // - Nov 10 transfer PKO -> XTB: -5,000 PLN (transfer)
    // - PKO booked delta = +7,000 - 5,000 = +2,000 PLN, minus 200 PLN unbooked card hold -> PKO snap delta = +1,800 PLN
    // - XTB received +5,000 PLN transfer + 1,000 PLN stock market gain -> XTB snap delta = +6,000 PLN
    // - Nov 28 salary: +10,000 PLN (OUTSIDE snapshot window — must NOT be counted against Nov 20 snapshot!)
    const snaps: Snapshot[] = [
      {
        id: '2026-10-25',
        date: '2026-10-25',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: BASE_FX,
        balances: { acc_pko: 10000, acc_xtb: 20000 },
        createdAt: '2026-10-25T12:00:00Z',
      },
      {
        id: '2026-11-20',
        date: '2026-11-20',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: BASE_FX,
        balances: { acc_pko: 11800, acc_xtb: 26000 },
        createdAt: '2026-11-20T12:00:00Z',
      },
    ];

    const pkoTxs: PkoTransaction[] = [
      makeTx({ bookingDate: '2026-10-28', amount: 10000, direction: 'income', category: 'Salary & Income' }),
      makeTx({ bookingDate: '2026-11-05', amount: 3000, direction: 'expense', category: 'Groceries' }),
      makeTx({
        bookingDate: '2026-11-10',
        amount: 5000,
        creditDebitIndicator: 'DBIT',
        signedAmount: -5000,
        direction: 'transfer',
        category: 'Internal / Transfer',
        isExcluded: true,
      }),
      makeTx({ bookingDate: '2026-11-28', amount: 10000, direction: 'income', category: 'Salary & Income' }),
    ];

    const bridge = computeWealthSpendingBridge({
      monthKey: '2026-11',
      snapshots: snaps,
      accounts,
      pkoTransactions: pkoTxs,
      baseCurrency: 'PLN',
      latestRates: BASE_FX,
    });

    expect(bridge.available).toBe(true);
    expect(bridge.pkoWindowStart).toBe('2026-10-26');
    expect(bridge.pkoWindowEnd).toBe('2026-11-20');
    expect(bridge.pkoRealIncomeBase).toBe(10000); // Oct 28 salary counted, Nov 28 salary excluded!
    expect(bridge.pkoRealNetSpendingBase).toBe(3000);
    expect(bridge.pkoNetCashflowBase).toBe(7000);
    expect(bridge.pkoNetTransfersOutBase).toBe(5000);
    expect(bridge.pkoAccountSnapshotDeltaBase).toBe(1800);
    expect(bridge.pkoTimingOrHoldDriftBase).toBe(-200); // -200 PLN unbooked card hold on PKO
    expect(bridge.externalAndMarketDeltaBase).toBe(1000); // Exact +1,000 PLN XTB stock market gain!
    expect(bridge.realNetWorthGrowthBase).toBe(7800);
  });

  it('interpolates skipped months in velocity series, protects 3M avg & Milestone ETAs from early-month pre-payday dips, and strips FX noise from 90D forecast', () => {
    const accounts: Account[] = [
      {
        id: 'acc_pln',
        name: 'PKO',
        type: 'bank',
        pillar: 'liquid',
        currency: 'PLN',
        color: '#10b981',
        isPkoLinked: true,
        isArchived: false,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'acc_usd',
        name: 'USD Cash',
        type: 'bank',
        pillar: 'liquid',
        currency: 'USD',
        color: '#38bdf8',
        isPkoLinked: false,
        isArchived: false,
        sortOrder: 1,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];

    // 1. Forecast FX-neutrality: 0 balance changes, USD/PLN jumps from 4.00 to 4.50 (+5,000 PLN pure FX gain)
    const fxOnlySnaps: Snapshot[] = [
      {
        id: '2026-10-01',
        date: '2026-10-01',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: { USD: 1, PLN: 4.0, EUR: 0.92, UAH: 40 },
        balances: { acc_pln: 10000, acc_usd: 10000 },
        createdAt: '2026-10-01T12:00:00Z',
      },
      {
        id: '2026-11-30',
        date: '2026-11-30',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: { USD: 1, PLN: 4.5, EUR: 0.92, UAH: 40 },
        balances: { acc_pln: 10000, acc_usd: 10000 },
        createdAt: '2026-11-30T12:00:00Z',
      },
    ];

    const series = buildTimelineSeries(
      fxOnlySnaps,
      accounts,
      'PLN',
      { USD: 1, PLN: 4.5, EUR: 0.92, UAH: 40 },
      'ALL',
      true
    );
    const histPts = series.filter((p) => !p.isForecast);
    const forecastPts = series.filter((p) => p.isForecast);
    // Constant-FX Net Worth stays flat at 55,000 PLN across both dates because native balances didn't move
    expect(histPts[0].constantFxNetWorth).toBe(55000);
    expect(histPts[1].constantFxNetWorth).toBe(55000);
    // Forecast stays flat at 55,000 PLN instead of extrapolating the +5,000 PLN FX jump forever
    expect(forecastPts[forecastPts.length - 1].forecastNetWorth).toBe(55000);

    // 2. Skipped February + Early April pre-payday dip
    // Jan 31 (10k) -> [Feb skipped!] -> Mar 31 (22k = +12k over 59d across Feb+Mar) -> Apr 03 (21.2k = -800 pre-payday)
    const velocitySnaps: Snapshot[] = [
      {
        id: '2026-01-31',
        date: '2026-01-31',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: BASE_FX,
        balances: { acc_pln: 10000, acc_usd: 0 },
        createdAt: '2026-01-31T12:00:00Z',
      },
      {
        id: '2026-03-31',
        date: '2026-03-31',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: BASE_FX,
        balances: { acc_pln: 22000, acc_usd: 0 },
        createdAt: '2026-03-31T12:00:00Z',
      },
      {
        id: '2026-04-03',
        date: '2026-04-03',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: BASE_FX,
        balances: { acc_pln: 21200, acc_usd: 0 },
        createdAt: '2026-04-03T12:00:00Z',
      },
    ];

    const vel = buildMonthlyVelocitySeries(
      velocitySnaps,
      accounts,
      'PLN',
      BASE_FX,
      '2026-04-03'
    );
    expect(vel.map((v) => v.month)).toEqual(['2026-02', '2026-03', '2026-04']);
    expect(vel[0].isInterpolated).toBe(true); // Feb interpolated (~5,694.92)
    expect(vel[1].isInterpolated).toBe(false); // Mar (~6,305.08)
    expect(vel[0].realGrowth + vel[1].realGrowth).toBe(12000);

    // Apr 3rd is flagged as partial month and its 3M rolling benchmark stays anchored to completed Feb+Mar (~6,000/mo), not dragged down by -800!
    expect(vel[2].isPartialMonth).toBe(true);
    expect(vel[2].rolling3mAvg).toBe(6000);

    // Milestone velocity also ignores the 3-day Apr 3rd pre-payday dip (~6,190.68 PLN/mo over 59d Jan 31..Mar 31)
    const trailingVel = computeTrailingRealMonthlyVelocity(
      velocitySnaps,
      accounts,
      'PLN',
      BASE_FX,
      { todayDate: '2026-04-03' }
    );
    expect(trailingVel).toBeCloseTo((12000 / 59) * 30.4375, 1);

    const milestone: Milestone = {
      id: 'ms_1',
      title: '50k PLN Goal',
      targetAmount: 50000,
      currency: 'PLN',
      createdDate: '2026-01-01',
      targetDate: '2026-12-31',
      accomplishedDate: null,
      isAccomplished: false,
      sortOrder: 0,
    };
    const msAnalysis = computeDeterministicMilestoneAnalysis({
      accounts,
      snapshots: velocitySnaps,
      milestones: [milestone],
      baseCurrency: 'PLN',
      latestRates: BASE_FX,
      todayDate: '2026-04-03',
    });
    expect(msAnalysis.monthlyRealVelocityBase).toBe(trailingVel);
    expect(msAnalysis.projections[0].onTrackForTargetDate).toBe(true);
  });
});
