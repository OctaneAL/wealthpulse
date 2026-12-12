import { describe, expect, it } from 'vitest';
import {
  buildTimelineSeries,
  computeAccountStaleness,
  evaluateTypoGuard,
} from '../shared/analytics';
import { computeFxAttribution, FALLBACK_FX_RATES } from '../shared/fx';
import type { Account, FxRates, Snapshot } from '../shared/schemas';

const ACCOUNTS: Account[] = [
  {
    id: 'acc-pln',
    name: 'PKO BP Main',
    type: 'bank',
    pillar: 'liquid',
    currency: 'PLN',
    color: '#10B981',
    isPkoLinked: true,
    isArchived: false,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'acc-usd',
    name: 'Interactive Brokers USD',
    type: 'investment',
    pillar: 'investment',
    currency: 'USD',
    color: '#0EA5E9',
    isPkoLinked: false,
    isArchived: false,
    sortOrder: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

const RATES_JAN: FxRates = { USD: 1, PLN: 4.0, EUR: 0.9, UAH: 40 };
const RATES_FEB: FxRates = { USD: 1, PLN: 4.2, EUR: 0.92, UAH: 41 };

describe('Historical FX Attribution & Analytics', () => {
  it('decomposes Net Worth delta into exact realGrowth and fxImpact', () => {
    // Jan: 10,000 PLN + 5,000 USD @ 4.00 PLN/USD = 30,000 PLN
    const sPrev: Snapshot = {
      id: '2026-01-01',
      date: '2026-01-01',
      note: null,
      debtsTotalBase: null,
      baseCurrency: 'PLN',
      fxRates: RATES_JAN,
      balances: { 'acc-pln': 10000, 'acc-usd': 5000 },
      createdAt: '2026-01-01T12:00:00Z',
    };

    // Feb: 12,000 PLN (+2,000 PLN) + 6,000 USD (+1,000 USD) @ 4.20 PLN/USD
    // Curr NW = 12,000 + 6,000 * 4.20 = 37,200 PLN -> totalDelta = +7,200 PLN
    // realGrowth at prev FX (4.00) = 2,000 * 1 + 1,000 * 4.00 = +6,000 PLN
    // fxImpact = 7,200 - 6,000 = +1,200 PLN (6,000 USD * +0.20 PLN/USD appreciation)
    const sCurr: Snapshot = {
      id: '2026-02-01',
      date: '2026-02-01',
      note: 'Added $1k to IBKR',
      debtsTotalBase: null,
      baseCurrency: 'PLN',
      fxRates: RATES_FEB,
      balances: { 'acc-pln': 12000, 'acc-usd': 6000 },
      createdAt: '2026-02-01T12:00:00Z',
    };

    const attr = computeFxAttribution(sPrev, sCurr, ACCOUNTS, 'PLN', FALLBACK_FX_RATES);

    expect(attr.prevNetWorth).toBeCloseTo(30000, 2);
    expect(attr.currNetWorth).toBeCloseTo(37200, 2);
    expect(attr.totalNetWorthDelta).toBeCloseTo(7200, 2);
    expect(attr.realGrowth).toBeCloseTo(6000, 2);
    expect(attr.fxImpact).toBeCloseTo(1200, 2);
    expect(attr.realGrowth + attr.fxImpact).toBeCloseTo(attr.totalNetWorthDelta, 6);
  });

  it('reports zero realGrowth when balances do not change and only FX moves', () => {
    const sPrev: Snapshot = {
      id: '2026-01-01',
      date: '2026-01-01',
      note: null,
      debtsTotalBase: null,
      baseCurrency: 'PLN',
      fxRates: RATES_JAN,
      balances: { 'acc-pln': 10000, 'acc-usd': 5000 },
      createdAt: '2026-01-01T12:00:00Z',
    };
    const sCurr: Snapshot = {
      ...sPrev,
      id: '2026-02-01',
      date: '2026-02-01',
      fxRates: RATES_FEB,
    };

    const attr = computeFxAttribution(sPrev, sCurr, ACCOUNTS, 'PLN', FALLBACK_FX_RATES);
    expect(attr.realGrowth).toBeCloseTo(0, 5);
    expect(attr.fxImpact).toBeCloseTo(1000, 2); // 5,000 USD * (4.20 - 4.00)
  });

  it('triggers Typo Guard on >15% Net Worth spike and identifies culprit account', () => {
    const prev: Snapshot = {
      id: '2026-01-01',
      date: '2026-01-01',
      note: null,
      debtsTotalBase: null,
      baseCurrency: 'PLN',
      fxRates: RATES_JAN,
      balances: { 'acc-pln': 10000, 'acc-usd': 5000 },
      createdAt: '2026-01-01T12:00:00Z',
    };

    // Extra zero typed on PKO BP Main: 100,000 instead of 10,000
    const guard = evaluateTypoGuard(
      prev,
      { 'acc-pln': 100000, 'acc-usd': 5000 },
      ACCOUNTS,
      'PLN',
      RATES_JAN,
      RATES_JAN
    );

    expect(guard.triggered).toBe(true);
    expect(guard.culprits[0].accountId).toBe('acc-pln');
    expect(guard.culprits[0].deltaNative).toBe(90000);
  });

  it('computes account staleness days and separates forecast points cleanly', () => {
    const snaps: Snapshot[] = [
      {
        id: '2026-01-01',
        date: '2026-01-01',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: RATES_JAN,
        balances: { 'acc-pln': 10000, 'acc-usd': 5000 },
        createdAt: '2026-01-01T12:00:00Z',
      },
      {
        id: '2026-01-15',
        date: '2026-01-15',
        note: null,
        debtsTotalBase: null,
        baseCurrency: 'PLN',
        fxRates: RATES_JAN,
        balances: { 'acc-pln': 12000, 'acc-usd': 5000 },
        createdAt: '2026-01-15T12:00:00Z',
      },
    ];

    expect(computeAccountStaleness(snaps, 'acc-usd').unchangedDays).toBe(14);
    expect(computeAccountStaleness(snaps, 'acc-pln').unchangedDays).toBe(0);

    const withForecast = buildTimelineSeries(snaps, ACCOUNTS, 'PLN', RATES_JAN, 'ALL', true);
    const historical = withForecast.filter((p) => !p.isForecast);
    const projected = withForecast.filter((p) => p.isForecast);

    expect(historical).toHaveLength(2);
    expect(projected).toHaveLength(6);
    // Forecast points must not overwrite historical netWorth series
    expect(projected[0].netWorth).toBeUndefined();
    expect(projected[0].forecastNetWorth).toBeTypeOf('number');
  });
});
