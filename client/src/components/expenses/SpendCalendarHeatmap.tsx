import React, { useMemo } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Sparkles, X } from 'lucide-react';
import { formatMoney } from '@shared/fx';
import type { ExpenseMonthOption } from '@shared/pko';
import { computeMonthlySpendHeatmap } from '@shared/spendingIntelligence';
import type { Currency, PkoTransaction } from '@shared/schemas';
import { useWealth } from '../../context/WealthContext';
import { cn } from '../../lib/utils';
import { Badge, Card } from '../ui/primitives';

const WEEKDAYS_MON_FIRST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

const INTENSITY_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-400 hover:border-emerald-400',
  1: 'bg-amber-500/12 border-amber-500/25 text-[var(--text-primary)] hover:border-amber-400',
  2: 'bg-orange-500/22 border-orange-500/35 text-[var(--text-primary)] hover:border-orange-400',
  3: 'bg-orange-500/38 border-orange-500/50 text-[var(--text-primary)] hover:border-orange-300',
  4: 'bg-orange-500/60 border-orange-400/75 text-white hover:brightness-110',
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
}: SpendCalendarHeatmapProps) {
  const { privacyBlur } = useWealth();

  const heatmap = useMemo(
    () => computeMonthlySpendHeatmap(allTransactions, monthKey, todayStr),
    [allTransactions, monthKey, todayStr]
  );

  const activeMonthIdx = useMemo(
    () => availableMonths.findIndex((m) => m.key === monthKey),
    [availableMonths, monthKey]
  );

  const fmt = (n: number, compact = false) =>
    privacyBlur ? '•••' : formatMoney(n, displayCurrency, { compact });

  return (
    <Card className="p-5 space-y-4 flex flex-col justify-between">
      <div className="space-y-3">
        {/* Header + Zero-Spend Days Badge + Month Switcher */}
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CalendarDays className="w-4 h-4 text-[var(--accent-primary)]" />
              <h2 className="text-sm font-semibold">
                Daily Spend Calendar · {heatmap.monthLabel}
              </h2>
              {heatmap.trackedDaysCount > 0 && (
                <Badge tone="positive">
                  <Sparkles className="w-3 h-3" />
                  <span>
                    {heatmap.zeroSpendDaysCount} zero-spend{' '}
                    {heatmap.zeroSpendDaysCount === 1 ? 'day' : 'days'}
                  </span>
                </Badge>
              )}
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Click any day cell to filter the ledger below to that date
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            {selectedDateFilter && (
              <button
                type="button"
                onClick={() => onSelectDateFilter(null)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] cursor-pointer"
              >
                <span>{selectedDateFilter}</span>
                <X className="w-3 h-3" />
              </button>
            )}

            {availableMonths.length > 1 && (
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
          </div>
        </div>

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
                      ? `${cell.date}: 0.00 spend (Zero-spend day!)`
                      : `${cell.date}: ${fmt(spendDisplay)} net spend (${cell.txCount} tx)`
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
      </div>

      {/* Legend Footer */}
      <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
        <span>
          Tracked: {heatmap.trackedDaysCount}d ({heatmap.zeroSpendDaysCount} zero-spend)
        </span>
        <div className="flex items-center gap-1.5">
          <span>0</span>
          <span className="w-3 h-3 rounded-xs bg-emerald-500/20 border border-emerald-500/35" />
          <span className="w-3 h-3 rounded-xs bg-amber-500/18 border border-amber-500/35" />
          <span className="w-3 h-3 rounded-xs bg-orange-500/30 border border-orange-500/45" />
          <span className="w-3 h-3 rounded-xs bg-orange-500/60 border border-orange-400/75" />
          <span>Peak</span>
        </div>
      </div>
    </Card>
  );
}
