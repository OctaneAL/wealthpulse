import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Check,
  CornerDownLeft,
  Keyboard,
  Sparkles,
} from 'lucide-react';
import { formatDisplayDate } from '@shared/dates';
import {
  CATEGORY_COLORS,
  isPaymentGatewayName,
  isTransactionNeedsReview,
  resolveEarlierPurchaseDate,
} from '@shared/pko';
import type {
  Currency,
  ExpenseCategory,
  ExpenseDirection,
  PkoTransaction,
} from '@shared/schemas';
import { cn } from '../../lib/utils';
import { Badge, Button, Card, MoneyValue, Switch } from '../ui/primitives';
import { formatPlainModeLabel } from './MerchantGroupTriage';

const KEYBOARD_CATEGORY_SHORTCUTS: Array<{
  key: string;
  category: ExpenseCategory;
}> = [
  { key: '1', category: 'Groceries' },
  { key: '2', category: 'Dining & Coffee' },
  { key: '3', category: 'Transport & Fuel' },
  { key: '4', category: 'Shopping & Gear' },
  { key: '5', category: 'Subscriptions & Digital' },
  { key: '6', category: 'Housing & Utilities' },
  { key: '7', category: 'Health & Fitness' },
  { key: '8', category: 'Entertainment & Travel' },
  { key: '9', category: 'Taxes & Fees' },
  { key: '0', category: 'Other' },
];

interface QuickTriageCardProps {
  transactions: readonly PkoTransaction[];
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  onApplyTriage: (
    tx: PkoTransaction,
    patch: {
      category: ExpenseCategory;
      direction: ExpenseDirection;
      isExcluded: boolean;
    },
    applyToMatchingMerchant: boolean
  ) => Promise<void>;
}

