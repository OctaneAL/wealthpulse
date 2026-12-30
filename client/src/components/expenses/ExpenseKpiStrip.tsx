import React from 'react';
import { formatMoney } from '@shared/fx';
import type {
  CategoryNetBreakdownItem,
  ExpenseCashflowKpis,
} from '@shared/expenseAnalytics';
import type { FixedVsDiscretionarySummary } from '@shared/recurringDetector';
import type { Currency, ExpenseCategory } from '@shared/schemas';
import { cn } from '../../lib/utils';
import { Badge, Card, MoneyValue } from '../ui/primitives';

interface ExpenseKpiStripProps {
  activeLabel: string;
  kpisPln: ExpenseCashflowKpis;
  categoryBreakdownPln: readonly CategoryNetBreakdownItem[];
  fixedVsDiscretionary: FixedVsDiscretionarySummary;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  privacyBlur: boolean;
  onSelectCategory?: (category: ExpenseCategory) => void;
  onViewExcludedInLedger?: () => void;
}

export function ExpenseKpiStrip({
  activeLabel,
  kpisPln,
  categoryBreakdownPln,
  fixedVsDiscretionary,
  displayCurrency,
  toDisplayAmount,
  privacyBlur,
  onSelectCategory,
  onViewExcludedInLedger,
}: ExpenseKpiStripProps) {
  const positiveCategories = categoryBreakdownPln.filter((c) => c.netExpense > 0);
  const topCategory = positiveCategories[0] ?? null;
  const secondCategory = positiveCategories[1] ?? null;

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
          <span className="truncate">Net Spending ({activeLabel})</span>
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
            Daily avg:{' '}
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

      {/* KPI 2: Top Spending Category */}
      <Card className="p-4 flex flex-col justify-between space-y-2">
        <div className="flex items-center justify-between gap-1 text-xs text-[var(--text-secondary)]">
          <span>Top Category</span>
          {topCategory && (
            <Badge tone="neutral">{topCategory.sharePct.toFixed(0)}% of spend</Badge>
          )}
        </div>

        {topCategory ? (
          <>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => onSelectCategory?.(topCategory.category)}
                className={cn(
                  'inline-flex items-center gap-1.5 text-left text-xs font-semibold text-[var(--text-secondary)] max-w-full',
                  onSelectCategory &&
                    'hover:text-[var(--text-primary)] cursor-pointer transition-colors'
                )}
                title="Click to inspect transactions in this category"
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: topCategory.color }}
                />
                <span className="truncate">{topCategory.category}</span>
              </button>
              <div className="text-2xl font-bold text-[var(--text-primary)]">
                <MoneyValue
                  amount={toDisplayAmount(topCategory.netExpense)}
                  currency={displayCurrency}
                />
              </div>
            </div>

            <div className="text-[11px] text-[var(--text-muted)] flex items-center justify-between gap-2 tabular-nums">
              <span>
                {topCategory.txCount} {topCategory.txCount === 1 ? 'entry' : 'entries'}
              </span>
              {secondCategory && (
                <span className="truncate text-right">
                  #2 {secondCategory.category} ({secondCategory.sharePct.toFixed(0)}%)
                </span>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="text-lg font-semibold text-[var(--text-muted)]">
              No spending
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              No net expenses in {activeLabel}
            </div>
          </>
        )}
      </Card>

      {/* KPI 3: Fixed vs. Flexible Spend */}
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

      {/* KPI 4: PKO Account Flow (strictly scoped to PKO, neutral tone, no fake "% saved" badge) */}
      <Card
        className="p-4 flex flex-col justify-between space-y-2"
        title="PKO checking inflows minus PKO net spending (excludes RSUs, external accounts, and own transfers)"
      >
        <div className="flex items-center justify-between gap-1 text-xs text-[var(--text-secondary)]">
          <span>PKO Account Flow</span>
          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {kpisPln.incomeCount} PKO inflow{kpisPln.incomeCount === 1 ? '' : 's'}
          </span>
        </div>

        <div
          className={cn(
            'text-2xl font-bold',
            kpisPln.netCashflow > 0
              ? 'text-[var(--positive)]'
              : 'text-[var(--text-primary)]'
          )}
        >
          <MoneyValue
            amount={toDisplayAmount(kpisPln.netCashflow)}
            currency={displayCurrency}
            signed
          />
        </div>

        <div className="text-[11px] text-[var(--text-muted)] space-y-0.5 tabular-nums">
          <div>
            In{' '}
            <strong className="text-[var(--text-secondary)]">
              +<MoneyValue
                amount={toDisplayAmount(kpisPln.realIncome)}
                currency={displayCurrency}
                compact
              />
            </strong>{' '}
            · Spend{' '}
            <strong className="text-[var(--text-secondary)]">
              −<MoneyValue
                amount={toDisplayAmount(kpisPln.realNetSpending)}
                currency={displayCurrency}
                compact
              />
            </strong>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>PKO account only</span>
            {kpisPln.excludedCount > 0 && (
              <button
                type="button"
                onClick={onViewExcludedInLedger}
                title="Own transfers, savings moves, and debt IOUs excluded from spending"
                className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] underline decoration-dotted cursor-pointer shrink-0"
              >
                {kpisPln.excludedCount} ignored
              </button>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
