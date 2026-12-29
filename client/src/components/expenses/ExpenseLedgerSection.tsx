import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  CornerDownLeft,
  Keyboard,
  Layers,
  List,
  Repeat,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { formatDisplayDate } from '@shared/dates';
import {
  CATEGORY_COLORS,
  deriveModePresetChanges,
  getEffectiveTxDate,
  groupTransactionsByMerchant,
  isPaymentGatewayName,
  isPendingPkoTransaction,
  isTransactionNeedsReview,
  resolveEarlierPurchaseDate,
  type MerchantTriageGroup,
} from '@shared/pkoRemittance';
import {
  EXPENSE_CATEGORIES,
  type Currency,
  type ExpenseCategory,
  type ExpenseDirection,
  type PkoTransaction,
  type UpdatePkoTransactionInput,
} from '@shared/schemas';
import { buildRulePromptForTx, type PendingRulePrompt } from '../../hooks/usePkoLedger';
import { cn } from '../../lib/utils';
import { MerchantGroupTriage, SPENDING_CATEGORIES } from './MerchantGroupTriage';
import { QuickTriageCard } from './QuickTriageCard';
import { Badge, Button, Card, MoneyValue, Switch } from '../ui/primitives';

export type LedgerViewMode = 'list' | 'merchants' | 'triage';

export type LedgerModeFilter =
  | 'all'
  | 'pending'
  | 'unverified'
  | 'needs_review'
  | 'expense'
  | 'income'
  | 'offset'
  | 'excluded';

const PAGE_SIZE = 75;

interface ExpenseLedgerSectionProps {
  allTransactionsCount: number;
  periodTransactions: readonly PkoTransaction[];
  loadingTx: boolean;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;

  ledgerView: LedgerViewMode;
  onChangeLedgerView: (view: LedgerViewMode) => void;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  selectedDateFilter: string | null;
  onChangeSelectedDateFilter: (d: string | null) => void;
  categoryFilter: 'ALL' | ExpenseCategory;
  onChangeCategoryFilter: (cat: 'ALL' | ExpenseCategory) => void;
  modeFilter: LedgerModeFilter;
  onChangeModeFilter: (mode: LedgerModeFilter) => void;
  onBackToAnalytics?: () => void;

  applyingBulk: boolean;
  busyGroupKey: string | null;
  onPatchTransaction: (
    tx: PkoTransaction,
    patch: UpdatePkoTransactionInput,
    offerRule?: boolean
  ) => Promise<void>;
  onApplyMerchantGroupAction: (
    group: MerchantTriageGroup,
    patch: {
      category: ExpenseCategory;
      direction: ExpenseDirection;
      isExcluded: boolean;
    },
    saveAsRule: boolean
  ) => Promise<void>;
  onApplyQuickTriage: (
    tx: PkoTransaction,
    patch: {
      category: ExpenseCategory;
      direction: ExpenseDirection;
      isExcluded: boolean;
    },
    applyToMatchingMerchant: boolean
  ) => Promise<void>;
  onBulkVerify: (txs: readonly PkoTransaction[]) => Promise<boolean>;
  onBulkIgnore: (txs: readonly PkoTransaction[]) => Promise<boolean>;
  onBulkCategorize: (
    txs: readonly PkoTransaction[],
    category: ExpenseCategory
  ) => Promise<boolean>;
  onSetRulePrompt: (prompt: PendingRulePrompt | null) => void;
}

