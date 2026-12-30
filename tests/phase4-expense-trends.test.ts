import { describe, expect, it } from 'vitest';
import {
  computeMonthlyCashflowAndSavingsSeries,
  computeWeekdaySpendDistribution,
} from '../shared/spendingIntelligence';
import type { ExpenseCategory, PkoTransaction } from '../shared/schemas';

interface TestTx {
  bookingDate: string;
  valueDate?: string | null;
  rawRemittance?: string;
  amount: number;
  direction: PkoTransaction['direction'];
  category?: ExpenseCategory;
  isExcluded: boolean;
  isRecurring?: boolean;
}

describe('Phase 4 — Monthly Cashflow & Savings Rate Series', () => {
  it('buckets by purchase date, nets offsets against spending, ignores transfers/excluded, and clamps extreme negative savings rates', () => {
    const txs: TestTx[] = [
      // October income + expenses + late-settled Oct 31 card purchase
      {
        bookingDate: '2026-10-10',
        amount: 10000,
        direction: 'income',
        category: 'Salary & Income',
        isExcluded: false,
      },
      {
        bookingDate: '2026-10-12',
        amount: -3500,
        direction: 'expense',
        category: 'Housing & Utilities',
        isExcluded: false,
      },
      {
        // Purchased Oct 31, booked Nov 2 -> must land in 2026-10 under purchase date basis
        bookingDate: '2026-11-02',
        rawRemittance: 'Tytuł: ZAKUP KARTĄ Data wykonania: 2026-10-31',
        amount: -600,
        direction: 'expense',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      {
        // Dinner split reimbursement -> nets against spending, NOT income
        bookingDate: '2026-10-31',
        amount: 100,
        direction: 'offset',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      {
        // Internal transfer + excluded item -> ignored completely
        bookingDate: '2026-10-15',
        amount: -2000,
        direction: 'transfer',
        category: 'Internal / Transfer',
        isExcluded: false,
      },
      {
        bookingDate: '2026-10-20',
        amount: -999,
        direction: 'expense',
        category: 'Shopping & Gear',
        isExcluded: true,
      },

      // November: small income (1000), large vacation expense (3500) -> -250% raw, -100% clamped
      {
        bookingDate: '2026-11-10',
        amount: 1000,
        direction: 'income',
        category: 'Salary & Income',
        isExcluded: false,
      },
      {
        bookingDate: '2026-11-18',
        amount: -3500,
        direction: 'expense',
        category: 'Entertainment & Travel',
        isExcluded: false,
      },

      // December: spending only, zero income -> savingsRatePct is null
      {
        bookingDate: '2026-12-05',
        amount: -400,
        direction: 'expense',
        category: 'Groceries',
        isExcluded: false,
      },
    ];

    const series = computeMonthlyCashflowAndSavingsSeries(txs);
    expect(series).toHaveLength(3);

    const oct = series.find((r) => r.monthKey === '2026-10')!;
    expect(oct.realIncomePln).toBe(10000);
    expect(oct.grossSpendingPln).toBe(4100);
    expect(oct.offsetTotalPln).toBe(100);
    expect(oct.realNetSpendingPln).toBe(4000);
    expect(oct.netCashflowPln).toBe(6000);
    expect(oct.savingsRatePct).toBe(60);
    expect(oct.savingsRateClampedPct).toBe(60);

    const nov = series.find((r) => r.monthKey === '2026-11')!;
    expect(nov.realIncomePln).toBe(1000);
    expect(nov.realNetSpendingPln).toBe(3500);
    expect(nov.netCashflowPln).toBe(-2500);
    expect(nov.savingsRatePct).toBe(-250);
    expect(nov.savingsRateClampedPct).toBe(-100);

    const dec = series.find((r) => r.monthKey === '2026-12')!;
    expect(dec.realIncomePln).toBe(0);
    expect(dec.realNetSpendingPln).toBe(400);
    expect(dec.netCashflowPln).toBe(-400);
    expect(dec.savingsRatePct).toBeNull();
    expect(dec.savingsRateClampedPct).toBeNull();
  });
});

describe('Phase 4 — Weekday vs. Weekend Spend Rhythm Distribution', () => {
  it('normalizes 4-occurrence vs. 5-occurrence weekdays in a month and separates fixed bills when requested', () => {
    // December 2026: 2026-12-01 is Tuesday, 2026-12-31 is Thursday.
    // Tue, Wed, Thu occur 5 times; Mon, Fri, Sat, Sun occur 4 times (total 31 days).
    const txs: TestTx[] = [
      // Anchor ledger history prior to December so all of Dec 1..31 is tracked
      {
        bookingDate: '2026-11-15',
        amount: -50,
        direction: 'expense',
        category: 'Groceries',
        isExcluded: false,
      },
      // Tuesday Dec 1: Rent of 3000 PLN (fixed bill) + 100 PLN groceries
      {
        bookingDate: '2026-12-01',
        amount: -3000,
        direction: 'expense',
        category: 'Housing & Utilities',
        isExcluded: false,
        isRecurring: true,
      },
      {
        bookingDate: '2026-12-01',
        amount: -100,
        direction: 'expense',
        category: 'Groceries',
        isExcluded: false,
      },
      // Another Tuesday (Dec 8): 150 PLN groceries -> Total everyday Tue spend = 250 across 5 Tuesdays = 50/day
      {
        bookingDate: '2026-12-08',
        amount: -150,
        direction: 'expense',
        category: 'Groceries',
        isExcluded: false,
      },
      // Saturday Dec 5 & Saturday Dec 12: 200 PLN + 200 PLN = 400 across 4 Saturdays = 100/day
      {
        bookingDate: '2026-12-05',
        amount: -200,
        direction: 'expense',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      {
        bookingDate: '2026-12-12',
        amount: -200,
        direction: 'expense',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      // Sunday Dec 6: 240 PLN with 40 PLN BLIK split offset = 200 net across 4 Sundays = 50/day
      {
        bookingDate: '2026-12-06',
        amount: -240,
        direction: 'expense',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      {
        bookingDate: '2026-12-06',
        amount: 40,
        direction: 'offset',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
    ];

    const everyday = computeWeekdaySpendDistribution(txs, {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
      todayStr: '2026-12-31',
      excludeFixedBills: true,
    });

    expect(everyday.trackedTotalDays).toBe(31);
    expect(everyday.fixedBillsInWindowPln).toBe(3000);
    expect(everyday.totalNetSpendPln).toBe(850); // 250 Tue + 400 Sat + 200 Sun

    const mon = everyday.buckets[0];
    const tue = everyday.buckets[1];
    const sat = everyday.buckets[5];
    const sun = everyday.buckets[6];

    expect(mon.label).toBe('Mon');
    expect(mon.trackedDays).toBe(4);
    expect(tue.label).toBe('Tue');
    expect(tue.trackedDays).toBe(5);
    expect(tue.totalNetSpendPln).toBe(250);
    expect(tue.avgDailySpendPln).toBe(50); // 250 / 5 Tuesdays

    expect(sat.label).toBe('Sat');
    expect(sat.trackedDays).toBe(4);
    expect(sat.totalNetSpendPln).toBe(400);
    expect(sat.avgDailySpendPln).toBe(100); // 400 / 4 Saturdays
    expect(sat.activeSpendDays).toBe(2);

    expect(sun.avgDailySpendPln).toBe(50); // 200 / 4 Sundays

    // Weekdays: 23 tracked days (Mon 4 + Tue 5 + Wed 5 + Thu 5 + Fri 4), total spend 250 -> 10.87/day
    expect(everyday.weekdayAvgDailyPln).toBe(10.87);
    // Weekends: 8 tracked days (Sat 4 + Sun 4), total spend 600 -> 75/day
    expect(everyday.weekendAvgDailyPln).toBe(75);
    expect(everyday.weekendVsWeekdayDeltaPct).toBeGreaterThan(500);
    expect(everyday.peakWeekdayLabel).toBe('Sat');

    // Including fixed bills puts Tuesday on top (3250 / 5 = 650/day)
    const withBills = computeWeekdaySpendDistribution(txs, {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
      todayStr: '2026-12-31',
      excludeFixedBills: false,
    });
    expect(withBills.buckets[1].avgDailySpendPln).toBe(650);
    expect(withBills.peakWeekdayLabel).toBe('Tue');
  });

  it('clamps tracked days to [minLedgerDate, todayStr] so pre-backfill and future days do not dilute averages', () => {
    // History begins mid-month on Monday 2026-12-07, and today is Sunday 2026-12-13 (exact 7-day week)
    const txs: TestTx[] = [
      {
        bookingDate: '2026-12-07',
        amount: -70,
        direction: 'expense',
        category: 'Groceries',
        isExcluded: false,
      },
      {
        bookingDate: '2026-12-12',
        amount: -140,
        direction: 'expense',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
    ];

    const dist = computeWeekdaySpendDistribution(txs, {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
      todayStr: '2026-12-13',
    });

    expect(dist.trackedTotalDays).toBe(7);
    for (const bucket of dist.buckets) {
      expect(bucket.trackedDays).toBe(1);
    }
    expect(dist.buckets[0].avgDailySpendPln).toBe(70); // Mon Dec 7
    expect(dist.buckets[5].avgDailySpendPln).toBe(140); // Sat Dec 12
  });
});
