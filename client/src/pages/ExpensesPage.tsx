import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
  History,
  Keyboard,
  Landmark,
  Layers,
  List,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import { formatDisplayDate, getTodayInTimeZone } from '@shared/dates';
import { convertCurrency, formatMoney } from '@shared/fx';
import {
  CATEGORY_COLORS,
  cleanPkoRemittanceAndMerchant,
  computeCategoryBreakdown,
  computeExpenseCashflowKpis,
  computeExpenseTimelineWindow,
  deriveModePresetChanges,
  extractAvailableExpensePeriods,
  filterTransactionsByDateRange,
  groupTransactionsByMerchant,
  isPaymentGatewayName,
  isTransactionNeedsReview,
  resolveEarlierPurchaseDate,
  type ExpenseTimelineGranularity,
  type ExpenseTimelineMode,
  type MerchantTriageGroup,
} from '@shared/pko';
import {
  EXPENSE_CATEGORIES,
  type Currency,
  type ExpenseCategory,
  type ExpenseDirection,
  type PkoCategoryRule,
  type PkoTransaction,
} from '@shared/schemas';
import { BurnCurveCard } from '../components/expenses/BurnCurveCard';
import { CashflowAndStackedCard } from '../components/expenses/CashflowAndStackedCard';
import {
  formatPlainModeLabel,
  MerchantGroupTriage,
  SPENDING_CATEGORIES,
} from '../components/expenses/MerchantGroupTriage';
import { QuickTriageCard } from '../components/expenses/QuickTriageCard';
import { RecurringAndMerchantsPanel } from '../components/expenses/RecurringAndMerchantsPanel';
import { SpendCalendarHeatmap } from '../components/expenses/SpendCalendarHeatmap';
import { WealthSpendingBridgeCard } from '../components/expenses/WealthSpendingBridgeCard';
import { DatePicker } from '../components/ui/DatePicker';
import {
  Badge,
  Button,
  Card,
  Modal,
  MoneyValue,
  Switch,
} from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { api } from '../lib/api';
import { cn } from '../lib/utils';

type LedgerViewMode = 'list' | 'merchants' | 'triage';

type LedgerModeFilter =
  | 'all'
  | 'unverified'
  | 'needs_review'
  | 'expense'
  | 'income'
  | 'offset'
  | 'excluded';

const TIMELINE_MODES: Array<{ key: ExpenseTimelineMode; label: string }> = [
  { key: 'month', label: 'Month' },
  { key: 'quarter', label: 'Quarter' },
  { key: 'year', label: 'Year' },
  { key: 'ytd', label: 'YTD' },
  { key: 'all', label: 'All' },
  { key: 'custom', label: 'Custom' },
];

const RULE_DIRECTION_OPTIONS: Array<{ value: '' | ExpenseDirection; label: string }> = [
  { value: '', label: 'Auto (from Money Out / In)' },
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Real Income' },
  { value: 'offset', label: 'Refund / Bill Split' },
  { value: 'transfer', label: 'Ignore / Transfer' },
];

interface PendingRulePrompt {
  merchantPattern: string;
  cleanMerchantName?: string | null;
  category: ExpenseCategory;
  direction: ExpenseDirection;
  isExcluded: boolean;
}

