import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  computeCategoryBreakdown,
  computeExpenseTimelineWindow,
  computeMonthlyBurnCurve,
} from '../shared/expenseAnalytics';
import { computeDeterministicMilestoneAnalysis } from '../shared/milestones';
import {
  cleanPkoRemittanceAndMerchant,
  isPendingPkoTransaction,
  PENDING_PKO_ID_PREFIX,
} from '../shared/pkoRemittance';
import { computeLiquidRunway } from '../shared/wealthBridges';
import {
  ConsentExpiredError,
  EnableBankingClient,
} from '../server/src/pko/enableBanking';
import {
  normalizeEnableBankingTransactions,
  reconcileSettledPendingRows,
  type ExistingPendingDbRow,
  type PlannedNewTransactionRow,
} from '../server/src/pko/syncService';

describe('Phase 2: Live Pending/Blocked Card Holds, Settlement Carryover & Shared Modularization', () => {
  it('normalizes unbooked HOLD and PDNG card holds without booking_date and deduplicates against BOOK refs', () => {
    const rawItems = [
      // 1. Live PolishAPI card hold (HOLD) with no booking_date, only transaction_date
      {
        entry_reference: 'HOLD_ZABKA_01',
        status: 'HOLD',
        transaction_date: '2026-12-28',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '24.50', currency: 'PLN' },
        remittance_information: ['Adres: ZABKA Z1024 WARSZAWA Płatność kartą'],
      },
      // 2. Pending card hold with no dates on object except inside Polish remittance + fallbackDate
      {
        status: 'PDNG',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '59.90', currency: 'PLN' },
        note: 'Płatność kartą 28.12.2026 ALLEGRO.PL',
      },
      // 3. Transition duplicate: same entry_reference appears in both BOOK and PDNG -> only BOOK kept
      {
        entry_reference: 'REF_SETTLED_99',
        status: 'BOOK',
        booking_date: '2026-12-29',
        transaction_date: '2026-12-27',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '120.00', currency: 'PLN' },
        remittance_information: ['BIEDRONKA'],
      },
      {
        entry_reference: 'REF_SETTLED_99',
        status: 'PDNG',
        transaction_date: '2026-12-27',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '120.00', currency: 'PLN' },
        remittance_information: ['BIEDRONKA'],
      },
    ];

    const normalized = normalizeEnableBankingTransactions(rawItems, {
      includePending: true,
      fallbackDate: '2026-12-29',
    });

    expect(normalized).toHaveLength(3);

    const booked = normalized.find((t) => t.id === 'pko_REF_SETTLED_99')!;
    expect(booked.isPending).toBeUndefined();
    expect(isPendingPkoTransaction(booked)).toBe(false);
    expect(booked.bookingDate).toBe('2026-12-29');
    expect(booked.valueDate).toBe('2026-12-27');

    const zabkaHold = normalized.find((t) => t.id === `${PENDING_PKO_ID_PREFIX}HOLD_ZABKA_01`)!;
    expect(zabkaHold.isPending).toBe(true);
    expect(isPendingPkoTransaction(zabkaHold)).toBe(true);
    expect(zabkaHold.bookingDate).toBe('2026-12-28');
    expect(zabkaHold.balanceAfter).toBeNull();

    const allegroHold = normalized.find((t) => t.id.startsWith(`${PENDING_PKO_ID_PREFIX}hash_`))!;
    expect(allegroHold.isPending).toBe(true);
    expect(allegroHold.bookingDate).toBe('2026-12-28');
    expect(allegroHold.fallbackMerchantName.toLowerCase()).toContain('allegro');
  });

  it('fetches HOLD and PDNG transactions from Enable Banking and degrades gracefully on non-auth ASPSP errors', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      requestedUrls.push(url);

      if (url.includes('transaction_status=HOLD')) {
        return new Response(
          JSON.stringify({
            transactions: [
              // ASPSP omits status inside HOLD response -> client tags status: 'HOLD'
              {
                entry_reference: 'H-777',
                transaction_date: '2026-12-28',
                credit_debit_indicator: 'DBIT',
                transaction_amount: { amount: '42.00', currency: 'PLN' },
                remittance_information: ['LIDL'],
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('transaction_status=PDNG')) {
        // Simulate ASPSP returning 422 unsupported filter on PDNG -> must not break HOLD result!
        return new Response(JSON.stringify({ message: 'PDNG not supported' }), {
          status: 422,
        });
      }

      return new Response(JSON.stringify({ transactions: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new EnableBankingClient(
      () => ({
        appId: 'app-test',
        privateKeyRaw: privateKey,
        redirectUrl: 'https://example.com/cb',
      }),
      mockFetch
    );

    const res = await client.fetchPendingAndHoldTransactions('acc-1', '2026-12-15');
    expect(res.succeeded).toBe(true);
    expect(res.transactions).toHaveLength(1);
    expect(res.transactions[0].status).toBe('HOLD');
    expect(requestedUrls.some((u) => u.includes('transaction_status=HOLD'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('transaction_status=PDNG'))).toBe(true);

    // 401 still throws ConsentExpiredError immediately
    const expiredClient = new EnableBankingClient(
      () => ({
        appId: 'app-test',
        privateKeyRaw: privateKey,
        redirectUrl: 'https://example.com/cb',
      }),
      (async () =>
        new Response(JSON.stringify({ message: 'Expired' }), {
          status: 401,
        })) as unknown as typeof fetch
    );
    await expect(
      expiredClient.fetchPendingAndHoldTransactions('acc-1', '2026-12-15')
    ).rejects.toBeInstanceOf(ConsentExpiredError);
  });

  it('replaces settled pending holds without duplicates, carries over manual overrides/notes, and guards transient rate-limits', () => {
    const existingPendingRows: ExistingPendingDbRow[] = [
      // 1. Hold that user manually edited & added note to yesterday, now settled with a new BOOK ID & slight FX drift (99.00 -> 100.20)
      {
        id: 'pko_pdng_HOLD_SPOTIFY',
        bookingDate: '2026-12-27',
        valueDate: '2026-12-27',
        amount: '99.00',
        creditDebitIndicator: 'DBIT',
        direction: 'expense',
        category: 'Entertainment & Travel',
        merchantName: 'Spotify Duo Custom',
        rawCounterparty: 'SPOTIFY AB',
        rawRemittance: 'SPOTIFY STOCKHOLM',
        isExcluded: false,
        isManualOverride: true,
        isRecurring: true,
        userNote: 'Shared music plan',
      },
      // 2. Hold still active at bank today -> must NOT be deleted
      {
        id: 'pko_pdng_HOLD_ACTIVE',
        bookingDate: '2026-12-28',
        valueDate: '2026-12-28',
        amount: '35.00',
        creditDebitIndicator: 'DBIT',
        direction: 'expense',
        category: 'Dining & Coffee',
        merchantName: 'Green Caffe Nero',
        rawCounterparty: null,
        rawRemittance: 'GREEN CAFFE NERO',
        isExcluded: false,
        isManualOverride: false,
        isRecurring: false,
        userNote: null,
      },
      // 3. Released/cancelled hotel pre-auth hold no longer returned by bank -> must be deleted when pendingFetchSucceeded
      {
        id: 'pko_pdng_HOLD_RELEASED',
        bookingDate: '2026-12-24',
        valueDate: '2026-12-24',
        amount: '400.00',
        creditDebitIndicator: 'DBIT',
        direction: 'expense',
        category: 'Entertainment & Travel',
        merchantName: 'Hotel Deposit',
        rawCounterparty: 'HOTEL',
        rawRemittance: 'PREAUTH HOTEL',
        isExcluded: false,
        isManualOverride: false,
        isRecurring: false,
        userNote: null,
      },
    ];

    const newlyBookedRow: PlannedNewTransactionRow = {
      id: 'pko_BOOK_PERMANENT_881',
      bookingDate: '2026-12-29',
      valueDate: '2026-12-27',
      amount: '100.20',
      signedAmount: '-100.20',
      currency: 'PLN',
      creditDebitIndicator: 'DBIT',
      direction: 'expense',
      category: 'Other',
      merchantName: 'Spotify',
      rawCounterparty: 'SPOTIFY AB',
      rawRemittance: 'Płatność kartą 27.12.2026 SPOTIFY STOCKHOLM',
      counterpartyAccount: null,
      balanceAfter: '4500.00',
      isExcluded: false,
      isManualOverride: false,
      isRecurring: false,
      aiConfidence: 0.5,
      userNote: null,
    };

    const reconciled = reconcileSettledPendingRows({
      toInsert: [newlyBookedRow],
      existingPendingRows,
      activePendingIds: new Set(['pko_pdng_HOLD_ACTIVE']),
      pendingFetchSucceeded: true,
      todayWarsaw: '2026-12-29',
    });

    expect(reconciled.stalePendingIdsToDelete).toEqual([
      'pko_pdng_HOLD_SPOTIFY',
      'pko_pdng_HOLD_RELEASED',
    ]);
    expect(reconciled.carriedOverOverridesCount).toBe(1);
    expect(reconciled.reconciledToInsert[0]).toMatchObject({
      id: 'pko_BOOK_PERMANENT_881',
      category: 'Entertainment & Travel',
      merchantName: 'Spotify Duo Custom',
      isRecurring: true,
      isManualOverride: true,
      userNote: 'Shared music plan',
    });

    // When pendingFetchSucceeded === false (e.g. temporary 429 on getHolds), unmatched recent holds stay safe
    const transientFailure = reconcileSettledPendingRows({
      toInsert: [],
      existingPendingRows: [existingPendingRows[2]],
      activePendingIds: new Set(),
      pendingFetchSucceeded: false,
      todayWarsaw: '2026-12-29',
    });
    expect(transientFailure.stalePendingIdsToDelete).toHaveLength(0);
  });

  it('exposes modularized shared analytics and deterministic milestone projections cleanly', () => {
    expect(cleanPkoRemittanceAndMerchant('Adres: BIEDRONKA NR 12').merchantName).toBe(
      'Biedronka'
    );
    expect(
      computeCategoryBreakdown([
        {
          amount: 120,
          direction: 'expense',
          category: 'Groceries',
          isExcluded: false,
        },
      ])[0]?.netExpense
    ).toBe(120);

    const win = computeExpenseTimelineWindow('month', null, '2026-12-29', [
      { bookingDate: '2026-12-28', valueDate: '2026-12-28' },
    ]);
    expect(win.activeKey).toBe('2026-12');

    const burn = computeMonthlyBurnCurve(
      [
        {
          bookingDate: '2026-12-28',
          amount: 90,
          direction: 'expense',
          isExcluded: false,
        },
      ],
      '2026-12',
      '2026-12-29'
    );
    expect(burn.currentCumulativePln).toBe(90);

    const runway = computeLiquidRunway({
      liquidPillarBase: 30000,
      baseCurrency: 'PLN',
      latestRates: { USD: 1, PLN: 4, EUR: 0.92, UAH: 41 },
      pkoTransactions: [
        {
          bookingDate: '2026-11-15',
          amount: 3000,
          direction: 'expense',
          isExcluded: false,
        },
        {
          bookingDate: '2026-12-20',
          amount: 3000,
          direction: 'expense',
          isExcluded: false,
        },
      ],
      todayStr: '2026-12-29',
    });
    expect(runway.hasEnoughHistory).toBe(true);

    const msAnalysis = computeDeterministicMilestoneAnalysis({
      accounts: [
        {
          id: 'a1',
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
      ],
      snapshots: [
        {
          id: '2026-10-01',
          date: '2026-10-01',
          note: null,
          debtsTotalBase: null,
          baseCurrency: 'PLN',
          fxRates: { USD: 1, PLN: 4, EUR: 0.92, UAH: 41 },
          balances: { a1: 40000 },
          createdAt: '2026-10-01T00:00:00Z',
        },
        {
          id: '2026-12-01',
          date: '2026-12-01',
          note: null,
          debtsTotalBase: null,
          baseCurrency: 'PLN',
          fxRates: { USD: 1, PLN: 4, EUR: 0.92, UAH: 41 },
          balances: { a1: 50000 },
          createdAt: '2026-12-01T00:00:00Z',
        },
      ],
      milestones: [
        {
          id: 'm1',
          title: '100k PLN Goal',
          targetAmount: 100000,
          currency: 'PLN',
          createdDate: '2026-10-01',
          targetDate: '2028-01-01',
          accomplishedDate: null,
          isAccomplished: false,
          sortOrder: 0,
        },
      ],
      baseCurrency: 'PLN',
      latestRates: { USD: 1, PLN: 4, EUR: 0.92, UAH: 41 },
      todayDate: '2026-12-01',
    });

    expect(msAnalysis.monthlyRealVelocityBase).toBeGreaterThan(4500);
    expect(msAnalysis.projections[0]?.currentProgressPct).toBe(50);
    expect(msAnalysis.projections[0]?.onTrackForTargetDate).toBe(true);
  });
});
