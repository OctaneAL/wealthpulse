import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowUpDown, Layers } from 'lucide-react';
import { formatMoney } from '@shared/fx';
import {
  CATEGORY_COLORS,
  getEffectiveTxDate,
  type ExpenseDateBasis,
} from '@shared/pko';
import {
  computeCategoryStackedMonthlySeries,
  computeMonthlyCashflowAndSavingsSeries,
} from '@shared/spendingIntelligence';
import type { Currency, ExpenseCategory, PkoTransaction } from '@shared/schemas';
import { useWealth } from '../../context/WealthContext';
import { cn } from '../../lib/utils';
import { Card } from '../ui/primitives';

type MonthlyTrendChartMode = 'category' | 'cashflow';

interface CashflowAndStackedCardProps {
  allTransactions: readonly PkoTransaction[];
  periodTransactions: readonly PkoTransaction[];
  onSelectMonth: (monthKey: string) => void;
  onSelectCategoryFilter?: (category: ExpenseCategory) => void;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  dateBasis?: ExpenseDateBasis;
}

interface CashflowChartRow {
  monthKey: string;
  monthLabel: string;
  shortLabel: string;
  incomeDisplay: number;
  spendingDisplay: number;
  offsetDisplay: number;
  netSavedDisplay: number;
  savingsRatePct: number | null;
  savingsRateClampedPct: number | null;
}

