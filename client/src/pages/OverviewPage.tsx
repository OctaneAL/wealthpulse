import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Clock,
  Edit3,
  History,
  PlusCircle,
  Sparkles,
  Target,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  computeAccountStaleness,
  computeIntervalDelta,
  sortSnapshotsAsc,
} from '@shared/analytics';
import { formatDisplayDate, getTodayInTimeZone } from '@shared/dates';
import {
  computeFxAttribution,
  computeSnapshotValuation,
  convertCurrency,
  formatMoney,
  getEffectiveFxRates,
} from '@shared/fx';
import { computeDeterministicMilestoneAnalysis } from '@shared/milestones';
import { computeLiquidRunway } from '@shared/wealthBridges';
import type { Pillar, Snapshot } from '@shared/schemas';
import { WealthSpendingBridgeCard } from '../components/expenses/WealthSpendingBridgeCard';
import {
  AttributionBadges,
  Badge,
  Button,
  Card,
  Drawer,
  MoneyValue,
  PillarBadge,
} from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';

export function OverviewPage() {
  const {
    accounts,
    snapshots,
    milestones,
    debts,
    pkoStatus,
    pkoTransactions,
    baseCurrency,
    fx,
    privacyBlur,
    updateSnapshotNote,
    deleteSnapshot,
  } = useWealth();
  const navigate = useNavigate();

  const [pillarFilter, setPillarFilter] = useState<'all' | Pillar>('all');
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const todayWarsaw = useMemo(() => getTodayInTimeZone('Europe/Warsaw'), []);
  const sortedSnapshots = useMemo(() => sortSnapshotsAsc(snapshots), [snapshots]);
  const latestSnapshot = sortedSnapshots[sortedSnapshots.length - 1] ?? null;

  const latestValuation = useMemo(() => {
    if (!latestSnapshot) return null;
    return computeSnapshotValuation(latestSnapshot, accounts, baseCurrency, fx.rates);
  }, [accounts, baseCurrency, fx.rates, latestSnapshot]);

  const liquidRunway = useMemo(
    () =>
      computeLiquidRunway({
        liquidPillarBase: latestValuation?.pillars.liquid ?? 0,
        baseCurrency,
        latestRates: fx.rates,
        pkoTransactions,
        todayStr: todayWarsaw,
        lastSyncAt: pkoStatus?.lastSyncAt,
      }),
    [
      baseCurrency,
      fx.rates,
      latestValuation?.pillars.liquid,
      pkoStatus?.lastSyncAt,
      pkoTransactions,
      todayWarsaw,
    ]
  );

  const intervals = useMemo(
    () => [
      computeIntervalDelta(sortedSnapshots, accounts, baseCurrency, fx.rates, 'Last Snap', null),
      computeIntervalDelta(sortedSnapshots, accounts, baseCurrency, fx.rates, '30D Change', 30),
      computeIntervalDelta(sortedSnapshots, accounts, baseCurrency, fx.rates, '90D Change', 90),
    ],
    [accounts, baseCurrency, fx.rates, sortedSnapshots]
  );

  const nextMilestone = useMemo(() => {
    const ordered = [...milestones].sort((a, b) => a.sortOrder - b.sortOrder);
    return ordered.find((m) => !m.isAccomplished) ?? null;
  }, [milestones]);

  const nextMilestoneProjection = useMemo(() => {
    if (!nextMilestone) return null;
    const det = computeDeterministicMilestoneAnalysis({
      accounts,
      snapshots: sortedSnapshots,
      milestones: [nextMilestone],
      baseCurrency,
      latestRates: fx.rates,
      todayDate: todayWarsaw,
    });
    return det.projections[0] ?? null;
  }, [accounts, baseCurrency, fx.rates, nextMilestone, sortedSnapshots, todayWarsaw]);

  const activeAccounts = useMemo(
    () =>
      accounts
        .filter((a) => !a.isArchived)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [accounts]
  );

  const accountRows = useMemo(() => {
    const netWorth = latestValuation?.netWorth ?? 0;
    const { rates } = getEffectiveFxRates(latestSnapshot?.fxRates, fx.rates);

    return activeAccounts
      .filter((acc) => pillarFilter === 'all' || acc.pillar === pillarFilter)
      .map((acc) => {
        const nativeBalance = Number(latestSnapshot?.balances[acc.id] ?? 0);
        const baseBalance = convertCurrency(
          nativeBalance,
          acc.currency,
          baseCurrency,
          rates,
          fx.rates
        );
        const sharePct = netWorth > 0 ? (Math.max(0, baseBalance) / netWorth) * 100 : 0;
        const staleness = computeAccountStaleness(sortedSnapshots, acc.id, todayWarsaw);
        return {
          account: acc,
          nativeBalance,
          baseBalance,
          sharePct,
          unchangedDays: staleness.unchangedDays,
        };
      })
      .sort((a, b) => b.baseBalance - a.baseBalance);
  }, [
    activeAccounts,
    baseCurrency,
    fx.rates,
    latestSnapshot,
    latestValuation?.netWorth,
    pillarFilter,
    sortedSnapshots,
    todayWarsaw,
  ]);

  const activeNetDebtsBase = useMemo(
    () =>
      debts
        .filter((d) => d.status === 'active')
        .reduce(
          (sum, d) => sum + convertCurrency(d.amount, d.currency, baseCurrency, null, fx.rates),
          0
        ),
    [baseCurrency, debts, fx.rates]
  );

  const selectedSnapshot: Snapshot | null = useMemo(
    () => sortedSnapshots.find((s) => s.id === selectedSnapshotId) ?? null,
    [selectedSnapshotId, sortedSnapshots]
  );

  const openSnapshotDrawer = (snap: Snapshot) => {
    setSelectedSnapshotId(snap.id);
    setNoteDraft(snap.note ?? '');
  };

  const handleSaveNote = async () => {
    if (!selectedSnapshot) return;
    setSavingNote(true);
    try {
      await updateSnapshotNote(selectedSnapshot.id, noteDraft.trim() || null);
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteSnapshot = async () => {
    if (!selectedSnapshot) return;
    if (!window.confirm(`Delete snapshot ${selectedSnapshot.date}? This cannot be undone.`)) {
      return;
    }
    await deleteSnapshot(selectedSnapshot.id);
    setSelectedSnapshotId(null);
  };

  // Onboarding Empty State
  if (accounts.length === 0 && sortedSnapshots.length === 0) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Welcome to WealthPulse v2 — set up your accounts or import from Firestore
            </p>
          </div>
        </div>

        <Card className="p-8 text-center max-w-xl mx-auto space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-primary-soft)] flex items-center justify-center mx-auto">
            <Sparkles className="w-6 h-6 text-[var(--accent-primary)]" />
          </div>
          <h2 className="text-base font-semibold">Your wealth vault is ready</h2>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            Create your bank, cash, and investment accounts in Settings — or run the 1-click
            read-only Firestore importer to bring over your entire historical timeline.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <Button variant="primary" onClick={() => navigate('/settings')}>
              Configure Accounts &amp; Import
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const totalNW = latestValuation?.netWorth ?? 0;
  const liquidVal = latestValuation?.pillars.liquid ?? 0;
  const investVal = latestValuation?.pillars.investment ?? 0;
  const blockedVal = latestValuation?.pillars.blocked ?? 0;
  const positiveSum =
    Math.max(0, liquidVal) + Math.max(0, investVal) + Math.max(0, blockedVal);

  const liquidPct = positiveSum > 0 ? (Math.max(0, liquidVal) / positiveSum) * 100 : 0;
  const investPct = positiveSum > 0 ? (Math.max(0, investVal) / positiveSum) * 100 : 0;
  const blockedPct = positiveSum > 0 ? (Math.max(0, blockedVal) / positiveSum) * 100 : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            {latestSnapshot
              ? `Latest snapshot: ${formatDisplayDate(latestSnapshot.date)} (${latestSnapshot.date})`
              : 'No snapshots logged yet — log your first snapshot to track net worth'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            id="overview-log-snapshot-btn"
            variant="primary"
            onClick={() => navigate('/update')}
          >
            <PlusCircle className="w-4 h-4" />
            <span>Log Snapshot</span>
          </Button>
        </div>
      </div>

      {/* Hero Card + Pillar Breakdown Bar */}
      <Card className="p-6 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <div className="text-xs font-medium uppercase tracking-wider text-[var(--text-secondary)]">
              Total Net Worth ({baseCurrency})
            </div>
            <div className="text-3xl sm:text-4xl font-bold tracking-tight mt-1">
              <MoneyValue amount={totalNW} currency={baseCurrency} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
            {activeNetDebtsBase !== 0 && (
              <Link
                to="/debts"
                className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] inline-flex items-center gap-1.5"
              >
                <span>Active Net Debts:</span>
                <MoneyValue
                  amount={activeNetDebtsBase}
                  currency={baseCurrency}
                  signed
                  className={
                    activeNetDebtsBase >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                  }
                />
              </Link>
            )}
            <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] tabular-nums">
              1 USD = {fx.rates.PLN.toFixed(2)} PLN · {fx.rates.EUR.toFixed(2)} EUR
            </span>
          </div>
        </div>

        {/* Proportional Multi-Pillar Bar */}
        <div className="space-y-2.5">
          <div className="h-2.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden flex">
            {liquidPct > 0 && (
              <div
                style={{ width: `${liquidPct}%`, backgroundColor: 'var(--pillar-liquid)' }}
                className="h-full transition-all duration-300"
                title={`Liquid: ${liquidPct.toFixed(1)}%`}
              />
            )}
            {investPct > 0 && (
              <div
                style={{ width: `${investPct}%`, backgroundColor: 'var(--pillar-investment)' }}
                className="h-full transition-all duration-300"
                title={`Investment: ${investPct.toFixed(1)}%`}
              />
            )}
            {blockedPct > 0 && (
              <div
                style={{ width: `${blockedPct}%`, backgroundColor: 'var(--pillar-blocked)' }}
                className="h-full transition-all duration-300"
                title={`Blocked: ${blockedPct.toFixed(1)}%`}
              />
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            {[
              {
                label: 'Liquid',
                amount: liquidVal,
                pct: liquidPct,
                color: 'var(--pillar-liquid)',
              },
              {
                label: 'Investments',
                amount: investVal,
                pct: investPct,
                color: 'var(--pillar-investment)',
              },
              {
                label: 'Blocked',
                amount: blockedVal,
                pct: blockedPct,
                color: 'var(--pillar-blocked)',
              },
            ].map((p) => (
              <div
                key={p.label}
                className="wp-panel px-3.5 py-2.5 flex items-center justify-between"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: p.color }}
                    />
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      {p.label}
                    </span>
                  </div>
                  {p.label === 'Liquid' && liquidRunway.hasEnoughHistory && (
                    <Link
                      to="/expenses"
                      className="block text-[11px] text-sky-400 hover:underline font-medium tabular-nums pl-4.5"
                      title={
                        privacyBlur
                          ? 'Liquid Runway = Liquid Pillar ÷ Trailing Avg Monthly Burn (plus Essential Runway covering housing, groceries, utilities & subscriptions)'
                          : `Total Runway: ${formatMoney(liquidRunway.liquidPillarBase, baseCurrency)} ÷ ${formatMoney(liquidRunway.avgMonthlyBurnBase, baseCurrency)}/mo (${liquidRunway.windowDays}d avg)` +
                            (liquidRunway.essentialRunwayMonths !== null
                              ? ` · Essential Runway: ${liquidRunway.essentialRunwayMonths.toFixed(1)} mo (${formatMoney(liquidRunway.avgMonthlyEssentialBurnBase, baseCurrency)}/mo essentials)`
                              : '')
                      }
                    >
                      {liquidRunway.isInfiniteRunway
                        ? '∞ mo runway'
                        : `${(liquidRunway.runwayMonths ?? 0).toFixed(1)} mo runway`}
                      {!liquidRunway.isInfiniteRunway &&
                        liquidRunway.essentialRunwayMonths !== null && (
                          <span className="text-[var(--text-muted)] font-normal">
                            {' '}
                            · {liquidRunway.essentialRunwayMonths.toFixed(1)}m essential
                          </span>
                        )}
                    </Link>
                  )}
                </div>
                <div className="text-right">
                  <div className="text-xs font-semibold">
                    <MoneyValue amount={p.amount} currency={baseCurrency} />
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    {p.pct.toFixed(1)}%
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </Card>

      {/* Interval Delta Cards (Last Snap, 30D, 90D) + Next Milestone */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {intervals.map((interval) => {
          const attr = interval.attribution;
          return (
            <Card key={interval.label} className="p-4 flex flex-col justify-between space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {interval.label}
                </span>
                {interval.anchorDate && (
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    {interval.isExactWindow ? `vs ${interval.anchorDate}` : `since ${interval.anchorDate}`}
                  </span>
                )}
              </div>

              {attr ? (
                <>
                  <div>
                    <div
                      className={cn(
                        'text-lg font-semibold',
                        attr.totalNetWorthDelta >= 0
                          ? 'text-[var(--positive)]'
                          : 'text-[var(--negative)]'
                      )}
                    >
                      <MoneyValue
                        amount={attr.totalNetWorthDelta}
                        currency={baseCurrency}
                        signed
                      />
                    </div>
                    {attr.totalDeltaPct !== null && (
                      <div className="text-xs text-[var(--text-secondary)] tabular-nums mt-0.5">
                        {attr.totalDeltaPct >= 0 ? '+' : ''}
                        {attr.totalDeltaPct.toFixed(2)}%
                      </div>
                    )}
                  </div>
                  <AttributionBadges
                    realGrowth={attr.realGrowth}
                    fxImpact={attr.fxImpact}
                    currency={baseCurrency}
                  />
                </>
              ) : (
                <div className="text-xs text-[var(--text-muted)] py-3">
                  Log at least 2 snapshots to compare intervals
                </div>
              )}
            </Card>
          );
        })}

        {/* Next Milestone Progress Card */}
        <Card className="p-4 flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5">
              <Target className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
              <span>Next Milestone</span>
            </span>
            <Link
              to="/milestones"
              className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-0.5"
            >
              <span>All</span>
              <ArrowUpRight className="w-3 h-3" />
            </Link>
          </div>

          {nextMilestone ? (
            (() => {
              const nwInMilestoneCur = convertCurrency(
                totalNW,
                baseCurrency,
                nextMilestone.currency,
                null,
                fx.rates
              );
              const pct =
                nextMilestone.targetAmount > 0
                  ? Math.min(100, Math.max(0, (nwInMilestoneCur / nextMilestone.targetAmount) * 100))
                  : 100;
              const remaining = Math.max(0, nextMilestone.targetAmount - nwInMilestoneCur);
              return (
                <>
                  <div>
                    <div className="text-sm font-semibold truncate" title={nextMilestone.title}>
                      {nextMilestone.title}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] mt-0.5 flex flex-wrap items-center justify-between gap-1">
                      <span>
                        Target:{' '}
                        <MoneyValue
                          amount={nextMilestone.targetAmount}
                          currency={nextMilestone.currency}
                          decimals={0}
                        />
                      </span>
                      {remaining > 0.01 && nextMilestoneProjection?.projectedDate && (
                        <span className="text-[11px] text-[var(--accent-primary)] font-medium tabular-nums">
                          ETA {formatDisplayDate(nextMilestoneProjection.projectedDate, 'monthYear')}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {pct.toFixed(1)}%
                      </span>
                      <span>
                        <MoneyValue
                          amount={remaining}
                          currency={nextMilestone.currency}
                          compact
                        />{' '}
                        to go
                      </span>
                    </div>
                  </div>
                </>
              );
            })()
          ) : (
            <div className="py-2 space-y-2">
              <p className="text-xs text-[var(--text-muted)]">
                {milestones.length > 0
                  ? 'All milestones accomplished!'
                  : 'No active wealth milestones yet.'}
              </p>
              <Button size="sm" variant="secondary" onClick={() => navigate('/milestones')}>
                Set Goal
              </Button>
            </div>
          )}
        </Card>
      </div>

      {/* Wealth ↔ Spending Reconciliation Bridge (Read-Only Cross-Wealth Intelligence) */}
      <WealthSpendingBridgeCard
        snapshots={sortedSnapshots}
        accounts={accounts}
        pkoTransactions={pkoTransactions}
        baseCurrency={baseCurrency}
        latestRates={fx.rates}
        showExpensesLink
      />

      {/* Current Account Balances + Recent Snapshots */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card className="lg:col-span-2 p-0 overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wallet className="w-4 h-4 text-[var(--text-secondary)]" />
              <h2 className="text-sm font-semibold">Current Account Balances</h2>
            </div>

            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              {(['all', 'liquid', 'investment', 'blocked'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPillarFilter(key)}
                  className={cn(
                    'px-2.5 py-1 text-[11px] font-medium rounded-md capitalize cursor-pointer transition-colors',
                    pillarFilter === key
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {key}
                </button>
              ))}
            </div>
          </div>

          {accountRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--text-muted)]">
              No active accounts in this pillar.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                    <th className="py-2.5 pl-5 pr-3 font-medium">Account</th>
                    <th className="py-2.5 px-3 font-medium">Pillar</th>
                    <th className="py-2.5 px-3 font-medium text-right">Native</th>
                    <th className="py-2.5 px-3 font-medium text-right">{baseCurrency}</th>
                    <th className="py-2.5 pl-3 pr-5 font-medium text-right">Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] text-xs">
                  {accountRows.map((row) => (
                    <tr
                      key={row.account.id}
                      className="hover:bg-[var(--bg-elevated)]/50 transition-colors"
                    >
                      <td className="py-3 pl-5 pr-3">
                        <div className="flex items-center gap-2.5">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: row.account.color }}
                          />
                          <div>
                            <div className="font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                              <span>{row.account.name}</span>
                              {row.unchangedDays >= 1 && (
                                <span
                                  className={cn(
                                    'inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[10px] font-medium tabular-nums',
                                    row.unchangedDays >= 14
                                      ? 'bg-amber-500/15 text-amber-400'
                                      : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                                  )}
                                  title={`Balance unchanged for ${row.unchangedDays} days`}
                                >
                                  <Clock className="w-2.5 h-2.5" />
                                  Unchanged {row.unchangedDays}d
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] capitalize">
                              {row.account.type} · {row.account.currency}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <PillarBadge pillar={row.account.pillar} />
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-[var(--text-secondary)]">
                        <MoneyValue amount={row.nativeBalance} currency={row.account.currency} />
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num font-semibold">
                        <MoneyValue amount={row.baseBalance} currency={baseCurrency} />
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right text-[var(--text-muted)] tabular-nums">
                        {row.sharePct.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {/* Recent Snapshots Panel */}
        <Card className="p-0 overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[var(--text-secondary)]" />
              <h2 className="text-sm font-semibold">Recent Snapshots</h2>
            </div>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              {sortedSnapshots.length} total
            </span>
          </div>

          {sortedSnapshots.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--text-muted)]">
              No snapshots recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] max-h-[460px] overflow-y-auto">
              {[...sortedSnapshots]
                .reverse()
                .slice(0, 12)
                .map((snap) => {
                  const val = computeSnapshotValuation(snap, accounts, baseCurrency, fx.rates);
                  return (
                    <button
                      key={snap.id}
                      type="button"
                      onClick={() => openSnapshotDrawer(snap)}
                      className="w-full px-5 py-3 text-left hover:bg-[var(--bg-elevated)]/60 transition-colors flex items-start justify-between gap-3 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2">
                          <span>{formatDisplayDate(snap.date)}</span>
                          <span className="text-[10px] font-mono-num text-[var(--text-muted)]">
                            {snap.date}
                          </span>
                        </div>
                        {snap.note ? (
                          <p className="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                            {snap.note}
                          </p>
                        ) : (
                          <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                            {Object.keys(snap.balances).length} accounts logged
                          </p>
                        )}
                      </div>
                      <div className="text-xs font-mono-num font-semibold shrink-0">
                        <MoneyValue amount={val.netWorth} currency={baseCurrency} />
                      </div>
                    </button>
                  );
                })}
            </div>
          )}
        </Card>
      </div>

      {/* Snapshot Inspector Drawer */}
      <Drawer
        open={Boolean(selectedSnapshot)}
        onClose={() => setSelectedSnapshotId(null)}
        title={selectedSnapshot ? `Snapshot · ${formatDisplayDate(selectedSnapshot.date)}` : 'Snapshot'}
        subtitle={selectedSnapshot?.date}
      >
        {selectedSnapshot && (
          <div className="space-y-5">
            {(() => {
              const snapVal = computeSnapshotValuation(
                selectedSnapshot,
                accounts,
                baseCurrency,
                fx.rates
              );
              const { rates, usedFallback } = getEffectiveFxRates(
                selectedSnapshot.fxRates,
                fx.rates
              );
              const snapIdx = sortedSnapshots.findIndex((s) => s.id === selectedSnapshot.id);
              const prevSnap = snapIdx > 0 ? sortedSnapshots[snapIdx - 1] : null;
              const snapAttribution = prevSnap
                ? computeFxAttribution(
                    prevSnap,
                    selectedSnapshot,
                    accounts,
                    baseCurrency,
                    fx.rates
                  )
                : null;
              const perAccountById = new Map(
                (snapAttribution?.perAccount ?? []).map((item) => [item.accountId, item])
              );

              return (
                <>
                  <div className="wp-panel p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-[11px] text-[var(--text-muted)] uppercase">
                          Net Worth ({baseCurrency})
                        </div>
                        <div className="text-xl font-bold mt-0.5">
                          <MoneyValue amount={snapVal.netWorth} currency={baseCurrency} />
                        </div>
                      </div>
                      {usedFallback && (
                        <Badge tone="amber">Estimated Rates</Badge>
                      )}
                    </div>

                    {prevSnap && snapAttribution && (
                      <div className="pt-2.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-[var(--text-muted)] tabular-nums">
                          vs {prevSnap.date}:{' '}
                          <strong
                            className={cn(
                              'font-mono-num',
                              snapAttribution.totalNetWorthDelta >= 0
                                ? 'text-[var(--positive)]'
                                : 'text-[var(--negative)]'
                            )}
                          >
                            <MoneyValue
                              amount={snapAttribution.totalNetWorthDelta}
                              currency={baseCurrency}
                              signed
                            />
                          </strong>
                        </span>
                        <AttributionBadges
                          realGrowth={snapAttribution.realGrowth}
                          fxImpact={snapAttribution.fxImpact}
                          currency={baseCurrency}
                        />
                      </div>
                    )}
                  </div>

                  {/* Editable Note */}
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-[var(--text-secondary)]">
                      Snapshot Note / Timeline Event
                    </label>
                    <textarea
                      rows={2}
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="Add context (e.g. Annual bonus, tax payment, apartment deposit)..."
                      className="wp-input w-full p-2.5 text-xs resize-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => navigate(`/update?date=${selectedSnapshot.date}`)}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit Balances</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={savingNote}
                        onClick={() => void handleSaveNote()}
                      >
                        {savingNote ? 'Saving...' : 'Save Note'}
                      </Button>
                    </div>
                  </div>

                  {/* Exchange Rates */}
                  <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap gap-3 px-1 tabular-nums">
                    <span>1 USD = {rates.PLN.toFixed(4)} PLN</span>
                    <span>{rates.EUR.toFixed(4)} EUR</span>
                    <span>{rates.UAH.toFixed(2)} UAH</span>
                  </div>

                  {/* Account Breakdown with Per-Account Deltas */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-secondary)]">
                        Recorded Balances
                      </span>
                      {prevSnap && (
                        <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          Changes vs {prevSnap.date}
                        </span>
                      )}
                    </div>
                    <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
                      {accounts
                        .filter((a) => selectedSnapshot.balances[a.id] !== undefined)
                        .map((acc) => {
                          const bal = selectedSnapshot.balances[acc.id] ?? 0;
                          const baseBal = convertCurrency(
                            bal,
                            acc.currency,
                            baseCurrency,
                            rates,
                            fx.rates
                          );
                          const accDelta = perAccountById.get(acc.id);
                          const hasRealDelta =
                            accDelta && Math.abs(accDelta.realGrowthBase) >= 1;
                          const hasRateDelta =
                            accDelta &&
                            acc.currency !== baseCurrency &&
                            Math.abs(accDelta.fxImpactBase) >= 1;

                          return (
                            <div
                              key={acc.id}
                              className="px-3.5 py-2.5 space-y-1 text-xs bg-[var(--bg-surface)]"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{ backgroundColor: acc.color }}
                                  />
                                  <span className="font-medium truncate">{acc.name}</span>
                                </div>
                                <div className="text-right font-mono-num shrink-0">
                                  <div className="font-semibold">
                                    <MoneyValue amount={bal} currency={acc.currency} />
                                  </div>
                                  {acc.currency !== baseCurrency && (
                                    <div className="text-[10px] text-[var(--text-muted)]">
                                      <MoneyValue amount={baseBal} currency={baseCurrency} />
                                    </div>
                                  )}
                                </div>
                              </div>

                              {(hasRealDelta || hasRateDelta) && accDelta && (
                                <div className="flex flex-wrap items-center justify-end gap-2 text-[10px] font-mono-num pt-0.5">
                                  {hasRealDelta && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/12 text-[#10b981]">
                                      Real{' '}
                                      <MoneyValue
                                        amount={accDelta.realGrowthBase}
                                        currency={baseCurrency}
                                        signed
                                        compact
                                      />
                                    </span>
                                  )}
                                  {hasRateDelta && (
                                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/12 text-[#22d3ee]">
                                      Rates{' '}
                                      <MoneyValue
                                        amount={accDelta.fxImpactBase}
                                        currency={baseCurrency}
                                        signed
                                        compact
                                      />
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[var(--border-subtle)] flex justify-end">
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => void handleDeleteSnapshot()}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Snapshot</span>
                    </Button>
                  </div>
                </>
              );
            })()}
          </div>
        )}
      </Drawer>
    </div>
  );
}
