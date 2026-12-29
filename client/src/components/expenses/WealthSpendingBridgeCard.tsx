import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeftRight, ArrowUpRight, Clock, Scale, TrendingUp } from 'lucide-react';
import { extractAvailableExpensePeriods } from '@shared/expenseAnalytics';
import { computeWealthSpendingBridge } from '@shared/wealthBridges';
import type {
  Account,
  Currency,
  FxRates,
  PkoTransaction,
  Snapshot,
} from '@shared/schemas';
import { cn } from '../../lib/utils';
import { Badge, Card, MoneyValue } from '../ui/primitives';

interface WealthSpendingBridgeCardProps {
  snapshots: readonly Snapshot[];
  accounts: readonly Account[];
  pkoTransactions: readonly PkoTransaction[];
  baseCurrency: Currency;
  latestRates: FxRates;
  /**
   * Optional controlled monthKey (`'YYYY-MM'`). When omitted (e.g. on OverviewPage),
   * defaults to the latest month that has PKO transactions and lets the user switch months.
   */
  controlledMonthKey?: string | null;
  showExpensesLink?: boolean;
}

export function WealthSpendingBridgeCard({
  snapshots,
  accounts,
  pkoTransactions,
  baseCurrency,
  latestRates,
  controlledMonthKey,
  showExpensesLink = false,
}: WealthSpendingBridgeCardProps) {
  const availablePeriods = useMemo(
    () => extractAvailableExpensePeriods(pkoTransactions),
    [pkoTransactions]
  );

  const defaultMonthKey =
    availablePeriods.months[availablePeriods.months.length - 1]?.key ??
    new Date().toISOString().slice(0, 7);

  const [localMonthKey, setLocalMonthKey] = useState<string | null>(null);

  const effectiveMonthKey = useMemo(() => {
    if (
      controlledMonthKey &&
      availablePeriods.months.some((m) => m.key === controlledMonthKey)
    ) {
      return controlledMonthKey;
    }
    if (
      localMonthKey &&
      availablePeriods.months.some((m) => m.key === localMonthKey)
    ) {
      return localMonthKey;
    }
    return defaultMonthKey;
  }, [availablePeriods.months, controlledMonthKey, defaultMonthKey, localMonthKey]);

  const bridge = useMemo(
    () =>
      computeWealthSpendingBridge({
        monthKey: effectiveMonthKey,
        snapshots,
        accounts,
        pkoTransactions,
        baseCurrency,
        latestRates,
      }),
    [accounts, baseCurrency, effectiveMonthKey, latestRates, pkoTransactions, snapshots]
  );

  const showInternalMonthSelect =
    !controlledMonthKey && availablePeriods.months.length > 1;

  return (
    <Card className="p-5 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Scale className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="text-sm font-semibold">
            Wealth ↔ Spending Reconciliation · {bridge.monthLabel}
          </h2>
          <Badge tone="neutral">4-Way Bridge</Badge>
          {bridge.available && (
            <span className="text-xs text-[var(--text-secondary)] tabular-nums">
              Real NW Growth:{' '}
              <strong
                className={cn(
                  'font-mono-num',
                  bridge.realNetWorthGrowthBase >= 0
                    ? 'text-[var(--positive)]'
                    : 'text-[var(--negative)]'
                )}
              >
                <MoneyValue
                  amount={bridge.realNetWorthGrowthBase}
                  currency={baseCurrency}
                  signed
                />
              </strong>{' '}
              <span className="text-[11px] text-[var(--text-muted)]">
                ({bridge.startSnapshotDate} → {bridge.endSnapshotDate} · FX:{' '}
                <MoneyValue
                  amount={bridge.fxImpactBase}
                  currency={baseCurrency}
                  signed
                  compact
                />
                )
              </span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {showInternalMonthSelect && (
            <select
              aria-label="Select reconciliation month"
              value={effectiveMonthKey}
              onChange={(e) => setLocalMonthKey(e.target.value)}
              className="wp-input h-7.5 px-2 text-xs"
            >
              {[...availablePeriods.months].reverse().map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </select>
          )}

          {showExpensesLink && (
            <Link
              to="/expenses"
              className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-0.5"
            >
              <span>Expenses</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          )}
        </div>
      </div>

      {!bridge.available ? (
        <div className="wp-panel px-4 py-3 text-xs text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2">
          <span>{bridge.unavailableReason}</span>
          {pkoTransactions.length === 0 && showExpensesLink && (
            <Link
              to="/expenses"
              className="text-[var(--accent-primary)] font-medium hover:underline"
            >
              Connect PKO →
            </Link>
          )}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* 1. PKO Net Cashflow */}
            <div className="wp-panel p-3.5 space-y-1">
              <div className="text-[11px] text-[var(--text-secondary)] flex items-center justify-between">
                <span>PKO Net Cashflow</span>
                <span className="text-[10px] text-[var(--text-muted)]">Income − Spend</span>
              </div>
              <div
                className={cn(
                  'text-lg font-bold font-mono-num',
                  bridge.pkoNetCashflowBase >= 0
                    ? 'text-[var(--positive)]'
                    : 'text-[var(--negative)]'
                )}
              >
                <MoneyValue
                  amount={bridge.pkoNetCashflowBase}
                  currency={baseCurrency}
                  signed
                />
              </div>
              <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                +<MoneyValue amount={bridge.pkoRealIncomeBase} currency={baseCurrency} compact />{' '}
                in · −
                <MoneyValue
                  amount={bridge.pkoRealNetSpendingBase}
                  currency={baseCurrency}
                  compact
                />{' '}
                out
              </div>
            </div>

            {/* 2. PKO Net Transfers Out */}
            <div className="wp-panel p-3.5 space-y-1">
              <div className="text-[11px] text-[var(--text-secondary)] flex items-center justify-between">
                <span>PKO Net Transfers Out</span>
                <ArrowLeftRight className="w-3 h-3 text-[var(--text-muted)]" />
              </div>
              <div className="text-lg font-bold font-mono-num text-[var(--text-primary)]">
                <MoneyValue
                  amount={bridge.pkoNetTransfersOutBase}
                  currency={baseCurrency}
                  signed
                />
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">
                Moved to brokers / own accounts
              </div>
            </div>

            {/* 3. Timing / Card Holds */}
            <div className="wp-panel p-3.5 space-y-1">
              <div className="text-[11px] text-[var(--text-secondary)] flex items-center justify-between">
                <span>Timing / Card Holds</span>
                <Clock className="w-3 h-3 text-[var(--text-muted)]" />
              </div>
              {bridge.pkoTimingOrHoldDriftBase !== null ? (
                <>
                  <div
                    className={cn(
                      'text-lg font-bold font-mono-num',
                      Math.abs(bridge.pkoTimingOrHoldDriftBase) < 1
                        ? 'text-[var(--text-secondary)]'
                        : bridge.pkoTimingOrHoldDriftBase > 0
                          ? 'text-[#38bdf8]'
                          : 'text-amber-400'
                    )}
                  >
                    <MoneyValue
                      amount={bridge.pkoTimingOrHoldDriftBase}
                      currency={baseCurrency}
                      signed
                    />
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    PKO balance vs booked statement
                  </div>
                </>
              ) : (
                <>
                  <div className="text-sm font-semibold text-[var(--text-muted)] pt-1">
                    Not Linked
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Tag PKO account in Settings to isolate holds
                  </div>
                </>
              )}
            </div>

            {/* 4. External & Market Growth */}
            <div className="wp-panel p-3.5 space-y-1">
              <div className="text-[11px] text-[var(--text-secondary)] flex items-center justify-between">
                <span>External &amp; Market Growth</span>
                <TrendingUp className="w-3 h-3 text-[var(--text-muted)]" />
              </div>
              <div
                className={cn(
                  'text-lg font-bold font-mono-num',
                  bridge.externalAndMarketDeltaBase >= 0
                    ? 'text-[#38bdf8]'
                    : 'text-amber-400'
                )}
              >
                <MoneyValue
                  amount={bridge.externalAndMarketDeltaBase}
                  currency={baseCurrency}
                  signed
                />
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">
                Investments &amp; non-PKO accounts
              </div>
            </div>
          </div>

          <div className="text-xs text-[var(--text-secondary)] bg-[var(--bg-elevated)]/45 px-3.5 py-2.5 rounded-xl border border-[var(--border-subtle)]">
            {bridge.explanation}
          </div>
        </>
      )}
    </Card>
  );
}
