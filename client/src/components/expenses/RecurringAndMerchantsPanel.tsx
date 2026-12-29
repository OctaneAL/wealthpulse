import React, { useMemo } from 'react';
import { CalendarClock, Repeat, Store } from 'lucide-react';
import { formatDisplayDate } from '@shared/dates';
import { CATEGORY_COLORS, type ExpenseDateBasis } from '@shared/pko';
import {
  analyzeRecurringAndMerchants,
  type RecurringIntelligenceResult,
} from '@shared/recurringDetector';
import type { Currency, PkoTransaction } from '@shared/schemas';
import { cn } from '../../lib/utils';
import { Badge, Card, MoneyValue } from '../ui/primitives';

interface RecurringAndMerchantsPanelProps {
  allTransactions: readonly PkoTransaction[];
  periodTransactions: readonly PkoTransaction[];
  todayStr: string;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  activeSearchQuery: string;
  onFilterByMerchant: (merchantName: string) => void;
  dateBasis?: ExpenseDateBasis;
  precomputedIntelligence?: RecurringIntelligenceResult;
}

export function RecurringAndMerchantsPanel({
  allTransactions,
  periodTransactions,
  todayStr,
  displayCurrency,
  toDisplayAmount,
  activeSearchQuery,
  onFilterByMerchant,
  dateBasis = 'purchase',
  precomputedIntelligence,
}: RecurringAndMerchantsPanelProps) {
  const intelligence = useMemo(
    () =>
      precomputedIntelligence ??
      analyzeRecurringAndMerchants(allTransactions, periodTransactions, todayStr, {
        dateBasis,
      }),
    [
      allTransactions,
      dateBasis,
      periodTransactions,
      precomputedIntelligence,
      todayStr,
    ]
  );

  const { recurringItems, fixedVsDiscretionary, topMerchants } = intelligence;
  const maxTopMerchantSpend = topMerchants[0]?.netSpendPln ?? 0;

  if (allTransactions.length === 0) return null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Left: Recurring & Subscriptions Detector + Fixed vs Discretionary Split */}
      <Card className="p-5 space-y-4 flex flex-col justify-between">
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div>
              <div className="flex items-center gap-2">
                <Repeat className="w-4 h-4 text-[#06b6d4]" />
                <h2 className="text-sm font-semibold">
                  Recurring &amp; Subscriptions Detector
                </h2>
              </div>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Auto-detected ~25–35d billing cycles, manual flags &amp; digital subscriptions
              </p>
            </div>

            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                Fixed Monthly Baseline
              </div>
              <div className="text-base font-bold font-mono-num text-[var(--text-primary)]">
                <MoneyValue
                  amount={toDisplayAmount(
                    fixedVsDiscretionary.estimatedFixedMonthlyBaselinePln
                  )}
                  currency={displayCurrency}
                />
                <span className="text-xs font-normal text-[var(--text-muted)]">/mo</span>
              </div>
            </div>
          </div>

          {/* Fixed vs Discretionary Period Split Bar */}
          <div className="wp-panel p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[var(--text-secondary)]">
                Fixed / Recurring:{' '}
                <strong className="text-[#06b6d4] font-mono-num">
                  <MoneyValue
                    amount={toDisplayAmount(fixedVsDiscretionary.periodFixedSpendPln)}
                    currency={displayCurrency}
                  />
                </strong>{' '}
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  ({fixedVsDiscretionary.fixedSharePct.toFixed(1)}%)
                </span>
              </span>

              <span className="text-[var(--text-secondary)]">
                Discretionary:{' '}
                <strong className="text-[#f97316] font-mono-num">
                  <MoneyValue
                    amount={toDisplayAmount(
                      fixedVsDiscretionary.periodDiscretionarySpendPln
                    )}
                    currency={displayCurrency}
                  />
                </strong>{' '}
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  ({fixedVsDiscretionary.discretionarySharePct.toFixed(1)}%)
                </span>
              </span>
            </div>

            <div className="h-2 w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden flex">
              {fixedVsDiscretionary.fixedSharePct > 0 && (
                <div
                  className="h-full bg-[#06b6d4] transition-all duration-300"
                  style={{ width: `${fixedVsDiscretionary.fixedSharePct}%` }}
                  title={`Fixed / Recurring: ${fixedVsDiscretionary.fixedSharePct}%`}
                />
              )}
              {fixedVsDiscretionary.discretionarySharePct > 0 && (
                <div
                  className="h-full bg-[#f97316] transition-all duration-300"
                  style={{ width: `${fixedVsDiscretionary.discretionarySharePct}%` }}
                  title={`Discretionary: ${fixedVsDiscretionary.discretionarySharePct}%`}
                />
              )}
            </div>
          </div>

          {/* Detected Recurring Items List */}
          {recurringItems.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              No recurring monthly charges or subscriptions detected yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden max-h-[280px] overflow-y-auto">
              {recurringItems.map((item) => {
                const isFiltered =
                  activeSearchQuery.trim().toLowerCase() ===
                  item.merchantName.toLowerCase();
                return (
                  <button
                    key={item.merchantKey}
                    type="button"
                    onClick={() =>
                      onFilterByMerchant(isFiltered ? '' : item.merchantName)
                    }
                    className={cn(
                      'w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 text-xs transition-colors cursor-pointer',
                      isFiltered
                        ? 'bg-[var(--accent-primary-soft)]'
                        : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)]/60',
                      !item.isActiveSubscription && 'opacity-55'
                    )}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{
                            backgroundColor:
                              CATEGORY_COLORS[item.category] ?? '#94a3b8',
                          }}
                        />
                        <span className="font-semibold text-[var(--text-primary)] truncate">
                          {item.merchantName}
                        </span>
                        <Badge tone={item.isActiveSubscription ? 'sky' : 'neutral'}>
                          {item.occurrencesCount}x
                        </Badge>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-2 tabular-nums">
                        <span>Last: {formatDisplayDate(item.lastChargedDate, 'short')}</span>
                        <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                          <CalendarClock className="w-3 h-3 text-[#06b6d4]" />
                          Est. next: {formatDisplayDate(item.estimatedNextDate, 'short')}
                        </span>
                      </div>
                    </div>

                    <div className="text-right shrink-0 font-mono-num">
                      <div className="font-semibold text-[var(--text-primary)]">
                        <MoneyValue
                          amount={toDisplayAmount(item.avgMonthlyAmountPln)}
                          currency={displayCurrency}
                        />
                        <span className="text-[10px] font-normal text-[var(--text-muted)]">
                          /mo
                        </span>
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        ~{item.avgCycleDays}d cycle
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </Card>

      {/* Right: Top Merchants Ranked by Net Spend & Visit Frequency */}
      <Card className="p-5 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Store className="w-4 h-4 text-[var(--accent-primary)]" />
              <h2 className="text-sm font-semibold">Top Merchants in Period</h2>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Ranked by net spend &amp; visit frequency · Click any merchant to filter ledger
            </p>
          </div>
          <span className="text-xs text-[var(--text-muted)] tabular-nums">
            Top {topMerchants.length}
          </span>
        </div>

        {topMerchants.length === 0 ? (
          <div className="py-10 text-center text-xs text-[var(--text-muted)]">
            No net merchant spending in the selected period.
          </div>
        ) : (
          <div className="space-y-2 max-h-[360px] overflow-y-auto pr-0.5">
            {topMerchants.map((m, idx) => {
              const barPct =
                maxTopMerchantSpend > 0
                  ? Math.min(100, (m.netSpendPln / maxTopMerchantSpend) * 100)
                  : 0;
              const isFiltered =
                activeSearchQuery.trim().toLowerCase() ===
                m.merchantName.toLowerCase();

              return (
                <button
                  key={m.merchantKey}
                  type="button"
                  onClick={() =>
                    onFilterByMerchant(isFiltered ? '' : m.merchantName)
                  }
                  className={cn(
                    'w-full p-2.5 rounded-xl border text-left space-y-1.5 transition-all cursor-pointer',
                    isFiltered
                      ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)]'
                      : 'bg-[var(--bg-elevated)]/45 border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                  )}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[10px] font-mono-num text-[var(--text-muted)] w-4">
                        #{idx + 1}
                      </span>
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          backgroundColor: CATEGORY_COLORS[m.category] ?? '#94a3b8',
                        }}
                      />
                      <span className="font-semibold text-[var(--text-primary)] truncate">
                        {m.merchantName}
                      </span>
                      <Badge tone="neutral">{m.visitCount}x</Badge>
                      {m.isRecurring && (
                        <Repeat
                          className="w-3 h-3 text-[#06b6d4] shrink-0"
                          aria-label="Recurring merchant"
                        />
                      )}
                    </div>

                    <span className="font-mono-num font-semibold shrink-0">
                      <MoneyValue
                        amount={toDisplayAmount(m.netSpendPln)}
                        currency={displayCurrency}
                      />
                    </span>
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${barPct}%`,
                        backgroundColor: CATEGORY_COLORS[m.category] ?? '#38bdf8',
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>
                      {m.category} · Avg visit:{' '}
                      <MoneyValue
                        amount={toDisplayAmount(m.avgTicketPln)}
                        currency={displayCurrency}
                      />
                    </span>
                    <span>{m.shareOfTotalSpendPct.toFixed(1)}% of spend</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
