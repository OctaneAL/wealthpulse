import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  BarChart3,
  ListChecks,
  SlidersHorizontal,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { getTodayInTimeZone } from '@shared/dates';
import {
  computeCategoryBreakdown,
  computeExpenseCashflowKpis,
  computeExpenseTimelineWindow,
  extractAvailableExpensePeriods,
  filterTransactionsByDateRange,
  type ExpenseTimelineMode,
} from '@shared/expenseAnalytics';
import { convertCurrency } from '@shared/fx';
import {
  getEffectiveTxDate,
  isPendingPkoTransaction,
  isTransactionNeedsReview,
} from '@shared/pkoRemittance';
import { analyzeRecurringAndMerchants } from '@shared/recurringDetector';
import type {
  Currency,
  ExpenseCategory,
  PkoTransaction,
} from '@shared/schemas';
import { BurnCurveCard } from '../components/expenses/BurnCurveCard';
import { CashflowAndStackedCard } from '../components/expenses/CashflowAndStackedCard';
import { CategoryBreakdownCard } from '../components/expenses/CategoryBreakdownCard';
import { ExpenseKpiStrip } from '../components/expenses/ExpenseKpiStrip';
import {
  ExpenseLedgerSection,
  type LedgerModeFilter,
  type LedgerViewMode,
} from '../components/expenses/ExpenseLedgerSection';
import { ExpenseTimelineToolbar } from '../components/expenses/ExpenseTimelineToolbar';
import { formatPlainModeLabel } from '../components/expenses/MerchantGroupTriage';
import { PkoSyncHealthStrip } from '../components/expenses/PkoSyncHealthStrip';
import { ReanalyzeAiModal } from '../components/expenses/ReanalyzeAiModal';
import { RecurringAndMerchantsPanel } from '../components/expenses/RecurringAndMerchantsPanel';
import { RulesManagerModal } from '../components/expenses/RulesManagerModal';
import { SpendCalendarHeatmap } from '../components/expenses/SpendCalendarHeatmap';
import { WealthSpendingBridgeCard } from '../components/expenses/WealthSpendingBridgeCard';
import { Button, Card } from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { usePkoLedger } from '../hooks/usePkoLedger';
import { cn } from '../lib/utils';

type WorkspaceTab = 'analytics' | 'ledger';