export function CashflowAndStackedCard({
  allTransactions,
  periodTransactions,
  onSelectMonth,
  onSelectCategoryFilter,
  displayCurrency,
  toDisplayAmount,
  dateBasis = 'purchase',
}: CashflowAndStackedCardProps) {
  const { privacyBlur } = useWealth();
  const [chartMode, setChartMode] = useState<MonthlyTrendChartMode>('category');
  const [hiddenCategories, setHiddenCategories] = useState<Set<ExpenseCategory>>(
    new Set()
  );

  // If current period spans >= 2 months, use periodTransactions;
  // otherwise use allTransactions (last 12 active months) so month-over-month trends are always visible.
  const stackedSourceTxs = useMemo(() => {
    const distinctPeriodMonths = new Set(
      periodTransactions.map((t) => getEffectiveTxDate(t, dateBasis).slice(0, 7))
    );
    return distinctPeriodMonths.size >= 2 ? periodTransactions : allTransactions;
  }, [allTransactions, dateBasis, periodTransactions]);

  const stackedSeries = useMemo(
    () => computeCategoryStackedMonthlySeries(stackedSourceTxs, { dateBasis }),
    [dateBasis, stackedSourceTxs]
  );

  const cashflowSeries = useMemo(
    () => computeMonthlyCashflowAndSavingsSeries(stackedSourceTxs, { dateBasis }),
    [dateBasis, stackedSourceTxs]
  );

  const stackedChartRows = useMemo(() => {
    const recentRows = stackedSeries.rows.slice(-12);
    return recentRows.map((row) => {
      const item: Record<string, string | number> = {
        monthKey: row.monthKey,
        monthLabel: row.monthLabel,
        shortLabel: row.shortLabel,
        totalDisplay: Number(toDisplayAmount(row.totalNetSpendingPln).toFixed(2)),
      };
      for (const cat of stackedSeries.activeCategories) {
        item[cat] = hiddenCategories.has(cat)
          ? 0
          : Number(toDisplayAmount(row.byCategoryPln[cat] ?? 0).toFixed(2));
      }
      return item;
    });
  }, [hiddenCategories, stackedSeries, toDisplayAmount]);

  const cashflowChartRows = useMemo<CashflowChartRow[]>(() => {
    const recentRows = cashflowSeries.slice(-12);
    return recentRows.map((row) => ({
      monthKey: row.monthKey,
      monthLabel: row.monthLabel,
      shortLabel: row.shortLabel,
      incomeDisplay: Number(toDisplayAmount(row.realIncomePln).toFixed(2)),
      spendingDisplay: Number(toDisplayAmount(row.realNetSpendingPln).toFixed(2)),
      offsetDisplay: Number(toDisplayAmount(row.offsetTotalPln).toFixed(2)),
      netSavedDisplay: Number(toDisplayAmount(row.netCashflowPln).toFixed(2)),
      savingsRatePct: row.savingsRatePct,
      savingsRateClampedPct: row.savingsRateClampedPct,
    }));
  }, [cashflowSeries, toDisplayAmount]);

  const cashflowSummary = useMemo(() => {
    let totalIncome = 0;
    let totalSpending = 0;
    for (const row of cashflowChartRows) {
      totalIncome += row.incomeDisplay;
      totalSpending += row.spendingDisplay;
    }
    const netSaved = Number((totalIncome - totalSpending).toFixed(2));
    const overallSavingsRatePct =
      totalIncome > 0.005
        ? Number((((totalIncome - totalSpending) / totalIncome) * 100).toFixed(1))
        : null;
    return {
      totalIncome,
      totalSpending,
      netSaved,
      overallSavingsRatePct,
    };
  }, [cashflowChartRows]);

  const lastVisibleCategory = useMemo(() => {
    for (let i = stackedSeries.activeCategories.length - 1; i >= 0; i--) {
      const cat = stackedSeries.activeCategories[i];
      if (!hiddenCategories.has(cat)) return cat;
    }
    return null;
  }, [hiddenCategories, stackedSeries.activeCategories]);

  const toggleCategoryVisibility = (cat: ExpenseCategory) => {
    setHiddenCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const fmt = (n: number, opts?: { signed?: boolean; compact?: boolean }) =>
    privacyBlur ? '•••' : formatMoney(n, displayCurrency, opts);

  if (
    allTransactions.length === 0 ||
    (stackedChartRows.length === 0 && cashflowChartRows.length === 0)
  ) {
    return null;
  }

  return (
    <Card className="p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {chartMode === 'category' ? (
              <Layers className="w-4 h-4 text-[var(--accent-primary)]" />
            ) : (
              <ArrowUpDown className="w-4 h-4 text-emerald-500" />
            )}
            <h2 className="text-sm font-semibold">
              {chartMode === 'category'
                ? 'Monthly Spending by Category'
                : 'Monthly Income vs. Spending & Savings Rate'}
            </h2>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            {chartMode === 'category'
              ? 'Month-over-month category spending evolution (refunds & bill splits netted) · Click any bar to inspect month'
              : 'Monthly income vs. net spending with your savings rate % · Click any month to inspect'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {chartMode === 'category' && hiddenCategories.size > 0 && (
            <button
              type="button"
              onClick={() => setHiddenCategories(new Set())}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--bg-elevated)] hover:bg-[var(--bg-elevated)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] transition-colors cursor-pointer"
            >
              Show all categories
            </button>
          )}

          <div
            className="inline-flex items-center rounded-lg bg-[var(--bg-elevated)] p-0.5 border border-[var(--border-subtle)] text-[11px]"
            role="tablist"
            aria-label="Monthly trend chart mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={chartMode === 'category'}
              onClick={() => setChartMode('category')}
              className={cn(
                'px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer',
                chartMode === 'category'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              By Category
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={chartMode === 'cashflow'}
              onClick={() => setChartMode('cashflow')}
              className={cn(
                'px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer',
                chartMode === 'cashflow'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              Income vs. Spending
            </button>
          </div>
        </div>
      </div>

      {/* Mode Sub-header: Category Toggle Pills OR Cashflow Legend & Summary */}
      {chartMode === 'category' ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {stackedSeries.activeCategories.map((cat) => {
            const isHidden = hiddenCategories.has(cat);
            return (
              <button
                key={cat}
                type="button"
                onClick={() => toggleCategoryVisibility(cat)}
                onDoubleClick={() => onSelectCategoryFilter?.(cat)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] border transition-opacity cursor-pointer',
                  isHidden
                    ? 'opacity-40 bg-transparent text-[var(--text-muted)] border-[var(--border-subtle)]'
                    : 'bg-[var(--bg-elevated)]/65 text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)]'
                )}
                title="Click to toggle series · Double-click to filter ledger"
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: CATEGORY_COLORS[cat] }}
                />
                <span>{cat}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
          <div className="flex flex-wrap items-center gap-3 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" />
              <span>Income</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-orange-500" />
              <span>Net Spending</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 rounded-full bg-sky-400" />
              <span>Savings Rate %</span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[var(--text-secondary)]">
            <span>
              Net saved ({cashflowChartRows.length}m):{' '}
              <strong
                className={cn(
                  'font-semibold',
                  cashflowSummary.netSaved >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                )}
              >
                {fmt(cashflowSummary.netSaved, { signed: true })}
              </strong>
            </span>
            {cashflowSummary.overallSavingsRatePct !== null && (
              <span>
                Avg savings rate:{' '}
                <strong className="font-semibold text-[var(--text-primary)]">
                  {privacyBlur
                    ? '••%'
                    : `${cashflowSummary.overallSavingsRatePct > 0 ? '+' : ''}${cashflowSummary.overallSavingsRatePct.toFixed(1)}%`}
                </strong>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Chart Canvas */}
      <div className="h-[245px] w-full">
        {chartMode === 'category' ? (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={stackedChartRows}
              margin={{ top: 8, right: 12, left: 2, bottom: 2 }}
              onClick={(state) => {
                const idx = state?.activeTooltipIndex;
                if (typeof idx === 'number' && stackedChartRows[idx]) {
                  const mKey = String(stackedChartRows[idx].monthKey);
                  onSelectMonth(mKey);
                }
              }}
              className="cursor-pointer"
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke="var(--border-subtle)"
              />
              <XAxis
                dataKey="shortLabel"
                tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                width={68}
                tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(val: number) => fmt(val, { compact: true })}
              />
              <Tooltip
                cursor={{ fill: 'var(--bg-elevated)', opacity: 0.45 }}
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const row = payload[0]?.payload as
                    | Record<string, string | number>
                    | undefined;
                  if (!row) return null;

                  const nonZeroCats = stackedSeries.activeCategories
                    .filter((cat) => !hiddenCategories.has(cat) && Number(row[cat] ?? 0) > 0)
                    .sort((a, b) => Number(row[b] ?? 0) - Number(row[a] ?? 0));

                  const visibleTotal = nonZeroCats.reduce(
                    (s, cat) => s + Number(row[cat] ?? 0),
                    0
                  );

                  return (
                    <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl border border-[var(--border-strong)] tabular-nums min-w-[215px]">
                      <div className="font-semibold text-[var(--text-primary)] pb-1 border-b border-[var(--border-subtle)] flex items-center justify-between gap-4">
                        <span>{String(row.monthLabel)}</span>
                        <span>{fmt(visibleTotal)}</span>
                      </div>
                      <div className="space-y-1 max-h-48 overflow-y-auto">
                        {nonZeroCats.map((cat) => (
                          <div
                            key={cat}
                            className="flex items-center justify-between gap-3 text-[11px]"
                          >
                            <span className="flex items-center gap-1.5 text-[var(--text-secondary)] truncate">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: CATEGORY_COLORS[cat] }}
                              />
                              <span className="truncate">{cat}</span>
                            </span>
                            <span className="font-medium text-[var(--text-primary)]">
                              {fmt(Number(row[cat] ?? 0))}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }}
              />
              {stackedSeries.activeCategories.map((cat) => (
                <Bar
                  key={cat}
                  dataKey={cat}
                  stackId="catStack"
                  fill={CATEGORY_COLORS[cat]}
                  maxBarSize={42}
                  radius={cat === lastVisibleCategory ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={cashflowChartRows}
              margin={{ top: 8, right: 6, left: 2, bottom: 2 }}
              onClick={(state) => {
                const idx = state?.activeTooltipIndex;
                if (typeof idx === 'number' && cashflowChartRows[idx]) {
                  onSelectMonth(cashflowChartRows[idx].monthKey);
                }
              }}
              className="cursor-pointer"
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke="var(--border-subtle)"
              />
              <XAxis
                dataKey="shortLabel"
                tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                yAxisId="money"
                width={68}
                tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(val: number) => fmt(val, { compact: true })}
              />
              <YAxis
                yAxisId="pct"
                orientation="right"
                width={44}
                domain={[-100, 100]}
                ticks={[-100, -50, 0, 50, 100]}
                tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(val: number) => (privacyBlur ? '••' : `${val}%`)}
              />
              <ReferenceLine
                yAxisId="pct"
                y={0}
                stroke="var(--border-subtle)"
                strokeDasharray="2 2"
              />
              <Tooltip
                cursor={{ fill: 'var(--bg-elevated)', opacity: 0.45 }}
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const row = payload[0]?.payload as CashflowChartRow | undefined;
                  if (!row) return null;

                  return (
                    <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl border border-[var(--border-strong)] tabular-nums min-w-[225px]">
                      <div className="font-semibold text-[var(--text-primary)] pb-1 border-b border-[var(--border-subtle)] flex items-center justify-between gap-4">
                        <span>{row.monthLabel}</span>
                        {row.savingsRatePct !== null && (
                          <span
                            className={cn(
                              'text-[11px] font-semibold',
                              row.savingsRatePct >= 0
                                ? 'text-sky-500 dark:text-sky-400'
                                : 'text-rose-500 dark:text-rose-400'
                            )}
                          >
                            {privacyBlur
                              ? '••%'
                              : `${row.savingsRatePct > 0 ? '+' : ''}${row.savingsRatePct.toFixed(1)}% saved`}
                          </span>
                        )}
                      </div>

                      <div className="space-y-1 text-[11px]">
                        <div className="flex items-center justify-between gap-3">
                          <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <span className="w-2 h-2 rounded-xs bg-emerald-500" />
                            <span>Income</span>
                          </span>
                          <span className="font-medium text-[var(--text-primary)]">
                            {fmt(row.incomeDisplay)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-3">
                          <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <span className="w-2 h-2 rounded-xs bg-orange-500" />
                            <span>Net Spending</span>
                          </span>
                          <span className="font-medium text-[var(--text-primary)]">
                            {fmt(row.spendingDisplay)}
                          </span>
                        </div>

                        {row.offsetDisplay > 0.005 && (
                          <div className="flex items-center justify-between gap-3 text-[10px] text-[var(--text-muted)] pl-3.5">
                            <span>Refunds &amp; splits netted</span>
                            <span>−{fmt(row.offsetDisplay)}</span>
                          </div>
                        )}

                        <div className="pt-1 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3">
                          <span className="text-[var(--text-secondary)]">Net Saved</span>
                          <span
                            className={cn(
                              'font-semibold',
                              row.netSavedDisplay >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            )}
                          >
                            {fmt(row.netSavedDisplay, { signed: true })}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                }}
              />
              <Bar
                yAxisId="money"
                dataKey="incomeDisplay"
                fill="#10b981"
                maxBarSize={22}
                radius={[3, 3, 0, 0]}
                isAnimationActive={false}
              />
              <Bar
                yAxisId="money"
                dataKey="spendingDisplay"
                fill="#f97316"
                maxBarSize={22}
                radius={[3, 3, 0, 0]}
                isAnimationActive={false}
              />
              <Line
                yAxisId="pct"
                type="monotone"
                dataKey="savingsRateClampedPct"
                stroke="#38bdf8"
                strokeWidth={2}
                dot={{ r: 3, fill: '#38bdf8', strokeWidth: 0 }}
                activeDot={{ r: 4.5, fill: '#38bdf8' }}
                connectNulls
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  );
}