export function ExpenseLedgerSection({
  allTransactionsCount,
  periodTransactions,
  loadingTx,
  displayCurrency,
  toDisplayAmount,
  ledgerView,
  onChangeLedgerView,
  searchQuery,
  onChangeSearchQuery,
  selectedDateFilter,
  onChangeSelectedDateFilter,
  categoryFilter,
  onChangeCategoryFilter,
  modeFilter,
  onChangeModeFilter,
  onBackToAnalytics,
  applyingBulk,
  busyGroupKey,
  onPatchTransaction,
  onApplyMerchantGroupAction,
  onApplyQuickTriage,
  onBulkVerify,
  onBulkIgnore,
  onBulkCategorize,
  onSetRulePrompt,
}: ExpenseLedgerSectionProps) {
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [merchantDrafts, setMerchantDrafts] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategory, setBulkCategory] = useState<ExpenseCategory>('Groceries');
  const [page, setPage] = useState(1);

  // Mode tab counts across selected period
  const modeCounts = useMemo(() => {
    let pending = 0;
    let unverified = 0;
    let needsReview = 0;
    let expense = 0;
    let income = 0;
    let offset = 0;
    let excluded = 0;

    for (const tx of periodTransactions) {
      if (isPendingPkoTransaction(tx)) {
        pending++;
      }
      if (!tx.isManualOverride) {
        unverified++;
      }
      if (isTransactionNeedsReview(tx)) {
        needsReview++;
      }

      if (tx.isExcluded || tx.direction === 'transfer') {
        excluded++;
      } else if (tx.direction === 'expense') {
        expense++;
      } else if (tx.direction === 'income') {
        income++;
      } else if (tx.direction === 'offset') {
        offset++;
      }
    }

    return {
      all: periodTransactions.length,
      pending,
      unverified,
      needsReview,
      expense,
      income,
      offset,
      excluded,
    };
  }, [periodTransactions]);

  // Filtered ledger rows
  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return periodTransactions.filter((tx) => {
      if (selectedDateFilter && getEffectiveTxDate(tx) !== selectedDateFilter) {
        return false;
      }

      if (categoryFilter !== 'ALL' && tx.category !== categoryFilter) {
        return false;
      }

      if (modeFilter === 'pending' && !isPendingPkoTransaction(tx)) {
        return false;
      }
      if (modeFilter === 'unverified' && tx.isManualOverride) {
        return false;
      }
      if (modeFilter === 'needs_review' && !isTransactionNeedsReview(tx)) {
        return false;
      }
      if (modeFilter === 'expense' && (tx.isExcluded || tx.direction !== 'expense')) {
        return false;
      }
      if (modeFilter === 'income' && (tx.isExcluded || tx.direction !== 'income')) {
        return false;
      }
      if (modeFilter === 'offset' && (tx.isExcluded || tx.direction !== 'offset')) {
        return false;
      }
      if (modeFilter === 'excluded' && !tx.isExcluded && tx.direction !== 'transfer') {
        return false;
      }

      if (q) {
        const amtStr = tx.amount.toFixed(2);
        const matchesText =
          tx.merchantName.toLowerCase().includes(q) ||
          tx.rawRemittance.toLowerCase().includes(q) ||
          (tx.rawCounterparty && tx.rawCounterparty.toLowerCase().includes(q)) ||
          (tx.userNote && tx.userNote.toLowerCase().includes(q)) ||
          amtStr.includes(q);
        if (!matchesText) return false;
      }

      return true;
    });
  }, [
    categoryFilter,
    modeFilter,
    periodTransactions,
    searchQuery,
    selectedDateFilter,
  ]);

  // Reset pagination to page 1 when filters or period change
  useEffect(() => {
    setPage(1);
  }, [
    categoryFilter,
    modeFilter,
    periodTransactions,
    searchQuery,
    selectedDateFilter,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredTransactions.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStartIdx = (safePage - 1) * PAGE_SIZE;
  const pagedTransactions = useMemo(
    () => filteredTransactions.slice(pageStartIdx, pageStartIdx + PAGE_SIZE),
    [filteredTransactions, pageStartIdx]
  );

  const merchantGroups = useMemo(
    () => groupTransactionsByMerchant(filteredTransactions),
    [filteredTransactions]
  );

  const selectedMatchingTxs = useMemo(
    () => filteredTransactions.filter((tx) => selectedIds.has(tx.id)),
    [filteredTransactions, selectedIds]
  );

  const allPageSelected =
    pagedTransactions.length > 0 &&
    pagedTransactions.every((tx) => selectedIds.has(tx.id));

  const toggleSelectTx = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectPage = () => {
    if (allPageSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const tx of pagedTransactions) next.delete(tx.id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const tx of pagedTransactions) next.add(tx.id);
        return next;
      });
    }
  };

  const hasActiveFilters =
    Boolean(selectedDateFilter) ||
    categoryFilter !== 'ALL' ||
    Boolean(searchQuery.trim()) ||
    modeFilter !== 'all';

  const clearAllFilters = () => {
    onChangeSelectedDateFilter(null);
    onChangeCategoryFilter('ALL');
    onChangeSearchQuery('');
    onChangeModeFilter('all');
  };

  const modeTabs: Array<{ key: LedgerModeFilter; label: string; count: number }> = [
    { key: 'all', label: 'All', count: modeCounts.all },
    ...(modeCounts.pending > 0 || modeFilter === 'pending'
      ? [{ key: 'pending' as const, label: 'Pending / Blocked', count: modeCounts.pending }]
      : []),
    {
      key: 'unverified',
      label: 'Unverified (Audit AI)',
      count: modeCounts.unverified,
    },
    {
      key: 'needs_review',
      label: 'Needs Review',
      count: modeCounts.needsReview,
    },
    { key: 'expense', label: 'Expenses', count: modeCounts.expense },
    { key: 'income', label: 'Income', count: modeCounts.income },
    {
      key: 'offset',
      label: 'Refunds & Splits',
      count: modeCounts.offset,
    },
    {
      key: 'excluded',
      label: 'Ignored / Transfers',
      count: modeCounts.excluded,
    },
  ];

  return (
    <div className="space-y-3">
      {/* Active Drill-Down Filter Pill Bar */}
      {hasActiveFilters && (
        <div className="wp-panel px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {onBackToAnalytics && (
              <button
                type="button"
                onClick={onBackToAnalytics}
                className="inline-flex items-center gap-1 text-[var(--accent-primary)] hover:underline font-medium cursor-pointer mr-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Analytics</span>
              </button>
            )}
            <span className="text-[var(--text-muted)]">Active filters:</span>

            {selectedDateFilter && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num">
                Day: {selectedDateFilter}
                <button
                  type="button"
                  onClick={() => onChangeSelectedDateFilter(null)}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}

            {categoryFilter !== 'ALL' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                Category: {categoryFilter}
                <button
                  type="button"
                  onClick={() => onChangeCategoryFilter('ALL')}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}

            {searchQuery.trim() && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                Search: &ldquo;{searchQuery.trim()}&rdquo;
                <button
                  type="button"
                  onClick={() => onChangeSearchQuery('')}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}

            {modeFilter !== 'all' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                Mode: {modeTabs.find((m) => m.key === modeFilter)?.label ?? modeFilter}
                <button
                  type="button"
                  onClick={() => onChangeModeFilter('all')}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={clearAllFilters}
            className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline cursor-pointer"
          >
            Clear all filters
          </button>
        </div>
      )}

      {/* View Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          <button
            id="ledger-view-list-btn"
            type="button"
            onClick={() => onChangeLedgerView('list')}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums',
              ledgerView === 'list'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            )}
          >
            <List className="w-3.5 h-3.5" />
            <span>Transactions ({filteredTransactions.length})</span>
          </button>

          <button
            id="ledger-view-merchants-btn"
            type="button"
            onClick={() => onChangeLedgerView('merchants')}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums',
              ledgerView === 'merchants'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            )}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Group by Merchant ({merchantGroups.length})</span>
          </button>

          <button
            id="ledger-view-triage-btn"
            type="button"
            onClick={() => onChangeLedgerView('triage')}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums',
              ledgerView === 'triage'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            )}
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span>Quick Triage</span>
            {modeCounts.unverified > 0 && (
              <span
                className={cn(
                  'px-1.5 py-0.2 rounded-full text-[10px] font-bold',
                  modeCounts.needsReview > 0
                    ? 'bg-amber-500/20 text-amber-400'
                    : 'bg-sky-500/20 text-sky-400'
                )}
              >
                {modeCounts.unverified}
              </span>
            )}
          </button>
        </div>

        {modeCounts.unverified > 0 && ledgerView === 'list' && (
          <div className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center gap-2">
            <span className="tabular-nums">
              {modeCounts.needsReview > 0 ? (
                <>
                  <strong className="text-amber-400">{modeCounts.needsReview}</strong> unsure / &ldquo;Other&rdquo; ·{' '}
                </>
              ) : null}
              <strong className="text-[var(--text-primary)]">{modeCounts.unverified}</strong> unverified by you
            </span>
            <button
              type="button"
              onClick={() => onChangeLedgerView('merchants')}
              className="text-[var(--accent-primary)] hover:underline font-medium cursor-pointer"
            >
              Bulk fix by merchant →
            </button>
          </div>
        )}
      </div>

      {/* Dedicated Keyboard Flashcard View */}
      {ledgerView === 'triage' ? (
        <QuickTriageCard
          transactions={periodTransactions}
          displayCurrency={displayCurrency}
          toDisplayAmount={toDisplayAmount}
          onApplyTriage={onApplyQuickTriage}
        />
      ) : (
        <Card className="p-0 overflow-hidden">
          {/* Shared Filter Toolbar */}
          <div className="p-4 border-b border-[var(--border-subtle)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="expenses-search-input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onChangeSearchQuery(e.target.value)}
                  placeholder="Search merchant, raw PKO remittance, note, or amount..."
                  className="wp-input w-full h-9 pl-8.5 pr-8 text-xs"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => onChangeSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {selectedDateFilter && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onChangeSelectedDateFilter(null)}
                  title="Clear calendar day filter"
                >
                  <span className="font-mono-num">Day: {selectedDateFilter}</span>
                  <X className="w-3.5 h-3.5" />
                </Button>
              )}

              <select
                id="expenses-category-filter"
                value={categoryFilter}
                onChange={(e) =>
                  onChangeCategoryFilter(e.target.value as 'ALL' | ExpenseCategory)
                }
                className="wp-input h-9 px-3 text-xs min-w-[180px]"
              >
                <option value="ALL">All Categories</option>
                {EXPENSE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {modeTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => onChangeModeFilter(tab.key)}
                  className={cn(
                    'px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer tabular-nums',
                    modeFilter === tab.key
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border-[var(--border-strong)]'
                      : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] border-transparent hover:bg-[var(--bg-elevated)]/40'
                  )}
                >
                  {tab.label} ({tab.count})
                </button>
              ))}
            </div>
          </div>

          {loadingTx && allTransactionsCount === 0 ? (
            <div className="p-10 text-center text-xs text-[var(--text-muted)]">
              Loading PKO ledger...
            </div>
          ) : ledgerView === 'merchants' ? (
            <MerchantGroupTriage
              groups={merchantGroups}
              displayCurrency={displayCurrency}
              toDisplayAmount={toDisplayAmount}
              busyGroupKey={busyGroupKey}
              onApplyGroupAction={onApplyMerchantGroupAction}
              onUpdateSingleTx={(tx, patch) => onPatchTransaction(tx, patch, false)}
            />
          ) : filteredTransactions.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-xs text-[var(--text-muted)]">
                {allTransactionsCount === 0
                  ? 'No synced PKO Bank Polski transactions yet. Connect your PKO account above or run a sync.'
                  : 'No transactions match the current period and filter criteria.'}
              </p>
            </div>
          ) : (
            <div>
              {/* Select & Bulk Action + Top Pagination Bar */}
              <div className="px-4 py-2 bg-[var(--bg-elevated)]/45 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      checked={allPageSelected}
                      onChange={toggleSelectPage}
                      className="rounded border-[var(--border-strong)] accent-[var(--accent-primary)] cursor-pointer"
                    />
                    <span className="tabular-nums">
                      {selectedMatchingTxs.length > 0
                        ? `${selectedMatchingTxs.length} selected`
                        : `Select page (${pagedTransactions.length})`}
                    </span>
                  </label>

                  {filteredTransactions.length > pagedTransactions.length &&
                    allPageSelected &&
                    selectedMatchingTxs.length < filteredTransactions.length && (
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedIds(new Set(filteredTransactions.map((t) => t.id)))
                        }
                        className="text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer tabular-nums"
                      >
                        Select all {filteredTransactions.length} matching
                      </button>
                    )}
                </div>

                {selectedMatchingTxs.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Bulk assign category"
                      value={bulkCategory}
                      onChange={(e) =>
                        setBulkCategory(e.target.value as ExpenseCategory)
                      }
                      className="wp-input h-7.5 px-2 text-xs"
                    >
                      {EXPENSE_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>

                    <Button
                      size="sm"
                      variant="primary"
                      disabled={applyingBulk}
                      onClick={async () => {
                        const ok = await onBulkCategorize(
                          selectedMatchingTxs,
                          bulkCategory
                        );
                        if (ok) setSelectedIds(new Set());
                      }}
                    >
                      Apply Category
                    </Button>

                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={applyingBulk}
                      onClick={async () => {
                        const ok = await onBulkVerify(selectedMatchingTxs);
                        if (ok) setSelectedIds(new Set());
                      }}
                      title="Confirm current categories on selected rows and lock them against AI overwrites"
                    >
                      <CheckCheck className="w-3.5 h-3.5 text-[var(--positive)]" />
                      <span>Verify &amp; Lock</span>
                    </Button>

                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={applyingBulk}
                      onClick={async () => {
                        const ok = await onBulkIgnore(selectedMatchingTxs);
                        if (ok) setSelectedIds(new Set());
                      }}
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5" />
                      <span>Ignore / Transfer</span>
                    </Button>

                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={applyingBulk}
                      onClick={() => setSelectedIds(new Set())}
                    >
                      Clear
                    </Button>
                  </div>
                ) : totalPages > 1 ? (
                  <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span>
                      Showing {pageStartIdx + 1}–
                      {Math.min(pageStartIdx + PAGE_SIZE, filteredTransactions.length)} of{' '}
                      {filteredTransactions.length}
                    </span>
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      aria-label="Previous page"
                      className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span>
                      {safePage}/{totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      aria-label="Next page"
                      className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : null}
              </div>

              {/* Paginated Transaction Rows */}
              <div className="divide-y divide-[var(--border-subtle)]">
                {pagedTransactions.map((tx) => {
                  const isExpanded = expandedTxId === tx.id;
                  const isSelected = selectedIds.has(tx.id);
                  const isDebit = tx.creditDebitIndicator === 'DBIT';
                  const isPendingHold = isPendingPkoTransaction(tx);
                  const isTransferOrExcluded =
                    tx.isExcluded || tx.direction === 'transfer';
                  const activeMode: 'expense' | 'income' | 'offset' | 'transfer' =
                    isTransferOrExcluded ? 'transfer' : tx.direction;
                  const needsReview = isTransactionNeedsReview(tx);
                  const canQuickConfirm =
                    !tx.isManualOverride &&
                    (isTransferOrExcluded || tx.category !== 'Other');
                  const earlierPaidDate = resolveEarlierPurchaseDate(tx);

                  const toggleExpand = () => {
                    if (isExpanded) {
                      setExpandedTxId(null);
                    } else {
                      setExpandedTxId(tx.id);
                      setNoteDrafts((p) => ({
                        ...p,
                        [tx.id]: tx.userNote ?? '',
                      }));
                      setMerchantDrafts((p) => ({
                        ...p,
                        [tx.id]: tx.merchantName,
                      }));
                    }
                  };

                  return (
                    <div
                      key={tx.id}
                      className={cn(
                        'transition-colors',
                        isTransferOrExcluded && 'opacity-65',
                        isSelected && 'bg-[var(--accent-primary-soft)]/30',
                        isExpanded && 'bg-[var(--bg-elevated)]/30'
                      )}
                    >
                      <div className="px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            aria-label={`Select ${tx.merchantName}`}
                            checked={isSelected}
                            onChange={() => toggleSelectTx(tx.id)}
                            className="mt-1.5 rounded border-[var(--border-strong)] accent-[var(--accent-primary)] cursor-pointer shrink-0"
                          />

                          <button
                            type="button"
                            onClick={toggleExpand}
                            aria-label="Toggle transaction details"
                            className="mt-0.5 p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer shrink-0"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </button>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{
                                  backgroundColor:
                                    CATEGORY_COLORS[tx.category] ?? '#94a3b8',
                                }}
                              />
                              <button
                                type="button"
                                onClick={toggleExpand}
                                className="font-semibold text-[var(--text-primary)] hover:underline text-left truncate max-w-[260px] cursor-pointer"
                              >
                                {tx.merchantName}
                              </button>

                              {isPendingHold && (
                                <Badge tone="amber">
                                  <Clock className="w-2.5 h-2.5" />
                                  Pending / Blocked
                                </Badge>
                              )}

                              {tx.direction === 'offset' && !tx.isExcluded && (
                                <Badge tone="fx">
                                  <CornerDownLeft className="w-2.5 h-2.5" />
                                  Refund / Split
                                </Badge>
                              )}
                              {isTransferOrExcluded && (
                                <Badge tone="neutral">
                                  <ArrowLeftRight className="w-2.5 h-2.5" />
                                  Ignored
                                </Badge>
                              )}
                              {tx.isRecurring && (
                                <Badge tone="sky">
                                  <Repeat className="w-2.5 h-2.5" />
                                  Recurring
                                </Badge>
                              )}

                              {tx.isManualOverride ? (
                                <span
                                  className="inline-flex items-center gap-0.5 text-[10px] text-[var(--positive)] font-medium"
                                  title="Verified & locked by you — protected from AI overwrites"
                                >
                                  <Check className="w-3 h-3" />
                                  Verified
                                </span>
                              ) : needsReview ? (
                                <Badge tone="amber">Needs Review</Badge>
                              ) : (
                                <span
                                  className="text-[10px] text-[var(--text-muted)]"
                                  title="Auto-categorized by AI or rule — click ✓ to verify"
                                >
                                  Auto
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)] mt-0.5">
                              <span className="font-mono-num">
                                {isPendingHold ? (
                                  <span title="Unbooked PKO card hold — automatically replaced once settled">
                                    Hold {formatDisplayDate(tx.bookingDate)}
                                  </span>
                                ) : earlierPaidDate ? (
                                  <span
                                    title={`Executed on ${earlierPaidDate}; settled by PKO on ${tx.bookingDate}`}
                                  >
                                    <span className="text-[var(--text-secondary)]">
                                      Paid {formatDisplayDate(earlierPaidDate, 'short')}
                                    </span>
                                    {' · Booked '}
                                    {formatDisplayDate(tx.bookingDate)}
                                  </span>
                                ) : (
                                  formatDisplayDate(tx.bookingDate)
                                )}
                              </span>
                              {tx.userNote ? (
                                <span className="text-[var(--text-secondary)] truncate max-w-[300px]">
                                  · {tx.userNote}
                                </span>
                              ) : tx.rawRemittance ? (
                                <span className="truncate max-w-[320px]">
                                  · {tx.rawRemittance}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2 pl-10 lg:pl-0">
                          {canQuickConfirm && (
                            <button
                              type="button"
                              onClick={() => void onPatchTransaction(tx, {}, false)}
                              title="Looks right — mark Verified & lock against AI changes"
                              className="h-7 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 hover:bg-[var(--positive-soft)] hover:text-[var(--positive)] hover:border-[var(--positive)] text-[var(--text-secondary)] inline-flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              <span className="hidden sm:inline">Confirm</span>
                            </button>
                          )}

                          {isDebit ? (
                            <>
                              {!isTransferOrExcluded && (
                                <select
                                  aria-label="Expense category"
                                  value={
                                    SPENDING_CATEGORIES.includes(tx.category)
                                      ? tx.category
                                      : 'Other'
                                  }
                                  onChange={(e) => {
                                    const nextCat = e.target.value as ExpenseCategory;
                                    void onPatchTransaction(
                                      tx,
                                      {
                                        category: nextCat,
                                        direction: 'expense',
                                        isExcluded: false,
                                      },
                                      true
                                    );
                                  }}
                                  className="wp-input h-8 px-2 text-xs max-w-[175px]"
                                >
                                  {SPENDING_CATEGORIES.map((cat) => (
                                    <option key={cat} value={cat}>
                                      {cat}
                                    </option>
                                  ))}
                                </select>
                              )}

                              <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const preset = deriveModePresetChanges(
                                      'expense',
                                      tx.category
                                    );
                                    void onPatchTransaction(tx, preset, true);
                                  }}
                                  className={cn(
                                    'px-2.5 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                                    !isTransferOrExcluded
                                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                  )}
                                >
                                  Expense
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const preset = deriveModePresetChanges(
                                      'transfer',
                                      tx.category
                                    );
                                    void onPatchTransaction(tx, preset, true);
                                  }}
                                  title="Own transfer, savings move, or lending money — excluded from spending"
                                  className={cn(
                                    'px-2.5 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                                    isTransferOrExcluded
                                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                  )}
                                >
                                  Ignore
                                </button>
                              </div>
                            </>
                          ) : (
                            <>
                              {activeMode === 'offset' && (
                                <select
                                  aria-label="Category reduced by refund or bill split"
                                  title="Which spending category does this refund or friend bill-split subtract from?"
                                  value={
                                    SPENDING_CATEGORIES.includes(tx.category)
                                      ? tx.category
                                      : 'Dining & Coffee'
                                  }
                                  onChange={(e) => {
                                    const nextCat = e.target.value as ExpenseCategory;
                                    void onPatchTransaction(
                                      tx,
                                      {
                                        category: nextCat,
                                        direction: 'offset',
                                        isExcluded: false,
                                      },
                                      true
                                    );
                                  }}
                                  className="wp-input h-8 px-2 text-xs max-w-[175px]"
                                >
                                  {SPENDING_CATEGORIES.filter((c) => c !== 'Other').map(
                                    (cat) => (
                                      <option key={cat} value={cat}>
                                        Subtracts: {cat}
                                      </option>
                                    )
                                  )}
                                  <option value="Other">Subtracts: Other</option>
                                </select>
                              )}

                              {activeMode === 'income' && (
                                <select
                                  aria-label="Income category"
                                  value={
                                    tx.category === 'Salary & Income' ||
                                    tx.category === 'Other'
                                      ? tx.category
                                      : 'Salary & Income'
                                  }
                                  onChange={(e) => {
                                    const nextCat = e.target.value as ExpenseCategory;
                                    void onPatchTransaction(
                                      tx,
                                      {
                                        category: nextCat,
                                        direction: 'income',
                                        isExcluded: false,
                                      },
                                      true
                                    );
                                  }}
                                  className="wp-input h-8 px-2 text-xs max-w-[155px]"
                                >
                                  <option value="Salary & Income">
                                    Salary &amp; Income
                                  </option>
                                  <option value="Other">Other (Needs Review)</option>
                                </select>
                              )}

                              <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const preset = deriveModePresetChanges(
                                      'income',
                                      tx.category
                                    );
                                    void onPatchTransaction(tx, preset, true);
                                  }}
                                  title="Salary, B2B payout, interest, or real earnings"
                                  className={cn(
                                    'px-2.5 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                                    activeMode === 'income'
                                      ? 'bg-[var(--bg-surface)] text-[var(--positive)] shadow-xs'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                  )}
                                >
                                  Income
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const preset = deriveModePresetChanges(
                                      'offset',
                                      tx.category
                                    );
                                    void onPatchTransaction(tx, preset, true);
                                  }}
                                  title="Store refund or friend splitting a bill — subtracts from category spending instead of inflating Income"
                                  className={cn(
                                    'px-2.5 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                                    activeMode === 'offset'
                                      ? 'bg-[var(--bg-surface)] text-[var(--fx-accent)] shadow-xs'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                  )}
                                >
                                  Refund / Split
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const preset = deriveModePresetChanges(
                                      'transfer',
                                      tx.category
                                    );
                                    void onPatchTransaction(tx, preset, true);
                                  }}
                                  title="Own account transfer or friend paying back a Debts IOU — ignored in cashflow"
                                  className={cn(
                                    'px-2.5 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                                    activeMode === 'transfer'
                                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                  )}
                                >
                                  Ignore
                                </button>
                              </div>
                            </>
                          )}

                          <div
                            className={cn(
                              'w-28 text-right font-mono-num font-semibold text-sm shrink-0',
                              isTransferOrExcluded
                                ? 'text-[var(--text-muted)] line-through'
                                : tx.direction === 'income'
                                  ? 'text-[var(--positive)]'
                                  : tx.direction === 'offset'
                                    ? 'text-[var(--fx-accent)]'
                                    : 'text-[var(--text-primary)]'
                            )}
                          >
                            <MoneyValue
                              amount={toDisplayAmount(tx.signedAmount)}
                              currency={displayCurrency}
                              signed
                            />
                          </div>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="px-5 pb-4 pt-2 border-t border-[var(--border-subtle)]/60 bg-[var(--bg-elevated)]/40 space-y-3 text-xs">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div className="space-y-1">
                              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                Raw PKO Remittance
                              </div>
                              <div className="wp-panel p-2.5 font-mono-num text-[11px] text-[var(--text-secondary)] break-words">
                                {tx.rawRemittance || '—'}
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2 text-[11px]">
                              <div className="wp-panel p-2.5">
                                <div className="text-[var(--text-muted)]">
                                  Counterparty
                                </div>
                                <div className="font-medium text-[var(--text-primary)] truncate mt-0.5">
                                  {tx.rawCounterparty || '—'}
                                </div>
                                {tx.counterpartyAccount && (
                                  <div className="font-mono-num text-[10px] text-[var(--text-muted)] truncate mt-0.5">
                                    {tx.counterpartyAccount}
                                  </div>
                                )}
                              </div>

                              <div className="wp-panel p-2.5 tabular-nums">
                                <div className="text-[var(--text-muted)]">
                                  {isPendingHold
                                    ? 'Pending Hold Date'
                                    : earlierPaidDate
                                      ? 'Paid / Booked Date'
                                      : 'Booking / Value Date'}
                                </div>
                                <div className="font-mono-num text-[var(--text-primary)] mt-0.5">
                                  {isPendingHold
                                    ? `${tx.bookingDate} (Unsettled Hold)`
                                    : earlierPaidDate
                                      ? `${earlierPaidDate} → ${tx.bookingDate}`
                                      : `${tx.bookingDate}${
                                          tx.valueDate && tx.valueDate !== tx.bookingDate
                                            ? ` (${tx.valueDate})`
                                            : ''
                                        }`}
                                </div>
                                {tx.balanceAfter !== null && (
                                  <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                                    Balance after:{' '}
                                    <MoneyValue amount={tx.balanceAfter} currency="PLN" />
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 items-end">
                            <div>
                              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                                Clean Merchant Label
                              </label>
                              <div className="flex gap-1.5">
                                <input
                                  type="text"
                                  value={merchantDrafts[tx.id] ?? tx.merchantName}
                                  onChange={(e) =>
                                    setMerchantDrafts((p) => ({
                                      ...p,
                                      [tx.id]: e.target.value,
                                    }))
                                  }
                                  className="wp-input h-8 px-2.5 text-xs w-full"
                                />
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => {
                                    const clean = (
                                      merchantDrafts[tx.id] ?? tx.merchantName
                                    ).trim();
                                    if (clean) {
                                      void onPatchTransaction(
                                        tx,
                                        { merchantName: clean },
                                        true
                                      );
                                    }
                                  }}
                                >
                                  Rename
                                </Button>
                              </div>
                            </div>

                            <div>
                              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                                Personal Note
                              </label>
                              <div className="flex gap-1.5">
                                <input
                                  type="text"
                                  value={noteDrafts[tx.id] ?? tx.userNote ?? ''}
                                  onChange={(e) =>
                                    setNoteDrafts((p) => ({
                                      ...p,
                                      [tx.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Add split context or memo..."
                                  className="wp-input h-8 px-2.5 text-xs w-full"
                                />
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() =>
                                    void onPatchTransaction(tx, {
                                      userNote:
                                        (
                                          noteDrafts[tx.id] ??
                                          tx.userNote ??
                                          ''
                                        ).trim() || null,
                                    })
                                  }
                                >
                                  Save Note
                                </Button>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between md:justify-end gap-3 pb-0.5">
                              <Switch
                                checked={tx.isRecurring}
                                onCheckedChange={(next) =>
                                  void onPatchTransaction(tx, {
                                    isRecurring: next,
                                  })
                                }
                                label="Recurring"
                              />

                              {!isPaymentGatewayName(tx.merchantName) && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => {
                                    const prompt = buildRulePromptForTx(tx, tx, false);
                                    if (prompt) onSetRulePrompt(prompt);
                                  }}
                                >
                                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                                  <span>
                                    Always apply to &ldquo;{tx.merchantName}&rdquo;
                                  </span>
                                </Button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Bottom Pagination Footer */}
              {totalPages > 1 && (
                <div className="px-4 py-3 bg-[var(--bg-elevated)]/30 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)] tabular-nums">
                  <span>
                    Showing {pageStartIdx + 1}–
                    {Math.min(pageStartIdx + PAGE_SIZE, filteredTransactions.length)} of{' '}
                    {filteredTransactions.length} transactions
                  </span>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Previous</span>
                    </Button>
                    <span className="px-2">
                      Page {safePage} of {totalPages}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
