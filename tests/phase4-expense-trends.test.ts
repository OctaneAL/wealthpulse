import { describe, expect, it } from 'vitest';
import {
  computeCategoryStackedMonthlySeries,
  computeWeekdaySpendDistribution,
} from '../shared/spendingIntelligence';
import type { ExpenseCategory, PkoTransaction } from '../shared/schemas';

interface TestTx {
  bookingDate: string;
  valueDate?: string | null;
  rawRemittance?: string;
  amount: number;
  direction: PkoTransaction['direction'];
  category: ExpenseCategory;
  isExcluded: boolean;
  isRecurring?: boolean;
}

describe('Phase 4 — Monthly Spending by Category Series (Pure Spending Focus)', () => {
  it('buckets by purchase date, nets bill-split offsets within category, and ignores income, transfers, and excluded rows', () => {
    const txs: TestTx[] = [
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
        // Purchased Oct 31, booked Nov 2 -> lands in 2026-10 under purchase date basis
        bookingDate: '2026-11-02',
        rawRemittance: 'Tytuł: ZAKUP KARTĄ Data wykonania: 2026-10-31',
        amount: -600,
        direction: 'expense',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      {
        // Dinner split reimbursement -> nets against Dining & Coffee spending
        bookingDate: '2026-10-31',
        amount: 100,
        direction: 'offset',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      {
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
    ];

    const series = computeCategoryStackedMonthlySeries(txs);
    expect(series.rows).toHaveLength(1);
    const oct = series.rows[0]!;
    expect(oct.monthKey).toBe('2026-10');
    expect(oct.byCategoryPln['Housing & Utilities']).toBe(3500);
    expect(oct.byCategoryPln['Dining & Coffee']).toBe(500);
    expect(oct.totalNetSpendingPln).toBe(4000);
    expect(series.activeCategories).toEqual([
      'Housing & Utilities',
      'Dining & Coffee',
    ]);
  });
});

describe('Phase 4 — Weekday vs. Weekend Spend Rhythm Distribution', () => {
  it('normalizes 4-occurrence vs. 5-occurrence weekdays in a month and separates fixed bills when requested', () => {
    // December 2026: 2026-12-01 is Tuesday, 2026-12-31 is Thursday.
    // Tue, Wed, Thu occur 5 times; Mon, Fri, Sat, Sun occur 4 times (total 31 days).
    const txs: TestTx[] = [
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

    expect(everyday.weekdayAvgDailyPln).toBe(10.87);
    expect(everyday.weekendAvgDailyPln).toBe(75);
    expect(everyday.weekendVsWeekdayDeltaPct).toBeGreaterThan(500);
    expect(everyday.peakWeekdayLabel).toBe('Sat');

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