export function ExpensesPage() {
  const {
    accounts,
    snapshots,
    loadingData,
    baseCurrency,
    fx,
    privacyBlur,
    pushToast,
  } = useWealth();

  const {
    pkoStatus,
    transactions,
    rules,
    loadingTx,
    syncingDays,
    startingAuth,
    applyingBulk,
    busyGroupKey,
    reanalyzing,
    rulePrompt,
    setRulePrompt,
    applyingRulePrompt,
    savingRule,
    refreshPkoStatus,
    startConnect,
    triggerSync,
    runReanalyze,
    patchTransaction,
    applyMerchantGroupAction,
    applyQuickTriage,
    bulkVerifyTransactions,
    bulkIgnoreTransactions,
    bulkCategorizeTransactions,
    applyRulePrompt,
    createCustomRule,
    deleteRule,
  } = usePkoLedger();

  const [searchParams, setSearchParams] = useSearchParams();

  // 2-Tab Workspace: 'analytics' (Analytics & Trends) vs 'ledger' (Ledger & Triage)
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('analytics');

  // Timeline controls (always using real Purchase Date)
  const todayWarsaw = useMemo(() => getTodayInTimeZone('Europe/Warsaw'), []);
  const [timelineMode, setTimelineMode] = useState<ExpenseTimelineMode>('month');
  const [selectedMonthKey, setSelectedMonthKey] = useState<string | null>(null);
  const [selectedQuarterKey, setSelectedQuarterKey] = useState<string | null>(null);
  const [selectedYearKey, setSelectedYearKey] = useState<string | null>(null);
  const [customFrom, setCustomFrom] = useState<string | null>(null);
  const [customTo, setCustomTo] = useState<string | null>(todayWarsaw);
  const [displayInBase, setDisplayInBase] = useState(false);
  const [focusMonthOverride, setFocusMonthOverride] = useState<string | null>(null);

  // Ledger sub-view & filter state
  const [ledgerView, setLedgerView] = useState<LedgerViewMode>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDateFilter, setSelectedDateFilter] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ExpenseCategory>('ALL');
  const [modeFilter, setModeFilter] = useState<LedgerModeFilter>('all');

  // Modals
  const [reanalyzeModalOpen, setReanalyzeModalOpen] = useState(false);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);

  const displayCurrency: Currency =
    displayInBase && baseCurrency !== 'PLN' ? baseCurrency : 'PLN';

  const toDisplayAmount = useCallback(
    (plnAmount: number) =>
      displayCurrency === 'PLN'
        ? plnAmount
        : convertCurrency(plnAmount, 'PLN', displayCurrency, null, fx.rates),
    [displayCurrency, fx.rates]
  );

  // Handle OAuth callback query parameter feedback (?pko=connected / error / invalid_state)
  useEffect(() => {
    const pkoParam = searchParams.get('pko');
    if (!pkoParam) return;

    if (pkoParam === 'connected') {
      pushToast('PKO Bank Polski connected — syncing transactions in background');
    } else if (pkoParam === 'invalid_state') {
      pushToast(
        'PKO authorization state expired or did not match. Please try again.',
        'error'
      );
    } else if (pkoParam === 'error') {
      pushToast('PKO authorization was cancelled or failed.', 'error');
    }

    const cleaned = new URLSearchParams(searchParams);
    cleaned.delete('pko');
    setSearchParams(cleaned, { replace: true });
    void refreshPkoStatus();
  }, [pushToast, refreshPkoStatus, searchParams, setSearchParams]);

  // Global counts for Re-Analyze Modal & active Pending Holds summary
  const ledgerGlobalStats = useMemo(() => {
    let verified = 0;
    let unverified = 0;
    let onlyOther = 0;
    let pendingCount = 0;
    let pendingTotalPln = 0;

    for (const tx of transactions) {
      if (isPendingPkoTransaction(tx)) {
        pendingCount++;
        if (tx.direction === 'expense' && !tx.isExcluded) {
          pendingTotalPln += Math.abs(tx.amount);
        }
      }
      if (tx.isManualOverride) {
        verified++;
      } else {
        unverified++;
        if (tx.category === 'Other') {
          onlyOther++;
        }
      }
    }

    return {
      verified,
      unverified,
      onlyOther,
      pendingCount,
      pendingTotalPln: Number(pendingTotalPln.toFixed(2)),
    };
  }, [transactions]);

  const availablePeriods = useMemo(
    () => extractAvailableExpensePeriods(transactions),
    [transactions]
  );

  const selectedTimelineKey =
    timelineMode === 'month'
      ? selectedMonthKey
      : timelineMode === 'quarter'
        ? selectedQuarterKey
        : timelineMode === 'year'
          ? selectedYearKey
          : null;

  const periodWindow = useMemo(
    () =>
      computeExpenseTimelineWindow(
        timelineMode,
        selectedTimelineKey,
        todayWarsaw,
        transactions,
        customFrom,
        customTo
      ),
    [customFrom, customTo, selectedTimelineKey, timelineMode, todayWarsaw, transactions]
  );

  const handleSelectTimelineMode = useCallback((nextMode: ExpenseTimelineMode) => {
    setTimelineMode(nextMode);
    setSelectedDateFilter(null);
    setFocusMonthOverride(null);
  }, []);

  const periodTransactions = useMemo(
    () =>
      filterTransactionsByDateRange(
        transactions,
        periodWindow.dateFrom,
        periodWindow.dateTo
      ),
    [periodWindow.dateFrom, periodWindow.dateTo, transactions]
  );

  const periodNeedsReviewCount = useMemo(
    () => periodTransactions.filter(isTransactionNeedsReview).length,
    [periodTransactions]
  );

  // Handle global Cmd/Ctrl+K merchant deep-link (?q=<merchant>)
  useEffect(() => {
    const qParam = searchParams.get('q');
    if (!qParam) return;

    setWorkspaceTab('ledger');
    setSearchQuery(qParam);
    setLedgerView('list');
    setCategoryFilter('ALL');
    setModeFilter('all');
    setSelectedDateFilter(null);

    if (loadingTx && transactions.length === 0) return;

    const qLower = qParam.trim().toLowerCase();
    const matchesTx = (tx: PkoTransaction) =>
      tx.merchantName.toLowerCase().includes(qLower) ||
      tx.rawRemittance.toLowerCase().includes(qLower) ||
      Boolean(tx.rawCounterparty && tx.rawCounterparty.toLowerCase().includes(qLower)) ||
      Boolean(tx.userNote && tx.userNote.toLowerCase().includes(qLower));

    if (
      qLower &&
      !periodTransactions.some(matchesTx) &&
      transactions.some(matchesTx)
    ) {
      setTimelineMode('all');
    }

    const cleaned = new URLSearchParams(searchParams);
    cleaned.delete('q');
    setSearchParams(cleaned, { replace: true });
  }, [loadingTx, periodTransactions, searchParams, setSearchParams, transactions]);

  const focusMonthKey = useMemo(() => {
    if (timelineMode === 'month' && periodWindow.activeKey) {
      return periodWindow.activeKey;
    }
    if (
      focusMonthOverride &&
      availablePeriods.months.some((m) => m.key === focusMonthOverride)
    ) {
      return focusMonthOverride;
    }
    if (periodTransactions.length > 0) {
      let maxDate = getEffectiveTxDate(periodTransactions[0]);
      for (const tx of periodTransactions) {
        const d = getEffectiveTxDate(tx);
        if (d > maxDate) maxDate = d;
      }
      return maxDate.slice(0, 7);
    }
    return (
      availablePeriods.months[availablePeriods.months.length - 1]?.key ??
      todayWarsaw.slice(0, 7)
    );
  }, [
    availablePeriods.months,
    focusMonthOverride,
    periodTransactions,
    periodWindow.activeKey,
    timelineMode,
    todayWarsaw,
  ]);

  const handleSelectFocusMonth = useCallback(
    (nextMonthKey: string) => {
      setSelectedDateFilter(null);
      if (timelineMode === 'month') {
        setSelectedMonthKey(nextMonthKey);
      } else {
        setFocusMonthOverride(nextMonthKey);
      }
    },
    [timelineMode]
  );

  // Drill-down handlers from Analytics -> Ledger & Triage
  const handleSelectCalendarDay = useCallback(
    (date: string | null) => {
      setSelectedDateFilter(date);
      if (date) {
        const outsideWindow =
          Boolean(periodWindow.dateFrom && date < periodWindow.dateFrom) ||
          Boolean(periodWindow.dateTo && date > periodWindow.dateTo);
        if (outsideWindow) {
          setTimelineMode('month');
          setSelectedMonthKey(date.slice(0, 7));
        }
        setLedgerView('list');
        setWorkspaceTab('ledger');
      }
    },
    [periodWindow.dateFrom, periodWindow.dateTo]
  );

  const handleDrillDownCategory = useCallback((cat: ExpenseCategory) => {
    setCategoryFilter((curr) => (curr === cat ? 'ALL' : cat));
    setLedgerView('list');
    setWorkspaceTab('ledger');
  }, []);

  const handleDrillDownMerchant = useCallback((merchantName: string) => {
    setSearchQuery(merchantName);
    setLedgerView('list');
    setWorkspaceTab('ledger');
  }, []);

  const handleViewPendingHolds = useCallback(() => {
    setTimelineMode('all');
    setSelectedDateFilter(null);
    setCategoryFilter('ALL');
    setSearchQuery('');
    setModeFilter('pending');
    setLedgerView('list');
    setWorkspaceTab('ledger');
  }, []);

  useEffect(() => {
    if (!selectedDateFilter) return;
    const outside =
      Boolean(periodWindow.dateFrom && selectedDateFilter < periodWindow.dateFrom) ||
      Boolean(periodWindow.dateTo && selectedDateFilter > periodWindow.dateTo);
    if (outside) {
      setSelectedDateFilter(null);
    }
  }, [periodWindow.dateFrom, periodWindow.dateTo, selectedDateFilter]);

  const prevPeriodTransactions = useMemo(() => {
    if (!periodWindow.prevDateFrom || !periodWindow.prevDateTo) return null;
    return filterTransactionsByDateRange(
      transactions,
      periodWindow.prevDateFrom,
      periodWindow.prevDateTo
    );
  }, [periodWindow.prevDateFrom, periodWindow.prevDateTo, transactions]);

  const kpisPln = useMemo(
    () =>
      computeExpenseCashflowKpis(
        periodTransactions,
        periodWindow.daysInPeriod,
        prevPeriodTransactions,
        {
          prevDateFrom: periodWindow.prevDateFrom,
          minAvailableDate:
            pkoStatus?.lastSyncedDateFrom ?? availablePeriods.minDate,
        }
      ),
    [
      availablePeriods.minDate,
      periodTransactions,
      periodWindow.daysInPeriod,
      periodWindow.prevDateFrom,
      pkoStatus?.lastSyncedDateFrom,
      prevPeriodTransactions,
    ]
  );

  const categoryBreakdownPln = useMemo(
    () => computeCategoryBreakdown(periodTransactions),
    [periodTransactions]
  );

  // Compute Recurring & Fixed vs. Discretionary intelligence ONCE and share across KPI Strip + Recurring Panel
  const recurringIntelligence = useMemo(
    () => analyzeRecurringAndMerchants(transactions, periodTransactions, todayWarsaw),
    [periodTransactions, todayWarsaw, transactions]
  );

  return (
    <div className="space-y-5">
      {/* Header + Re-Analyze AI + Rules Manager */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Expenses</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            PKO Bank Polski spending analytics · Purchase-date tracking · Live card holds &amp; bill-split netting
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            id="open-reanalyze-ai-btn"
            variant="secondary"
            disabled={transactions.length === 0 || reanalyzing}
            onClick={() => setReanalyzeModalOpen(true)}
            title="Re-clean Polish merchants and re-run Rules + OSM/PKD + Gemini AI on unverified rows"
          >
            <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>
              Re-Analyze AI
              {ledgerGlobalStats.onlyOther > 0
                ? ` (${ledgerGlobalStats.onlyOther} Other)`
                : ''}
            </span>
          </Button>

          <Button
            id="open-rules-manager-btn"
            variant="secondary"
            onClick={() => setRulesModalOpen(true)}
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span>Rules ({rules.length})</span>
          </Button>
        </div>
      </div>

      {/* 1. PKO Sync & Consent Health Strip */}
      <PkoSyncHealthStrip
        pkoStatus={pkoStatus}
        syncingDays={syncingDays}
        startingAuth={startingAuth}
        pendingCount={ledgerGlobalStats.pendingCount}
        pendingTotalPln={ledgerGlobalStats.pendingTotalPln}
        displayCurrency={displayCurrency}
        toDisplayAmount={toDisplayAmount}
        onStartConnect={() => void startConnect()}
        onSync={(days) => void triggerSync(days)}
        onViewPendingHolds={handleViewPendingHolds}
      />

      {/* 2. Timeline & Currency Bar */}
      <ExpenseTimelineToolbar
        timelineMode={timelineMode}
        onSelectTimelineMode={handleSelectTimelineMode}
        availablePeriods={availablePeriods}
        periodWindow={periodWindow}
        onSelectMonthKey={setSelectedMonthKey}
        onSelectQuarterKey={setSelectedQuarterKey}
        onSelectYearKey={setSelectedYearKey}
        customFrom={customFrom}
        customTo={customTo}
        onChangeCustomFrom={setCustomFrom}
        onChangeCustomTo={setCustomTo}
        baseCurrency={baseCurrency}
        displayInBase={displayInBase}
        onChangeDisplayInBase={setDisplayInBase}
      />

      {/* 3. Workspace Tab Bar: Analytics & Trends vs. Ledger & Triage */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-2.5">
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          <button
            id="expenses-tab-analytics-btn"
            type="button"
            onClick={() => setWorkspaceTab('analytics')}
            className={cn(
              'inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer',
              workspaceTab === 'analytics'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            )}
          >
            <BarChart3 className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
            <span>Analytics &amp; Trends</span>
          </button>

          <button
            id="expenses-tab-ledger-btn"
            type="button"
            onClick={() => setWorkspaceTab('ledger')}
            className={cn(
              'inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums',
              workspaceTab === 'ledger'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            )}
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>Ledger &amp; Triage ({periodTransactions.length})</span>
            {periodNeedsReviewCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-400">
                {periodNeedsReviewCount} review
              </span>
            )}
          </button>
        </div>
      </div>

      {/* 1-Click "Always apply to [merchant]" Rule Prompt Banner (visible across both tabs) */}
      {rulePrompt && (
        <div className="wp-card p-3.5 border-[var(--accent-primary)] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5">
            <Wand2 className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <span>
              Always apply{' '}
              <strong className="text-[var(--text-primary)]">{rulePrompt.category}</strong> (
              {formatPlainModeLabel(rulePrompt.direction, rulePrompt.isExcluded)})
              {rulePrompt.cleanMerchantName &&
              rulePrompt.cleanMerchantName !== rulePrompt.merchantPattern ? (
                <>
                  {' '}
                  &amp; rename to{' '}
                  <strong className="text-[var(--text-primary)]">
                    &ldquo;{rulePrompt.cleanMerchantName}&rdquo;
                  </strong>
                </>
              ) : null}{' '}
              to{' '}
              <strong className="text-[var(--text-primary)]">
                &ldquo;{rulePrompt.merchantPattern}&rdquo;
              </strong>
              ?
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Button
              id="confirm-always-apply-rule-btn"
              size="sm"
              variant="primary"
              disabled={applyingRulePrompt}
              onClick={() => void applyRulePrompt()}
            >
              {applyingRulePrompt
                ? 'Applying...'
                : `Always apply to "${rulePrompt.merchantPattern}"`}
            </Button>
            <button
              type="button"
              onClick={() => setRulePrompt(null)}
              aria-label="Dismiss rule prompt"
              className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: ANALYTICS & TRENDS */}
      {workspaceTab === 'analytics' ? (
        <div className="space-y-5">
          <ExpenseKpiStrip
            activeLabel={periodWindow.activeLabel}
            kpisPln={kpisPln}
            categoryBreakdownPln={categoryBreakdownPln}
            fixedVsDiscretionary={recurringIntelligence.fixedVsDiscretionary}
            displayCurrency={displayCurrency}
            toDisplayAmount={toDisplayAmount}
            privacyBlur={privacyBlur}
            onSelectCategory={handleDrillDownCategory}
            onViewExcludedInLedger={() => {
              setModeFilter('excluded');
              setLedgerView('list');
              setWorkspaceTab('ledger');
            }}
          />

          {(loadingTx || loadingData) && transactions.length === 0 ? (
            <div className="space-y-5 animate-pulse">
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
                <Card className="p-5 xl:col-span-7 h-[310px] bg-[var(--bg-surface)]" />
                <Card className="p-5 xl:col-span-5 h-[310px] bg-[var(--bg-surface)]" />
              </div>
              <Card className="p-5 h-[280px] bg-[var(--bg-surface)]" />
            </div>
          ) : transactions.length > 0 ? (
            <>
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
                <div className="xl:col-span-7">
                  <BurnCurveCard
                    allTransactions={transactions}
                    availableMonths={availablePeriods.months}
                    targetMonthKey={focusMonthKey}
                    onSelectMonthKey={handleSelectFocusMonth}
                    showMonthPicker={timelineMode !== 'month'}
                    todayStr={todayWarsaw}
                    displayCurrency={displayCurrency}
                    toDisplayAmount={toDisplayAmount}
                  />
                </div>

                <div className="xl:col-span-5">
                  <SpendCalendarHeatmap
                    allTransactions={transactions}
                    availableMonths={availablePeriods.months}
                    monthKey={focusMonthKey}
                    onSelectMonthKey={handleSelectFocusMonth}
                    selectedDateFilter={selectedDateFilter}
                    onSelectDateFilter={handleSelectCalendarDay}
                    todayStr={todayWarsaw}
                    displayCurrency={displayCurrency}
                    toDisplayAmount={toDisplayAmount}
                    periodDateFrom={periodWindow.dateFrom}
                    periodDateTo={periodWindow.dateTo}
                    periodLabel={periodWindow.activeLabel}
                  />
                </div>
              </div>

              <CashflowAndStackedCard
                allTransactions={transactions}
                periodTransactions={periodTransactions}
                onSelectMonth={(monthKey) => {
                  setSelectedDateFilter(null);
                  setFocusMonthOverride(null);
                  setTimelineMode('month');
                  setSelectedMonthKey(monthKey);
                }}
                onSelectCategoryFilter={handleDrillDownCategory}
                displayCurrency={displayCurrency}
                toDisplayAmount={toDisplayAmount}
              />

              <CategoryBreakdownCard
                categoryBreakdownPln={categoryBreakdownPln}
                categoryFilter={categoryFilter}
                onSelectCategory={handleDrillDownCategory}
                onClearCategoryFilter={() => setCategoryFilter('ALL')}
                displayCurrency={displayCurrency}
                toDisplayAmount={toDisplayAmount}
              />

              <RecurringAndMerchantsPanel
                allTransactions={transactions}
                periodTransactions={periodTransactions}
                todayStr={todayWarsaw}
                displayCurrency={displayCurrency}
                toDisplayAmount={toDisplayAmount}
                activeSearchQuery={searchQuery}
                onFilterByMerchant={handleDrillDownMerchant}
                precomputedIntelligence={recurringIntelligence}
              />

              <WealthSpendingBridgeCard
                snapshots={snapshots}
                accounts={accounts}
                pkoTransactions={transactions}
                baseCurrency={baseCurrency}
                latestRates={fx.rates}
                controlledMonthKey={focusMonthKey}
              />
            </>
          ) : (
            <Card className="p-10 text-center text-xs text-[var(--text-muted)]">
              No synced PKO Bank Polski transactions yet. Connect your PKO account above or click &ldquo;Sync Now&rdquo; to unlock spending analytics.
            </Card>
          )}
        </div>
      ) : (
        /* TAB 2: LEDGER & TRIAGE */
        <ExpenseLedgerSection
          allTransactionsCount={transactions.length}
          periodTransactions={periodTransactions}
          loadingTx={loadingTx}
          displayCurrency={displayCurrency}
          toDisplayAmount={toDisplayAmount}
          ledgerView={ledgerView}
          onChangeLedgerView={setLedgerView}
          searchQuery={searchQuery}
          onChangeSearchQuery={setSearchQuery}
          selectedDateFilter={selectedDateFilter}
          onChangeSelectedDateFilter={setSelectedDateFilter}
          categoryFilter={categoryFilter}
          onChangeCategoryFilter={setCategoryFilter}
          modeFilter={modeFilter}
          onChangeModeFilter={setModeFilter}
          onBackToAnalytics={() => setWorkspaceTab('analytics')}
          applyingBulk={applyingBulk}
          busyGroupKey={busyGroupKey}
          onPatchTransaction={patchTransaction}
          onApplyMerchantGroupAction={applyMerchantGroupAction}
          onApplyQuickTriage={applyQuickTriage}
          onBulkVerify={bulkVerifyTransactions}
          onBulkIgnore={bulkIgnoreTransactions}
          onBulkCategorize={bulkCategorizeTransactions}
          onSetRulePrompt={setRulePrompt}
        />
      )}

      {/* Modals */}
      <ReanalyzeAiModal
        open={reanalyzeModalOpen}
        onClose={() => setReanalyzeModalOpen(false)}
        reanalyzing={reanalyzing}
        counts={ledgerGlobalStats}
        onRunReanalyze={runReanalyze}
      />

      <RulesManagerModal
        open={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
        rules={rules}
        savingRule={savingRule}
        onCreateRule={createCustomRule}
        onDeleteRule={deleteRule}
      />
    </div>
  );
}
