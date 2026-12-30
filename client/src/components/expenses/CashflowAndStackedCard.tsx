import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Layers } from 'lucide-react';
import { formatMoney } from '@shared/fx';
import {
  CATEGORY_COLORS,
  getEffectiveTxDate,
  type ExpenseDateBasis,
} from '@shared/pko';
import { computeCategoryStackedMonthlySeries } from '@shared/spendingIntelligence';
import type { Currency, ExpenseCategory, PkoTransaction } from '@shared/schemas';
import { useWealth } from '../../context/WealthContext';
import { cn } from '../../lib/utils';
import { Card } from '../ui/primitives';

interface CashflowAndStackedCardProps {
  allTransactions: readonly PkoTransaction[];
  periodTransactions: readonly PkoTransaction[];
  onSelectMonth: (monthKey: string) => void;
  onSelectCategoryFilter?: (category: ExpenseCategory) => void;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  dateBasis?: ExpenseDateBasis;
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
  const [hiddenCategories, setHiddenCategories] = useState<Set<ExpenseCategory>>(
    new Set()
  );

  // If current period spans >= 2 months, use periodTransactions;
  // otherwise use allTransactions (last 12 active months) so month-over-month category evolution is always visible.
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

  const monthlyAvgDisplay = useMemo(() => {
    if (stackedChartRows.length === 0) return null;
    const sum = stackedChartRows.reduce(
      (acc, row) => acc + Number(row.totalDisplay ?? 0),
      0
    );
    return Number((sum / stackedChartRows.length).toFixed(2));
  }, [stackedChartRows]);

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

  if (allTransactions.length === 0 || stackedChartRows.length === 0) return null;

  return (
    <Card className="p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--accent-primary)]" />
            <h2 className="text-sm font-semibold">Monthly Spending by Category</h2>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Month-over-month category spending evolution (refunds &amp; bill splits netted) · Click any bar to inspect month
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {monthlyAvgDisplay !== null && (
            <span className="text-xs text-[var(--text-secondary)] tabular-nums">
              {stackedChartRows.length}m avg:{' '}
              <strong className="font-semibold text-[var(--text-primary)]">
                {fmt(monthlyAvgDisplay)}/mo
              </strong>
            </span>
          )}

          {hiddenCategories.size > 0 && (
            <button
              type="button"
              onClick={() => setHiddenCategories(new Set())}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--bg-elevated)] hover:bg-[var(--bg-elevated)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] transition-colors cursor-pointer"
            >
              Show all categories
            </button>
          )}
        </div>
      </div>

      {/* Category Toggle Pills */}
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

      {/* Chart Canvas */}
      <div className="h-[245px] w-full">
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
      </div>
    </Card>
  );
}
