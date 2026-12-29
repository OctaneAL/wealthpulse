import React from 'react';
import { formatMoney } from '@shared/fx';
import type { ExpenseCashflowKpis } from '@shared/expenseAnalytics';
import type { FixedVsDiscretionarySummary } from '@shared/recurringDetector';
import type { Currency } from '@shared/schemas';
import { cn } from '../../lib/utils';
import { Badge, Card, MoneyValue } from '../ui/primitives';

interface ExpenseKpiStripProps {
  activeLabel: string;
  kpisPln: ExpenseCashflowKpis;
  fixedVsDiscretionary: FixedVsDiscretionarySummary;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  privacyBlur: boolean;
  onViewExcludedInLedger?: () => void;
}

export function ExpenseKpiStrip({
  activeLabel,
  kpisPln,
  fixedVsDiscretionary,
  displayCurrency,
  toDisplayAmount,
  privacyBlur,
  onViewExcludedInLedger,
}: ExpenseKpiStripProps) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {/* KPI 1: Real Net Spending */}
      <Card
        className="p-4 flex flex-col justify-between space-y-2"
        title={
          privacyBlur
            ? 'Real Net Spending = Gross Spending − Refunds & Bill Splits'
            : `Gross Spending: ${formatMoney(toDisplayAmount(kpisPln.grossSpending), displayCurrency)} − Refunds & Bill Splits: ${formatMoney(toDisplayAmount(kpisPln.offsetTotal), displayCurrency)}`
        }
      >
        <div className="flex items-center justify-between gap-1 text-xs text-[var(--text-secondary)]">
          <span className="truncate">Real Net Spending ({activeLabel})</span>
          {kpisPln.spendingDeltaPct !== null ? (
            <Badge tone={kpisPln.spendingDeltaPct <= 0 ? 'positive' : 'negative'}>
              {kpisPln.spendingDeltaPct > 0 ? '+' : ''}
              {kpisPln.spendingDeltaPct.toFixed(1)}% vs prior
            </Badge>
          ) : kpisPln.isPrevPeriodIncomplete ? (
            <Badge tone="neutral">Prior partial</Badge>
          ) : null}
        </div>

        <div className="text-2xl font-bold text-[var(--text-primary)]">
          <MoneyValue
            amount={toDisplayAmount(kpisPln.realNetSpending)}
            currency={displayCurrency}
          />
        </div>

        <div className="text-[11px] text-[var(--text-muted)] space-y-0.5 tabular-nums">
          <div>
            Burn:{' '}
            <strong className="text-[var(--text-secondary)]">
              <MoneyValue
                amount={toDisplayAmount(kpisPln.dailyBurnRate)}
                currency={displayCurrency}
              />
              /day
            </strong>
          </div>
          <div>
            Gross{' '}
            <MoneyValue
              amount={toDisplayAmount(kpisPln.grossSpending)}
              currency={displayCurrency}
              compact
            />{' '}
            − Refunds/Splits{' '}
            <MoneyValue
              amount={toDisplayAmount(kpisPln.offsetTotal)}
              currency={displayCurrency}
              compact
            />
          </div>
        </div>
      </Card>

      {/* KPI 2: Real Income */}
      <Card className="p-4 flex flex-col justify-between space-y-2">
        <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
          <span>Real Income</span>
          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {kpisPln.incomeCount} inflow{kpisPln.incomeCount === 1 ? '' : 's'}
          </span>
        </div>

        <div className="text-2xl font-bold text-[var(--positive)]">
          <MoneyValue
            amount={toDisplayAmount(kpisPln.realIncome)}
            currency={displayCurrency}
          />
        </div>

        <div className="text-[11px] text-[var(--text-muted)]">
          Excludes bill splits, refunds &amp; own transfers
        </div>
      </Card>

      {/* KPI 3: Net Cashflow & Savings Rate % */}
      <Card className="p-4 flex flex-col justify-between space-y-2">
        <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
          <span>Net Cashflow</span>
          {kpisPln.savingsRatePct !== null && (
            <Badge tone={kpisPln.savingsRatePct >= 0 ? 'positive' : 'negative'}>
              {kpisPln.savingsRatePct.toFixed(1)}% saved
            </Badge>
          )}
        </div>

        <div
          className={cn(
            'text-2xl font-bold',
            kpisPln.netCashflow >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
          )}
        >
          <MoneyValue
            amount={toDisplayAmount(kpisPln.netCashflow)}
            currency={displayCurrency}
            signed
          />
        </div>

        <div className="text-[11px] text-[var(--text-muted)] flex items-center justify-between gap-2">
          <span>Real Income − Real Net Spend</span>
          {kpisPln.excludedCount > 0 && (
            <button
              type="button"
              onClick={onViewExcludedInLedger}
              title="Own transfers, savings moves, and debt IOUs excluded from cashflow"
              className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] underline decoration-dotted cursor-pointer tabular-nums shrink-0"
            >
              {kpisPln.excludedCount} ignored
            </button>
          )}
        </div>
      </Card>

      {/* KPI 4: Fixed vs. Discretionary Spend */}
      <Card
        className="p-4 flex flex-col justify-between space-y-2"
        title="Recurring bills, subscriptions & housing vs. flexible everyday spending"
      >
        <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
          <span>Fixed vs. Flexible</span>
          <Badge tone="sky">
            {fixedVsDiscretionary.fixedSharePct.toFixed(0)}% fixed
          </Badge>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 font-mono-num">
            <div>
              <span className="text-[10px] uppercase tracking-wider text-[#06b6d4] block">
                Fixed
              </span>
              <span className="text-base font-bold text-[var(--text-primary)]">
                <MoneyValue
                  amount={toDisplayAmount(fixedVsDiscretionary.periodFixedSpendPln)}
                  currency={displayCurrency}
                  compact
                />
              </span>
            </div>
            <div className="text-right">
              <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] block">
                Flexible
              </span>
              <span className="text-base font-bold text-[var(--text-primary)]">
                <MoneyValue
                  amount={toDisplayAmount(
                    fixedVsDiscretionary.periodDiscretionarySpendPln
                  )}
                  currency={displayCurrency}
                  compact
                />
              </span>
            </div>
          </div>

          <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden flex">
            <div
              className="h-full bg-[#06b6d4] transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.max(0, fixedVsDiscretionary.fixedSharePct))}%`,
              }}
            />
          </div>
        </div>

        <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
          Baseline:{' '}
          <strong className="text-[var(--text-secondary)]">
            <MoneyValue
              amount={toDisplayAmount(
                fixedVsDiscretionary.estimatedFixedMonthlyBaselinePln
              )}
              currency={displayCurrency}
              compact
            />
            /mo
          </strong>{' '}
          ({fixedVsDiscretionary.activeRecurringCount} active)
        </div>
      </Card>
    </div>
  );
}
