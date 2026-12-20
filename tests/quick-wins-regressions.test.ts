import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { evaluateInlineMath } from '../shared/math';
import {
  cleanPkoRemittanceAndMerchant,
  resolveEarlierPurchaseDate,
  resolveRuleApplicationForIndicator,
} from '../shared/pko';
import { analyzeRecurringAndMerchants } from '../shared/recurringDetector';
import type {
  Account,
  FxRates,
  PkoCategoryRule,
  PkoTransaction,
  Snapshot,
} from '../shared/schemas';
import { computeWealthSpendingBridge } from '../shared/spendingIntelligence';
import { createApp } from '../server/src/app';
import { LoginRateLimiter, signSessionCookie } from '../server/src/auth';
import type { AppDb } from '../server/src/db/client';
import { FxService } from '../server/src/fx';
import { categorizePolishPkoDeterministically } from '../server/src/pko/categorizer';
import {
  clearOpenDataCachesForTests,
  enrichUnmatchedTransactionsWithOpenData,
} from '../server/src/pko/openDataEnricher';
import { createPkoCallbackHandler } from '../server/src/pko/routes';
import {
  computeAdaptiveSyncLookbackDays,
  normalizeEnableBankingTransactions,
  planPkoTransactionSync,
} from '../server/src/pko/syncService';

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
    syncedAt: overrides.syncedAt ?? '2026-12-18T10:00:00.000Z',
  };
}

