import React, { useMemo } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Sparkles, X } from 'lucide-react';
import { formatMoney } from '@shared/fx';
import type { ExpenseDateBasis, ExpenseMonthOption } from '@shared/pko';
import {
  computeMonthlySpendHeatmap,
  type HeatmapIntensity,
} from '@shared/spendingIntelligence';
import type { Currency, PkoTransaction } from '@shared/schemas';
import { useWealth } from '../../context/WealthContext';
import { cn } from '../../lib/utils';
import { Badge, Card } from '../ui/primitives';

const WEEKDAYS_MON_FIRST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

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
}: SpendCalendarHeatmapProps) {
  const { privacyBlur } = useWealth();

  const heatmap = useMemo(
    () =>
      computeMonthlySpendHeatmap(allTransactions, monthKey, todayStr, {
        dateBasis,
      }),
    [allTransactions, dateBasis, monthKey, todayStr]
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
      </div>

      {/* Legend Footer */}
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
    </Card>
  );
}
