import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
} from 'lucide-react';
import { formatDisplayDate } from '@shared/dates';
import {
  CATEGORY_COLORS,
  resolveEarlierPurchaseDate,
  type MerchantTriageGroup,
} from '@shared/pko';
import type {
  Currency,
  ExpenseCategory,
  ExpenseDirection,
  PkoTransaction,
} from '@shared/schemas';
import { cn } from '../../lib/utils';
import { Badge, Button, MoneyValue } from '../ui/primitives';

export const SPENDING_CATEGORIES: ExpenseCategory[] = [
  'Groceries',
  'Dining & Coffee',
  'Transport & Fuel',
  'Shopping & Gear',
  'Subscriptions & Digital',
  'Housing & Utilities',
  'Health & Fitness',
  'Entertainment & Travel',
  'Taxes & Fees',
  'Other',
];

export function formatPlainModeLabel(
  direction: ExpenseDirection,
  isExcluded: boolean
): string {
  if (isExcluded || direction === 'transfer') return 'Ignored / Transfer';
  if (direction === 'offset') return 'Refund / Bill Split';
  if (direction === 'income') return 'Income';
  return 'Expense';
}

interface MerchantGroupTriageProps {
  groups: MerchantTriageGroup[];
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  busyGroupKey: string | null;
  onApplyGroupAction: (
    group: MerchantTriageGroup,
    patch: {
      category: ExpenseCategory;
      direction: ExpenseDirection;
      isExcluded: boolean;
    },
    saveAsRule: boolean
  ) => Promise<void>;
  onUpdateSingleTx: (
    tx: PkoTransaction,
    patch: {
      category?: ExpenseCategory;
      direction?: ExpenseDirection;
      isExcluded?: boolean;
    }
  ) => Promise<void>;
}

