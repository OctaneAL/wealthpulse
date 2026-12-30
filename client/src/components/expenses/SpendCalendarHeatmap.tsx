import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BarChart3,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  X,
} from 'lucide-react';
import { formatMoney } from '@shared/fx';
import type { ExpenseDateBasis, ExpenseMonthOption } from '@shared/pko';
import {
  computeMonthlySpendHeatmap,
  computeWeekdaySpendDistribution,
  type HeatmapIntensity,
} from '@shared/spendingIntelligence';
import type { Currency, PkoTransaction } from '@shared/schemas';
import { useWealth } from '../../context/WealthContext';
import { cn } from '../../lib/utils';
import { Badge, Card } from '../ui/primitives';

const WEEKDAYS_MON_FIRST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

type DailyPatternViewMode = 'calendar' | 'weekdays';

/**
 * Perceptual 6-stop spending color gamma:
 * 0 (Zero-spend)  -> Crisp Emerald
 * 1 (Micro/1..25) -> Soft Mint/Teal (stays in calm green-teal family — no abrupt jump to warning yellow!)
 * 2 (Light)       -> Calm Sky/Cyan
 * 3 (Typical)     -> Soft Warm Amber
 * 4 (High)        -> Vibrant Orange
 * 5 (Major Spike) -> Coral Rose
 */
const INTENSITY_CLASSES: Record<HeatmapIntensity, string> = {
  0: 'bg-emerald-500/18 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:border-emerald-400',
  1: 'bg-emerald-500/8 border-teal-500/28 text-teal-700 dark:text-teal-300 hover:border-teal-400',
  2: 'bg-sky-500/12 border-sky-500/28 text-sky-800 dark:text-sky-200 hover:border-sky-400',
  3: 'bg-amber-500/15 border-amber-500/32 text-amber-800 dark:text-amber-200 hover:border-amber-400',
  4: 'bg-orange-500/26 border-orange-500/45 text-orange-900 dark:text-orange-100 hover:border-orange-300',
  5: 'bg-rose-500/32 border-rose-400/55 text-rose-950 dark:text-rose-100 hover:border-rose-300',
};

const INTENSITY_LABELS: Record<HeatmapIntensity, string> = {
  0: 'Zero-spend day',
  1: 'Minimal spend',
  2: 'Light spend',
  3: 'Typical spend',
  4: 'High spend',
  5: 'Major spend',
};

interface SpendCalendarHeatmapProps {
  allTransactions: readonly PkoTransaction[];
  availableMonths: readonly ExpenseMonthOption[];
  monthKey: string;
  onSelectMonthKey: (monthKey: string) => void;
  selectedDateFilter: string | null;
  onSelectDateFilter: (date: string | null) => void;
  todayStr: string;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  dateBasis?: ExpenseDateBasis;
  periodDateFrom?: string | null;
  periodDateTo?: string | null;
  periodLabel?: string;
}

