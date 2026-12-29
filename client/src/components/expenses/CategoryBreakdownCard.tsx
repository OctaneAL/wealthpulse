import React, { useMemo } from 'react';
import { X } from 'lucide-react';
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import type { CategoryNetBreakdownItem } from '@shared/expenseAnalytics';
import type { Currency, ExpenseCategory } from '@shared/schemas';
import { cn } from '../../lib/utils';
import { Button, Card, MoneyValue } from '../ui/primitives';

interface CategoryBreakdownCardProps {
  categoryBreakdownPln: readonly CategoryNetBreakdownItem[];
  categoryFilter: 'ALL' | ExpenseCategory;
  onSelectCategory: (category: ExpenseCategory) => void;
  onClearCategoryFilter: () => void;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
}

export function CategoryBreakdownCard({
  categoryBreakdownPln,
  categoryFilter,
  onSelectCategory,
  onClearCategoryFilter,
  displayCurrency,
  toDisplayAmount,
}: CategoryBreakdownCardProps) {
  const donutData = useMemo(
    () =>
      categoryBreakdownPln
        .filter((c) => c.netExpense > 0)
        .map((c) => ({
          name: c.category,
          value: Number(toDisplayAmount(c.netExpense).toFixed(2)),
          color: c.color,
        })),
    [categoryBreakdownPln, toDisplayAmount]
  );

  if (categoryBreakdownPln.length === 0) return null;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <h2 className="text-sm font-semibold">Net Spending by Category</h2>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Store refunds &amp; friend bill-splits subtract directly from their category · Click any bar to inspect rows in Ledger
          </p>
        </div>
        {categoryFilter !== 'ALL' && (
          <Button
            size="sm"
            variant="secondary"
            onClick={onClearCategoryFilter}
          >
            <span>Filtered: {categoryFilter}</span>
            <X className="w-3.5 h-3.5" />
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-center">
        <div className="h-[210px]">
          {donutData.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={donutData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={56}
                  outerRadius={84}
                  paddingAngle={2}
                  isAnimationActive={false}
                >
                  {donutData.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} stroke="none" />
                  ))}
                </Pie>
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const item = payload[0].payload as {
                      name: string;
                      value: number;
                      color: string;
                    };
                    return (
                      <div className="wp-card px-3 py-2 text-xs shadow-xl space-y-0.5">
                        <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: item.color }}
                          />
                          <span>{item.name}</span>
                        </div>
                        <div className="font-mono-num text-[var(--text-secondary)]">
                          <MoneyValue amount={item.value} currency={displayCurrency} />
                        </div>
                      </div>
                    );
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex items-center justify-center text-xs text-[var(--text-muted)]">
              No positive net category spending in window
            </div>
          )}
        </div>

        <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {categoryBreakdownPln.map((cat) => {
            const isSelected = categoryFilter === cat.category;
            return (
              <button
                key={cat.category}
                type="button"
                onClick={() => onSelectCategory(cat.category)}
                className={cn(
                  'p-3 rounded-xl border text-left transition-all cursor-pointer space-y-1.5',
                  isSelected
                    ? 'bg-[var(--bg-elevated)] border-[var(--accent-primary)] shadow-xs'
                    : 'bg-[var(--bg-elevated)]/45 border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                )}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-2 font-medium truncate">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: cat.color }}
                    />
                    <span className="truncate">{cat.category}</span>
                  </span>
                  <span className="font-mono-num font-semibold shrink-0">
                    <MoneyValue
                      amount={toDisplayAmount(cat.netExpense)}
                      currency={displayCurrency}
                    />
                  </span>
                </div>

                <div className="h-1.5 w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.min(100, Math.max(0, cat.sharePct))}%`,
                      backgroundColor: cat.color,
                    }}
                  />
                </div>

                <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                  <span>
                    {cat.sharePct.toFixed(1)}% · {cat.txCount} tx
                  </span>
                  {cat.offsetAmount > 0 && (
                    <span
                      className="text-[var(--fx-accent)]"
                      title="Reduced by store refunds or friend bill-splits in this category"
                    >
                      −
                      <MoneyValue
                        amount={toDisplayAmount(cat.offsetAmount)}
                        currency={displayCurrency}
                      />{' '}
                      refund/split
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </Card>
  );
}