export function ExpensesPage() {
  const {
    accounts,
    snapshots,
    loadingData,
    baseCurrency,
    fx,
    pkoStatus,
    pkoTransactions: transactions,
    setPkoTransactions: setTransactions,
    refreshPkoStatus,
    privacyBlur,
    pushToast,
  } = useWealth();

  const [searchParams, setSearchParams] = useSearchParams();

  const [rules, setRules] = useState<PkoCategoryRule[]>([]);
  const [loadingTx, setLoadingTx] = useState(() => transactions.length === 0);
  const [syncingDays, setSyncingDays] = useState<number | null>(null);
  const [startingAuth, setStartingAuth] = useState(false);

  // Timeline (Month / Quarter / Year / YTD / All / Custom) & Currency controls
  const todayWarsaw = useMemo(() => getTodayInTimeZone('Europe/Warsaw'), []);
  const [timelineMode, setTimelineMode] = useState<ExpenseTimelineMode>('month');
  const [selectedMonthKey, setSelectedMonthKey] = useState<string | null>(null);
  const [selectedQuarterKey, setSelectedQuarterKey] = useState<string | null>(null);
  const [selectedYearKey, setSelectedYearKey] = useState<string | null>(null);
  const [chartGranularity, setChartGranularity] =
    useState<ExpenseTimelineGranularity>('month');
  const [customFrom, setCustomFrom] = useState<string | null>(null);
  const [customTo, setCustomTo] = useState<string | null>(todayWarsaw);
  const [displayInBase, setDisplayInBase] = useState(false);

  // Focus month for Burn Curve & Spend Calendar Heatmap when timelineMode !== 'month'
  const [focusMonthOverride, setFocusMonthOverride] = useState<string | null>(null);

  // View Switcher & Ledger filters
  const [ledgerView, setLedgerView] = useState<LedgerViewMode>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDateFilter, setSelectedDateFilter] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ExpenseCategory>('ALL');
  const [modeFilter, setModeFilter] = useState<LedgerModeFilter>('all');
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [merchantDrafts, setMerchantDrafts] = useState<Record<string, string>>({});

  // Multi-select bulk actions in Transactions list view
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategory, setBulkCategory] = useState<ExpenseCategory>('Groceries');
  const [applyingBulk, setApplyingBulk] = useState(false);
  const [busyGroupKey, setBusyGroupKey] = useState<string | null>(null);

  // Re-Analyze with AI Modal
  const [reanalyzeModalOpen, setReanalyzeModalOpen] = useState(false);
  const [reanalyzeScope, setReanalyzeScope] = useState<'all_unverified' | 'only_other'>(
    'all_unverified'
  );
  const [reanalyzing, setReanalyzing] = useState(false);

  // 1-click "Always apply to [merchant]" banner & Rules Manager Modal
  const [rulePrompt, setRulePrompt] = useState<PendingRulePrompt | null>(null);
  const [applyingRulePrompt, setApplyingRulePrompt] = useState(false);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);

  // Manual rule creation form inside Rules Manager Modal
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleCategory, setNewRuleCategory] = useState<ExpenseCategory>('Groceries');
  const [newRuleDirection, setNewRuleDirection] = useState<'' | ExpenseDirection>('');
  const [newRuleCleanMerchant, setNewRuleCleanMerchant] = useState('');
  const [newRuleExcluded, setNewRuleExcluded] = useState(false);
  const [savingRule, setSavingRule] = useState(false);

  const displayCurrency: Currency =
    displayInBase && baseCurrency !== 'PLN' ? baseCurrency : 'PLN';

  const toDisplayAmount = useCallback(
    (plnAmount: number) =>
      displayCurrency === 'PLN'
        ? plnAmount
        : convertCurrency(plnAmount, 'PLN', displayCurrency, null, fx.rates),
    [displayCurrency, fx.rates]
  );

  const loadTransactionsAndRules = useCallback(async () => {
    setLoadingTx(true);
    try {
      const [txList, ruleList] = await Promise.all([
        api.getPkoTransactions(),
        api.getPkoRules(),
        refreshPkoStatus(),
      ]);
      setTransactions(txList);
      setRules(ruleList);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to load PKO ledger', 'error');
    } finally {
      setLoadingTx(false);
    }
  }, [pushToast, refreshPkoStatus, setTransactions]);

  useEffect(() => {
    void loadTransactionsAndRules();
  }, [loadTransactionsAndRules]);

  // Handle OAuth callback query parameter feedback (?pko=connected / error / invalid_state)
  useEffect(() => {
    const pkoParam = searchParams.get('pko');
    if (!pkoParam) return;

    if (pkoParam === 'connected') {
      pushToast('PKO Bank Polski connected — syncing transactions in background');
    } else if (pkoParam === 'invalid_state') {
      pushToast('PKO authorization state expired or did not match. Please try again.', 'error');
    } else if (pkoParam === 'error') {
      pushToast('PKO authorization was cancelled or failed.', 'error');
    }

    const cleaned = new URLSearchParams(searchParams);
    cleaned.delete('pko');
    setSearchParams(cleaned, { replace: true });
    void refreshPkoStatus();
  }, [pushToast, refreshPkoStatus, searchParams, setSearchParams]);

  // Poll status while a background sync (e.g. post-OAuth 180-day backfill) is running
  useEffect(() => {
    if (!pkoStatus?.syncInProgress) return;
    const timer = setInterval(async () => {
      const next = await refreshPkoStatus();
      if (next && !next.syncInProgress) {
        const txList = await api.getPkoTransactions();
        setTransactions(txList);
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [pkoStatus?.syncInProgress, refreshPkoStatus, setTransactions]);

  // Global counts for the Re-Analyze Modal (across entire synced history)
  const ledgerGlobalAuditCounts = useMemo(() => {
    let verified = 0;
    let unverified = 0;
    let onlyOther = 0;
    for (const tx of transactions) {
      if (tx.isManualOverride) {
        verified++;
      } else {
        unverified++;
        if (tx.category === 'Other') {
          onlyOther++;
        }
      }
    }
    return { verified, unverified, onlyOther };
  }, [transactions]);

  // Available non-empty months, quarters, and years from actual synced data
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

  // Period window & transactions in window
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

  const handleSelectTimelineMode = (nextMode: ExpenseTimelineMode) => {
    setTimelineMode(nextMode);
    setSelectedDateFilter(null);
    setFocusMonthOverride(null);
    if (nextMode === 'month' || nextMode === 'quarter' || nextMode === 'year') {
      setChartGranularity(nextMode);
    }
  };

  const periodTransactions = useMemo(
    () =>
      filterTransactionsByDateRange(
        transactions,
        periodWindow.dateFrom,
        periodWindow.dateTo
      ),
    [periodWindow.dateFrom, periodWindow.dateTo, transactions]
  );

  // Handle global Cmd/Ctrl+K merchant deep-link (?q=<merchant>)
  useEffect(() => {
    const qParam = searchParams.get('q');
    if (!qParam) return;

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

  // Resolved month for Monthly Burn Curve & Daily Spend Calendar Heatmap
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
      let maxDate = periodTransactions[0].bookingDate;
      for (const tx of periodTransactions) {
        if (tx.bookingDate > maxDate) maxDate = tx.bookingDate;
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
      }
    },
    [periodWindow.dateFrom, periodWindow.dateTo]
  );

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
        prevPeriodTransactions
      ),
    [periodTransactions, periodWindow.daysInPeriod, prevPeriodTransactions]
  );

  const categoryBreakdownPln = useMemo(
    () => computeCategoryBreakdown(periodTransactions),
    [periodTransactions]
  );

  const donutData = useMemo(
    () =>
      categoryBreakdownPln
        .filter((c) => c.netExpense > 0)
        .map((c) => ({
          name: c.category,
          value: Number(toDisplayAmount(c.netExpense).toFixed(2)),
          color: c.color,
        })),
    [categoryBreakdownPln, toDisplayAmount]
  );

  // Mode tab counts across selected period
  const modeCounts = useMemo(() => {
    let unverified = 0;
    let needsReview = 0;
    let expense = 0;
    let income = 0;
    let offset = 0;
    let excluded = 0;

    for (const tx of periodTransactions) {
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
      if (selectedDateFilter && tx.bookingDate !== selectedDateFilter) {
        return false;
      }

      if (categoryFilter !== 'ALL' && tx.category !== categoryFilter) {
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
  }, [categoryFilter, modeFilter, periodTransactions, searchQuery, selectedDateFilter]);

  // Grouped merchants for Group by Merchant view
  const merchantGroups = useMemo(
    () => groupTransactionsByMerchant(filteredTransactions),
    [filteredTransactions]
  );

  // Visible selected transactions in current filtered list
  const visibleSelectedTxs = useMemo(
    () => filteredTransactions.filter((tx) => selectedIds.has(tx.id)),
    [filteredTransactions, selectedIds]
  );

  const allVisibleSelected =
    filteredTransactions.length > 0 &&
    visibleSelectedTxs.length === filteredTransactions.length;

  const toggleSelectTx = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const tx of filteredTransactions) next.delete(tx.id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const tx of filteredTransactions) next.add(tx.id);
        return next;
      });
    }
  };

  // Actions
  const handleStartConnect = async () => {
    setStartingAuth(true);
    try {
      const res = await api.startPkoAuth();
      window.location.href = res.url;
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to start PKO consent flow', 'error');
      setStartingAuth(false);
    }
  };

  const handleSync = async (days: number) => {
    setSyncingDays(days);
    try {
      const { result } = await api.syncPko(days);
      await loadTransactionsAndRules();
      pushToast(
        `Synced ${result.newCount} new transaction(s) (${result.fetchedBookedCount} booked checked)`
      );
    } catch (err) {
      await refreshPkoStatus();
      pushToast(err instanceof Error ? err.message : 'PKO sync failed', 'error');
    } finally {
      setSyncingDays(null);
    }
  };

  const handleRunReanalyze = async () => {
    setReanalyzing(true);
    try {
      const res = await api.reanalyzePkoTransactions(reanalyzeScope);
      setReanalyzeModalOpen(false);
      await loadTransactionsAndRules();
      const dictCount = res.dictionaryAndOpenDataCount ?? 0;
      pushToast(
        `Re-analyzed ${res.totalEvaluated} row(s) · ${res.rulesMatchedCount} rules, ${dictCount} OSM/PKD lookups, ${res.geminiCategorizedCount} AI · ${res.stillNeedsReviewCount} left in review`
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to re-analyze transactions', 'error');
    } finally {
      setReanalyzing(false);
    }
  };

  const buildRulePromptForTx = (
    prevTx: PkoTransaction,
    updatedTx: PkoTransaction,
    wasExplicitRename: boolean
  ): PendingRulePrompt | null => {
    const cleanLabel = updatedTx.merchantName.trim();
    if (cleanLabel.length < 2 || isPaymentGatewayName(cleanLabel)) {
      return null;
    }

    const rawDerived = cleanPkoRemittanceAndMerchant(
      updatedTx.rawRemittance,
      updatedTx.rawCounterparty
    ).merchantName.trim();
    const rawHaystack = [
      rawDerived,
      updatedTx.rawCounterparty ?? '',
      updatedTx.rawRemittance ?? '',
    ]
      .join(' ')
      .toLowerCase();

    const canUseRawDerived =
      rawDerived.length >= 2 &&
      rawDerived !== 'PKO Transaction' &&
      rawDerived !== 'Unknown Merchant' &&
      !isPaymentGatewayName(rawDerived);

    let matchPattern = cleanLabel;
    if (wasExplicitRename) {
      const prevClean = prevTx.merchantName.trim();
      if (
        prevClean.length >= 2 &&
        prevClean !== 'PKO Transaction' &&
        prevClean !== 'Unknown Merchant' &&
        !isPaymentGatewayName(prevClean) &&
        rawHaystack.includes(prevClean.toLowerCase())
      ) {
        matchPattern = prevClean;
      } else if (canUseRawDerived) {
        matchPattern = rawDerived;
      } else if (prevClean.length >= 2 && !isPaymentGatewayName(prevClean)) {
        matchPattern = prevClean;
      }
    } else if (
      prevTx.isManualOverride &&
      !rawHaystack.includes(cleanLabel.toLowerCase()) &&
      canUseRawDerived
    ) {
      matchPattern = rawDerived;
    }

    if (matchPattern.length < 2 || isPaymentGatewayName(matchPattern)) {
      return null;
    }

    return {
      merchantPattern: matchPattern,
      cleanMerchantName: cleanLabel,
      category: updatedTx.category,
      direction: updatedTx.direction,
      isExcluded: updatedTx.isExcluded,
    };
  };

  const handlePatchTransaction = async (
    tx: PkoTransaction,
    patch: {
      category?: ExpenseCategory;
      direction?: ExpenseDirection;
      isExcluded?: boolean;
      merchantName?: string;
      isRecurring?: boolean;
      userNote?: string | null;
    },
    offerRule = false
  ) => {
    try {
      const updated = await api.updatePkoTransaction(tx.id, patch);
      setTransactions((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));

      if (offerRule) {
        const prompt = buildRulePromptForTx(tx, updated, patch.merchantName !== undefined);
        if (prompt) {
          setRulePrompt(prompt);
        }
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to update transaction', 'error');
    }
  };

  const handleApplyMerchantGroupAction = async (
    group: MerchantTriageGroup,
    patch: {
      category: ExpenseCategory;
      direction: ExpenseDirection;
      isExcluded: boolean;
    },
    saveAsRule: boolean
  ) => {
    setBusyGroupKey(group.groupKey);
    try {
      const res = await api.bulkUpdatePkoTransactions({
        ids: group.transactions.map((t) => t.id),
        patch,
        saveRule:
          saveAsRule && !group.isPaymentGateway
            ? {
                matchPattern: group.merchantName,
                cleanMerchantName: group.merchantName,
              }
            : null,
      });
      await loadTransactionsAndRules();
      pushToast(
        `Verified ${res.updatedCount} "${group.merchantName}" tx(s) as ${patch.isExcluded ? 'Ignored / Transfer' : patch.category}${res.ruleSaved ? ' & saved rule' : ''}`
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Bulk update failed', 'error');
    } finally {
      setBusyGroupKey(null);
    }
  };

  const handleApplyQuickTriage = async (
    tx: PkoTransaction,
    patch: {
      category: ExpenseCategory;
      direction: ExpenseDirection;
      isExcluded: boolean;
    },
    applyToMatchingMerchant: boolean
  ) => {
    try {
      if (applyToMatchingMerchant && !isPaymentGatewayName(tx.merchantName)) {
        const norm = tx.merchantName.trim().toLowerCase();
        const matchingIds = transactions
          .filter(
            (r) =>
              r.id === tx.id ||
              (!r.isManualOverride &&
                r.creditDebitIndicator === tx.creditDebitIndicator &&
                r.merchantName.trim().toLowerCase() === norm)
          )
          .map((r) => r.id);

        const res = await api.bulkUpdatePkoTransactions({
          ids: matchingIds,
          patch,
          saveRule: {
            matchPattern: tx.merchantName.trim(),
            cleanMerchantName: tx.merchantName.trim(),
          },
        });
        await loadTransactionsAndRules();
        if (res.updatedCount > 1) {
          pushToast(
            `Verified ${res.updatedCount} "${tx.merchantName}" transactions & saved rule`
          );
        }
      } else {
        const updated = await api.updatePkoTransaction(tx.id, patch);
        setTransactions((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to save triage choice', 'error');
    }
  };

  const handleBulkVerifySelected = async () => {
    if (visibleSelectedTxs.length === 0) return;
    setApplyingBulk(true);
    try {
      const ids = visibleSelectedTxs.map((t) => t.id);
      const res = await api.bulkUpdatePkoTransactions({
        ids,
        patch: {},
      });
      setSelectedIds(new Set());
      await loadTransactionsAndRules();
      pushToast(`Marked ${res.updatedCount} transaction(s) as verified`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Bulk verify failed', 'error');
    } finally {
      setApplyingBulk(false);
    }
  };

  const handleBulkIgnoreSelected = async () => {
    if (visibleSelectedTxs.length === 0) return;
    setApplyingBulk(true);
    try {
      const ids = visibleSelectedTxs.map((t) => t.id);
      const res = await api.bulkUpdatePkoTransactions({
        ids,
        patch: {
          category: 'Internal / Transfer',
          direction: 'transfer',
          isExcluded: true,
        },
      });
      setSelectedIds(new Set());
      await loadTransactionsAndRules();
      pushToast(`Marked ${res.updatedCount} transaction(s) as Ignored / Transfer`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Bulk update failed', 'error');
    } finally {
      setApplyingBulk(false);
    }
  };

  const handleBulkApplyCategorySelected = async () => {
    if (visibleSelectedTxs.length === 0) return;
    setApplyingBulk(true);
    try {
      if (bulkCategory === 'Internal / Transfer') {
        await handleBulkIgnoreSelected();
        return;
      }

      const debitIds = visibleSelectedTxs
        .filter((t) => t.creditDebitIndicator === 'DBIT')
        .map((t) => t.id);
      const creditIds = visibleSelectedTxs
        .filter((t) => t.creditDebitIndicator === 'CRDT')
        .map((t) => t.id);

      let totalUpdated = 0;

      if (debitIds.length > 0) {
        const debitCat: ExpenseCategory =
          bulkCategory === 'Salary & Income' ? 'Other' : bulkCategory;
        const res = await api.bulkUpdatePkoTransactions({
          ids: debitIds,
          patch: {
            category: debitCat,
            direction: 'expense',
            isExcluded: false,
          },
        });
        totalUpdated += res.updatedCount;
      }

      if (creditIds.length > 0) {
        const isIncomeCat = bulkCategory === 'Salary & Income';
        const res = await api.bulkUpdatePkoTransactions({
          ids: creditIds,
          patch: {
            category: bulkCategory,
            direction: isIncomeCat ? 'income' : 'offset',
            isExcluded: false,
          },
        });
        totalUpdated += res.updatedCount;
      }

      setSelectedIds(new Set());
      await loadTransactionsAndRules();
      pushToast(`Updated ${totalUpdated} transaction(s) to ${bulkCategory}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Bulk category update failed', 'error');
    } finally {
      setApplyingBulk(false);
    }
  };

  const handleApplyRulePrompt = async () => {
    if (!rulePrompt) return;
    setApplyingRulePrompt(true);
    try {
      const ruleDirection: ExpenseDirection | null =
        rulePrompt.isExcluded || rulePrompt.direction === 'transfer'
          ? 'transfer'
          : rulePrompt.category === 'Salary & Income' || rulePrompt.direction === 'income'
            ? 'income'
            : null;

      const res = await api.createPkoRule({
        matchPattern: rulePrompt.merchantPattern,
        category: rulePrompt.category,
        direction: ruleDirection,
        isExcluded: rulePrompt.isExcluded,
        cleanMerchantName: rulePrompt.cleanMerchantName || rulePrompt.merchantPattern,
      });
      setRulePrompt(null);
      await loadTransactionsAndRules();
      pushToast(
        `Rule saved for "${res.rule.matchPattern}" (${res.retroactivelyUpdatedCount} unverified rows updated)`
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to create rule', 'error');
    } finally {
      setApplyingRulePrompt(false);
    }
  };

  const handleCreateCustomRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRulePattern.trim()) return;
    setSavingRule(true);
    try {
      const res = await api.createPkoRule({
        matchPattern: newRulePattern.trim(),
        category: newRuleCategory,
        direction: newRuleDirection || null,
        isExcluded: newRuleExcluded ? true : null,
        cleanMerchantName: newRuleCleanMerchant.trim() || null,
      });
      setNewRulePattern('');
      setNewRuleCleanMerchant('');
      setNewRuleDirection('');
      setNewRuleExcluded(false);
      await loadTransactionsAndRules();
      pushToast(
        `Rule created (${res.retroactivelyUpdatedCount} unverified rows updated)`
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to save rule', 'error');
    } finally {
      setSavingRule(false);
    }
  };

  const handleDeleteRule = async (rule: PkoCategoryRule) => {
    try {
      await api.deletePkoRule(rule.id);
      setRules((prev) => prev.filter((r) => r.id !== rule.id));
      pushToast(`Deleted rule "${rule.matchPattern}"`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to delete rule', 'error');
    }
  };

  const isBusySyncing = syncingDays !== null || Boolean(pkoStatus?.syncInProgress);
  const consentExpired = pkoStatus?.lastSyncStatus === 'consent_expired';
  const consentExpiring = pkoStatus?.lastSyncStatus === 'consent_expiring';

  return (
    <div className="space-y-5">
      {/* Page Title + Re-Analyze AI + Rules Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Expenses &amp; Cashflow</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            PKO Bank Polski PSD2 ledger · Bill-split &amp; refund netting · Strict snapshot isolation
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
              {ledgerGlobalAuditCounts.onlyOther > 0
                ? ` (${ledgerGlobalAuditCounts.onlyOther} Other)`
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

      {/* 1. Sync & Consent Health Strip */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-primary-soft)] flex items-center justify-center shrink-0">
              <Landmark className="w-4.5 h-4.5 text-[var(--accent-primary)]" />
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-sm text-[var(--text-primary)]">
                  {pkoStatus?.aspspName || 'PKO Bank Polski'}
                </span>

                {pkoStatus?.accountIbanMasked ? (
                  <span className="font-mono-num text-[var(--text-secondary)] bg-[var(--bg-elevated)] px-2 py-0.5 rounded-md border border-[var(--border-subtle)]">
                    {pkoStatus.accountIbanMasked}
                  </span>
                ) : (
                  <Badge tone="neutral">Not Linked</Badge>
                )}

                {pkoStatus?.connected && !consentExpired && !consentExpiring && (
                  <Badge tone="positive">PSD2 Active</Badge>
                )}
                {consentExpiring && (
                  <Badge tone="amber">
                    Consent Expiring ({pkoStatus?.consentDaysRemaining ?? 0}d left)
                  </Badge>
                )}
                {consentExpired && <Badge tone="negative">Consent Expired</Badge>}
                {pkoStatus?.syncInProgress && (
                  <Badge tone="fx">
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    Syncing...
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)] mt-1 tabular-nums">
                <span>
                  Last sync:{' '}
                  {pkoStatus?.lastSyncAt
                    ? formatDistanceToNow(new Date(pkoStatus.lastSyncAt), { addSuffix: true })
                    : 'never'}
                </span>
                {pkoStatus?.consentDaysRemaining !== null &&
                  pkoStatus?.consentDaysRemaining !== undefined && (
                    <span>
                      Consent: {Math.max(0, pkoStatus.consentDaysRemaining)}d remaining
                    </span>
                  )}
                {pkoStatus?.latestBalance != null && (
                  <span>
                    Available Balance:{' '}
                    <strong className="text-[var(--text-primary)]">
                      <MoneyValue amount={pkoStatus.latestBalance} currency="PLN" />
                    </strong>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              id="pko-connect-renew-btn"
              variant={!pkoStatus?.connected || consentExpired || consentExpiring ? 'primary' : 'secondary'}
              size="sm"
              disabled={!pkoStatus?.configured || startingAuth}
              onClick={() => void handleStartConnect()}
            >
              <Landmark className="w-3.5 h-3.5" />
              <span>
                {startingAuth
                  ? 'Redirecting...'
                  : pkoStatus?.connected
                    ? 'Renew PKO'
                    : 'Connect PKO'}
              </span>
            </Button>

            <Button
              id="pko-sync-14d-btn"
              variant="secondary"
              size="sm"
              disabled={!pkoStatus?.connected || isBusySyncing}
              onClick={() => void handleSync(14)}
            >
              <RefreshCw className={cn('w-3.5 h-3.5', syncingDays === 14 && 'animate-spin')} />
              <span>{syncingDays === 14 ? 'Syncing 14d...' : 'Sync Now (14d)'}</span>
            </Button>

            <Button
              id="pko-backfill-180d-btn"
              variant="secondary"
              size="sm"
              disabled={!pkoStatus?.connected || isBusySyncing}
              onClick={() => void handleSync(180)}
            >
              <History className={cn('w-3.5 h-3.5', syncingDays === 180 && 'animate-spin')} />
              <span>{syncingDays === 180 ? 'Backfilling 180d...' : 'Backfill 180d'}</span>
            </Button>
          </div>
        </div>

        {/* Consent Expiring / Expired / Unconfigured Alerts */}
        {!pkoStatus?.configured && (
          <div className="wp-panel px-3.5 py-2.5 text-xs text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2">
            <span>
              Configure <code className="font-mono-num">ENABLE_BANKING_APP_ID</code>,{' '}
              <code className="font-mono-num">ENABLE_BANKING_PRIVATE_KEY</code>, and{' '}
              <code className="font-mono-num">ENABLE_BANKING_REDIRECT_URL</code> on Railway to enable live PKO PSD2 syncing.
            </span>
          </div>
        )}

        {(consentExpiring || consentExpired) && (
          <div
            className={cn(
              'px-3.5 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2',
              consentExpired
                ? 'bg-[var(--negative-soft)] text-[var(--negative)] border-rose-500/30'
                : 'bg-amber-500/12 text-amber-400 border-amber-500/30'
            )}
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {consentExpired
                ? 'Your PKO Bank Polski PSD2 consent has expired. Click "Renew PKO" to re-authorize without losing any historical transactions.'
                : `Your PKO Bank Polski PSD2 consent expires in ${pkoStatus?.consentDaysRemaining ?? 0} day(s). Renew early to keep daily automated sync uninterrupted.`}
            </span>
            <Button size="sm" variant="primary" onClick={() => void handleStartConnect()}>
              Renew Consent
            </Button>
          </div>
        )}

        {pkoStatus?.lastSyncStatus === 'error' && pkoStatus.lastSyncMessage && (
          <div className="px-3.5 py-2 rounded-xl bg-[var(--negative-soft)] text-[var(--negative)] text-xs">
            Sync error: {pkoStatus.lastSyncMessage}
          </div>
        )}
      </Card>

      {/* 2. Data-Driven Timeline (Month / Quarter / Year / YTD / All / Custom) & Currency Bar */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              {TIMELINE_MODES.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => handleSelectTimelineMode(m.key)}
                  className={cn(
                    'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer',
                    timelineMode === m.key
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {timelineMode === 'ytd' && (
              <Badge tone="sky">{periodWindow.activeLabel}</Badge>
            )}

            {timelineMode === 'custom' && (
              <div className="flex flex-wrap items-center gap-1.5">
                <DatePicker
                  value={customFrom ?? periodWindow.dateFrom}
                  onChange={setCustomFrom}
                  placeholder="From"
                />
                <span className="text-xs text-[var(--text-muted)]">→</span>
                <DatePicker
                  value={customTo ?? periodWindow.dateTo}
                  onChange={setCustomTo}
                  placeholder="To"
                />
              </div>
            )}
          </div>

          {/* Active Date Span & PLN vs baseCurrency Toggle */}
          <div className="flex items-center gap-2">
            {periodWindow.dateFrom && periodWindow.dateTo && (
              <span className="text-xs text-[var(--text-muted)] tabular-nums">
                {periodWindow.dateFrom} → {periodWindow.dateTo} ({periodWindow.daysInPeriod}d)
              </span>
            )}

            {baseCurrency !== 'PLN' && (
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setDisplayInBase(false)}
                  className={cn(
                    'px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer',
                    !displayInBase
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)]'
                  )}
                >
                  PLN
                </button>
                <button
                  type="button"
                  onClick={() => setDisplayInBase(true)}
                  className={cn(
                    'px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer',
                    displayInBase
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)]'
                  )}
                >
                  {baseCurrency}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Non-Empty Month Picker (only months/years that actually have transaction data!) */}
        {timelineMode === 'month' && availablePeriods.months.length > 0 && (() => {
          const activeIdx = availablePeriods.months.findIndex(
            (m) => m.key === periodWindow.activeKey
          );
          const activeYear =
            periodWindow.activeKey?.slice(0, 4) ??
            availablePeriods.years[availablePeriods.years.length - 1]?.key;
          const multiYear = availablePeriods.years.length > 1;
          const visibleMonths = multiYear
            ? availablePeriods.months.filter((m) => m.year === activeYear)
            : availablePeriods.months;

          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={activeIdx <= 0}
                onClick={() => {
                  if (activeIdx > 0) {
                    setSelectedMonthKey(availablePeriods.months[activeIdx - 1].key);
                  }
                }}
                aria-label="Previous month with data"
                className="p-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>

              {multiYear && (
                <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] mr-1">
                  {availablePeriods.years.map((yr) => (
                    <button
                      key={yr.key}
                      type="button"
                      onClick={() => {
                        const monthsInYr = availablePeriods.months.filter(
                          (m) => m.year === yr.key
                        );
                        if (monthsInYr.length > 0) {
                          setSelectedMonthKey(monthsInYr[monthsInYr.length - 1].key);
                        }
                      }}
                      className={cn(
                        'px-2 py-0.5 text-[11px] font-semibold rounded-md cursor-pointer tabular-nums',
                        activeYear === yr.key
                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {yr.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1">
                {visibleMonths.map((m) => {
                  const isActive = m.key === periodWindow.activeKey;
                  return (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setSelectedMonthKey(m.key)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer tabular-nums',
                        isActive
                          ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] border-[var(--accent-primary)] font-semibold'
                          : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                      )}
                      title={`${m.label} (${m.txCount} transactions)`}
                    >
                      {multiYear ? m.monthOnlyLabel : m.shortLabel}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={
                  activeIdx < 0 || activeIdx >= availablePeriods.months.length - 1
                }
                onClick={() => {
                  if (activeIdx >= 0 && activeIdx < availablePeriods.months.length - 1) {
                    setSelectedMonthKey(availablePeriods.months[activeIdx + 1].key);
                  }
                }}
                aria-label="Next month with data"
                className="p-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })()}

        {/* Non-Empty Quarter Picker (only quarters that actually have transaction data!) */}
        {timelineMode === 'quarter' && availablePeriods.quarters.length > 0 && (() => {
          const activeIdx = availablePeriods.quarters.findIndex(
            (q) => q.key === periodWindow.activeKey
          );
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={activeIdx <= 0}
                onClick={() => {
                  if (activeIdx > 0) {
                    setSelectedQuarterKey(availablePeriods.quarters[activeIdx - 1].key);
                  }
                }}
                aria-label="Previous quarter with data"
                className="p-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>

              <div className="flex flex-wrap items-center gap-1">
                {availablePeriods.quarters.map((q) => {
                  const isActive = q.key === periodWindow.activeKey;
                  return (
                    <button
                      key={q.key}
                      type="button"
                      onClick={() => setSelectedQuarterKey(q.key)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer tabular-nums',
                        isActive
                          ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] border-[var(--accent-primary)] font-semibold'
                          : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                      )}
                      title={`${q.label} (${q.txCount} transactions)`}
                    >
                      {q.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={
                  activeIdx < 0 || activeIdx >= availablePeriods.quarters.length - 1
                }
                onClick={() => {
                  if (
                    activeIdx >= 0 &&
                    activeIdx < availablePeriods.quarters.length - 1
                  ) {
                    setSelectedQuarterKey(availablePeriods.quarters[activeIdx + 1].key);
                  }
                }}
                aria-label="Next quarter with data"
                className="p-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })()}

        {/* Non-Empty Year Picker (only years that actually have transaction data!) */}
        {timelineMode === 'year' && availablePeriods.years.length > 0 && (() => {
          const activeIdx = availablePeriods.years.findIndex(
            (yr) => yr.key === periodWindow.activeKey
          );
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              {availablePeriods.years.length > 1 && (
                <button
                  type="button"
                  disabled={activeIdx <= 0}
                  onClick={() => {
                    if (activeIdx > 0) {
                      setSelectedYearKey(availablePeriods.years[activeIdx - 1].key);
                    }
                  }}
                  aria-label="Previous year with data"
                  className="p-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
              )}

              <div className="flex flex-wrap items-center gap-1">
                {availablePeriods.years.map((yr) => {
                  const isActive = yr.key === periodWindow.activeKey;
                  return (
                    <button
                      key={yr.key}
                      type="button"
                      onClick={() => setSelectedYearKey(yr.key)}
                      className={cn(
                        'px-3 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer tabular-nums',
                        isActive
                          ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] border-[var(--accent-primary)] font-semibold'
                          : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                      )}
                      title={`${yr.label} (${yr.txCount} transactions)`}
                    >
                      {yr.label} ({yr.txCount})
                    </button>
                  );
                })}
              </div>

              {availablePeriods.years.length > 1 && (
                <button
                  type="button"
                  disabled={
                    activeIdx < 0 || activeIdx >= availablePeriods.years.length - 1
                  }
                  onClick={() => {
                    if (
                      activeIdx >= 0 &&
                      activeIdx < availablePeriods.years.length - 1
                    ) {
                      setSelectedYearKey(availablePeriods.years[activeIdx + 1].key);
                    }
                  }}
                  aria-label="Next year with data"
                  className="p-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })()}
      </div>

      {/* 3. Four Cashflow KPI Cards (With Refund & Bill-Split Netting Math) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* KPI 1: Real Net Spending */}
        <Card
          className="p-4 flex flex-col justify-between space-y-2"
          title={
            privacyBlur
              ? 'Real Net Spending = Gross Spending − Refunds & Bill Splits'
              : `Gross Spending: ${formatMoney(toDisplayAmount(kpisPln.grossSpending), displayCurrency)} − Refunds & Bill Splits: ${formatMoney(toDisplayAmount(kpisPln.offsetTotal), displayCurrency)}`
          }
        >
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Real Net Spending ({periodWindow.activeLabel})</span>
            {kpisPln.spendingDeltaPct !== null && (
              <Badge tone={kpisPln.spendingDeltaPct <= 0 ? 'positive' : 'negative'}>
                {kpisPln.spendingDeltaPct > 0 ? '+' : ''}
                {kpisPln.spendingDeltaPct.toFixed(1)}% vs prior
              </Badge>
            )}
          </div>

          <div className="text-2xl font-bold text-[var(--text-primary)]">
            <MoneyValue
              amount={toDisplayAmount(kpisPln.realNetSpending)}
              currency={displayCurrency}
            />
          </div>

          <div className="text-[11px] text-[var(--text-muted)] space-y-0.5 tabular-nums">
            <div>
              Burn:{' '}
              <strong className="text-[var(--text-secondary)]">
                <MoneyValue
                  amount={toDisplayAmount(kpisPln.dailyBurnRate)}
                  currency={displayCurrency}
                />
                /day
              </strong>
            </div>
            <div>
              Gross{' '}
              <MoneyValue
                amount={toDisplayAmount(kpisPln.grossSpending)}
                currency={displayCurrency}
                compact
              />{' '}
              − Refunds/Splits{' '}
              <MoneyValue
                amount={toDisplayAmount(kpisPln.offsetTotal)}
                currency={displayCurrency}
                compact
              />
            </div>
          </div>
        </Card>

        {/* KPI 2: Real Income */}
        <Card className="p-4 flex flex-col justify-between space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Real Income</span>
            <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
              {kpisPln.incomeCount} inflow{kpisPln.incomeCount === 1 ? '' : 's'}
            </span>
          </div>

          <div className="text-2xl font-bold text-[var(--positive)]">
            <MoneyValue
              amount={toDisplayAmount(kpisPln.realIncome)}
              currency={displayCurrency}
            />
          </div>

          <div className="text-[11px] text-[var(--text-muted)]">
            Excludes bill splits, refunds &amp; own transfers
          </div>
        </Card>

        {/* KPI 3: Net Cashflow & Savings Rate % */}
        <Card className="p-4 flex flex-col justify-between space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Net Cashflow</span>
            {kpisPln.savingsRatePct !== null && (
              <Badge tone={kpisPln.savingsRatePct >= 0 ? 'positive' : 'negative'}>
                {kpisPln.savingsRatePct.toFixed(1)}% saved
              </Badge>
            )}
          </div>

          <div
            className={cn(
              'text-2xl font-bold',
              kpisPln.netCashflow >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
            )}
          >
            <MoneyValue
              amount={toDisplayAmount(kpisPln.netCashflow)}
              currency={displayCurrency}
              signed
            />
          </div>

          <div className="text-[11px] text-[var(--text-muted)]">
            Real Income − Real Net Spending
          </div>
        </Card>

        {/* KPI 4: Ignored & Transfers */}
        <Card className="p-4 flex flex-col justify-between space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Ignored &amp; Transfers</span>
            <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
              {kpisPln.excludedCount} tx
            </span>
          </div>

          <div className="text-2xl font-bold text-[var(--text-secondary)]">
            <MoneyValue
              amount={toDisplayAmount(kpisPln.excludedTotal)}
              currency={displayCurrency}
            />
          </div>

          <div className="text-[11px] text-[var(--text-muted)]">
            Own savings, brokerage moves &amp; debt IOUs
          </div>
        </Card>
      </div>

      {/* 3.5 Advanced Spending Intelligence: Burn Curve, Daily Spend Calendar Heatmap & Cashflow/Category Stacked Trend */}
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
              />
            </div>
          </div>

          <CashflowAndStackedCard
            allTransactions={transactions}
            periodTransactions={periodTransactions}
            dateFrom={periodWindow.dateFrom}
            dateTo={periodWindow.dateTo}
            timelineMode={timelineMode}
            activePeriodKey={periodWindow.activeKey}
            chartGranularity={chartGranularity}
            onSelectTimelineBucket={(gran, bucketKey) => {
              setSelectedDateFilter(null);
              setFocusMonthOverride(null);
              setChartGranularity(gran);
              setTimelineMode(gran);
              if (gran === 'month') setSelectedMonthKey(bucketKey);
              else if (gran === 'quarter') setSelectedQuarterKey(bucketKey);
              else setSelectedYearKey(bucketKey);
            }}
            onSelectDayFilter={(date) =>
              handleSelectCalendarDay(selectedDateFilter === date ? null : date)
            }
            onSelectCategoryFilter={(cat) =>
              setCategoryFilter((curr) => (curr === cat ? 'ALL' : cat))
            }
            displayCurrency={displayCurrency}
            toDisplayAmount={toDisplayAmount}
          />
        </>
      ) : null}

      {/* 4. Category Breakdown Donut + Ranked Click-to-Filter Bars */}
      {categoryBreakdownPln.length > 0 && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-semibold">Net Spending by Category</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Store refunds &amp; friend bill-splits subtract directly from their category · Click any bar to filter
              </p>
            </div>
            {categoryFilter !== 'ALL' && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setCategoryFilter('ALL')}
              >
                <span>Filtered: {categoryFilter}</span>
                <X className="w-3.5 h-3.5" />
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-center">
            <div className="h-[210px]">
              {donutData.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={donutData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={56}
                      outerRadius={84}
                      paddingAngle={2}
                      isAnimationActive={false}
                    >
                      {donutData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} stroke="none" />
                      ))}
                    </Pie>
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const item = payload[0].payload as {
                          name: string;
                          value: number;
                          color: string;
                        };
                        return (
                          <div className="wp-card px-3 py-2 text-xs shadow-xl space-y-0.5">
                            <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: item.color }}
                              />
                              <span>{item.name}</span>
                            </div>
                            <div className="font-mono-num text-[var(--text-secondary)]">
                              <MoneyValue amount={item.value} currency={displayCurrency} />
                            </div>
                          </div>
                        );
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-[var(--text-muted)]">
                  No positive net category spending in window
                </div>
              )}
            </div>

            <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {categoryBreakdownPln.map((cat) => {
                const isSelected = categoryFilter === cat.category;
                return (
                  <button
                    key={cat.category}
                    type="button"
                    onClick={() =>
                      setCategoryFilter((curr) =>
                        curr === cat.category ? 'ALL' : cat.category
                      )
                    }
                    className={cn(
                      'p-3 rounded-xl border text-left transition-all cursor-pointer space-y-1.5',
                      isSelected
                        ? 'bg-[var(--bg-elevated)] border-[var(--accent-primary)] shadow-xs'
                        : 'bg-[var(--bg-elevated)]/45 border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-2 font-medium truncate">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: cat.color }}
                        />
                        <span className="truncate">{cat.category}</span>
                      </span>
                      <span className="font-mono-num font-semibold shrink-0">
                        <MoneyValue
                          amount={toDisplayAmount(cat.netExpense)}
                          currency={displayCurrency}
                        />
                      </span>
                    </div>

                    <div className="h-1.5 w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${Math.min(100, Math.max(0, cat.sharePct))}%`,
                          backgroundColor: cat.color,
                        }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        {cat.sharePct.toFixed(1)}% · {cat.txCount} tx
                      </span>
                      {cat.offsetAmount > 0 && (
                        <span
                          className="text-[var(--fx-accent)]"
                          title="Reduced by store refunds or friend bill-splits in this category"
                        >
                          −
                          <MoneyValue
                            amount={toDisplayAmount(cat.offsetAmount)}
                            currency={displayCurrency}
                          />{' '}
                          refund/split
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </Card>
      )}

      {/* 4.5 Recurring & Subscriptions Detector + Top Merchants */}
      {transactions.length > 0 && (
        <RecurringAndMerchantsPanel
          allTransactions={transactions}
          periodTransactions={periodTransactions}
          todayStr={todayWarsaw}
          displayCurrency={displayCurrency}
          toDisplayAmount={toDisplayAmount}
          activeSearchQuery={searchQuery}
          onFilterByMerchant={(merchantName) => {
            setSearchQuery((curr) =>
              curr.trim().toLowerCase() === merchantName.trim().toLowerCase()
                ? ''
                : merchantName
            );
            setLedgerView('list');
          }}
        />
      )}

      {/* 4.8 Wealth ↔ Spending Reconciliation Bridge (Read-Only Cross-Wealth Intelligence) */}
      <WealthSpendingBridgeCard
        snapshots={snapshots}
        accounts={accounts}
        pkoTransactions={transactions}
        baseCurrency={baseCurrency}
        latestRates={fx.rates}
        controlledMonthKey={focusMonthKey}
      />

      {/* 1-Click "Always apply to [merchant]" Rule Prompt Banner */}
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
              onClick={() => void handleApplyRulePrompt()}
            >
              {applyingRulePrompt ? 'Applying...' : `Always apply to "${rulePrompt.merchantPattern}"`}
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

      {/* 5. Interactive Ledger, Merchant Bulk Triage & Keyboard Quick Triage */}
      <div className="space-y-3">
        {/* View Mode Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <button
              id="ledger-view-list-btn"
              type="button"
              onClick={() => setLedgerView('list')}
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
              onClick={() => setLedgerView('merchants')}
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
              onClick={() => setLedgerView('triage')}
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
                onClick={() => setLedgerView('merchants')}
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
            onApplyTriage={handleApplyQuickTriage}
          />
        ) : (
          <Card className="p-0 overflow-hidden">
            {/* Shared Filter Toolbar for Transactions & Group by Merchant */}
            <div className="p-4 border-b border-[var(--border-subtle)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {/* Search Input */}
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="expenses-search-input"
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search merchant, raw PKO remittance, note, or amount..."
                    className="wp-input w-full h-9 pl-8.5 pr-8 text-xs"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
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
                    onClick={() => setSelectedDateFilter(null)}
                    title="Clear calendar day filter"
                  >
                    <span className="font-mono-num">Day: {selectedDateFilter}</span>
                    <X className="w-3.5 h-3.5" />
                  </Button>
                )}

                {/* Category Selector */}
                <select
                  id="expenses-category-filter"
                  value={categoryFilter}
                  onChange={(e) =>
                    setCategoryFilter(e.target.value as 'ALL' | ExpenseCategory)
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

              {/* Plain-English Mode Filter Tabs */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'all', label: 'All', count: modeCounts.all },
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
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setModeFilter(tab.key)}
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

            {loadingTx ? (
              <div className="p-10 text-center text-xs text-[var(--text-muted)]">
                Loading PKO ledger...
              </div>
            ) : ledgerView === 'merchants' ? (
              <MerchantGroupTriage
                groups={merchantGroups}
                displayCurrency={displayCurrency}
                toDisplayAmount={toDisplayAmount}
                busyGroupKey={busyGroupKey}
                onApplyGroupAction={handleApplyMerchantGroupAction}
                onUpdateSingleTx={(tx, patch) => handlePatchTransaction(tx, patch, false)}
              />
            ) : filteredTransactions.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-xs text-[var(--text-muted)]">
                  {transactions.length === 0
                    ? 'No synced PKO Bank Polski transactions yet. Connect your PKO account above or run a sync.'
                    : 'No transactions match the current period and filter criteria.'}
                </p>
              </div>
            ) : (
              <div>
                {/* Select All & Multi-Select Bulk Action Bar */}
                <div className="px-4 py-2 bg-[var(--bg-elevated)]/45 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2.5 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      className="rounded border-[var(--border-strong)] accent-[var(--accent-primary)] cursor-pointer"
                    />
                    <span className="tabular-nums">
                      {visibleSelectedTxs.length > 0
                        ? `${visibleSelectedTxs.length} selected`
                        : `Select visible (${filteredTransactions.length})`}
                    </span>
                  </label>

                  {visibleSelectedTxs.length > 0 && (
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
                        onClick={() => void handleBulkApplyCategorySelected()}
                      >
                        Apply Category
                      </Button>

                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={applyingBulk}
                        onClick={() => void handleBulkVerifySelected()}
                        title="Confirm current categories on selected rows and lock them against AI overwrites"
                      >
                        <CheckCheck className="w-3.5 h-3.5 text-[var(--positive)]" />
                        <span>Verify &amp; Lock</span>
                      </Button>

                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={applyingBulk}
                        onClick={() => void handleBulkIgnoreSelected()}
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
                  )}
                </div>

                {/* Transactions List Rows */}
                <div className="divide-y divide-[var(--border-subtle)]">
                  {filteredTransactions.map((tx) => {
                    const isExpanded = expandedTxId === tx.id;
                    const isSelected = selectedIds.has(tx.id);
                    const isDebit = tx.creditDebitIndicator === 'DBIT';
                    const isTransferOrExcluded =
                      tx.isExcluded || tx.direction === 'transfer';
                    const activeMode: 'expense' | 'income' | 'offset' | 'transfer' =
                      isTransferOrExcluded ? 'transfer' : tx.direction;
                    const needsReview = isTransactionNeedsReview(tx);
                    const canQuickConfirm =
                      !tx.isManualOverride &&
                      (isTransferOrExcluded || tx.category !== 'Other');
                    const earlierPaidDate = resolveEarlierPurchaseDate(tx);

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
                        {/* Primary Row */}
                        <div className="px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                          {/* Left: Checkbox + Expand Trigger + Merchant + Meta Badges */}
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
                              onClick={() => {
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
                              }}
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
                                  onClick={() => {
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
                                  }}
                                  className="font-semibold text-[var(--text-primary)] hover:underline text-left truncate max-w-[260px] cursor-pointer"
                                >
                                  {tx.merchantName}
                                </button>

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
                                  {earlierPaidDate ? (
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

                          {/* Right: Context-Aware Controls (Money Out DBIT vs Money In CRDT) + Amount */}
                          <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2 pl-10 lg:pl-0">
                            {/* 1-Click Confirm Current Auto-Category Button */}
                            {canQuickConfirm && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handlePatchTransaction(tx, {}, false)
                                }
                                title="Looks right — mark Verified & lock against AI changes"
                                className="h-7 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 hover:bg-[var(--positive-soft)] hover:text-[var(--positive)] hover:border-[var(--positive)] text-[var(--text-secondary)] inline-flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                <span className="hidden sm:inline">Confirm</span>
                              </button>
                            )}

                            {isDebit ? (
                              <>
                                {/* Money Out (-): Only Spending Category + Expense | Ignore */}
                                {!isTransferOrExcluded && (
                                  <select
                                    aria-label="Expense category"
                                    value={
                                      SPENDING_CATEGORIES.includes(tx.category)
                                        ? tx.category
                                        : 'Other'
                                    }
                                    onChange={(e) => {
                                      const nextCat = e.target
                                        .value as ExpenseCategory;
                                      void handlePatchTransaction(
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
                                      void handlePatchTransaction(tx, preset, true);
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
                                      void handlePatchTransaction(tx, preset, true);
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
                                {/* Money In (+): Income | Refund / Split | Ignore + Contextual Category */}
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
                                      const nextCat = e.target
                                        .value as ExpenseCategory;
                                      void handlePatchTransaction(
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
                                    {SPENDING_CATEGORIES.filter(
                                      (c) => c !== 'Other'
                                    ).map((cat) => (
                                      <option key={cat} value={cat}>
                                        Subtracts: {cat}
                                      </option>
                                    ))}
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
                                      const nextCat = e.target
                                        .value as ExpenseCategory;
                                      void handlePatchTransaction(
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
                                      void handlePatchTransaction(tx, preset, true);
                                    }}
                                    title="Salary, B2B payout, interest, or real earnings"
                                    className={cn(
                                      'px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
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
                                      void handlePatchTransaction(tx, preset, true);
                                    }}
                                    title="Store refund or friend splitting a bill — subtracts from category spending instead of inflating Income"
                                    className={cn(
                                      'px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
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
                                      void handlePatchTransaction(tx, preset, true);
                                    }}
                                    title="Own account transfer or friend paying back a Debts IOU — ignored in cashflow"
                                    className={cn(
                                      'px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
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

                            {/* Signed Display Amount */}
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

                        {/* Expanded Raw PKO Details + Inline Note + Rule Trigger */}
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
                                    {earlierPaidDate
                                      ? 'Paid / Booked Date'
                                      : 'Booking / Value Date'}
                                  </div>
                                  <div className="font-mono-num text-[var(--text-primary)] mt-0.5">
                                    {earlierPaidDate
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
                                      <MoneyValue
                                        amount={tx.balanceAfter}
                                        currency="PLN"
                                      />
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>

                            {/* Inline Merchant Rename + Note + Recurring + Rule Action */}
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
                                        void handlePatchTransaction(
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
                                      void handlePatchTransaction(tx, {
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
                                    void handlePatchTransaction(tx, {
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
                                      if (prompt) setRulePrompt(prompt);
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
              </div>
            )}
          </Card>
        )}
      </div>

      {/* Re-Analyze Unverified Transactions Modal */}
      <Modal
        open={reanalyzeModalOpen}
        onClose={() => !reanalyzing && setReanalyzeModalOpen(false)}
        title="Re-Analyze Unverified Transactions with AI"
        subtitle="Upgraded Polish merchant cleaner + your saved rules + deduplicated Gemini 2.5 Flash."
        maxWidthClass="max-w-lg"
      >
        <div className="space-y-4 text-xs">
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setReanalyzeScope('all_unverified')}
              className={cn(
                'w-full p-3.5 rounded-xl border text-left space-y-1 transition-all cursor-pointer',
                reanalyzeScope === 'all_unverified'
                  ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)]'
                  : 'bg-[var(--bg-elevated)]/50 border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  Re-analyze ALL Unverified transactions (Recommended)
                </span>
                <Badge tone="sky">{ledgerGlobalAuditCounts.unverified} rows</Badge>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                Re-evaluates every row you haven&apos;t manually edited or confirmed — fixing{' '}
                <strong>both &ldquo;Other&rdquo; items AND wrong previous Gemini guesses</strong>{' '}
                (such as Przelewy24/PayU purchases or misclassified BLIK transfers).
              </p>
            </button>

            <button
              type="button"
              onClick={() => setReanalyzeScope('only_other')}
              className={cn(
                'w-full p-3.5 rounded-xl border text-left space-y-1 transition-all cursor-pointer',
                reanalyzeScope === 'only_other'
                  ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)]'
                  : 'bg-[var(--bg-elevated)]/50 border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  Only &ldquo;Other&rdquo; unverified transactions
                </span>
                <Badge tone="neutral">{ledgerGlobalAuditCounts.onlyOther} rows</Badge>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                Only re-runs Rules + Gemini on unverified transactions currently sitting in
                &ldquo;Other&rdquo;, keeping existing AI categories untouched.
              </p>
            </button>
          </div>

          <div className="wp-panel p-3 flex items-center justify-between text-[11px] text-[var(--text-secondary)] tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <Check className="w-3.5 h-3.5 text-[var(--positive)]" />
              Protected (Verified by you):{' '}
              <strong className="text-[var(--text-primary)]">
                {ledgerGlobalAuditCounts.verified} rows
              </strong>
            </span>
            <span>
              Will evaluate:{' '}
              <strong className="text-[var(--text-primary)]">
                {reanalyzeScope === 'all_unverified'
                  ? ledgerGlobalAuditCounts.unverified
                  : ledgerGlobalAuditCounts.onlyOther}{' '}
                rows
              </strong>
            </span>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              variant="secondary"
              disabled={reanalyzing}
              onClick={() => setReanalyzeModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              id="confirm-reanalyze-ai-btn"
              variant="primary"
              disabled={
                reanalyzing ||
                (reanalyzeScope === 'all_unverified'
                  ? ledgerGlobalAuditCounts.unverified === 0
                  : ledgerGlobalAuditCounts.onlyOther === 0)
              }
              onClick={() => void handleRunReanalyze()}
            >
              <Sparkles className={cn('w-3.5 h-3.5', reanalyzing && 'animate-spin')} />
              <span>
                {reanalyzing ? 'Re-analyzing with AI...' : 'Run AI Re-Analysis'}
              </span>
            </Button>
          </div>
        </div>
      </Modal>

      {/* Rules Manager Modal */}
      <Modal
        open={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
        title="Merchant Categorization Rules"
        subtitle="Substring rules take top priority over Gemini AI and retroactively update unverified rows."
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-5">
          {/* Add New Rule Form */}
          <form onSubmit={handleCreateCustomRule} className="wp-panel p-4 space-y-3">
            <div className="text-xs font-semibold">Create Rule</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                  Substring Match Pattern
                </label>
                <input
                  type="text"
                  required
                  value={newRulePattern}
                  onChange={(e) => setNewRulePattern(e.target.value)}
                  placeholder="e.g. BIEDRONKA, ZDROFIT, REVOLUT..."
                  className="wp-input w-full h-8.5 px-2.5 text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                  Clean Merchant Rename (Optional)
                </label>
                <input
                  type="text"
                  value={newRuleCleanMerchant}
                  onChange={(e) => setNewRuleCleanMerchant(e.target.value)}
                  placeholder="e.g. Biedronka"
                  className="wp-input w-full h-8.5 px-2.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
              <div>
                <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                  Category
                </label>
                <select
                  value={newRuleCategory}
                  onChange={(e) => setNewRuleCategory(e.target.value as ExpenseCategory)}
                  className="wp-input w-full h-8.5 px-2 text-xs"
                >
                  {EXPENSE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                  Force Mode (Optional)
                </label>
                <select
                  value={newRuleDirection}
                  onChange={(e) =>
                    setNewRuleDirection(e.target.value as '' | ExpenseDirection)
                  }
                  className="wp-input w-full h-8.5 px-2 text-xs"
                >
                  {RULE_DIRECTION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between gap-2 pb-0.5">
                <Switch
                  checked={newRuleExcluded}
                  onCheckedChange={setNewRuleExcluded}
                  label="Ignore"
                />
                <Button type="submit" size="sm" variant="primary" disabled={savingRule}>
                  <Plus className="w-3.5 h-3.5" />
                  <span>{savingRule ? 'Saving...' : 'Add Rule'}</span>
                </Button>
              </div>
            </div>
          </form>

          {/* Existing Rules List */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-[var(--text-secondary)]">
              Saved Rules ({rules.length})
            </div>

            {rules.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                No custom rules saved yet. Categorize any group in &ldquo;Group by Merchant&rdquo; or edit a transaction to save a 1-click rule.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden max-h-72 overflow-y-auto">
                {rules.map((r) => (
                  <div
                    key={r.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs bg-[var(--bg-surface)]"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] font-mono-num text-[11px]">
                          {r.matchPattern}
                        </code>
                        <span>→</span>
                        <span className="font-semibold">{r.category}</span>
                        {r.direction && (
                          <Badge tone="fx">
                            {formatPlainModeLabel(r.direction, Boolean(r.isExcluded))}
                          </Badge>
                        )}
                        {!r.direction && r.isExcluded && (
                          <Badge tone="neutral">Ignored</Badge>
                        )}
                      </div>
                      {r.cleanMerchantName && (
                        <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                          Renames merchant to: {r.cleanMerchantName}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleDeleteRule(r)}
                      aria-label="Delete rule"
                      className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--negative)] hover:bg-[var(--bg-elevated)] cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