export function QuickTriageCard({
  transactions,
  displayCurrency,
  toDisplayAmount,
  onApplyTriage,
}: QuickTriageCardProps) {
  // 'all_unverified' lets the user verify/correct EVERY auto-categorized row (including wrong Gemini guesses!)
  const [queueMode, setQueueMode] = useState<'needs_review' | 'all_unverified'>(
    'all_unverified'
  );
  const [skippedIds, setSkippedIds] = useState<Set<string>>(new Set());
  const [applyToMerchant, setApplyToMerchant] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const needsReviewList = useMemo(
    () => transactions.filter((t) => isTransactionNeedsReview(t)),
    [transactions]
  );
  const allUnverifiedList = useMemo(
    () => transactions.filter((t) => !t.isManualOverride),
    [transactions]
  );

  const activeQueue = useMemo(() => {
    const base = queueMode === 'needs_review' ? needsReviewList : allUnverifiedList;
    const unskipped = base.filter((t) => !skippedIds.has(t.id));
    return unskipped.length > 0 ? unskipped : base;
  }, [allUnverifiedList, needsReviewList, queueMode, skippedIds]);

  const currentTx = activeQueue[0] ?? null;

  const isGateway = useMemo(
    () =>
      currentTx
        ? isPaymentGatewayName(currentTx.merchantName)
        : false,
    [currentTx]
  );

  // Count how many unverified transactions share this exact merchant & indicator
  const matchingSiblingCount = useMemo(() => {
    if (!currentTx) return 0;
    const norm = currentTx.merchantName.trim().toLowerCase();
    return allUnverifiedList.filter(
      (t) =>
        t.creditDebitIndicator === currentTx.creditDebitIndicator &&
        t.merchantName.trim().toLowerCase() === norm
    ).length;
  }, [allUnverifiedList, currentTx]);

  const effectiveApplyToAll = applyToMerchant && !isGateway && matchingSiblingCount > 1;

  const triggerChoice = useCallback(
    async (patch: {
      category: ExpenseCategory;
      direction: ExpenseDirection;
      isExcluded: boolean;
    }) => {
      if (!currentTx || submitting) return;
      setSubmitting(true);
      try {
        await onApplyTriage(
          currentTx,
          patch,
          applyToMerchant && !isGateway && patch.category !== 'Other'
        );
      } finally {
        setSubmitting(false);
      }
    },
    [applyToMerchant, currentTx, isGateway, onApplyTriage, submitting]
  );

  useEffect(() => {
    if (!currentTx) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      const isDebit = currentTx.creditDebitIndicator === 'DBIT';

      if (key === 'arrowright') {
        e.preventDefault();
        setSkippedIds((prev) => new Set(prev).add(currentTx.id));
        return;
      }

      if (key === 'arrowleft') {
        e.preventDefault();
        setSkippedIds(new Set());
        return;
      }

      if (key === 'enter') {
        if (currentTx.isExcluded || currentTx.category !== 'Other') {
          e.preventDefault();
          void triggerChoice({
            category: currentTx.category,
            direction: currentTx.direction,
            isExcluded: currentTx.isExcluded,
          });
        }
        return;
      }

      if (key === 'x') {
        e.preventDefault();
        void triggerChoice({
          category: 'Internal / Transfer',
          direction: 'transfer',
          isExcluded: true,
        });
        return;
      }

      if (!isDebit && key === 'i') {
        e.preventDefault();
        void triggerChoice({
          category: 'Salary & Income',
          direction: 'income',
          isExcluded: false,
        });
        return;
      }

      const numShortcut = KEYBOARD_CATEGORY_SHORTCUTS.find((s) => s.key === key);
      if (numShortcut) {
        e.preventDefault();
        void triggerChoice({
          category: numShortcut.category,
          direction: isDebit ? 'expense' : 'offset',
          isExcluded: false,
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentTx, triggerChoice]);

  return (
    <Card className="p-5 space-y-4">
      {/* Top Bar: Queue Selector & Keyboard Hint */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold flex items-center gap-1.5 mr-1">
            <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
            Quick Triage
          </span>

          <div className="inline-flex p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs">
            <button
              type="button"
              onClick={() => {
                setQueueMode('all_unverified');
                setSkippedIds(new Set());
              }}
              className={cn(
                'px-2.5 py-1 rounded-md font-medium cursor-pointer tabular-nums',
                queueMode === 'all_unverified'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              All Unverified ({allUnverifiedList.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setQueueMode('needs_review');
                setSkippedIds(new Set());
              }}
              className={cn(
                'px-2.5 py-1 rounded-md font-medium cursor-pointer tabular-nums',
                queueMode === 'needs_review'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              Only &ldquo;Other / Unsure&rdquo; ({needsReviewList.length})
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Switch
            id="quick-triage-apply-merchant"
            checked={applyToMerchant && !isGateway}
            onCheckedChange={setApplyToMerchant}
            label="Save rule & apply to matching merchant"
          />
          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
            <Keyboard className="w-3.5 h-3.5" />
            Keys: <kbd className="font-mono-num">1-9</kbd>, <kbd className="font-mono-num">X</kbd>,{' '}
            <kbd className="font-mono-num">Enter</kbd>, <kbd className="font-mono-num">→</kbd>
          </span>
        </div>
      </div>

      {!currentTx ? (
        <div className="py-10 text-center space-y-2">
          <div className="w-10 h-10 rounded-full bg-[var(--positive-soft)] text-[var(--positive)] flex items-center justify-center mx-auto">
            <Check className="w-5 h-5" />
          </div>
          <div className="text-sm font-semibold">All caught up!</div>
          <p className="text-xs text-[var(--text-secondary)]">
            Every transaction in this period has been verified.
          </p>
        </div>
      ) : (
        <div className={cn('space-y-4', submitting && 'opacity-60 pointer-events-none')}>
          {/* Transaction Spotlight */}
          <div className="wp-panel p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-bold text-[var(--text-primary)]">
                    {currentTx.merchantName}
                  </span>
                  <Badge tone={currentTx.creditDebitIndicator === 'DBIT' ? 'neutral' : 'positive'}>
                    {currentTx.creditDebitIndicator === 'DBIT' ? 'Money Out (−)' : 'Money In (+)'}
                  </Badge>
                  {effectiveApplyToAll && (
                    <Badge tone="sky">
                      Will update all {matchingSiblingCount} &ldquo;{currentTx.merchantName}&rdquo; txs
                    </Badge>
                  )}
                </div>

                <div className="text-xs text-[var(--text-secondary)]">
                  {(() => {
                    const earlierPaidDate = resolveEarlierPurchaseDate(currentTx);
                    return earlierPaidDate
                      ? `Paid ${formatDisplayDate(earlierPaidDate, 'short')} · Booked ${formatDisplayDate(currentTx.bookingDate)} (${currentTx.bookingDate})`
                      : `${formatDisplayDate(currentTx.bookingDate)} (${currentTx.bookingDate})`;
                  })()}
                  {currentTx.rawCounterparty ? ` · Counterparty: ${currentTx.rawCounterparty}` : ''}
                </div>
              </div>

              <div
                className={cn(
                  'text-2xl font-mono-num font-bold',
                  currentTx.creditDebitIndicator === 'DBIT'
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--positive)]'
                )}
              >
                <MoneyValue
                  amount={toDisplayAmount(currentTx.signedAmount)}
                  currency={displayCurrency}
                  signed
                />
              </div>
            </div>

            <div className="text-[11px] font-mono-num text-[var(--text-secondary)] bg-[var(--bg-surface)] px-3 py-2 rounded-lg border border-[var(--border-subtle)] break-words">
              {currentTx.rawRemittance || 'No raw remittance text'}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="text-xs text-[var(--text-secondary)] flex items-center gap-2">
                <span>Current auto-category:</span>
                <Badge tone={currentTx.category === 'Other' ? 'amber' : 'neutral'}>
                  {currentTx.category} ({formatPlainModeLabel(currentTx.direction, currentTx.isExcluded)})
                </Badge>
              </div>

              <div className="flex items-center gap-2">
                {(currentTx.isExcluded || currentTx.category !== 'Other') && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() =>
                      void triggerChoice({
                        category: currentTx.category,
                        direction: currentTx.direction,
                        isExcluded: currentTx.isExcluded,
                      })
                    }
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>
                      Looks Right — Confirm ({currentTx.isExcluded ? 'Ignore' : currentTx.category}) [Enter]
                    </span>
                  </Button>
                )}

                {skippedIds.size > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setSkippedIds(new Set())}
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Reset Skipped</span>
                  </Button>
                )}

                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setSkippedIds((prev) => new Set(prev).add(currentTx.id))
                  }
                >
                  <span>Skip</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          </div>

          {/* Action Grid */}
          {currentTx.creditDebitIndicator === 'DBIT' ? (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                Pick Expense Category (or press 1–9 / X):
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                {KEYBOARD_CATEGORY_SHORTCUTS.map(({ key, category }) => {
                  const isCurrent =
                    !currentTx.isExcluded && currentTx.category === category;
                  return (
                    <button
                      key={category}
                      type="button"
                      onClick={() =>
                        void triggerChoice({
                          category,
                          direction: 'expense',
                          isExcluded: false,
                        })
                      }
                      className={cn(
                        'px-3 py-2 rounded-xl border text-left text-xs font-medium flex items-center justify-between gap-2 transition-all cursor-pointer',
                        isCurrent
                          ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)] text-[var(--text-primary)]'
                          : 'bg-[var(--bg-elevated)]/70 hover:bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: CATEGORY_COLORS[category] }}
                        />
                        <span className="truncate">{category}</span>
                      </span>
                      <kbd className="px-1.5 py-0.5 text-[10px] font-mono-num rounded bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-subtle)] shrink-0">
                        {key}
                      </kbd>
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() =>
                    void triggerChoice({
                      category: 'Internal / Transfer',
                      direction: 'transfer',
                      isExcluded: true,
                    })
                  }
                  className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-transparent hover:bg-[var(--bg-elevated)] text-left text-xs font-medium flex items-center justify-between gap-2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer sm:col-span-2 lg:col-span-2"
                >
                  <span className="flex items-center gap-2">
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                    <span>Ignore / Transfer (Own move or IOU)</span>
                  </span>
                  <kbd className="px-1.5 py-0.5 text-[10px] font-mono-num rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    X
                  </kbd>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    void triggerChoice({
                      category: 'Salary & Income',
                      direction: 'income',
                      isExcluded: false,
                    })
                  }
                  className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--positive-soft)]/50 hover:bg-[var(--positive-soft)] text-left flex items-center justify-between cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-semibold text-[var(--positive)]">
                      Real Income
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      Salary, B2B invoice, interest, earnings
                    </div>
                  </div>
                  <kbd className="px-2 py-0.5 text-xs font-mono-num rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    I
                  </kbd>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void triggerChoice({
                      category: 'Internal / Transfer',
                      direction: 'transfer',
                      isExcluded: true,
                    })
                  }
                  className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 hover:bg-[var(--bg-elevated)] text-left flex items-center justify-between cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      Ignore / Transfer
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      Own account transfer or friend paying back a Debts IOU
                    </div>
                  </div>
                  <kbd className="px-2 py-0.5 text-xs font-mono-num rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    X
                  </kbd>
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
                  <CornerDownLeft className="w-3.5 h-3.5 text-[var(--fx-accent)]" />
                  <span>
                    Or mark as <strong>Refund / Bill Split</strong> (subtracts from that category&apos;s spending instead of counting as Income — keys 1–9):
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                  {KEYBOARD_CATEGORY_SHORTCUTS.filter((s) => s.category !== 'Other').map(
                    ({ key, category }) => (
                      <button
                        key={category}
                        type="button"
                        onClick={() =>
                          void triggerChoice({
                            category,
                            direction: 'offset',
                            isExcluded: false,
                          })
                        }
                        className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 hover:bg-[var(--fx-soft)] hover:text-[var(--fx-accent)] text-xs font-medium flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="truncate">{category}</span>
                        <kbd className="px-1.5 py-0.2 text-[10px] font-mono-num rounded bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                          {key}
                        </kbd>
                      </button>
                    )
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