export function SpendCalendarHeatmap({
  allTransactions,
  availableMonths,
  monthKey,
  onSelectMonthKey,
  selectedDateFilter,
  onSelectDateFilter,
  todayStr,
  displayCurrency,
  toDisplayAmount,
  dateBasis = 'purchase',
  periodDateFrom,
  periodDateTo,
  periodLabel,
}: SpendCalendarHeatmapProps) {
  const { privacyBlur } = useWealth();
  const [viewMode, setViewMode] = useState<DailyPatternViewMode>('calendar');
  const [excludeFixedBills, setExcludeFixedBills] = useState<boolean>(true);

  const heatmap = useMemo(
    () =>
      computeMonthlySpendHeatmap(allTransactions, monthKey, todayStr, {
        dateBasis,
      }),
    [allTransactions, dateBasis, monthKey, todayStr]
  );

  const fallbackMonthStart = `${monthKey}-01`;
  const fallbackMonthEnd = `${monthKey}-${String(heatmap.daysInMonth).padStart(2, '0')}`;
  const effectiveDateFrom =
    periodDateFrom !== undefined ? periodDateFrom : fallbackMonthStart;
  const effectiveDateTo =
    periodDateTo !== undefined ? periodDateTo : fallbackMonthEnd;
  const effectivePeriodLabel = periodLabel ?? heatmap.monthLabel;

  const weekdayDist = useMemo(
    () =>
      computeWeekdaySpendDistribution(allTransactions, {
        dateFrom: effectiveDateFrom,
        dateTo: effectiveDateTo,
        todayStr,
        dateBasis,
        excludeFixedBills,
      }),
    [
      allTransactions,
      dateBasis,
      effectiveDateFrom,
      effectiveDateTo,
      excludeFixedBills,
      todayStr,
    ]
  );

  const weekdayChartRows = useMemo(
    () =>
      weekdayDist.buckets.map((b) => ({
        ...b,
        avgDailyDisplay: Number(toDisplayAmount(b.avgDailySpendPln).toFixed(2)),
        totalSpendDisplay: Number(toDisplayAmount(b.totalNetSpendPln).toFixed(2)),
      })),
    [toDisplayAmount, weekdayDist.buckets]
  );

  const activeMonthIdx = useMemo(
    () => availableMonths.findIndex((m) => m.key === monthKey),
    [availableMonths, monthKey]
  );

  const fmt = (n: number, compact = false) =>
    privacyBlur ? '•••' : formatMoney(n, displayCurrency, { compact });

  const weekendDeltaPct = weekdayDist.weekendVsWeekdayDeltaPct;

  return (
    <Card className="p-5 space-y-4 flex flex-col justify-between h-full">
      <div className="space-y-3">
        {/* Header + View Switcher */}
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {viewMode === 'calendar' ? (
                <CalendarDays className="w-4 h-4 text-[var(--accent-primary)]" />
              ) : (
                <BarChart3 className="w-4 h-4 text-[var(--accent-primary)]" />
              )}
              <h2 className="text-sm font-semibold">
                {viewMode === 'calendar'
                  ? `Daily Spend Calendar · ${heatmap.monthLabel}`
                  : `Weekday Spend · ${effectivePeriodLabel}`}
              </h2>
              {viewMode === 'calendar' && heatmap.trackedDaysCount > 0 && (
                <Badge tone="positive">
                  <Sparkles className="w-3 h-3" />
                  <span>
                    {heatmap.zeroSpendDaysCount} zero-spend{' '}
                    {heatmap.zeroSpendDaysCount === 1 ? 'day' : 'days'}
                  </span>
                </Badge>
              )}
              {viewMode === 'weekdays' && weekendDeltaPct !== null && (
                <Badge
                  tone={
                    weekendDeltaPct > 15
                      ? 'amber'
                      : weekendDeltaPct < -15
                        ? 'positive'
                        : 'neutral'
                  }
                >
                  <span>
                    {privacyBlur
                      ? '••% weekend diff'
                      : `${weekendDeltaPct > 0 ? '+' : ''}${weekendDeltaPct.toFixed(0)}% on weekends`}
                  </span>
                </Badge>
              )}
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              {viewMode === 'calendar'
                ? 'Click any day cell to filter the ledger below to that date'
                : excludeFixedBills && weekdayDist.fixedBillsInWindowPln > 0
                  ? 'Average daily spend by day of week (fixed monthly bills excluded)'
                  : 'Average daily spend across each day of the week'}
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            {viewMode === 'calendar' && selectedDateFilter && (
              <button
                type="button"
                onClick={() => onSelectDateFilter(null)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] cursor-pointer"
              >
                <span>{selectedDateFilter}</span>
                <X className="w-3 h-3" />
              </button>
            )}

            {viewMode === 'calendar' && availableMonths.length > 1 && (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={activeMonthIdx <= 0}
                  onClick={() => {
                    if (activeMonthIdx > 0) {
                      onSelectMonthKey(availableMonths[activeMonthIdx - 1].key);
                    }
                  }}
                  aria-label="Previous heatmap month"
                  className="p-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={
                    activeMonthIdx < 0 || activeMonthIdx >= availableMonths.length - 1
                  }
                  onClick={() => {
                    if (
                      activeMonthIdx >= 0 &&
                      activeMonthIdx < availableMonths.length - 1
                    ) {
                      onSelectMonthKey(availableMonths[activeMonthIdx + 1].key);
                    }
                  }}
                  aria-label="Next heatmap month"
                  className="p-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div
              className="inline-flex items-center rounded-lg bg-[var(--bg-elevated)] p-0.5 border border-[var(--border-subtle)] text-[11px]"
              role="tablist"
              aria-label="Daily pattern view mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'calendar'}
                onClick={() => setViewMode('calendar')}
                className={cn(
                  'px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                  viewMode === 'calendar'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                Calendar
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'weekdays'}
                onClick={() => setViewMode('weekdays')}
                className={cn(
                  'px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer',
                  viewMode === 'weekdays'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                Weekdays
              </button>
            </div>
          </div>
        </div>

        {viewMode === 'calendar' ? (
          <>
            {/* Mon–Sun Header */}
            <div className="grid grid-cols-7 gap-1.5 text-center text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] pt-1">
              {WEEKDAYS_MON_FIRST.map((wd) => (
                <div key={wd}>{wd}</div>
              ))}
            </div>

            {/* Calendar Day Cells */}
            <div className="grid grid-cols-7 gap-1.5">
              {Array.from({ length: heatmap.leadingEmptyCells }).map((_, idx) => (
                <div key={`empty-${idx}`} className="h-11 rounded-lg" />
              ))}

              {heatmap.cells.map((cell) => {
                const isSelected = selectedDateFilter === cell.date;
                const isUntracked = cell.isFuture || cell.isBeforeHistory;
                const spendDisplay = toDisplayAmount(cell.netSpendPln);

                return (
                  <button
                    key={cell.date}
                    type="button"
                    disabled={cell.isFuture && cell.txCount === 0}
                    onClick={() =>
                      onSelectDateFilter(isSelected ? null : cell.date)
                    }
                    title={
                      isUntracked
                        ? `${cell.date} (outside synced window)`
                        : cell.isZeroSpendDay
                          ? `${cell.date}: 0.00 spend (Zero-spend day)`
                          : `${cell.date}: ${fmt(spendDisplay)} net spend · ${INTENSITY_LABELS[cell.intensity]} (${cell.txCount} tx)`
                    }
                    className={cn(
                      'h-11 rounded-lg border p-1 flex flex-col items-center justify-between text-center transition-all tabular-nums',
                      isUntracked
                        ? 'bg-[var(--bg-elevated)]/25 border-[var(--border-subtle)]/50 text-[var(--text-muted)]/45 cursor-default'
                        : cn(INTENSITY_CLASSES[cell.intensity], 'cursor-pointer'),
                      isSelected &&
                        'ring-2 ring-[var(--accent-primary)] ring-offset-1 ring-offset-[var(--bg-surface)]'
                    )}
                  >
                    <span className="text-[10px] font-semibold leading-none">
                      {cell.dayOfMonth}
                    </span>

                    {!isUntracked && (
                      <span className="text-[9px] font-mono-num leading-none truncate max-w-full">
                        {cell.isZeroSpendDay
                          ? '0'
                          : privacyBlur
                            ? '••'
                            : formatMoney(spendDisplay, displayCurrency, {
                                compact: true,
                                decimals: 0,
                              }).replace(/\s*zł$/, '')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          <div className="space-y-3 pt-1">
            {/* Weekday vs Weekend Average Summary Strip */}
            <div className="grid grid-cols-2 gap-2.5 tabular-nums">
              <div className="rounded-xl bg-[var(--bg-elevated)]/55 border border-[var(--border-subtle)] px-3 py-2">
                <div className="flex items-center justify-between gap-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  <span>Weekdays (Mon–Fri)</span>
                  <span className="w-2 h-2 rounded-xs bg-sky-500/80" />
                </div>
                <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                  {fmt(toDisplayAmount(weekdayDist.weekdayAvgDailyPln))}
                  <span className="text-[11px] font-normal text-[var(--text-muted)]">
                    {' '}
                    / day
                  </span>
                </div>
              </div>

              <div className="rounded-xl bg-[var(--bg-elevated)]/55 border border-[var(--border-subtle)] px-3 py-2">
                <div className="flex items-center justify-between gap-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  <span>Weekends (Sat–Sun)</span>
                  <span className="w-2 h-2 rounded-xs bg-amber-500/90" />
                </div>
                <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                  {fmt(toDisplayAmount(weekdayDist.weekendAvgDailyPln))}
                  <span className="text-[11px] font-normal text-[var(--text-muted)]">
                    {' '}
                    / day
                  </span>
                </div>
              </div>
            </div>

            {/* Mon–Sun Avg Daily Spend Bar Chart */}
            <div className="h-[185px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={weekdayChartRows}
                  margin={{ top: 8, right: 6, left: 0, bottom: 0 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="var(--border-subtle)"
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    width={54}
                    tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(val: number) => fmt(val, true)}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--bg-elevated)', opacity: 0.45 }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const row = payload[0]?.payload as
                        | (typeof weekdayChartRows)[number]
                        | undefined;
                      if (!row) return null;

                      return (
                        <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl border border-[var(--border-strong)] tabular-nums min-w-[195px]">
                          <div className="font-semibold text-[var(--text-primary)] pb-1 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
                            <span>
                              {row.label} ({row.isWeekend ? 'Weekend' : 'Weekday'})
                            </span>
                            <span>{fmt(row.avgDailyDisplay)}/d</span>
                          </div>
                          <div className="space-y-1 text-[11px]">
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-[var(--text-secondary)]">
                                Total spend
                              </span>
                              <span className="font-medium text-[var(--text-primary)]">
                                {fmt(row.totalSpendDisplay)} (
                                {privacyBlur ? '••%' : `${row.sharePct.toFixed(1)}%`})
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-[var(--text-secondary)]">
                                Active spend days
                              </span>
                              <span className="text-[var(--text-primary)]">
                                {row.activeSpendDays} / {row.trackedDays} {row.label}s
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar
                    dataKey="avgDailyDisplay"
                    maxBarSize={32}
                    radius={[4, 4, 0, 0]}
                    isAnimationActive={false}
                  >
                    {weekdayChartRows.map((entry) => {
                      const isPeak =
                        weekdayDist.peakWeekdayLabel === entry.label &&
                        entry.avgDailyDisplay > 0;
                      const fill = entry.isWeekend
                        ? isPeak
                          ? '#f97316'
                          : '#f59e0b'
                        : isPeak
                          ? '#0284c7'
                          : '#38bdf8';
                      return (
                        <Cell
                          key={entry.label}
                          fill={fill}
                          fillOpacity={isPeak ? 0.95 : 0.78}
                        />
                      );
                    })}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      {viewMode === 'calendar' ? (
        <div
          className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] tabular-nums"
          title={
            privacyBlur
              ? 'Gamma scale anchored to your historical median active daily spend'
              : `Calibrated to your typical active spend day (~${fmt(toDisplayAmount(heatmap.typicalDailySpendPln))})`
          }
        >
          <span>
            Tracked: {heatmap.trackedDaysCount}d ({heatmap.zeroSpendDaysCount} zero-spend)
          </span>
          <div className="flex items-center gap-1">
            <span className="mr-0.5">0</span>
            <span
              className="w-3 h-3 rounded-xs bg-emerald-500/22 border border-emerald-500/45"
              title="Zero spend (0)"
            />
            <span
              className="w-3 h-3 rounded-xs bg-emerald-500/10 border border-teal-500/35"
              title="Minimal / micro spend"
            />
            <span
              className="w-3 h-3 rounded-xs bg-sky-500/16 border border-sky-500/35"
              title="Light spend"
            />
            <span
              className="w-3 h-3 rounded-xs bg-amber-500/20 border border-amber-500/40"
              title="Typical spend"
            />
            <span
              className="w-3 h-3 rounded-xs bg-orange-500/30 border border-orange-500/50"
              title="High spend"
            />
            <span
              className="w-3 h-3 rounded-xs bg-rose-500/38 border border-rose-400/60"
              title="Major spike"
            />
            <span className="ml-0.5">High</span>
          </div>
        </div>
      ) : (
        <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
          <span>
            {weekdayDist.peakWeekdayLabel
              ? `Highest avg day: ${weekdayDist.peakWeekdayLabel} · ${weekdayDist.trackedTotalDays}d tracked`
              : `Tracked: ${weekdayDist.trackedTotalDays}d`}
          </span>

          {weekdayDist.fixedBillsInWindowPln > 0 && (
            <button
              type="button"
              onClick={() => setExcludeFixedBills((prev) => !prev)}
              className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-[var(--bg-elevated)] hover:bg-[var(--bg-elevated)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] transition-colors cursor-pointer"
              title="Toggle whether rent, subscriptions, and recurring bills are included in day-of-week averages"
            >
              {excludeFixedBills ? 'Everyday spend (bills hidden)' : 'All spend (bills included)'}
            </button>
          )}
        </div>
      )}
    </Card>
  );
}
