import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, Layers } from 'lucide-react';
import { formatMoney } from '@shared/fx';
import {
  CATEGORY_COLORS,
  computeExpenseTimelineBuckets,
  type ExpenseTimelineGranularity,
  type ExpenseTimelineMode,
} from '@shared/pko';
import {
  computeAdaptiveCashflowTrend,
  computeCategoryStackedMonthlySeries,
} from '@shared/spendingIntelligence';
import type { Currency, ExpenseCategory, PkoTransaction } from '@shared/schemas';
import { useWealth } from '../../context/WealthContext';
import { cn } from '../../lib/utils';
import { Card } from '../ui/primitives';

type ChartVisualMode = 'cashflow' | 'category_stacked';
type CashflowGroupingOption = 'adaptive' | ExpenseTimelineGranularity;

interface CashflowAndStackedCardProps {
  allTransactions: readonly PkoTransaction[];
  periodTransactions: readonly PkoTransaction[];
  dateFrom: string | null;
  dateTo: string | null;
  timelineMode: ExpenseTimelineMode;
  activePeriodKey: string | null;
  chartGranularity: ExpenseTimelineGranularity;
  onSelectTimelineBucket: (
    granularity: ExpenseTimelineGranularity,
    bucketKey: string
  ) => void;
  onSelectDayFilter?: (date: string) => void;
  onSelectCategoryFilter?: (category: ExpenseCategory) => void;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
}

