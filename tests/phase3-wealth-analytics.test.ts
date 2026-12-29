import { describe, expect, it, vi } from 'vitest';
import {
  buildAllocationDriftSeries,
  buildMonthlyVelocitySeries,
  computeRangeAttributionSummary,
  filterMonthlyVelocityForRange,
} from '../shared/analytics';
import type { Account, FxRates, Snapshot } from '../shared/schemas';
import { FxService } from '../server/src/fx';

const TEST_ACCOUNTS: Account[] = [
  {
    id: 'acc-pko',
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
    id: 'acc-xtb',
    name: 'XTB USD',
    type: 'investment',
    pillar: 'investment',
    currency: 'USD',
    color: '#fbbf24',
    isPkoLinked: false,
    isArchived: false,
    sortOrder: 1,
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'acc-bonds',
    name: 'EDO Bonds',
    type: 'other',
    pillar: 'blocked',
    currency: 'PLN',
    color: '#94a3b8',
    isPkoLinked: false,
    isArchived: false,
    sortOrder: 2,
    createdAt: '2026-01-01T00:00:00Z',
  },
];

const RATES_SEP: FxRates = { USD: 1, PLN: 3.8, EUR: 0.9, UAH: 41 };
const RATES_NOV: FxRates = { USD: 1, PLN: 4.0, EUR: 0.92, UAH: 41.2 };
const RATES_DEC: FxRates = { USD: 1, PLN: 4.1, EUR: 0.93, UAH: 41.5 };

const TEST_SNAPSHOTS: Snapshot[] = [
  {
    id: '2026-09-15',
    date: '2026-09-15',
    note: 'Autumn check-in',
    debtsTotalBase: null,
    baseCurrency: 'PLN',
    fxRates: RATES_SEP,
    balances: {
      'acc-pko': 20000,
      'acc-xtb': 10000, // 38,000 PLN at 3.80
      'acc-bonds': 10000,
    },
    createdAt: '2026-09-15T12:00:00Z',
  },
  {
    id: '2026-11-25',
    date: '2026-11-25',
    note: 'Added $2,000 to XTB',
    debtsTotalBase: null,
    baseCurrency: 'PLN',
    fxRates: RATES_NOV,
    balances: {
      'acc-pko': 22000, // +2,000 PLN real
      'acc-xtb': 12000, // +$2,000 real (valued at prev 3.80 = +7,600 PLN real; FX jump 3.80->4.00 on $12k = +2,400 PLN FX)
      'acc-bonds': 10000,
    },
    createdAt: '2026-11-25T12:00:00Z',
  },
  {
    id: '2026-12-25',
    date: '2026-12-25',
    note: 'Year-end bonus',
    debtsTotalBase: null,
    baseCurrency: 'PLN',
    fxRates: RATES_DEC,
    balances: {
      'acc-pko': 27000, // +5,000 PLN real
      'acc-xtb': 12500, // +$500 real at prev 4.00 = +2,000 PLN real; FX jump 4.00->4.10 on $12.5k = +1,250 PLN FX
      'acc-bonds': 12000, // +2,000 PLN real
    },
    createdAt: '2026-12-25T12:00:00Z',
  },
];

