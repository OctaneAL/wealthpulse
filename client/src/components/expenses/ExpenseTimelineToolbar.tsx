import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type {
  AvailableExpensePeriods,
  ExpensePeriodWindow,
  ExpenseTimelineMode,
} from '@shared/expenseAnalytics';
import type { Currency } from '@shared/schemas';
import { cn } from '../../lib/utils';
import { DatePicker } from '../ui/DatePicker';
import { Badge } from '../ui/primitives';

const TIMELINE_MODES: Array<{ key: ExpenseTimelineMode; label: string }> = [
  { key: 'month', label: 'Month' },
  { key: 'quarter', label: 'Quarter' },
  { key: 'year', label: 'Year' },
  { key: 'ytd', label: 'YTD' },
  { key: 'all', label: 'All' },
  { key: 'custom', label: 'Custom' },
];

interface ExpenseTimelineToolbarProps {
  timelineMode: ExpenseTimelineMode;
  onSelectTimelineMode: (mode: ExpenseTimelineMode) => void;
  availablePeriods: AvailableExpensePeriods;
  periodWindow: ExpensePeriodWindow;
  onSelectMonthKey: (key: string) => void;
  onSelectQuarterKey: (key: string) => void;
  onSelectYearKey: (key: string) => void;
  customFrom: string | null;
  customTo: string | null;
  onChangeCustomFrom: (date: string | null) => void;
  onChangeCustomTo: (date: string | null) => void;
  baseCurrency: Currency;
  displayInBase: boolean;
  onChangeDisplayInBase: (inBase: boolean) => void;
}

export function ExpenseTimelineToolbar({
  timelineMode,
  onSelectTimelineMode,
  availablePeriods,
  periodWindow,
  onSelectMonthKey,
  onSelectQuarterKey,
  onSelectYearKey,
  customFrom,
  customTo,
  onChangeCustomFrom,
  onChangeCustomTo,
  baseCurrency,
  displayInBase,
  onChangeDisplayInBase,
}: ExpenseTimelineToolbarProps) {
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            {TIMELINE_MODES.map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => onSelectTimelineMode(m.key)}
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
                onChange={onChangeCustomFrom}
                placeholder="From"
              />
              <span className="text-xs text-[var(--text-muted)]">→</span>
              <DatePicker
                value={customTo ?? periodWindow.dateTo}
                onChange={onChangeCustomTo}
                placeholder="To"
              />
            </div>
          )}
        </div>

        {/* Active Date Span + Currency Toggle */}
        <div className="flex flex-wrap items-center gap-2">
          {periodWindow.dateFrom && periodWindow.dateTo && (
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              {periodWindow.dateFrom} → {periodWindow.dateTo} ({periodWindow.daysInPeriod}d)
            </span>
          )}

          {baseCurrency !== 'PLN' && (
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => onChangeDisplayInBase(false)}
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
                onClick={() => onChangeDisplayInBase(true)}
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

      {/* Non-Empty Month Picker */}
      {timelineMode === 'month' &&
        availablePeriods.months.length > 0 &&
        (() => {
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
                    onSelectMonthKey(availablePeriods.months[activeIdx - 1].key);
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
                          onSelectMonthKey(monthsInYr[monthsInYr.length - 1].key);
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
                      onClick={() => onSelectMonthKey(m.key)}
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
                    onSelectMonthKey(availablePeriods.months[activeIdx + 1].key);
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

      {/* Non-Empty Quarter Picker */}
      {timelineMode === 'quarter' &&
        availablePeriods.quarters.length > 0 &&
        (() => {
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
                    onSelectQuarterKey(availablePeriods.quarters[activeIdx - 1].key);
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
                      onClick={() => onSelectQuarterKey(q.key)}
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
                    onSelectQuarterKey(availablePeriods.quarters[activeIdx + 1].key);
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

      {/* Non-Empty Year Picker */}
      {timelineMode === 'year' &&
        availablePeriods.years.length > 0 &&
        (() => {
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
                      onSelectYearKey(availablePeriods.years[activeIdx - 1].key);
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
                      onClick={() => onSelectYearKey(yr.key)}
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
                      onSelectYearKey(availablePeriods.years[activeIdx + 1].key);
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
  );
}
