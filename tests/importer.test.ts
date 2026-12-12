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
    // Preserves note from older same-day doc when newer doc omitted note
    expect(snap.note).toBe('Initial March log');

    const balancesObj = Object.fromEntries(snap.balances.map((b) => [b.accountId, b.balance]));
    expect(balancesObj).toEqual({
      'cat-pko': '15000.00',
      'cat-stocks': '3200.00',
      'cat-blocked': '4000.00',
    });
    expect(balancesObj['orphaned-deleted-cat']).toBeUndefined();

    // Directional debt ('i_owe') normalized to negative numeric
    expect(mapped.debts[0].amount).toBe('-450.00');
    expect(mapped.debts[0].date).toBe('2025-03-10');
  });

  it('is strictly idempotent across repeated invocations', () => {
    const firstRun = mapFirestoreRawToEntities(samplePayload, '2026-12-12');
    const secondRun = mapFirestoreRawToEntities(samplePayload, '2026-12-12');
    expect(secondRun).toEqual(firstRun);
  });
});