describe('Audit Bug Fixes & Safe Quick Wins Regressions', () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('guards evaluateInlineMath against ambiguous 12,400 thousands comma while supporting Polish NBSP and decimal commas', () => {
    // Ambiguous single-comma 3-digit numbers must fail loudly instead of silently dividing by 1,000
    for (const ambiguous of ['12,400', '1,000', '500 + 12,400']) {
      const res = evaluateInlineMath(ambiguous, 0);
      expect(res.ok, `Expected "${ambiguous}" to be rejected as ambiguous`).toBe(false);
    }

    // Polish decimal commas (1-2 decimals, or 0,xxx) and multi-comma thousands remain valid
    expect(evaluateInlineMath('125,50', 0)).toMatchObject({ ok: true, value: 125.5 });
    expect(evaluateInlineMath('0,125 * 8', 0)).toMatchObject({ ok: true, value: 1 });
    expect(evaluateInlineMath('1,250,000 + 500', 0)).toMatchObject({
      ok: true,
      value: 1250500,
    });

    // Polish copy-pasted bank amounts with Unicode NBSP (\u00A0 / \u202F) parse cleanly
    expect(evaluateInlineMath('12\u00A0400,50 - 400,50', 0)).toMatchObject({
      ok: true,
      value: 12000,
    });
    expect(evaluateInlineMath('1\u202F250\u202F000', 0)).toMatchObject({
      ok: true,
      value: 1250000,
    });

    // Plain ASCII space between separate numbers remains rejected
    expect(evaluateInlineMath('100 200', 0).ok).toBe(false);
  });

  it('strips 3-digit POS store codes and enforces indicator-safe rule directions across DBIT purchases vs CRDT refunds', () => {
    const zabka = cleanPkoRemittanceAndMerchant(
      'Lokalizacja: Kraj: POLSKA Miasto: WARSZAWA Adres: ZABKA Z421',
      null
    );
    expect(zabka.merchantName).toBe('Zabka');

    // A rule created from a CRDT store refund (direction: 'offset') or auto-rule (direction: null)
    // must NEVER turn outgoing DBIT purchases into 'offset', and must turn CRDT store refunds into 'offset'
    const refundCreatedRule: Pick<PkoCategoryRule, 'category' | 'direction' | 'isExcluded'> = {
      category: 'Shopping & Gear',
      direction: 'offset',
      isExcluded: false,
    };

    expect(resolveRuleApplicationForIndicator(refundCreatedRule, 'DBIT')).toEqual({
      category: 'Shopping & Gear',
      direction: 'expense',
      isExcluded: false,
    });
    expect(resolveRuleApplicationForIndicator(refundCreatedRule, 'CRDT')).toEqual({
      category: 'Shopping & Gear',
      direction: 'offset',
      isExcluded: false,
    });

    const expenseCreatedRule: Pick<PkoCategoryRule, 'category' | 'direction' | 'isExcluded'> = {
      category: 'Shopping & Gear',
      direction: 'expense',
      isExcluded: false,
    };
    expect(resolveRuleApplicationForIndicator(expenseCreatedRule, 'CRDT')).toEqual({
      category: 'Shopping & Gear',
      direction: 'offset',
      isExcluded: false,
    });

    const transferRule: Pick<PkoCategoryRule, 'category' | 'direction' | 'isExcluded'> = {
      category: 'Internal / Transfer',
      direction: 'transfer',
      isExcluded: true,
    };
    expect(resolveRuleApplicationForIndicator(transferRule, 'DBIT')).toEqual({
      category: 'Internal / Transfer',
      direction: 'transfer',
      isExcluded: true,
    });
    expect(resolveRuleApplicationForIndicator(transferRule, 'CRDT')).toEqual({
      category: 'Internal / Transfer',
      direction: 'transfer',
      isExcluded: true,
    });
  });

  it('prevents Polish invoice "kwota netto", "Apteka Plus", and "Amica" false positives in deterministic categorizer', () => {
    const invoiceNetto = categorizePolishPkoDeterministically({
      id: 'tx-inv-netto',
      bookingDate: '2026-12-10',
      amount: 1200,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Usługi Projektowe',
      rawCounterparty: 'BIURO PROJEKTOWE SP. Z O.O.',
      rawRemittance: 'Faktura FV/12/2026 kwota netto 1200 PLN',
    });
    expect(invoiceNetto.category).not.toBe('Groceries');

    const nettoSupermarket = categorizePolishPkoDeterministically({
      id: 'tx-netto-shop',
      bookingDate: '2026-12-10',
      amount: 74.2,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Netto',
      rawCounterparty: null,
      rawRemittance: 'Płatność kartą NETTO WARSZAWA',
    });
    expect(nettoSupermarket.category).toBe('Groceries');

    const aptekaPlus = categorizePolishPkoDeterministically({
      id: 'tx-apteka-plus',
      bookingDate: '2026-12-10',
      amount: 48.9,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Apteka Plus',
      rawCounterparty: 'APTEKA PLUS WARSZAWA',
      rawRemittance: 'Płatność kartą APTEKA PLUS',
    });
    expect(aptekaPlus.category).toBe('Health & Fitness');

    const amicaAppliance = categorizePolishPkoDeterministically({
      id: 'tx-amica',
      bookingDate: '2026-12-10',
      amount: 1499,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Amica',
      rawCounterparty: 'AMICA S.A. WRONKI',
      rawRemittance: 'Zamówienie części AMICA',
    });
    expect(amicaAppliance.category).not.toBe('Transport & Fuel');

    const amicFuel = categorizePolishPkoDeterministically({
      id: 'tx-amic-fuel',
      bookingDate: '2026-12-10',
      amount: 210,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Amic Energy',
      rawCounterparty: null,
      rawRemittance: 'STACJA PALIW AMIC WARSZAWA',
    });
    expect(amicFuel.category).toBe('Transport & Fuel');

    const playTelecom = categorizePolishPkoDeterministically({
      id: 'tx-play',
      bookingDate: '2026-12-10',
      amount: 55,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Play',
      rawCounterparty: 'P4 SP. Z O.O.',
      rawRemittance: 'Faktura PLAY abonament',
    });
    expect(playTelecom.category).toBe('Subscriptions & Digital');
  });

  it('deduplicates fallback-hashed transactions when balanceAfter transitions from null to numeric on resync', async () => {
    const firstSyncNormalized = normalizeEnableBankingTransactions([
      {
        status: 'BOOK',
        booking_date: '2026-12-14',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '37.50', currency: 'PLN' },
        remittance_information: ['Płatność kartą PIEKARNIA WARSZAWA'],
        // balance_after_transaction omitted on initial fresh booking
      },
    ]);
    expect(firstSyncNormalized).toHaveLength(1);
    const initialId = firstSyncNormalized[0].id;
    expect(firstSyncNormalized[0].balanceAfter).toBeNull();
    expect(firstSyncNormalized[0].nullBalanceFallbackId).toBeUndefined();

    // Subsequent sync returns the exact same transaction now with balance_after_transaction populated
    const secondSyncNormalized = normalizeEnableBankingTransactions([
      {
        status: 'BOOK',
        booking_date: '2026-12-14',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '37.50', currency: 'PLN' },
        remittance_information: ['Płatność kartą PIEKARNIA WARSZAWA'],
        balance_after_transaction: { amount: '4520.10', currency: 'PLN' },
      },
    ]);
    expect(secondSyncNormalized).toHaveLength(1);
    expect(secondSyncNormalized[0].id).not.toBe(initialId);
    expect(secondSyncNormalized[0].nullBalanceFallbackId).toBe(initialId);

    const existingById = new Map([
      [initialId, { id: initialId, isManualOverride: false, balanceAfter: null }],
    ]);

    const plan = await planPkoTransactionSync({
      normalizedTxs: secondSyncNormalized,
      existingById,
      rules: [],
      categorizer: vi.fn(async () => []),
    });

    expect(plan.toInsert).toHaveLength(0);
    expect(plan.existingSkippedCount).toBe(1);
    expect(plan.balanceAfterUpdates).toEqual([{ id: initialId, balanceAfter: '4520.10' }]);
  });

  it('computes adaptive PKO sync lookback window across recent, delayed, and first-time syncs', () => {
    const nowMs = new Date('2026-12-18T12:00:00Z').getTime();
    expect(computeAdaptiveSyncLookbackDays(null, 14, nowMs)).toBe(180);
    expect(
      computeAdaptiveSyncLookbackDays(new Date('2026-12-17T06:00:00Z'), 14, nowMs)
    ).toBe(14);
    expect(
      computeAdaptiveSyncLookbackDays(new Date('2026-11-08T12:00:00Z'), 14, nowMs)
    ).toBe(45); // 40d + 5d overlap
    expect(
      computeAdaptiveSyncLookbackDays(new Date('2026-01-01T00:00:00Z'), 14, nowMs)
    ).toBe(180); // capped at 180d
  });

  it('uses cleaned official KRS company name when fallbackMerchantName is generic and does not charge cache hits against lookup budget', async () => {
    clearOpenDataCachesForTests();

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.includes('wl-api.mf.gov.pl/api/search/nip/5250007738')) {
        return new Response(
          JSON.stringify({
            result: {
              subject: {
                name: 'KUCHNIA REGIONALNA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ',
                krs: '0000111222',
              },
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('api-krs.ms.gov.pl/api/krs/OdpisAktualny/0000111222')) {
        return new Response(
          JSON.stringify({
            odpis: {
              dane: {
                dzial3: {
                  przedmiotDzialalnosci: {
                    przedmiotPrzewazajacejDzialalnosci: [
                      {
                        kodDzial: '56',
                        kodKlasa: '10',
                        kodPodklasa: 'A',
                        opis: 'RESTAURACJE',
                      },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200 }
        );
      }
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;

    const first = await enrichUnmatchedTransactionsWithOpenData(
      [
        {
          id: 'tx-generic-1',
          bookingDate: '2026-12-12',
          merchantName: 'PKO Transaction',
          rawCounterparty: null,
          rawRemittance: 'NIP 5250007738 Przelew 99182',
          counterpartyAccount: null,
          creditDebitIndicator: 'DBIT',
        },
      ],
      mockFetch,
      { skipRateDelay: true, maxNetworkLookups: 1 }
    );

    expect(first.get('tx-generic-1')).toMatchObject({
      category: 'Dining & Coffee',
      merchantName: 'Kuchnia Regionalna',
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Second call hits in-memory cache (0 new HTTP calls) and must NOT consume the 1-lookup budget for another item
    const second = await enrichUnmatchedTransactionsWithOpenData(
      [
        {
          id: 'tx-generic-cached',
          bookingDate: '2026-12-13',
          merchantName: 'PKO Transaction',
          rawCounterparty: null,
          rawRemittance: 'NIP 5250007738 Przelew 99183',
          counterpartyAccount: null,
          creditDebitIndicator: 'DBIT',
        },
        {
          id: 'tx-second-uncached',
          bookingDate: '2026-12-13',
          merchantName: 'Chleboteka',
          rawCounterparty: null,
          rawRemittance: 'Lokalizacja: Kraj: POLSKA Miasto: WROCLAW Adres: CHLEBOTEKA',
          counterpartyAccount: null,
          creditDebitIndicator: 'DBIT',
        },
      ],
      mockFetch,
      { skipRateDelay: true, maxNetworkLookups: 1 }
    );

    expect(second.get('tx-generic-cached')?.category).toBe('Dining & Coffee');
    // Verify the uncached Nominatim lookup was still allowed to execute because the first item was a cache hit
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('excludes 1x non-recurring Subscriptions & Digital purchases from estimatedFixedMonthlyBaselinePln', () => {
    const txs: PkoTransaction[] = [
      // One-off digital purchase (1 occurrence, isRecurring: false) -> must NOT inflate monthly fixed baseline
      makeTx({
        bookingDate: '2026-12-08',
        amount: 299,
        merchantName: 'GOG.com',
        category: 'Subscriptions & Digital',
        isRecurring: false,
      }),
      // Repeating subscription (2 occurrences) -> included
      makeTx({
        bookingDate: '2026-11-10',
        amount: 55,
        merchantName: 'Spotify',
        category: 'Subscriptions & Digital',
      }),
      makeTx({
        bookingDate: '2026-12-10',
        amount: 55,
        merchantName: 'Spotify',
        category: 'Subscriptions & Digital',
      }),
    ];

    const decTxs = txs.filter((t) => t.bookingDate.startsWith('2026-12'));
    const analysis = analyzeRecurringAndMerchants(txs, decTxs, '2026-12-18');
    expect(analysis.recurringItems.map((r) => r.merchantName)).toEqual(['Spotify']);
    expect(analysis.fixedVsDiscretionary.estimatedFixedMonthlyBaselinePln).toBe(55);
  });

  it('aligns computeWealthSpendingBridge FX basis in non-PLN base currencies and rejects >15d stale start snapshots', () => {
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
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const ratesStart: FxRates = { USD: 1, PLN: 4.0, EUR: 0.92, UAH: 40 };
    const ratesEnd: FxRates = { USD: 1, PLN: 4.2, EUR: 0.92, UAH: 40 };

    const snapStart: Snapshot = {
      id: '2026-11-01',
      date: '2026-11-01',
      note: null,
      debtsTotalBase: null,
      baseCurrency: 'USD',
      fxRates: ratesStart,
      balances: { acc_pko: 10000 },
      createdAt: '2026-11-01T12:00:00.000Z',
    };
    const snapEnd: Snapshot = {
      id: '2026-11-30',
      date: '2026-11-30',
      note: null,
      debtsTotalBase: null,
      baseCurrency: 'USD',
      fxRates: ratesEnd,
      balances: { acc_pko: 15000 }, // Exact +5,000 PLN growth, zero non-PKO accounts
      createdAt: '2026-11-30T12:00:00.000Z',
    };

    const pkoTxs: PkoTransaction[] = [
      makeTx({
        bookingDate: '2026-11-10',
        amount: 8000,
        direction: 'income',
        category: 'Salary & Income',
      }),
      makeTx({
        bookingDate: '2026-11-15',
        amount: 3000,
        direction: 'expense',
        category: 'Groceries',
      }),
    ];

    const bridgeUsd = computeWealthSpendingBridge({
      monthKey: '2026-11',
      snapshots: [snapStart, snapEnd],
      accounts,
      pkoTransactions: pkoTxs,
      baseCurrency: 'USD',
      latestRates: ratesEnd,
    });

    expect(bridgeUsd.available).toBe(true);
    // Both PKO cashflow (+5,000 PLN @ 4.0 = +$1,250) and FX-stripped real growth (+5,000 PLN @ 4.0 = +$1,250) match with 0 phantom drift!
    expect(bridgeUsd.pkoNetCashflowBase).toBe(1250);
    expect(bridgeUsd.realNetWorthGrowthBase).toBe(1250);
    expect(bridgeUsd.nonPkoDeltaBase).toBe(0);

    // Rejects stale start snapshot >15 days before monthStart when only 1 snapshot exists in-month
    const staleSnap: Snapshot = {
      ...snapStart,
      id: '2026-06-01',
      date: '2026-06-01',
    };
    const bridgeStale = computeWealthSpendingBridge({
      monthKey: '2026-11',
      snapshots: [staleSnap, snapEnd],
      accounts,
      pkoTransactions: pkoTxs,
      baseCurrency: 'PLN',
      latestRates: ratesEnd,
    });
    expect(bridgeStale.available).toBe(false);
  });

  it('fetches and caches date-specific historical FX rates and falls back cleanly if unavailable', async () => {
    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.includes('@2026-05-10/v1/currencies/usd.json')) {
        return new Response(
          JSON.stringify({
            date: '2026-05-10',
            usd: { usd: 1, pln: 3.88, eur: 0.91, uah: 39.5 },
          }),
          { status: 200 }
        );
      }
      if (url.includes('@latest') || url.includes('latest.currency-api')) {
        return new Response(
          JSON.stringify({
            date: '2026-12-18',
            usd: { usd: 1, pln: 4.05, eur: 0.94, uah: 41.2 },
          }),
          { status: 200 }
        );
      }
      return new Response('Not found', { status: 404 });
    }) as unknown as typeof fetch;

    const fx = new FxService(60_000, mockFetch);

    const hist1 = await fx.getRatesForDate('2026-05-10', '2026-12-18', 1_000);
    expect(hist1.source).toBe('live');
    expect(hist1.rates.PLN).toBe(3.88);

    // Second lookup hits historical cache without extra network fetch
    const hist2 = await fx.getRatesForDate('2026-05-10', '2026-12-18', 2_000);
    expect(hist2.source).toBe('cache');
    expect(hist2.rates.PLN).toBe(3.88);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Unavailable historical date falls back gracefully to live rates
    const fallback = await fx.getRatesForDate('2019-01-01', '2026-12-18', 3_000);
    expect(fallback.rates.PLN).toBe(4.05);
  });

  it('enforces security headers, PLN-only PKO account guard, bounded rate-limiter map, and OAuth callback state validation', async () => {
    process.env.ADMIN_PASSWORD = 'test-password';
    process.env.SESSION_SECRET = 'test-session-secret-key';

    // 1. LoginRateLimiter caps memory at <= 5000 IPs
    const limiter = new LoginRateLimiter(10, 15 * 60 * 1000);
    for (let i = 0; i < 5200; i++) {
      limiter.recordAttempt(`192.0.2.${i}`, 1_000_000);
    }
    // Internal map size must remain capped at 5000
    expect((limiter as unknown as { records: Map<string, unknown> }).records.size).toBeLessThanOrEqual(
      5000
    );

    // 2. Express security headers & POST /api/accounts PLN-only PKO validation
    const dummyDb = {} as AppDb;
    const app = createApp({ db: dummyDb, loginLimiter: limiter });

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-frame-options']).toBe('DENY');
    expect(health.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');

    const cookie = `wp_session=${encodeURIComponent(
      signSessionCookie(process.env.SESSION_SECRET)
    )}`;
    const badPkoAcc = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({
        name: 'USD Brokerage',
        type: 'investment',
        pillar: 'investment',
        currency: 'USD',
        color: '#10B981',
        isPkoLinked: true,
      });
    expect(badPkoAcc.status).toBe(400);
    expect(badPkoAcc.body.error).toContain('Only PLN accounts');

    // 3. Forged /auth/callback?error=... without valid pendingAuthState must NOT mutate DB sync status
    const updateSpy = vi.fn();
    const mockCallbackDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: 1,
                pendingAuthState: 'expected-secret-state',
                lastSyncStatus: 'ok',
              },
            ],
          }),
        }),
      }),
      update: updateSpy,
    } as unknown as AppDb;

    const callbackApp = createApp({
      db: mockCallbackDb,
      loginLimiter: limiter,
    });
    void createPkoCallbackHandler;

    const forgedRes = await request(callbackApp).get(
      '/auth/callback?error=access_denied&state=attacker-forged-state'
    );
    expect(forgedRes.status).toBe(302);
    expect(forgedRes.headers.location).toContain('pko=invalid_state');
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('exports /api/export/expenses-csv, blocks changing currency on accounts with recorded balances, and masks 500 SQL errors in production', async () => {
    process.env.ADMIN_PASSWORD = 'test-password';
    process.env.SESSION_SECRET = 'test-session-secret-key';
    const cookie = `wp_session=${encodeURIComponent(
      signSessionCookie(process.env.SESSION_SECRET)
    )}`;

    // 1. /api/export/expenses-csv streams CSV header + escaped transaction cells
    const csvMockDb = {
      select: () => ({
        from: () => ({
          orderBy: async () => [
            {
              id: 'pko_123',
              bookingDate: '2026-12-10',
              valueDate: '2026-12-10',
              amount: '42.50',
              signedAmount: '-42.50',
              currency: 'PLN',
              creditDebitIndicator: 'DBIT',
              direction: 'expense',
              category: 'Dining & Coffee',
              merchantName: 'Green Caffe, Nero',
              rawCounterparty: 'GREEN CAFFE',
              rawRemittance: 'Płatność kartą',
              counterpartyAccount: null,
              balanceAfter: '1250.00',
              isExcluded: false,
              isManualOverride: true,
              isRecurring: false,
              aiConfidence: null,
              userNote: 'Lunch, meeting',
              syncedAt: new Date('2026-12-10T10:00:00Z'),
            },
          ],
        }),
      }),
    } as unknown as AppDb;

    const csvApp = createApp({ db: csvMockDb, loginLimiter: new LoginRateLimiter() });
    const csvRes = await request(csvApp).get('/api/export/expenses-csv').set('Cookie', cookie);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('id,booking_date,value_date,merchant_name,category');
    expect(csvRes.text).toContain('"Green Caffe, Nero",Dining & Coffee,expense,DBIT,42.50,-42.50');
    expect(csvRes.text).toContain('"Lunch, meeting"');

    // 2. PATCH /api/accounts/:id blocks currency mutation when snapshot_balances has rows
    let selectCall = 0;
    const guardMockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              selectCall++;
              if (selectCall === 1) {
                return [
                  {
                    id: 'acc-1',
                    name: 'PKO Main',
                    type: 'bank',
                    pillar: 'liquid',
                    currency: 'PLN',
                    color: '#10B981',
                    isPkoLinked: false,
                    isArchived: false,
                    sortOrder: 0,
                    createdAt: new Date(),
                  },
                ];
              }
              return [{ snapshotId: '2026-12-01' }];
            },
          }),
        }),
      }),
    } as unknown as AppDb;

    const guardApp = createApp({ db: guardMockDb, loginLimiter: new LoginRateLimiter() });
    const patchRes = await request(guardApp)
      .patch('/api/accounts/acc-1')
      .set('Cookie', cookie)
      .send({ currency: 'EUR' });
    expect(patchRes.status).toBe(400);
    expect(patchRes.body.error).toContain('Cannot change currency');

    // 3. NODE_ENV=production masks raw DB error details on 500
    process.env.NODE_ENV = 'production';
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const brokenDb = {
      select: () => {
        throw new Error('FATAL SQL: relation "secret_internal_schema" failed');
      },
    } as unknown as AppDb;
    const prodApp = createApp({ db: brokenDb, loginLimiter: new LoginRateLimiter() });
    const errRes = await request(prodApp).get('/api/accounts').set('Cookie', cookie);
    errSpy.mockRestore();
    expect(errRes.status).toBe(500);
    expect(errRes.body.error).toBe('Internal server error');
  });

  it('resolves actual card purchase date when a PKO hold unblocks days later without altering bookingDate or matching invoice dates', () => {
    // 1. Enable Banking normalizer prioritizes raw.transaction_date over settlement raw.value_date while keeping bookingDate intact
    const normalized = normalizeEnableBankingTransactions([
      {
        entry_reference: 'CARD-SETTLED-1',
        status: 'BOOK',
        booking_date: '2026-12-20',
        value_date: '2026-12-20',
        transaction_date: '2026-12-18',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '64.90', currency: 'PLN' },
        remittance_information: ['Adres: BIEDRONKA WARSZAWA'],
      },
      {
        entry_reference: 'CARD-SETTLED-2',
        status: 'BOOK',
        booking_date: '2026-12-20',
        value_date: '2026-12-20',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '19.50', currency: 'PLN' },
        remittance_information: [
          'Lokalizacja: Kraj: POLSKA Miasto: WARSZAWA Adres: ZABKA Z421 Tytuł: 00049281 Płatność kartą 18.12.2026 Nr karty 4251xx1234',
        ],
      },
    ]);

    expect(normalized[0].bookingDate).toBe('2026-12-20');
    expect(normalized[0].valueDate).toBe('2026-12-18');
    expect(normalized[1].bookingDate).toBe('2026-12-20');
    expect(normalized[1].valueDate).toBe('2026-12-18');

    // 2. Retroactively resolves Paid date on already-stored DB rows where valueDate equaled bookingDate
    expect(
      resolveEarlierPurchaseDate({
        bookingDate: '2026-12-20',
        valueDate: '2026-12-20',
        rawRemittance: 'Tytuł: Płatność kartą 18.12.2026 GREEN CAFFE NERO',
      })
    ).toBe('2026-12-18');

    expect(
      resolveEarlierPurchaseDate({
        bookingDate: '2026-12-20',
        valueDate: '2026-12-18',
        rawRemittance: 'Adres: ALLEGRO.PL',
      })
    ).toBe('2026-12-18');

    // 3. Same-day purchases and bank transfers referencing older invoice dates return null (zero clutter / zero false backdating)
    expect(
      resolveEarlierPurchaseDate({
        bookingDate: '2026-12-20',
        valueDate: '2026-12-20',
        rawRemittance: 'Tytuł: Płatność kartą 20.12.2026 BIEDRONKA',
      })
    ).toBeNull();

    expect(
      resolveEarlierPurchaseDate({
        bookingDate: '2026-12-20',
        valueDate: '2026-12-20',
        rawRemittance: 'Faktura FV/12/2026 z dnia 01.12.2026 za usługi',
      })
    ).toBeNull();
  });

  it('never overwrites real local business names with "Mobil", "Apple Store", or "Google" on phone/wallet payments', () => {
    // 1. Local cafe paid via Mobile / Visa Mobile / Apple Pay keeps its real business name instead of turning into "Mobil"
    const mobileWalletRemittance =
      'Lokalizacja: Kraj: POLSKA Miasto: WARSZAWA Adres: KAWIARNIA DOBRA KARMA Tytuł: 00049281 Płatność zbliżeniowa Mobile 18.12.2026 Visa Mobile Apple Pay';
    const cleaned = cleanPkoRemittanceAndMerchant(mobileWalletRemittance, null);
    expect(cleaned.merchantName).toBe('Kawiarnia Dobra Karma');

    const detResult = categorizePolishPkoDeterministically({
      id: 'tx-local-cafe-mobile',
      bookingDate: '2026-12-20',
      amount: 34.5,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: cleaned.merchantName,
      rawCounterparty: null,
      rawRemittance: mobileWalletRemittance,
    });
    expect(detResult.merchantName).toBe('Kawiarnia Dobra Karma');
    expect(detResult.merchantName).not.toBe('Mobil');
    expect(detResult.category).not.toBe('Transport & Fuel');

    // 2. Local bakery paid via Google Pay does not turn into "Google" subscription
    const googlePayRemittance =
      'Lokalizacja: Kraj: POLSKA Miasto: KRAKOW Adres: CUKIERNIA MALINOWA Tytuł: Płatność zbliżeniowa Google Pay';
    const cleanedGpay = cleanPkoRemittanceAndMerchant(googlePayRemittance, null);
    const gpayResult = categorizePolishPkoDeterministically({
      id: 'tx-local-bakery-gpay',
      bookingDate: '2026-12-20',
      amount: 28.0,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: cleanedGpay.merchantName,
      rawCounterparty: null,
      rawRemittance: googlePayRemittance,
    });
    expect(gpayResult.merchantName).toBe('Cukiernia Malinowa');
    expect(gpayResult.category).not.toBe('Subscriptions & Digital');

    // 3. Generic "Mobile" counterparty label still looks through to Adres: real business name
    const genericMobileCounterparty = cleanPkoRemittanceAndMerchant(
      'Lokalizacja: Kraj: POLSKA Miasto: WROCLAW Adres: BARBER STUDIO MAREK Tytuł: Płatność mobilna',
      'Mobile'
    );
    expect(genericMobileCounterparty.merchantName).toBe('Barber Studio Marek');

    // 4. Payment gateway ("PayPro S.A.") still looks through remittance into real OSM brand ("Wólczanka")
    const gatewayWolczanka = categorizePolishPkoDeterministically({
      id: 'tx-gateway-wolczanka',
      bookingDate: '2026-12-20',
      amount: 199,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'PayPro S.A.',
      rawCounterparty: 'PayPro S.A.',
      rawRemittance: 'Tytuł: P24-123456 WOLCZANKA',
    });
    expect(gatewayWolczanka.merchantName).toBe('Wólczanka');
    expect(gatewayWolczanka.category).toBe('Shopping & Gear');
  });
});
