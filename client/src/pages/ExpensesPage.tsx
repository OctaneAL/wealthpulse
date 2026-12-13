import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  History,
  Landmark,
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
  computeCategoryBreakdown,
  computeExpenseCashflowKpis,
  computeExpensePeriodWindow,
  deriveModePresetChanges,
  filterTransactionsByDateRange,
  type ExpensePeriodPreset,
} from '@shared/pko';
import {
  EXPENSE_CATEGORIES,
  EXPENSE_DIRECTIONS,
  type Currency,
  type ExpenseCategory,
  type ExpenseDirection,
  type PkoCategoryRule,
  type PkoTransaction,
} from '@shared/schemas';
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

type LedgerModeFilter =
  | 'all'
  | 'expense'
  | 'income'
  | 'offset'
  | 'excluded'
  | 'uncategorized';

const PERIOD_PRESETS: Array<{ key: ExpensePeriodPreset; label: string }> = [
  { key: 'this_month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: '30d', label: '30D' },
  { key: '90d', label: '90D' },
  { key: 'ytd', label: 'YTD' },
  { key: 'all', label: 'All' },
  { key: 'custom', label: 'Custom' },
];

interface PendingRulePrompt {
  merchantPattern: string;
  category: ExpenseCategory;
  direction: ExpenseDirection;
  isExcluded: boolean;
}

export function ExpensesPage() {
  const {
    baseCurrency,
    fx,
    pkoStatus,
    refreshPkoStatus,
    privacyBlur,
    pushToast,
  } = useWealth();

  const [searchParams, setSearchParams] = useSearchParams();

  const [transactions, setTransactions] = useState<PkoTransaction[]>([]);
  const [rules, setRules] = useState<PkoCategoryRule[]>([]);
  const [loadingTx, setLoadingTx] = useState(true);
  const [syncingDays, setSyncingDays] = useState<number | null>(null);
  const [startingAuth, setStartingAuth] = useState(false);

  // Period & Currency controls
  const todayWarsaw = useMemo(() => getTodayInTimeZone('Europe/Warsaw'), []);
  const [periodPreset, setPeriodPreset] = useState<ExpensePeriodPreset>('this_month');
  const [customFrom, setCustomFrom] = useState<string | null>(null);
  const [customTo, setCustomTo] = useState<string | null>(todayWarsaw);
  const [displayInBase, setDisplayInBase] = useState(false);

  // Ledger filters
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ExpenseCategory>('ALL');
  const [modeFilter, setModeFilter] = useState<LedgerModeFilter>('all');
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [merchantDrafts, setMerchantDrafts] = useState<Record<string, string>>({});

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
  }, [pushToast, refreshPkoStatus]);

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
  }, [pkoStatus?.syncInProgress, refreshPkoStatus]);

  // Period window & transactions in window
  const periodWindow = useMemo(
    () =>
      computeExpensePeriodWindow(
        periodPreset,
        todayWarsaw,
        transactions,
        customFrom,
        customTo
      ),
    [customFrom, customTo, periodPreset, todayWarsaw, transactions]
  );

  const periodTransactions = useMemo(
    () =>
      filterTransactionsByDateRange(
        transactions,
        periodWindow.dateFrom,
        periodWindow.dateTo
      ),
    [periodWindow.dateFrom, periodWindow.dateTo, transactions]
  );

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
    let expense = 0;
    let income = 0;
    let offset = 0;
    let excluded = 0;
    let uncategorized = 0;

    for (const tx of periodTransactions) {
      if (tx.isExcluded || tx.direction === 'transfer') {
        excluded++;
      } else if (tx.direction === 'expense') {
        expense++;
      } else if (tx.direction === 'income') {
        income++;
      } else if (tx.direction === 'offset') {
        offset++;
      }
      if (tx.category === 'Other' && !tx.isManualOverride && !tx.isExcluded) {
        uncategorized++;
      }
    }

    return {
      all: periodTransactions.length,
      expense,
      income,
      offset,
      excluded,
      uncategorized,
    };
  }, [periodTransactions]);

  // Filtered ledger rows
  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return periodTransactions.filter((tx) => {
      if (categoryFilter !== 'ALL' && tx.category !== categoryFilter) {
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
      if (
        modeFilter === 'uncategorized' &&
        !(tx.category === 'Other' && !tx.isManualOverride && !tx.isExcluded)
      ) {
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
  }, [categoryFilter, modeFilter, periodTransactions, searchQuery]);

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

      if (offerRule && updated.merchantName.trim().length >= 2) {
        setRulePrompt({
          merchantPattern: updated.merchantName.trim(),
          category: updated.category,
          direction: updated.direction,
          isExcluded: updated.isExcluded,
        });
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to update transaction', 'error');
    }
  };

  const handleApplyRulePrompt = async () => {
    if (!rulePrompt) return;
    setApplyingRulePrompt(true);
    try {
      const res = await api.createPkoRule({
        matchPattern: rulePrompt.merchantPattern,
        category: rulePrompt.category,
        direction: rulePrompt.direction,
        isExcluded: rulePrompt.isExcluded,
        cleanMerchantName: rulePrompt.merchantPattern,
      });
      setRulePrompt(null);
      await loadTransactionsAndRules();
      pushToast(
        `Rule saved for "${res.rule.matchPattern}" (${res.retroactivelyUpdatedCount} past rows updated)`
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
        `Rule created (${res.retroactivelyUpdatedCount} non-overridden rows updated)`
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
      {/* Page Title + Rules Button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Expenses &amp; Cashflow</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            PKO Bank Polski PSD2 ledger · BLIK friend-split &amp; refund netting · Strict snapshot isolation
          </p>
        </div>

        <Button
          id="open-rules-manager-btn"
          variant="secondary"
          onClick={() => setRulesModalOpen(true)}
        >
          <SlidersHorizontal className="w-4 h-4" />
          <span>Rules ({rules.length})</span>
        </Button>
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
                    Cached Balance:{' '}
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

      {/* 2. Period & Currency Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            {PERIOD_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setPeriodPreset(p.key)}
                className={cn(
                  'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer',
                  periodPreset === p.key
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          {periodPreset === 'custom' && (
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

        {/* PLN vs baseCurrency Toggle */}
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

      {/* 3. Four Cashflow KPI Cards (With Offset Netting Math) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* KPI 1: Real Net Spending */}
        <Card
          className="p-4 flex flex-col justify-between space-y-2"
          title={`Gross Spending: ${formatMoney(toDisplayAmount(kpisPln.grossSpending), displayCurrency)} − BLIK/Refund Offsets: ${formatMoney(toDisplayAmount(kpisPln.offsetTotal), displayCurrency)}`}
        >
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Real Net Spending</span>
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
              − Offsets{' '}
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
            Excludes BLIK friend-splits &amp; internal transfers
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

        {/* KPI 4: Excluded & Transfers */}
        <Card className="p-4 flex flex-col justify-between space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Excluded &amp; Transfers</span>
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
            Own savings, brokerage &amp; Revolut top-ups
          </div>
        </Card>
      </div>

      {/* 4. Category Breakdown Donut + Ranked Click-to-Filter Bars */}
      {categoryBreakdownPln.length > 0 && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-semibold">Net Spending by Category</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                BLIK reimbursements &amp; refunds net directly against their category · Click any bar to filter ledger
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
                      formatter={(val: number) =>
                        privacyBlur ? '•••' : formatMoney(val, displayCurrency)
                      }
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
                        <span className="text-[var(--fx-accent)]">
                          −
                          <MoneyValue
                            amount={toDisplayAmount(cat.offsetAmount)}
                            currency={displayCurrency}
                          />{' '}
                          offset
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

      {/* 1-Click "Always apply to [merchant]" Rule Prompt Banner */}
      {rulePrompt && (
        <div className="wp-card p-3.5 border-[var(--accent-primary)] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5">
            <Wand2 className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <span>
              Always apply{' '}
              <strong className="text-[var(--text-primary)]">{rulePrompt.category}</strong> (
              {rulePrompt.isExcluded ? 'Excluded' : rulePrompt.direction}) to{' '}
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

      {/* 5. Interactive Ledger & Rule Engine */}
      <Card className="p-0 overflow-hidden">
        {/* Filter Toolbar */}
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

          {/* Mode Filter Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: 'All', count: modeCounts.all },
                { key: 'expense', label: 'Expenses', count: modeCounts.expense },
                { key: 'income', label: 'Income', count: modeCounts.income },
                { key: 'offset', label: 'Offsets / Splits', count: modeCounts.offset },
                { key: 'excluded', label: 'Excluded / Transfers', count: modeCounts.excluded },
                { key: 'uncategorized', label: 'Uncategorized', count: modeCounts.uncategorized },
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

        {/* Transactions Table / Rows */}
        {loadingTx ? (
          <div className="p-10 text-center text-xs text-[var(--text-muted)]">
            Loading PKO ledger...
          </div>
        ) : filteredTransactions.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-xs text-[var(--text-muted)]">
              {transactions.length === 0
                ? 'No synced PKO Bank Polski transactions yet. Connect your PKO account above or run a sync.'
                : 'No transactions match the current period and filter criteria.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {filteredTransactions.map((tx) => {
              const isExpanded = expandedTxId === tx.id;
              const isTransferOrExcluded = tx.isExcluded || tx.direction === 'transfer';
              const activeMode: 'expense' | 'income' | 'offset' | 'transfer' =
                isTransferOrExcluded ? 'transfer' : tx.direction;

              return (
                <div
                  key={tx.id}
                  className={cn(
                    'transition-colors',
                    isTransferOrExcluded && 'opacity-65',
                    isExpanded && 'bg-[var(--bg-elevated)]/30'
                  )}
                >
                  {/* Primary Row */}
                  <div className="px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                    {/* Left: Expand Trigger + Date + Merchant + Meta Badges */}
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (isExpanded) {
                            setExpandedTxId(null);
                          } else {
                            setExpandedTxId(tx.id);
                            setNoteDrafts((p) => ({ ...p, [tx.id]: tx.userNote ?? '' }));
                            setMerchantDrafts((p) => ({ ...p, [tx.id]: tx.merchantName }));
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
                              backgroundColor: CATEGORY_COLORS[tx.category] ?? '#94a3b8',
                            }}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTxId((curr) => (curr === tx.id ? null : tx.id))
                            }
                            className="font-semibold text-[var(--text-primary)] hover:underline text-left truncate max-w-[260px] cursor-pointer"
                          >
                            {tx.merchantName}
                          </button>

                          {tx.direction === 'offset' && !tx.isExcluded && (
                            <Badge tone="fx">Offset Split</Badge>
                          )}
                          {isTransferOrExcluded && (
                            <Badge tone="neutral">
                              <ArrowLeftRight className="w-2.5 h-2.5" />
                              Excluded
                            </Badge>
                          )}
                          {tx.isRecurring && (
                            <Badge tone="sky">
                              <Repeat className="w-2.5 h-2.5" />
                              Recurring
                            </Badge>
                          )}
                          {tx.isManualOverride && (
                            <span className="text-[10px] text-[var(--text-muted)]">Manual</span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)] mt-0.5">
                          <span className="font-mono-num">{formatDisplayDate(tx.bookingDate)}</span>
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

                    {/* Right: Inline Category Select + Quick 4-Mode Toggle + Amount */}
                    <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2.5 pl-7 lg:pl-0">
                      <select
                        aria-label="Transaction category"
                        value={tx.category}
                        onChange={(e) => {
                          const nextCat = e.target.value as ExpenseCategory;
                          const nextIsTransfer = nextCat === 'Internal / Transfer';
                          void handlePatchTransaction(
                            tx,
                            {
                              category: nextCat,
                              ...(nextIsTransfer
                                ? { direction: 'transfer', isExcluded: true }
                                : tx.direction === 'transfer'
                                  ? {
                                      direction:
                                        tx.creditDebitIndicator === 'CRDT' ? 'income' : 'expense',
                                      isExcluded: false,
                                    }
                                  : {}),
                            },
                            true
                          );
                        }}
                        className="wp-input h-8 px-2 text-xs max-w-[170px]"
                      >
                        {EXPENSE_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>

                      {/* Quick Mode Toggle */}
                      <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px]">
                        {(
                          [
                            { mode: 'expense', label: 'Expense' },
                            { mode: 'income', label: 'Income' },
                            { mode: 'offset', label: 'Offset' },
                            { mode: 'transfer', label: 'Exclude' },
                          ] as const
                        ).map((m) => (
                          <button
                            key={m.mode}
                            type="button"
                            onClick={() => {
                              const preset = deriveModePresetChanges(m.mode, tx.category);
                              void handlePatchTransaction(tx, preset, true);
                            }}
                            className={cn(
                              'px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                              activeMode === m.mode
                                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            )}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>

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
                            <div className="text-[var(--text-muted)]">Counterparty</div>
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
                            <div className="text-[var(--text-muted)]">Booking / Value Date</div>
                            <div className="font-mono-num text-[var(--text-primary)] mt-0.5">
                              {tx.bookingDate}
                              {tx.valueDate && tx.valueDate !== tx.bookingDate
                                ? ` (${tx.valueDate})`
                                : ''}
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
                                setMerchantDrafts((p) => ({ ...p, [tx.id]: e.target.value }))
                              }
                              className="wp-input h-8 px-2.5 text-xs w-full"
                            />
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                const clean = (merchantDrafts[tx.id] ?? tx.merchantName).trim();
                                if (clean) {
                                  void handlePatchTransaction(tx, { merchantName: clean }, true);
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
                                setNoteDrafts((p) => ({ ...p, [tx.id]: e.target.value }))
                              }
                              placeholder="Add split context or memo..."
                              className="wp-input h-8 px-2.5 text-xs w-full"
                            />
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                void handlePatchTransaction(tx, {
                                  userNote: (noteDrafts[tx.id] ?? '').trim() || null,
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
                              void handlePatchTransaction(tx, { isRecurring: next })
                            }
                            label="Recurring"
                          />

                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              setRulePrompt({
                                merchantPattern: tx.merchantName,
                                category: tx.category,
                                direction: tx.direction,
                                isExcluded: tx.isExcluded,
                              })
                            }
                          >
                            <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                            <span>Always apply to &ldquo;{tx.merchantName}&rdquo;</span>
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Rules Manager Modal */}
      <Modal
        open={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
        title="Merchant Categorization Rules"
        subtitle="Substring rules take top priority over Gemini AI and retroactively update non-overridden rows."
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
                  <option value="">Auto (from DBIT/CRDT)</option>
                  {EXPENSE_DIRECTIONS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between gap-2 pb-0.5">
                <Switch
                  checked={newRuleExcluded}
                  onCheckedChange={setNewRuleExcluded}
                  label="Exclude"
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
                No custom rules saved yet. Edit any transaction in the ledger to create a 1-click rule.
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
                        {r.direction && <Badge tone="fx">{r.direction}</Badge>}
                        {r.isExcluded && <Badge tone="neutral">Excluded</Badge>}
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
