import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  cleanPkoRemittanceAndMerchant,
  computeCategoryBreakdown,
  computeExpenseCashflowKpis,
  computeExpenseTimelineWindow,
  extractAvailableExpensePeriods,
  groupTransactionsByMerchant,
  isPaymentGatewayName,
  isTransactionNeedsReview,
  matchUserCategoryRule,
} from '../shared/pko';
import type { PkoCategoryRule, PkoTransaction } from '../shared/schemas';
import {
  categorizeNewTransactionsWithGemini,
  categorizePolishPkoDeterministically,
  type CategorizerInputItem,
} from '../server/src/pko/categorizer';
import { clearOpenDataCachesForTests } from '../server/src/pko/openDataEnricher';
import {
  ConsentExpiredError,
  EnableBankingClient,
  selectActivePlnAccount,
  selectPrimaryBalance,
  signEnableBankingJwt,
  type EnableBankingRawTransaction,
} from '../server/src/pko/enableBanking';
import {
  normalizeEnableBankingTransactions,
  planPkoTransactionSync,
} from '../server/src/pko/syncService';

describe('PKO PSD2 Normalizer, Polish Cleaner, Offset Netting & Rule Precedence', () => {
  it('generates distinct deterministic txIds for identical same-day coffees, normalizes PDNG/HOLD holds as pko_pdng_*, and skips CNCL/RJCT', () => {
    const coffeeRaw: EnableBankingRawTransaction = {
      status: 'BOOK',
      booking_date: '2026-12-12',
      credit_debit_indicator: 'DBIT',
      transaction_amount: { amount: '18.50', currency: 'PLN' },
      remittance_information: [
        'Tytuł: Płatność kartą 12.12.2026 GREEN CAFFE NERO Lokalizacja: Kraj: POLSKA Miasto: WARSZAWA Adres: GREEN CAFFE NERO',
      ],
    };

    const pendingHold: EnableBankingRawTransaction = {
      status: 'PDNG',
      transaction_date: '2026-12-12',
      credit_debit_indicator: 'DBIT',
      transaction_amount: { amount: '99.00', currency: 'PLN' },
      remittance_information: ['Pending card hold'],
    };

    const cancelledTx: EnableBankingRawTransaction = {
      status: 'CNCL',
      booking_date: '2026-12-12',
      credit_debit_indicator: 'DBIT',
      transaction_amount: { amount: '50.00', currency: 'PLN' },
      remittance_information: ['Cancelled hold'],
    };

    const batch1 = normalizeEnableBankingTransactions([
      coffeeRaw,
      pendingHold,
      cancelledTx,
      { ...coffeeRaw },
    ]);

    expect(batch1).toHaveLength(3); // 2 BOOK + 1 PDNG (CNCL skipped)
    expect(batch1[0].id).toMatch(/^pko_hash_[0-9a-f]{24}$/);
    expect(batch1[1].id).toMatch(/^pko_hash_[0-9a-f]{24}$/);
    expect(batch1[0].id).not.toBe(batch1[1].id);
    expect(batch1[0].signedAmount).toBe(-18.5);
    expect(batch1[0].amount).toBe(18.5);
    expect(batch1[2].id).toMatch(/^pko_pdng_hash_[0-9a-f]{24}$/);
    expect(batch1[2].isPending).toBe(true);
    expect(batch1[2].bookingDate).toBe('2026-12-12');

    // Re-running with an unrelated grocery transaction in between keeps exact same deterministic IDs
    const batch2 = normalizeEnableBankingTransactions([
      coffeeRaw,
      {
        entry_reference: 'REF-BIEDRONKA-001',
        status: 'BOOK',
        booking_date: '2026-12-12',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '64.20', currency: 'PLN' },
        remittance_information: ['BIEDRONKA'],
      },
      { ...coffeeRaw },
    ]);

    expect(batch2).toHaveLength(3);
    expect(batch2[0].id).toBe(batch1[0].id);
    expect(batch2[1].id).toBe('pko_REF-BIEDRONKA-001');
    expect(batch2[2].id).toBe(batch1[1].id);
  });

  it('cleans Polish PKO remittance strings and strips boilerplate, location tags, and card masks', () => {
    const cardPayment = cleanPkoRemittanceAndMerchant(
      'Lokalizacja: Kraj: POLSKA Miasto: WARSZAWA Adres: BIEDRONKA NR 4215 Tytuł: 0004928174 7482910023847 Płatność kartą 11.12.2026 Nr karty 4251xx1234',
      null
    );
    expect(cardPayment.merchantName).toBe('Biedronka');

    const blikWeb = cleanPkoRemittanceAndMerchant(
      'Tytuł: 00938172391 Płatność web - kod mobilny ALLEGRO.PL Lokalizacja: Kraj: POLSKA Adres: allegro.pl',
      null
    );
    expect(blikWeb.merchantName.toLowerCase()).toContain('allegro');

    const orlen = categorizePolishPkoDeterministically({
      id: 'tx-1',
      bookingDate: '2026-12-10',
      amount: 240,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Orlen',
      rawCounterparty: null,
      rawRemittance: 'ORLEN STACJA PALIW WARSZAWA',
    });
    expect(orlen.category).toBe('Transport & Fuel');
    expect(orlen.direction).toBe('expense');

    const blikFriendSplit = categorizePolishPkoDeterministically({
      id: 'tx-2',
      bookingDate: '2026-12-10',
      amount: 100,
      creditDebitIndicator: 'CRDT',
      fallbackMerchantName: 'Jan Kowalski',
      rawCounterparty: 'JAN KOWALSKI',
      rawRemittance: 'Tytuł: Przelew na telefon przychodzący za obiad pizza',
    });
    expect(blikFriendSplit.direction).toBe('offset');
    expect(blikFriendSplit.category).toBe('Dining & Coffee');
  });

  it('nets BLIK friend-split offsets against Real Net Spending and category totals without inflating income', () => {
    const txs: Array<
      Pick<PkoTransaction, 'amount' | 'direction' | 'category' | 'isExcluded'>
    > = [
      // Paid 200 PLN restaurant bill
      {
        amount: 200,
        direction: 'expense',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      // Friend sent +100 PLN BLIK reimbursement for their half
      {
        amount: 100,
        direction: 'offset',
        category: 'Dining & Coffee',
        isExcluded: false,
      },
      // Groceries 300 PLN
      {
        amount: 300,
        direction: 'expense',
        category: 'Groceries',
        isExcluded: false,
      },
      // Salary 10,000 PLN
      {
        amount: 10000,
        direction: 'income',
        category: 'Salary & Income',
        isExcluded: false,
      },
      // Own transfer to XTB 2,000 PLN (excluded)
      {
        amount: 2000,
        direction: 'transfer',
        category: 'Internal / Transfer',
        isExcluded: true,
      },
    ];

    const kpis = computeExpenseCashflowKpis(txs, 10);
    expect(kpis.grossSpending).toBe(500); // 200 + 300
    expect(kpis.offsetTotal).toBe(100);
    expect(kpis.realNetSpending).toBe(400); // 500 - 100
    expect(kpis.dailyBurnRate).toBe(40); // 400 / 10d
    expect(kpis.realIncome).toBe(10000); // not 10,100!
    expect(kpis.netCashflow).toBe(9600); // 10,000 - 400
    expect(kpis.savingsRatePct).toBe(96);
    expect(kpis.excludedTotal).toBe(2000);
    expect(kpis.excludedCount).toBe(1);

    const categories = computeCategoryBreakdown(txs);
    const dining = categories.find((c) => c.category === 'Dining & Coffee')!;
    const groceries = categories.find((c) => c.category === 'Groceries')!;

    expect(dining.grossExpense).toBe(200);
    expect(dining.offsetAmount).toBe(100);
    expect(dining.netExpense).toBe(100); // 200 PLN Dining - 100 PLN BLIK offset = 100 PLN net!
    expect(groceries.netExpense).toBe(300);
    expect(groceries.sharePct).toBe(75);
    expect(dining.sharePct).toBe(25);
  });

  it('enforces user rule precedence over AI categorizer and strictly preserves isManualOverride rows', async () => {
    const rules: PkoCategoryRule[] = [
      {
        id: 'r-generic',
        matchPattern: 'UBER',
        category: 'Transport & Fuel',
        direction: 'expense',
        isExcluded: false,
        cleanMerchantName: 'Uber Ride',
        createdAt: '2026-12-01T00:00:00Z',
      },
      {
        id: 'r-specific',
        matchPattern: 'UBER EATS',
        category: 'Dining & Coffee',
        direction: 'expense',
        isExcluded: false,
        cleanMerchantName: 'Uber Eats',
        createdAt: '2026-12-02T00:00:00Z',
      },
    ];

    // Longest pattern ("UBER EATS") wins over shorter ("UBER")
    const matched = matchUserCategoryRule(
      {
        merchantName: 'Uber Eats',
        rawCounterparty: 'UBER EATS AMSTERDAM',
        rawRemittance: 'Płatność kartą UBER EATS',
      },
      rules
    );
    expect(matched?.id).toBe('r-specific');

    const normalized = normalizeEnableBankingTransactions([
      // 1. Existing manually overridden row -> must NEVER be re-categorized or overwritten
      {
        entry_reference: 'EXISTING_MANUAL_1',
        status: 'BOOK',
        booking_date: '2026-12-10',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '55.00', currency: 'PLN' },
        remittance_information: ['UBER EATS'],
        balance_after_transaction: { amount: '1200.00', currency: 'PLN' },
      },
      // 2. Brand-new row matched by user rule -> must NOT call AI categorizer
      {
        entry_reference: 'NEW_RULE_MATCH_2',
        status: 'BOOK',
        booking_date: '2026-12-11',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '42.00', currency: 'PLN' },
        remittance_information: ['UBER EATS WARSZAWA'],
      },
      // 3. Brand-new unmatched row -> sent to AI categorizer
      {
        entry_reference: 'NEW_AI_ROW_3',
        status: 'BOOK',
        booking_date: '2026-12-12',
        credit_debit_indicator: 'DBIT',
        transaction_amount: { amount: '129.00', currency: 'PLN' },
        remittance_information: ['EMPIK S.A. WARSZAWA'],
      },
    ]);

    const existingById = new Map([
      [
        'pko_EXISTING_MANUAL_1',
        { id: 'pko_EXISTING_MANUAL_1', isManualOverride: true, balanceAfter: null },
      ],
    ]);

    const mockAiCategorizer = vi.fn(async (items: readonly CategorizerInputItem[]) =>
      items.map((it) => ({
        id: it.id,
        category: 'Shopping & Gear' as const,
        direction: 'expense' as const,
        merchantName: 'Empik',
        isExcluded: false,
        isRecurring: false,
        aiConfidence: 0.96,
        source: 'gemini' as const,
      }))
    );

    const plan = await planPkoTransactionSync({
      normalizedTxs: normalized,
      existingById,
      rules,
      categorizer: mockAiCategorizer,
    });

    // Existing row skipped AND because isManualOverride === true, not even balanceAfterUpdates touches it
    expect(plan.existingSkippedCount).toBe(1);
    expect(plan.balanceAfterUpdates).toHaveLength(0);

    // AI categorizer called ONLY for the 1 unmatched brand-new row
    expect(mockAiCategorizer).toHaveBeenCalledTimes(1);
    expect(mockAiCategorizer.mock.calls[0][0]).toHaveLength(1);
    expect(mockAiCategorizer.mock.calls[0][0][0].id).toBe('pko_NEW_AI_ROW_3');

    expect(plan.rulesMatchedCount).toBe(1);
    expect(plan.geminiCategorizedCount).toBe(1);
    expect(plan.toInsert).toHaveLength(2);

    const ruleInserted = plan.toInsert.find((r) => r.id === 'pko_NEW_RULE_MATCH_2')!;
    expect(ruleInserted.category).toBe('Dining & Coffee');
    expect(ruleInserted.merchantName).toBe('Uber Eats');

    const aiInserted = plan.toInsert.find((r) => r.id === 'pko_NEW_AI_ROW_3')!;
    expect(aiInserted.category).toBe('Shopping & Gear');
    expect(aiInserted.merchantName).toBe('Empik');
  });

  it('signs RS256 Enable Banking JWTs across escaped/base64 PEMs, picks active PLN account, and falls back 179d -> 89d', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    // Test escaped \n and base64 formats
    const escapedKey = privateKey.replace(/\n/g, '\\n');
    const base64Key = Buffer.from(privateKey, 'utf8').toString('base64');

    const jwt1 = await signEnableBankingJwt('app-uuid-123', escapedKey, 1_760_000_000_000);
    const jwt2 = await signEnableBankingJwt('app-uuid-123', base64Key, 1_760_000_000_000);
    expect(jwt1.split('.')).toHaveLength(3);
    expect(jwt2.split('.')).toHaveLength(3);

    // Active PLN account selection ignores EUR and DISABLED accounts
    const selected = selectActivePlnAccount([
      { uid: 'eur-1', currency: 'EUR', status: 'ENABLED', iban: 'PL11102000000000000000009999' },
      { uid: 'pln-inactive', currency: 'PLN', status: 'DISABLED', iban: 'PL11102000000000000000008888' },
      { uid: 'pln-active', currency: 'PLN', status: 'ENABLED', account_id: { iban: 'PL61102010260000042270201234' } },
    ]);
    expect(selected.uid).toBe('pln-active');
    expect(selected.ibanMasked).toBe('PL61 •••• •••• 1234');

    // Balance selector prefers Available balance (ITAV / CLAV / XPCD — card holds deducted) over Booked (CLBD)
    // and computes blockedHoldsAmount = max(0, booked - available)
    const pickedAvailable = selectPrimaryBalance([
      { balance_type: 'CLBD', balance_amount: { amount: '3000.00', currency: 'PLN' } },
      { balance_type: 'CLAV', balance_amount: { amount: '2680.00', currency: 'PLN' } },
    ]);
    expect(pickedAvailable?.amount).toBe(2680);
    expect(pickedAvailable?.bookedAmount).toBe(3000);
    expect(pickedAvailable?.blockedHoldsAmount).toBe(320);

    // Strips overdraft credit_limit when credit_limit_included === true so own available money is returned
    const pickedWithOverdraft = selectPrimaryBalance([
      { balance_type: 'CLBD', balance_amount: { amount: '3000.00', currency: 'PLN' } },
      {
        balance_type: 'ITAV',
        balance_amount: { amount: '7680.00', currency: 'PLN' },
        credit_limit_included: true,
        credit_limit: { amount: '5000.00', currency: 'PLN' },
      },
    ]);
    expect(pickedWithOverdraft?.amount).toBe(2680);
    expect(pickedWithOverdraft?.bookedAmount).toBe(3000);
    expect(pickedWithOverdraft?.blockedHoldsAmount).toBe(320);

    // Falls back to CLBD when bank only returns booked balance (blockedHoldsAmount stays null)
    const pickedFallbackBooked = selectPrimaryBalance([
      { balance_type: 'CLBD', balance_amount: { amount: '1420.50', currency: 'PLN' } },
    ]);
    expect(pickedFallbackBooked?.amount).toBe(1420.5);
    expect(pickedFallbackBooked?.bookedAmount).toBe(1420.5);
    expect(pickedFallbackBooked?.blockedHoldsAmount).toBeNull();

    // Verify 179d -> 89d fallback and ConsentExpiredError on 401
    let authCalls = 0;
    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.includes('/aspsps')) {
        return new Response(
          JSON.stringify({
            aspsps: [{ name: 'PKO Bank Polski', country: 'PL', maximum_consent_validity: 7776000 }],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/auth')) {
        authCalls++;
        if (authCalls === 1) {
          return new Response(JSON.stringify({ message: 'valid_until exceeds 90 days' }), {
            status: 400,
          });
        }
        return new Response(JSON.stringify({ url: 'https://enablebanking.com/redirect-pko' }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ message: 'Session expired' }), { status: 401 });
    }) as unknown as typeof fetch;

    const client = new EnableBankingClient(
      () => ({
        appId: 'app-uuid-123',
        privateKeyRaw: escapedKey,
        redirectUrl: 'https://example.up.railway.app/auth/callback',
      }),
      mockFetch
    );

    const started = await client.startAuthorization('state-xyz');
    expect(authCalls).toBe(2);
    expect(started.consentDays).toBe(89);
    expect(started.url).toBe('https://enablebanking.com/redirect-pko');

    await expect(client.fetchLatestBalance('pln-active')).rejects.toBeInstanceOf(
      ConsentExpiredError
    );
  });

  it('looks past Polish payment gateways (PayPro/Przelewy24/PayU), maps legal entities, and matches Polish diacritics', () => {
    // 1. PayPro S.A. gateway counterparty with underlying store in Adres:
    const gatewayWithStore = cleanPkoRemittanceAndMerchant(
      'Tytuł: P24-X991-827 Płatność web - kod mobilny Lokalizacja: Kraj: POLSKA Adres: allegro.pl',
      'PayPro S.A.'
    );
    expect(isPaymentGatewayName('PayPro S.A.')).toBe(true);
    expect(gatewayWithStore.merchantName.toLowerCase()).toContain('allegro');
    expect(isPaymentGatewayName(gatewayWithStore.merchantName)).toBe(false);

    // 2. Opaque gateway with only an order number stays honest ('Other' / low confidence)
    const opaqueGateway = cleanPkoRemittanceAndMerchant(
      'Tytuł: P24-991827361',
      'PayPro S.A.'
    );
    expect(isPaymentGatewayName(opaqueGateway.merchantName)).toBe(true);
    const opaqueCat = categorizePolishPkoDeterministically({
      id: 'tx-opaque',
      bookingDate: '2026-12-11',
      amount: 89.99,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: opaqueGateway.merchantName,
      rawCounterparty: 'PayPro S.A.',
      rawRemittance: 'Tytuł: P24-991827361',
    });
    expect(opaqueCat.category).toBe('Other');
    expect(opaqueCat.aiConfidence).toBeLessThan(0.55);

    // 3. Polish legal corporate entities (Jeronimo Martins -> Biedronka, TERG -> Media Expert)
    const jeronimo = cleanPkoRemittanceAndMerchant(
      'Płatność kartą JERONIMO MARTINS POLSKA S.A. KOSTRZYN',
      'JERONIMO MARTINS POLSKA S.A.'
    );
    expect(jeronimo.merchantName).toBe('Biedronka');

    const terg = cleanPkoRemittanceAndMerchant(
      'Zakup TERG S.A. ZLOTOW',
      'TERG S.A.'
    );
    expect(terg.merchantName).toBe('Media Expert');
    const tergCat = categorizePolishPkoDeterministically({
      id: 'tx-terg',
      bookingDate: '2026-12-11',
      amount: 499,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: terg.merchantName,
      rawCounterparty: 'TERG S.A.',
      rawRemittance: 'Zakup TERG S.A.',
    });
    expect(tergCat.category).toBe('Shopping & Gear');

    // 4. Unicode Polish diacritics (Żabka, Urząd Skarbowy)
    const zabkaCat = categorizePolishPkoDeterministically({
      id: 'tx-zabka',
      bookingDate: '2026-12-11',
      amount: 19.5,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Żabka',
      rawCounterparty: null,
      rawRemittance: 'Adres: ŻABKA Z9412 WARSZAWA',
    });
    expect(zabkaCat.category).toBe('Groceries');

    const taxCat = categorizePolishPkoDeterministically({
      id: 'tx-tax',
      bookingDate: '2026-12-11',
      amount: 1450,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Urząd Skarbowy',
      rawCounterparty: 'URZĄD SKARBOWY WARSZAWA-MOKOTÓW',
      rawRemittance: 'PIT-36 podatek',
    });
    expect(taxCat.category).toBe('Taxes & Fees');
  });

  it('marks ambiguous unlabelled incoming P2P BLIKs as Needs Review ("Other") instead of blind-guessing Dining or Salary', () => {
    const genericP2pBlik = categorizePolishPkoDeterministically({
      id: 'tx-p2p-ambiguous',
      bookingDate: '2026-12-12',
      amount: 120,
      creditDebitIndicator: 'CRDT',
      fallbackMerchantName: 'Vadym Kowal',
      rawCounterparty: 'VADYM KOWAL',
      rawRemittance: 'Tytuł: Przelew na telefon przychodzący zewnętrzny',
    });

    expect(genericP2pBlik.category).toBe('Other');
    expect(genericP2pBlik.direction).toBe('income');
    expect(genericP2pBlik.aiConfidence).toBeLessThan(0.55);
    expect(
      isTransactionNeedsReview({
        category: genericP2pBlik.category,
        isManualOverride: false,
        isExcluded: genericP2pBlik.isExcluded,
        aiConfidence: genericP2pBlik.aiConfidence,
      })
    ).toBe(true);
  });

  it('groups repeating merchants separately by DBIT vs CRDT and prioritizes unverified/review groups first', () => {
    const baseTx = (overrides: Partial<PkoTransaction>): PkoTransaction => ({
      id: 'tx-default',
      bookingDate: '2026-12-10',
      valueDate: '2026-12-10',
      amount: 50,
      signedAmount: -50,
      currency: 'PLN',
      creditDebitIndicator: 'DBIT',
      direction: 'expense',
      category: 'Groceries',
      merchantName: 'Biedronka',
      rawCounterparty: null,
      rawRemittance: 'BIEDRONKA',
      counterpartyAccount: null,
      balanceAfter: null,
      isExcluded: false,
      isManualOverride: false,
      isRecurring: false,
      aiConfidence: 0.92,
      userNote: null,
      syncedAt: '2026-12-10T10:00:00Z',
      ...overrides,
    });

    const groups = groupTransactionsByMerchant([
      baseTx({ id: 'b-1', amount: 40, signedAmount: -40, isManualOverride: true }),
      baseTx({ id: 'b-2', amount: 60, signedAmount: -60, isManualOverride: true }),
      baseTx({
        id: 'z-out',
        merchantName: 'Zalando',
        category: 'Shopping & Gear',
        amount: 250,
        signedAmount: -250,
        creditDebitIndicator: 'DBIT',
      }),
      baseTx({
        id: 'z-refund',
        merchantName: 'Zalando',
        category: 'Shopping & Gear',
        direction: 'offset',
        amount: 250,
        signedAmount: 250,
        creditDebitIndicator: 'CRDT',
      }),
      baseTx({
        id: 'unknown-1',
        merchantName: 'Tajemniczy Sklep',
        category: 'Other',
        amount: 95,
        signedAmount: -95,
        aiConfidence: 0.3,
      }),
    ]);

    expect(groups).toHaveLength(4);
    // Group needing review ('Other') floats to index 0
    expect(groups[0].merchantName).toBe('Tajemniczy Sklep');
    expect(groups[0].needsReviewCount).toBe(1);

    // Zalando DBIT (-250) and Zalando CRDT (+250) stay separate so Money Out vs Money In actions never collide
    const zalandoGroups = groups.filter((g) => g.merchantName === 'Zalando');
    expect(zalandoGroups).toHaveLength(2);

    const biedronkaGroup = groups.find((g) => g.merchantName === 'Biedronka')!;
    expect(biedronkaGroup.txCount).toBe(2);
    expect(biedronkaGroup.totalAmountPln).toBe(100);
    expect(biedronkaGroup.unverifiedCount).toBe(0);
  });

  it('matches 2,000+ OSM Poland brands, hidden Polish POS legal entities (CITY-NAV/ASTARIUM/OTCF), and store CRDT refunds', () => {
    // 1. OSM name-suggestion-index Polish chain not in manual keywords (e.g. Wólczanka written without diacritics on POS)
    const wolczanka = categorizePolishPkoDeterministically({
      id: 'tx-wolczanka',
      bookingDate: '2026-12-11',
      amount: 199,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: 'Wolczanka',
      rawCounterparty: null,
      rawRemittance: 'Adres: WOLCZANKA GALERIA MOKOTOW',
    });
    expect(wolczanka.source).toBe('dictionary');
    expect(wolczanka.category).toBe('Shopping & Gear');
    expect(wolczanka.merchantName).toBe('Wólczanka');

    // 2. Hidden Polish corporate legal names: CITY-NAV -> Jakdojade, ASTARIUM -> Koleo, JERONIMO MARTINS DROGERIE -> Hebe
    const cityNav = cleanPkoRemittanceAndMerchant(
      'Zakup biletu komunikacji miejskiej CITY-NAV SP. Z O.O.',
      'CITY-NAV SP. Z O.O.'
    );
    expect(cityNav.merchantName).toBe('Jakdojade');
    const cityNavCat = categorizePolishPkoDeterministically({
      id: 'tx-citynav',
      bookingDate: '2026-12-11',
      amount: 4.4,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: cityNav.merchantName,
      rawCounterparty: 'CITY-NAV SP. Z O.O.',
      rawRemittance: 'Zakup biletu CITY-NAV',
    });
    expect(cityNavCat.category).toBe('Transport & Fuel');

    const hebeLegal = cleanPkoRemittanceAndMerchant(
      'Płatność kartą JERONIMO MARTINS DROGERIE I FARMACJA SP. Z O.O.',
      'JERONIMO MARTINS DROGERIE I FARMACJA'
    );
    expect(hebeLegal.merchantName).toBe('Hebe');
    const hebeCat = categorizePolishPkoDeterministically({
      id: 'tx-hebe',
      bookingDate: '2026-12-11',
      amount: 54.99,
      creditDebitIndicator: 'DBIT',
      fallbackMerchantName: hebeLegal.merchantName,
      rawCounterparty: 'JERONIMO MARTINS DROGERIE I FARMACJA',
      rawRemittance: 'JERONIMO MARTINS DROGERIE',
    });
    expect(hebeCat.category).toBe('Shopping & Gear');

    // 3. Incoming CRDT from a retail store (e.g. Zalando SE return without the word "zwrot") -> Refund/Split ('offset'), NOT Salary!
    const zalandoRefund = categorizePolishPkoDeterministically({
      id: 'tx-zalando-refund',
      bookingDate: '2026-12-12',
      amount: 289,
      creditDebitIndicator: 'CRDT',
      fallbackMerchantName: 'Zalando',
      rawCounterparty: 'ZALANDO SE',
      rawRemittance: 'ZALANDO SE BERLIN ORDER 104928172',
    });
    expect(zalandoRefund.direction).toBe('offset');
    expect(zalandoRefund.category).toBe('Shopping & Gear');
    expect(zalandoRefund.source).toBe('dictionary');
  });

  it('short-circuits known brands before network/AI and resolves unknown Polish companies & local venues via KRS PKD and OSM Nominatim', async () => {
    clearOpenDataCachesForTests();

    const mockOpenDataFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      // 1. MF VAT White List lookup by 26-digit Polish bank account -> returns KRS 0000987654
      if (url.includes('wl-api.mf.gov.pl/api/search/bank-account/61102010260000042270209999')) {
        return new Response(
          JSON.stringify({
            result: {
              subject: {
                name: 'KUCHNIA REGIONALNA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ',
                krs: '0000987654',
              },
            },
          }),
          { status: 200 }
        );
      }
      // 2. KRS Open API lookup -> returns PKD 56.10.A (Restaurants)
      if (url.includes('api-krs.ms.gov.pl/api/krs/OdpisAktualny/0000987654')) {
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
                        opis: 'RESTAURACJE I INNE STAŁE PLACÓWKI GASTRONOMICZNE',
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
      // 3. OpenStreetMap Nominatim lookup for local Wrocław bakery "Chleboteka"
      if (url.includes('nominatim.openstreetmap.org/search') && url.includes('Chleboteka')) {
        return new Response(
          JSON.stringify([
            {
              category: 'shop',
              type: 'bakery',
              name: 'Chleboteka',
              display_name: 'Chleboteka, Ruska, Wrocław, Polska',
            },
          ]),
          { status: 200 }
        );
      }
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;

    const results = await categorizeNewTransactionsWithGemini(
      [
        // Known chain -> must resolve offline via dictionary with ZERO network calls
        {
          id: 'tx-known-biedronka',
          bookingDate: '2026-12-12',
          amount: 82.4,
          creditDebitIndicator: 'DBIT',
          fallbackMerchantName: 'Biedronka',
          rawCounterparty: null,
          rawRemittance: 'Adres: BIEDRONKA NR 2112',
        },
        // Unknown Polish Sp. z o.o. transfer -> resolved via MF IBAN + KRS PKD 56.10.A -> Dining & Coffee
        {
          id: 'tx-krs-restaurant',
          bookingDate: '2026-12-12',
          amount: 145,
          creditDebitIndicator: 'DBIT',
          fallbackMerchantName: 'Kuchnia Regionalna',
          rawCounterparty: 'KUCHNIA REGIONALNA SP. Z O.O.',
          rawRemittance: 'Zamowienie nr 8812',
          counterpartyAccount: 'PL61102010260000042270209999',
        },
        // Unknown local neighborhood shop -> resolved via OSM Nominatim (`Miasto: WROCLAW`) -> shop=bakery -> Groceries
        {
          id: 'tx-osm-bakery',
          bookingDate: '2026-12-12',
          amount: 24.5,
          creditDebitIndicator: 'DBIT',
          fallbackMerchantName: 'Chleboteka',
          rawCounterparty: null,
          rawRemittance:
            'Lokalizacja: Kraj: POLSKA Miasto: WROCLAW Adres: CHLEBOTEKA RUSKA Płatność kartą',
        },
        // Duplicate swipe at exact same local bakery -> deduplicated (no extra network call!)
        {
          id: 'tx-osm-bakery-2',
          bookingDate: '2026-12-13',
          amount: 18.0,
          creditDebitIndicator: 'DBIT',
          fallbackMerchantName: 'Chleboteka',
          rawCounterparty: null,
          rawRemittance:
            'Lokalizacja: Kraj: POLSKA Miasto: WROCLAW Adres: CHLEBOTEKA RUSKA Płatność kartą',
        },
      ],
      undefined, // No Gemini API key needed!
      [],
      { fetchFn: mockOpenDataFetch, skipRateDelay: true }
    );

    expect(results).toHaveLength(4);
    expect(results[0]).toMatchObject({
      id: 'tx-known-biedronka',
      category: 'Groceries',
      source: 'dictionary',
    });
    expect(results[1]).toMatchObject({
      id: 'tx-krs-restaurant',
      category: 'Dining & Coffee',
      source: 'open_data',
    });
    expect(results[2]).toMatchObject({
      id: 'tx-osm-bakery',
      category: 'Groceries',
      merchantName: 'Chleboteka',
      source: 'open_data',
    });
    expect(results[3]).toMatchObject({
      id: 'tx-osm-bakery-2',
      category: 'Groceries',
      merchantName: 'Chleboteka',
      source: 'open_data',
    });

    // Only 3 HTTP calls total: 1 MF White List + 1 KRS API + 1 OSM Nominatim (Biedronka was 0 calls, 2nd Chleboteka was deduplicated!)
    expect(mockOpenDataFetch).toHaveBeenCalledTimes(3);
  });

  it('extracts ONLY months, quarters, and years with data and computes calendar-aligned windows & buckets', () => {
    const sampleTxs: Array<
      Pick<PkoTransaction, 'bookingDate' | 'amount' | 'direction' | 'isExcluded'>
    > = [
      { bookingDate: '2026-06-18', amount: 300, direction: 'expense', isExcluded: false },
      { bookingDate: '2026-07-05', amount: 500, direction: 'expense', isExcluded: false },
      { bookingDate: '2026-07-06', amount: 100, direction: 'offset', isExcluded: false },
      { bookingDate: '2026-12-10', amount: 10000, direction: 'income', isExcluded: false },
      { bookingDate: '2026-12-12', amount: 400, direction: 'expense', isExcluded: false },
      { bookingDate: '2026-12-12', amount: 2000, direction: 'transfer', isExcluded: true },
    ];

    const available = extractAvailableExpensePeriods(sampleTxs);
    // Only months, quarters, and years that actually have rows are included (no Q1, no Aug-Nov, no 2025!)
    expect(available.months.map((m) => m.key)).toEqual(['2026-06', '2026-07', '2026-12']);
    expect(available.quarters.map((q) => q.key)).toEqual(['2026-Q2', '2026-Q3', '2026-Q4']);
    expect(available.years.map((y) => y.key)).toEqual(['2026']);

    // Default Month window lands on latest month with data ('2026-12'), in-progress up to today '2026-12-13'
    const latestMonthWin = computeExpenseTimelineWindow('month', null, '2026-12-13', sampleTxs);
    expect(latestMonthWin.activeKey).toBe('2026-12');
    expect(latestMonthWin.dateFrom).toBe('2026-12-01');
    expect(latestMonthWin.dateTo).toBe('2026-12-13');
    expect(latestMonthWin.prevDateFrom).toBe('2026-11-01');
    expect(latestMonthWin.prevDateTo).toBe('2026-11-13');

    // Completed past month ('2026-07') spans full July and compares against full June
    const julyWin = computeExpenseTimelineWindow('month', '2026-07', '2026-12-13', sampleTxs);
    expect(julyWin.dateFrom).toBe('2026-07-01');
    expect(julyWin.dateTo).toBe('2026-07-31');
    expect(julyWin.daysInPeriod).toBe(31);
    expect(julyWin.prevDateFrom).toBe('2026-06-01');
    expect(julyWin.prevDateTo).toBe('2026-06-30');

    // Completed Quarter ('2026-Q3') spans Jul 1 -> Sep 30 and compares against Q2 (Apr 1 -> Jun 30)
    const q3Win = computeExpenseTimelineWindow('quarter', '2026-Q3', '2026-12-13', sampleTxs);
    expect(q3Win.dateFrom).toBe('2026-07-01');
    expect(q3Win.dateTo).toBe('2026-09-30');
    expect(q3Win.prevDateFrom).toBe('2026-04-01');
    expect(q3Win.prevDateTo).toBe('2026-06-30');

    // YTD clamps burn-rate day count start to earliest synced date ('2026-06-18' -> '2026-12-13' = 179 days, not 347!)
    const ytdWin = computeExpenseTimelineWindow('ytd', null, '2026-12-13', sampleTxs);
    expect(ytdWin.activeLabel).toBe('2026 YTD');
    expect(ytdWin.dateFrom).toBe('2026-01-01');
    expect(ytdWin.dateTo).toBe('2026-12-13');
    expect(ytdWin.daysInPeriod).toBe(179);
  });
});