export function CashflowAndStackedCard({
  allTransactions,
  periodTransactions,
  dateFrom,
  dateTo,
  timelineMode,
  activePeriodKey,
  chartGranularity,
  onSelectTimelineBucket,
  onSelectDayFilter,
  onSelectCategoryFilter,
  displayCurrency,
  toDisplayAmount,
}: CashflowAndStackedCardProps) {
  const { privacyBlur } = useWealth();
  const [visualMode, setVisualMode] = useState<ChartVisualMode>('cashflow');
  const [grouping, setGrouping] = useState<CashflowGroupingOption>('adaptive');
  const [hiddenCategories, setHiddenCategories] = useState<Set<ExpenseCategory>>(
    new Set()
  );

  // Adaptive series: daily bars when selected period <= 35d, monthly bars when > 35d
  const adaptiveSeries = useMemo(
    () => computeAdaptiveCashflowTrend(periodTransactions, dateFrom, dateTo),
    [dateFrom, dateTo, periodTransactions]
  );

  // Full-history period buckets (Per Month / Per Quarter / Per Year) when user toggles explicit grouping
  const explicitBuckets = useMemo(() => {
    const gran = grouping === 'adaptive' ? chartGranularity : grouping;
    return computeExpenseTimelineBuckets(allTransactions, gran);
  }, [allTransactions, chartGranularity, grouping]);

  const effectiveCashflowData = useMemo(() => {
    if (grouping === 'adaptive') {
      return adaptiveSeries.points.map((pt) => ({
        key: pt.key,
        label: pt.label,
        shortLabel: pt.shortLabel,
        granularity: pt.granularity as 'day' | 'month' | 'quarter' | 'year',
        incomeDisplay: Number(toDisplayAmount(pt.realIncomePln).toFixed(2)),
        spendingDisplay: Number(
          Math.max(0, toDisplayAmount(pt.realNetSpendingPln)).toFixed(2)
        ),
        realNetSpendingDisplay: Number(
          toDisplayAmount(pt.realNetSpendingPln).toFixed(2)
        ),
        netCashflowDisplay: Number(toDisplayAmount(pt.netCashflowPln).toFixed(2)),
        offsetDisplay: Number(toDisplayAmount(pt.offsetTotalPln).toFixed(2)),
        txCount: pt.txCount,
      }));
    }

    return explicitBuckets.map((b) => ({
      key: b.key,
      label: b.label,
      shortLabel: b.shortLabel,
      granularity: grouping as 'day' | 'month' | 'quarter' | 'year',
      incomeDisplay: Number(toDisplayAmount(b.realIncome).toFixed(2)),
      spendingDisplay: Number(
        Math.max(0, toDisplayAmount(b.realNetSpending)).toFixed(2)
      ),
      realNetSpendingDisplay: Number(toDisplayAmount(b.realNetSpending).toFixed(2)),
      netCashflowDisplay: Number(toDisplayAmount(b.netCashflow).toFixed(2)),
      offsetDisplay: Number(toDisplayAmount(b.offsetTotal).toFixed(2)),
      txCount: b.txCount,
    }));
  }, [adaptiveSeries.points, explicitBuckets, grouping, toDisplayAmount]);

  // Stacked monthly category series: if current period spans >= 2 months, use periodTransactions;
  // otherwise use allTransactions (last 12 non-empty months) so month-over-month category evolution is always visible!
  const stackedSourceTxs = useMemo(() => {
    const distinctPeriodMonths = new Set(
      periodTransactions.map((t) => t.bookingDate.slice(0, 7))
    );
    return distinctPeriodMonths.size >= 2 ? periodTransactions : allTransactions;
  }, [allTransactions, periodTransactions]);

  const stackedSeries = useMemo(
    () => computeCategoryStackedMonthlySeries(stackedSourceTxs),
    [stackedSourceTxs]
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

  if (allTransactions.length === 0) return null;

  return (
    <Card className="p-5 space-y-4">
      {/* Header & Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">
            {visualMode === 'cashflow'
              ? 'Cashflow Over Time (Income vs. Real Net Spending)'
              : 'Category Stacked Monthly Trend'}
          </h2>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            {visualMode === 'cashflow'
              ? grouping === 'adaptive'
                ? adaptiveSeries.granularity === 'day'
                  ? 'Daily bars for selected <=35d window with Net Cashflow overlay · Click any day to filter ledger'
                  : 'Monthly bars for selected window with Net Cashflow overlay · Click any month to inspect'
                : `Full synced history grouped per ${grouping} · Click any bar to jump to that ${grouping}`
              : 'Month-over-month category spending evolution (refunds & bill splits netted) · Click any bar to inspect month'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Primary Visual Mode Toggle */}
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs">
            <button
              type="button"
              onClick={() => setVisualMode('cashflow')}
              className={cn(
                'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer',
                visualMode === 'cashflow'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Income vs. Spending</span>
            </button>
            <button
              type="button"
              onClick={() => setVisualMode('category_stacked')}
              className={cn(
                'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer',
                visualMode === 'category_stacked'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Category Stacked</span>
            </button>
          </div>

          {/* Secondary Granularity Toggle when in Cashflow mode */}
          {visualMode === 'cashflow' && (
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px]">
              {(
                [
                  {
                    key: 'adaptive' as const,
                    label:
                      adaptiveSeries.granularity === 'day'
                        ? 'Daily (Window)'
                        : 'Window Months',
                  },
                  { key: 'month' as const, label: 'Per Month' },
                  { key: 'quarter' as const, label: 'Per Quarter' },
                  { key: 'year' as const, label: 'Per Year' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setGrouping(opt.key)}
                  className={cn(
                    'px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                    grouping === opt.key
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Legend */}
      {visualMode === 'cashflow' ? (
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-[#10b981]" />
            Real Income
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-[#f97316]" />
            Real Net Spending
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-[#38bdf8]" />
            Net Cashflow
          </span>
        </div>
      ) : (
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
      )}

      {/* Chart Canvas */}
      <div className="h-[245px] w-full">
        {visualMode === 'cashflow' ? (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={effectiveCashflowData}
              margin={{ top: 8, right: 12, left: 2, bottom: 2 }}
              onClick={(state) => {
                const idx = state?.activeTooltipIndex;
                if (typeof idx !== 'number' || !effectiveCashflowData[idx]) return;
                const pt = effectiveCashflowData[idx];
                if (pt.granularity === 'day') {
                  onSelectDayFilter?.(pt.key);
                } else {
                  onSelectTimelineBucket(pt.granularity, pt.key);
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
                minTickGap={18}
              />
              <YAxis
                width={68}
                tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(val: number) => fmt(val, { compact: true })}
              />
              <ReferenceLine y={0} stroke="var(--border-strong)" />
              <Tooltip
                cursor={{ fill: 'var(--bg-elevated)', opacity: 0.45 }}
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const bucket = payload[0]?.payload as
                    | (typeof effectiveCashflowData)[number]
                    | undefined;
                  if (!bucket) return null;

                  return (
                    <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl border border-[var(--border-strong)] tabular-nums min-w-[200px]">
                      <div className="font-semibold text-[var(--text-primary)] flex items-center justify-between gap-4 pb-1 border-b border-[var(--border-subtle)]">
                        <span>{bucket.label}</span>
                        <span className="text-[11px] text-[var(--text-muted)] font-normal">
                          {bucket.txCount} tx
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-[var(--text-secondary)]">Real Income:</span>
                        <span className="font-semibold text-[var(--positive)]">
                          {fmt(bucket.incomeDisplay)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-[var(--text-secondary)]">
                          Real Net Spending:
                        </span>
                        <span className="font-semibold text-[#f97316]">
                          {fmt(bucket.realNetSpendingDisplay)}
                        </span>
                      </div>
                      {bucket.offsetDisplay > 0 && (
                        <div className="flex items-center justify-between gap-4 text-[11px] text-[var(--fx-accent)]">
                          <span>Refunds &amp; Splits netted:</span>
                          <span>−{fmt(bucket.offsetDisplay)}</span>
                        </div>
                      )}
                      <div className="pt-1 border-t border-[var(--border-subtle)] flex items-center justify-between gap-4">
                        <span className="text-[var(--text-secondary)]">Net Cashflow:</span>
                        <span
                          className={cn(
                            'font-bold',
                            bucket.netCashflowDisplay >= 0
                              ? 'text-[var(--positive)]'
                              : 'text-[var(--negative)]'
                          )}
                        >
                          {fmt(bucket.netCashflowDisplay, { signed: true })}
                        </span>
                      </div>
                    </div>
                  );
                }}
              />
              <Bar
                dataKey="incomeDisplay"
                name="Real Income"
                radius={[4, 4, 0, 0]}
                maxBarSize={28}
                isAnimationActive={false}
              >
                {effectiveCashflowData.map((entry) => {
                  const isFocused =
                    grouping === 'adaptive' ||
                    timelineMode !== entry.granularity ||
                    activePeriodKey === entry.key;
                  return (
                    <Cell
                      key={`inc-${entry.key}`}
                      fill="#10b981"
                      fillOpacity={isFocused ? 0.92 : 0.35}
                    />
                  );
                })}
              </Bar>
              <Bar
                dataKey="spendingDisplay"
                name="Real Net Spending"
                radius={[4, 4, 0, 0]}
                maxBarSize={28}
                isAnimationActive={false}
              >
                {effectiveCashflowData.map((entry) => {
                  const isFocused =
                    grouping === 'adaptive' ||
                    timelineMode !== entry.granularity ||
                    activePeriodKey === entry.key;
                  return (
                    <Cell
                      key={`sp-${entry.key}`}
                      fill="#f97316"
                      fillOpacity={isFocused ? 0.92 : 0.35}
                    />
                  );
                })}
              </Bar>
              <Line
                type="monotone"
                dataKey="netCashflowDisplay"
                name="Net Cashflow"
                stroke="#38bdf8"
                strokeWidth={2}
                dot={
                  effectiveCashflowData.length <= 20
                    ? { r: 2.5, fill: '#38bdf8' }
                    : false
                }
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={stackedChartRows}
              margin={{ top: 8, right: 12, left: 2, bottom: 2 }}
              onClick={(state) => {
                const idx = state?.activeTooltipIndex;
                if (typeof idx === 'number' && stackedChartRows[idx]) {
                  const mKey = String(stackedChartRows[idx].monthKey);
                  onSelectTimelineBucket('month', mKey);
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
              {stackedSeries.activeCategories.map((cat, idx) => (
                <Bar
                  key={cat}
                  dataKey={cat}
                  stackId="catStack"
                  fill={CATEGORY_COLORS[cat]}
                  maxBarSize={42}
                  radius={
                    idx === stackedSeries.activeCategories.length - 1
                      ? [3, 3, 0, 0]
                      : [0, 0, 0, 0]
                  }
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  );
}
