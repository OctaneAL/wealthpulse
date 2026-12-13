import { describe, expect, it } from 'vitest';
import {
  mapFirestoreRawToEntities,
  type FirestoreRawPayload,
} from '../server/src/importer';

describe('Firestore -> PostgreSQL Idempotent Mapper', () => {
  const samplePayload: FirestoreRawPayload = {
    userDoc: { baseCurrency: 'PLN' },
    categories: [
      {
        id: 'cat-pko',
        data: { name: 'PKO BP Konto za Zero', type: 'bank', currency: 'PLN', sortOrder: 0 },
      },
      {
        id: 'cat-stocks',
        data: { name: 'XTB Akcje & ETF', type: 'other', currency: 'USD', sortOrder: 1 },
      },
      {
        id: 'cat-blocked',
        data: { name: 'Rental Deposit', type: 'cash', currency: 'PLN', isBlocked: true, sortOrder: 2 },
      },
    ],
    snapshots: [
      {
        id: 'snap-older',
        data: {
          // Warsaw local midnight March 15 serialized as UTC ISO
          date: '2025-03-14T23:00:00.000Z',
          createdAt: 1000,
          note: 'Initial March log',
          balances: {
            'cat-pko': 14500,
            'cat-stocks': 3200,
            'orphaned-deleted-cat': 99999,
          },
        },
      },
      {
        id: 'snap-same-day-newer',
        data: {
          date: '2025-03-15',
          createdAt: 2000,
          balances: {
            'cat-pko': 15000,
            'cat-stocks': 3200,
            'cat-blocked': 4000,
          },
        },
      },
    ],
    debts: [
      {
        id: 'debt-1',
        data: {
          personName: 'Kamil',
          amount: 450,
          type: 'i_owe',
          currency: 'PLN',
          reason: 'Flight tickets',
          date: '2025-03-10T12:00:00.000Z',
          status: 'active',
        },
      },
    ],
    milestones: [
      {
        id: 'ms-1',
        data: {
          title: '100k PLN Net Worth',
          targetAmount: 100000,
          currency: 'PLN',
          createdDate: '2025-01-01',
          isAccomplished: false,
          sortOrder: 0,
        },
      },
    ],
  };

  it('maps pillars accurately and auto-links the primary PLN PKO bank account', () => {
    const mapped = mapFirestoreRawToEntities(samplePayload, '2026-12-12');

    expect(mapped.baseCurrency).toBe('PLN');
    expect(mapped.accounts).toHaveLength(3);

    const pko = mapped.accounts.find((a) => a.id === 'cat-pko')!;
    const stocks = mapped.accounts.find((a) => a.id === 'cat-stocks')!;
    const blocked = mapped.accounts.find((a) => a.id === 'cat-blocked')!;

    expect(pko.pillar).toBe('liquid');
    expect(pko.isPkoLinked).toBe(true);
    expect(mapped.stats.pkoLinkedAccountName).toBe('PKO BP Konto za Zero');

    expect(stocks.pillar).toBe('investment'); // matched /akcj/i
    expect(stocks.isPkoLinked).toBe(false);

    expect(blocked.pillar).toBe('blocked'); // matched isBlocked
  });

  it('normalizes dates strictly to YYYY-MM-DD, deduplicates same-day docs, and skips orphaned category IDs', () => {
    const mapped = mapFirestoreRawToEntities(samplePayload, '2026-12-12');

    expect(mapped.snapshots).toHaveLength(1);
    expect(mapped.stats.duplicatesMerged).toBe(1);
    expect(mapped.stats.orphanedBalancesSkipped).toBe(1);

    const snap = mapped.snapshots[0];
    expect(snap.id).toBe('2025-03-15');
    expect(snap.date).toBe('2025-03-15');
    expect(snap.note).toBe('Initial March log');

    const balancesObj = Object.fromEntries(snap.balances.map((b) => [b.accountId, b.balance]));
    expect(balancesObj).toEqual({
      'cat-pko': '15000.00',
      'cat-stocks': '3200.00',
      'cat-blocked': '4000.00',
    });
    expect(balancesObj['orphaned-deleted-cat']).toBeUndefined();

    expect(mapped.debts[0].amount).toBe('-450.00');
    expect(mapped.debts[0].date).toBe('2025-03-10');
    expect(mapped.debts[0].status).toBe('active');
    expect(mapped.stats.activeDebtsImported).toBe(1);
    expect(mapped.stats.settledDebtsImported).toBe(0);
  });

  it('accurately preserves active vs settled debt statuses across all legacy Firestore representations', () => {
    const payload: FirestoreRawPayload = {
      userDoc: { baseCurrency: 'PLN' },
      categories: [],
      snapshots: [],
      milestones: [],
      debts: [
        { id: 'd-active-plain', data: { person: 'Anna', amount: 200 } },
        { id: 'd-active-flag', data: { person: 'Anna', amount: 200, isActive: true, paid: false } },
        {
          id: 'd-reopened',
          data: { person: 'Anna', amount: 200, isSettled: false, settledDate: '2025-04-01' },
        },
        { id: 'd-status-upper', data: { person: 'Piotr', amount: 300, status: 'Settled' } },
        { id: 'd-status-paid', data: { person: 'Piotr', amount: 300, status: 'PAID' } },
        { id: 'd-paid-bool', data: { person: 'Piotr', amount: 150, paid: true } },
        { id: 'd-payed-typo', data: { person: 'Piotr', amount: 150, isPayed: true } },
        { id: 'd-returned', data: { person: 'Piotr', amount: 120, isReturned: true } },
        { id: 'd-resolved', data: { person: 'Piotr', amount: 120, resolved: true } },
        { id: 'd-inactive', data: { person: 'Marek', amount: 500, isActive: false } },
        { id: 'd-active-false', data: { person: 'Marek', amount: 500, active: false } },
        { id: 'd-settled-date', data: { person: 'Marek', amount: 400, settledDate: '2025-06-10' } },
        {
          id: 'd-paid-ts',
          data: { person: 'Marek', amount: 400, paidAt: { _seconds: 1_735_689_600 } },
        },
        { id: 'd-rem-zero', data: { person: 'Ola', amount: 250, remainingAmount: 0 } },
        { id: 'd-orig-zeroed', data: { person: 'Ola', amount: 0, originalAmount: 350 } },
      ],
    };

    const mapped = mapFirestoreRawToEntities(payload, '2026-12-12');
    const byId = Object.fromEntries(mapped.debts.map((d) => [d.id, d.status]));

    expect(byId).toEqual({
      'd-active-plain': 'active',
      'd-active-flag': 'active',
      'd-reopened': 'active',
      'd-status-upper': 'settled',
      'd-status-paid': 'settled',
      'd-paid-bool': 'settled',
      'd-payed-typo': 'settled',
      'd-returned': 'settled',
      'd-resolved': 'settled',
      'd-inactive': 'settled',
      'd-active-false': 'settled',
      'd-settled-date': 'settled',
      'd-paid-ts': 'settled',
      'd-rem-zero': 'settled',
      'd-orig-zeroed': 'settled',
    });

    expect(mapped.stats.activeDebtsImported).toBe(3);
    expect(mapped.stats.settledDebtsImported).toBe(12);
  });

  it('detects chronological zero-balance checkpoints in v1 running person ledgers (offsetting Settlement rows)', () => {
    const payload: FirestoreRawPayload = {
      userDoc: { baseCurrency: 'PLN' },
      categories: [],
      snapshots: [],
      milestones: [],
      debts: [
        // Ivan: two historical tabs both settled to 0.00 via offsetting "Settlement" entries
        { id: 'iv-1', data: { personName: 'Ivan', amount: -296, reason: 'Warsaw booking', date: '2026-05-01' } },
        { id: 'iv-2', data: { personName: 'Ivan', amount: -59, reason: 'Warsaw', date: '2026-05-12' } },
        { id: 'iv-3', data: { personName: 'Ivan', amount: 355, reason: 'Settlement', date: '2026-05-16' } },
        { id: 'iv-4', data: { personName: 'Ivan', amount: 806, reason: 'booking madeira', date: '2026-10-17' } },
        { id: 'iv-5', data: { personName: 'Ivan', amount: 60, reason: 'Backpack', date: '2026-10-17' } },
        { id: 'iv-6', data: { personName: 'Ivan', amount: -258, reason: 'booking porto', date: '2026-10-17' } },
        { id: 'iv-7', data: { personName: 'Ivan', amount: 12, reason: 'IC to Katowice', date: '2026-10-18' } },
        { id: 'iv-8', data: { personName: 'Ivan', amount: -620, reason: 'Settlement', date: '2026-12-05' } },

        // Vadym: two settled chapters (May 18 and same-day Jul 27 restaurant + Settlement), then open active tab
        { id: 'va-1', data: { personName: 'Vadym', amount: 81, reason: 'Warsaw leftovers', date: '2026-04-28' } },
        { id: 'va-2', data: { personName: 'Vadym', amount: -48, reason: 'Club', date: '2026-05-03' } },
        { id: 'va-3', data: { personName: 'Vadym', amount: -7, reason: '.', date: '2026-05-03' } },
        { id: 'va-4', data: { personName: 'Vadym', amount: -26, reason: 'Settlement', date: '2026-05-18' } },
        { id: 'va-5', data: { personName: 'Vadym', amount: 561, reason: 'June-July items', date: '2026-07-26' } },
        // Deliberately list Settlement before Warsaw restaurant on 2026-07-27 to verify same-day zero resolution
        { id: 'va-6', data: { personName: 'Vadym', amount: -627, reason: 'Settlement', date: '2026-07-27' } },
        { id: 'va-7', data: { personName: 'Vadym', amount: 66, reason: 'Warsaw restaurant', date: '2026-07-27' } },
        // Open tab after Jul 27 (net +3,440.00 PLN)
        { id: 'va-8', data: { personName: 'Vadym', amount: 40, reason: 'Tenis', date: '2026-07-30' } },
        { id: 'va-9', data: { personName: 'Vadym', amount: 3700, reason: '1/2 salary', date: '2026-08-25' } },
        { id: 'va-10', data: { personName: 'Vadym', amount: -300, reason: 'Flowers', date: '2026-11-12' } },

        // Taxes: single open payable
        { id: 'tx-1', data: { personName: 'Taxes', amount: -4200, reason: 'sold RSUs', date: '2026-08-25' } },
      ],
    };

    const mapped = mapFirestoreRawToEntities(payload, '2026-12-13');
    const byId = Object.fromEntries(mapped.debts.map((d) => [d.id, d.status]));

    // All 8 Ivan rows settled
    for (let i = 1; i <= 8; i++) {
      expect(byId[`iv-${i}`]).toBe('settled');
    }

    // Vadym pre-Jul-27 chapters settled, post-Jul-27 open tab active
    for (let i = 1; i <= 7; i++) {
      expect(byId[`va-${i}`]).toBe('settled');
    }
    expect(byId['va-8']).toBe('active');
    expect(byId['va-9']).toBe('active');
    expect(byId['va-10']).toBe('active');

    // Taxes remains active
    expect(byId['tx-1']).toBe('active');

    expect(mapped.stats.settledDebtsImported).toBe(15); // 8 Ivan + 7 Vadym
    expect(mapped.stats.activeDebtsImported).toBe(4); // 3 Vadym + 1 Taxes
  });

  it('is strictly idempotent across repeated invocations', () => {
    const firstRun = mapFirestoreRawToEntities(samplePayload, '2026-12-12');
    const secondRun = mapFirestoreRawToEntities(samplePayload, '2026-12-12');
    expect(secondRun).toEqual(firstRun);
  });
});