describe('Phase 3: Historical FX Backfill Safety, Range Attribution, Allocation Drift & Scoped Velocity', () => {
  it('fetches date-matched historical FX rates and returns null (instead of today rates) when historical archive misses', async () => {
    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.includes('@2026-05-10/')) {
        return new Response(
          JSON.stringify({
            date: '2026-05-10',
            usd: { usd: 1, pln: 3.94, eur: 0.91, uah: 39.8 },
          }),
          { status: 200 }
        );
      }
      if (url.includes('@latest/') || url.includes('latest.currency-api')) {
        return new Response(
          JSON.stringify({
            date: '2026-12-29',
            usd: { usd: 1, pln: 4.15, eur: 0.94, uah: 41.9 },
          }),
          { status: 200 }
        );
      }
      // Simulate pre-archive date 2021-01-05 missing on both historical mirrors
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new FxService(60_000, mockFetch);

    // Date present in historical archive -> returns exact 3.94 PLN rate
    const hit = await svc.fetchHistoricalRatesOrNull('2026-05-10', '2026-12-29');
    expect(hit?.rates.PLN).toBe(3.94);

    // Second lookup for same date hits in-memory historicalCache without extra network request
    const cachedHit = await svc.fetchHistoricalRatesOrNull('2026-05-10', '2026-12-29');
    expect(cachedHit?.source).toBe('cache');
    expect(cachedHit?.rates.PLN).toBe(3.94);

    // Missing historical date returns null so backfill never stamps 2026's 4.15 PLN onto a 2021 snapshot
    const miss = await svc.fetchHistoricalRatesOrNull('2021-01-05', '2026-12-29');
    expect(miss).toBeNull();
  });

  it('telescopes Real Growth + FX Impact identically to Total Delta across ALL and 30D windows globally and per-account', () => {
    const allAttr = computeRangeAttributionSummary(
      TEST_SNAPSHOTS,
      TEST_ACCOUNTS,
      'PLN',
      RATES_DEC,
      'ALL'
    );

    // Start NW (2026-09-15): 20,000 + 38,000 + 10,000 = 68,000 PLN
    // End NW (2026-12-25): 27,000 + (12,500 * 4.10 = 51,250) + 12,000 = 90,250 PLN
    expect(allAttr.startNetWorth).toBe(68000);
    expect(allAttr.endNetWorth).toBe(90250);
    expect(allAttr.totalNetWorthDelta).toBe(22250);

    // Telescoped Real Growth:
    // Step 1 (Sep->Nov): PKO +2,000 + XTB ($2,000 * 3.80 = +7,600) = +9,600 PLN
    // Step 2 (Nov->Dec): PKO +5,000 + XTB ($500 * 4.00 = +2,000) + Bonds +2,000 = +9,000 PLN
    // Total Real Growth = 18,600 PLN; Total FX Impact = 2,400 + 1,250 = 3,650 PLN; 18,600 + 3,650 = 22,250 PLN!
    expect(allAttr.cumulativeRealGrowth).toBe(18600);
    expect(allAttr.cumulativeFxImpact).toBe(3650);
    expect(allAttr.cumulativeRealGrowth + allAttr.cumulativeFxImpact).toBe(
      allAttr.totalNetWorthDelta
    );

    // Every perAccount row also satisfies realGrowthBase + fxImpactBase === totalDeltaBase
    const xtbRow = allAttr.perAccount.find((a) => a.accountId === 'acc-xtb')!;
    expect(xtbRow.realGrowthBase).toBe(9600);
    expect(xtbRow.fxImpactBase).toBe(3650);
    expect(xtbRow.totalDeltaBase).toBe(13250);

    // 30D window anchors at 2026-11-25 -> 2026-12-25 (exact 30 days)
    const attr30d = computeRangeAttributionSummary(
      TEST_SNAPSHOTS,
      TEST_ACCOUNTS,
      'PLN',
      RATES_DEC,
      '30D'
    );
    expect(attr30d.startDate).toBe('2026-11-25');
    expect(attr30d.endDate).toBe('2026-12-25');
    expect(attr30d.isExactWindow).toBe(true);
    expect(attr30d.cumulativeRealGrowth).toBe(9000);
    expect(attr30d.cumulativeFxImpact).toBe(1250);
    expect(attr30d.totalNetWorthDelta).toBe(10250);
  });

  it('builds 100%-normalized pillar & currency allocation drift series and scopes monthly velocity without corrupting 3M averages', () => {
    const drift = buildAllocationDriftSeries(
      TEST_SNAPSHOTS,
      TEST_ACCOUNTS,
      'PLN',
      RATES_DEC,
      'ALL'
    );
    expect(drift).toHaveLength(3);

    for (const pt of drift) {
      expect(pt.liquidPct + pt.investmentPct + pt.blockedPct).toBeCloseTo(100, 1);
      expect(pt.PLNPct + pt.USDPct + pt.EURPct + pt.UAHPct).toBeCloseTo(100, 1);
    }

    const fullVelocity = buildMonthlyVelocitySeries(
      TEST_SNAPSHOTS,
      TEST_ACCOUNTS,
      'PLN',
      RATES_DEC,
      '2026-12-29'
    );
    expect(fullVelocity.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12']);

    // Scoping to 30D keeps Nov & Dec bars while retaining Nov's true multi-month rolling3mAvg
    const scoped30d = filterMonthlyVelocityForRange(fullVelocity, TEST_SNAPSHOTS, '30D');
    expect(scoped30d.map((m) => m.month)).toEqual(['2026-11', '2026-12']);
    expect(scoped30d[0].rolling3mAvg).toBe(fullVelocity[1].rolling3mAvg);
  });
});