export function MerchantGroupTriage({
  groups,
  displayCurrency,
  toDisplayAmount,
  busyGroupKey,
  onApplyGroupAction,
  onUpdateSingleTx,
}: MerchantGroupTriageProps) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [splitPickerKey, setSplitPickerKey] = useState<string | null>(null);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (groups.length === 0) {
    return (
      <div className="p-10 text-center text-xs text-[var(--text-muted)]">
        No merchant groups match the current filter.
      </div>
    );
  }

  return (
    <div className="divide-y divide-[var(--border-subtle)]">
      {groups.map((group) => {
        const isExpanded = expandedKeys.has(group.groupKey);
        const isDebit = group.creditDebitIndicator === 'DBIT';
        const isBusy = busyGroupKey === group.groupKey;
        const canConfirmCurrent =
          group.unverifiedCount > 0 &&
          !group.hasMixedCategories &&
          (group.dominantExcluded || group.dominantCategory !== 'Other');
        const showSplitPicker = splitPickerKey === group.groupKey;

        return (
          <div
            key={group.groupKey}
            className={cn(
              'p-4 space-y-3 transition-colors',
              isBusy && 'opacity-60 pointer-events-none',
              group.unverifiedCount === 0 && 'opacity-75'
            )}
          >
            {/* Header Row */}
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => toggleExpand(group.groupKey)}
                  aria-label="Expand transactions in merchant group"
                  className="mt-0.5 p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer shrink-0"
                >
                  {isExpanded ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                </button>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{
                        backgroundColor:
                          CATEGORY_COLORS[group.dominantCategory] ?? '#94a3b8',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => toggleExpand(group.groupKey)}
                      className="text-sm font-semibold text-[var(--text-primary)] hover:underline text-left cursor-pointer"
                    >
                      {group.merchantName}
                    </button>

                    <Badge tone={isDebit ? 'neutral' : 'positive'}>
                      {isDebit ? 'Money Out (−)' : 'Money In (+)'}
                    </Badge>

                    <Badge tone="neutral">
                      {group.txCount} {group.txCount === 1 ? 'tx' : 'txs'}
                    </Badge>

                    {group.unverifiedCount > 0 ? (
                      <Badge tone={group.needsReviewCount > 0 ? 'amber' : 'sky'}>
                        {group.unverifiedCount} unverified
                      </Badge>
                    ) : (
                      <Badge tone="positive">
                        <Check className="w-3 h-3" />
                        Verified
                      </Badge>
                    )}

                    {group.isPaymentGateway && (
                      <Badge tone="amber">
                        <AlertTriangle className="w-3 h-3" />
                        Payment Gateway (expand individual orders)
                      </Badge>
                    )}
                  </div>

                  <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-2">
                    <span>
                      Current:{' '}
                      <strong className="text-[var(--text-primary)]">
                        {group.hasMixedCategories
                          ? 'Mixed categories'
                          : `${group.dominantCategory} (${formatPlainModeLabel(group.dominantDirection, group.dominantExcluded)})`}
                      </strong>
                    </span>
                    {group.sampleRemittance && (
                      <span className="truncate max-w-[440px]">
                        · Sample: {group.sampleRemittance}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Right: Total Group Amount + 1-Click Confirm */}
              <div className="flex items-center gap-2.5 pl-7 sm:pl-0">
                {canConfirmCurrent && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() =>
                      void onApplyGroupAction(
                        group,
                        {
                          category: group.dominantCategory,
                          direction: group.dominantDirection,
                          isExcluded: group.dominantExcluded,
                        },
                        !group.isPaymentGateway
                      )
                    }
                    title="Confirm current category for all transactions in this group and lock them"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>
                      Confirm {group.dominantExcluded ? 'Ignore' : group.dominantCategory}
                    </span>
                  </Button>
                )}

                <div
                  className={cn(
                    'text-sm font-mono-num font-bold text-right min-w-[105px]',
                    group.dominantExcluded
                      ? 'text-[var(--text-muted)] line-through'
                      : isDebit
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--positive)]'
                  )}
                >
                  <MoneyValue
                    amount={toDisplayAmount(
                      isDebit ? -group.totalAmountPln : group.totalAmountPln
                    )}
                    currency={displayCurrency}
                    signed
                  />
                </div>
              </div>
            </div>

            {/* 1-Click Bulk Assignment Pills (Context-Aware for Money Out vs Money In!) */}
            <div className="pl-7 space-y-2">
              {isDebit ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {SPENDING_CATEGORIES.map((cat) => {
                    const isCurrent =
                      !group.hasMixedCategories &&
                      !group.dominantExcluded &&
                      group.dominantCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() =>
                          void onApplyGroupAction(
                            group,
                            {
                              category: cat,
                              direction: 'expense',
                              isExcluded: false,
                            },
                            !group.isPaymentGateway && cat !== 'Other'
                          )
                        }
                        className={cn(
                          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer',
                          isCurrent
                            ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] border-[var(--accent-primary)] font-semibold'
                            : 'bg-[var(--bg-elevated)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] border-[var(--border-subtle)]'
                        )}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: CATEGORY_COLORS[cat] }}
                        />
                        <span>{cat}</span>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() =>
                      void onApplyGroupAction(
                        group,
                        {
                          category: 'Internal / Transfer',
                          direction: 'transfer',
                          isExcluded: true,
                        },
                        !group.isPaymentGateway
                      )
                    }
                    className={cn(
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer',
                      group.dominantExcluded
                        ? 'bg-[var(--bg-muted)] text-[var(--text-primary)] border-[var(--border-strong)] font-semibold'
                        : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] border-[var(--border-subtle)]'
                    )}
                    title="Own transfer, savings/brokerage move, or debt loan/repayment — excluded from spending"
                  >
                    <ArrowLeftRight className="w-3 h-3" />
                    <span>Ignore / Transfer</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSplitPickerKey(null);
                        void onApplyGroupAction(
                          group,
                          {
                            category: 'Salary & Income',
                            direction: 'income',
                            isExcluded: false,
                          },
                          !group.isPaymentGateway
                        );
                      }}
                      className={cn(
                        'px-3 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer',
                        !group.dominantExcluded &&
                          group.dominantDirection === 'income' &&
                          group.dominantCategory === 'Salary & Income'
                          ? 'bg-[var(--positive-soft)] text-[var(--positive)] border-[var(--positive)] font-semibold'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)]'
                      )}
                    >
                      Income (Salary / Earnings)
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setSplitPickerKey((curr) =>
                          curr === group.groupKey ? null : group.groupKey
                        )
                      }
                      className={cn(
                        'inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer',
                        (!group.dominantExcluded && group.dominantDirection === 'offset') ||
                          showSplitPicker
                          ? 'bg-[var(--fx-soft)] text-[var(--fx-accent)] border-[var(--fx-accent)] font-semibold'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)]'
                      )}
                      title="Store refund or friend splitting a shared bill — subtracts from that category's spending instead of counting as Income"
                    >
                      <CornerDownLeft className="w-3.5 h-3.5" />
                      <span>
                        Refund / Bill Split
                        {!group.dominantExcluded && group.dominantDirection === 'offset'
                          ? ` (${group.dominantCategory})`
                          : ' → Pick Category'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setSplitPickerKey(null);
                        void onApplyGroupAction(
                          group,
                          {
                            category: 'Internal / Transfer',
                            direction: 'transfer',
                            isExcluded: true,
                          },
                          !group.isPaymentGateway
                        );
                      }}
                      className={cn(
                        'inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer',
                        group.dominantExcluded
                          ? 'bg-[var(--bg-muted)] text-[var(--text-primary)] border-[var(--border-strong)] font-semibold'
                          : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] border-[var(--border-subtle)]'
                      )}
                      title="Own transfer or friend paying back an old Debts tab — neither Income nor Spending"
                    >
                      <ArrowLeftRight className="w-3 h-3" />
                      <span>Ignore / Transfer (Own or Debt Payback)</span>
                    </button>
                  </div>

                  {showSplitPicker && (
                    <div className="wp-panel p-2.5 space-y-1.5">
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        Which spending category does this refund or bill-split reduce?
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {SPENDING_CATEGORIES.filter((c) => c !== 'Other').map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => {
                              setSplitPickerKey(null);
                              void onApplyGroupAction(
                                group,
                                {
                                  category: cat,
                                  direction: 'offset',
                                  isExcluded: false,
                                },
                                !group.isPaymentGateway
                              );
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] cursor-pointer"
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: CATEGORY_COLORS[cat] }}
                            />
                            <span>{cat}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Expanded Individual Transactions inside this Merchant Group */}
            {isExpanded && (
              <div className="ml-7 mt-2 border border-[var(--border-subtle)] rounded-xl overflow-hidden divide-y divide-[var(--border-subtle)] bg-[var(--bg-elevated)]/30">
                {group.transactions.map((tx) => {
                  const txIsIgnored = tx.isExcluded || tx.direction === 'transfer';
                  const earlierPaidDate = resolveEarlierPurchaseDate(tx);
                  return (
                    <div
                      key={tx.id}
                      className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-num text-[11px] text-[var(--text-muted)] shrink-0">
                            {earlierPaidDate
                              ? `Paid ${formatDisplayDate(earlierPaidDate, 'short')} · Booked ${formatDisplayDate(tx.bookingDate, 'short')}`
                              : formatDisplayDate(tx.bookingDate)}
                          </span>
                          <span className="truncate text-[var(--text-secondary)]">
                            {tx.rawRemittance || tx.merchantName}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <select
                          aria-label="Individual transaction category"
                          value={
                            txIsIgnored
                              ? 'Internal / Transfer'
                              : tx.creditDebitIndicator === 'CRDT' && tx.direction === 'income'
                                ? 'Salary & Income'
                                : SPENDING_CATEGORIES.includes(tx.category)
                                  ? tx.category
                                  : 'Other'
                          }
                          onChange={(e) => {
                            const val = e.target.value as ExpenseCategory;
                            if (val === 'Internal / Transfer') {
                              void onUpdateSingleTx(tx, {
                                category: 'Internal / Transfer',
                                direction: 'transfer',
                                isExcluded: true,
                              });
                            } else if (val === 'Salary & Income') {
                              void onUpdateSingleTx(tx, {
                                category: 'Salary & Income',
                                direction:
                                  tx.creditDebitIndicator === 'CRDT' ? 'income' : 'expense',
                                isExcluded: false,
                              });
                            } else {
                              void onUpdateSingleTx(tx, {
                                category: val,
                                direction:
                                  tx.creditDebitIndicator === 'CRDT' ? 'offset' : 'expense',
                                isExcluded: false,
                              });
                            }
                          }}
                          className="wp-input h-7 px-2 text-[11px]"
                        >
                          {SPENDING_CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {tx.creditDebitIndicator === 'CRDT' ? `Refund/Split: ${c}` : c}
                            </option>
                          ))}
                          {tx.creditDebitIndicator === 'CRDT' && (
                            <option value="Salary & Income">Income: Salary &amp; Income</option>
                          )}
                          <option value="Internal / Transfer">Ignore / Transfer</option>
                        </select>

                        <span className="font-mono-num font-semibold w-24 text-right">
                          <MoneyValue
                            amount={toDisplayAmount(tx.signedAmount)}
                            currency={displayCurrency}
                            signed
                          />
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
