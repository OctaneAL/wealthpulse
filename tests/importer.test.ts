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

  it('is strictly idempotent across repeated invocations', () => {
    const firstRun = mapFirestoreRawToEntities(samplePayload, '2026-12-12');
    const secondRun = mapFirestoreRawToEntities(samplePayload, '2026-12-12');
    expect(secondRun).toEqual(firstRun);
  });
});
