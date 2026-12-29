import React, { useMemo, useState } from 'react';
import {
  Area,
  ComposedChart,
  CartesianGrid,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Flame, TrendingDown, TrendingUp } from 'lucide-react';
import { formatMoney } from '@shared/fx';
import type { ExpenseDateBasis, ExpenseMonthOption } from '@shared/pko';
import {
  computeMonthlyBurnCurve,
  type BurnLookbackWindow,
} from '@shared/spendingIntelligence';
import type { Currency, PkoTransaction } from '@shared/schemas';
import { useWealth } from '../../context/WealthContext';
import { cn } from '../../lib/utils';
import { Badge, Card, MoneyValue } from '../ui/primitives';

const LOOKBACK_OPTIONS: Array<{ value: BurnLookbackWindow; label: string }> = [
  { value: 3, label: '3M' },
  { value: 6, label: '6M' },
  { value: 'all', label: 'All' },
];

interface BurnCurveCardProps {
  allTransactions: readonly PkoTransaction[];
  availableMonths: readonly ExpenseMonthOption[];
  targetMonthKey: string;
  onSelectMonthKey?: (monthKey: string) => void;
  showMonthPicker?: boolean;
  todayStr: string;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  dateBasis?: ExpenseDateBasis;
}

export function BurnCurveCard({
  allTransactions,
  availableMonths,
  targetMonthKey,
  onSelectMonthKey,
  showMonthPicker = false,
  todayStr,
  displayCurrency,
  toDisplayAmount,
  dateBasis = 'purchase',
}: BurnCurveCardProps) {
  const { privacyBlur } = useWealth();
  const [lookbackWindow, setLookbackWindow] = useState<BurnLookbackWindow>(6);

  const burnCurve = useMemo(
    () =>
      computeMonthlyBurnCurve(
        allTransactions,
        targetMonthKey,
        todayStr,
        lookbackWindow,
        { dateBasis }
      ),
    [allTransactions, dateBasis, lookbackWindow, targetMonthKey, todayStr]
  );

  const chartData = useMemo(
    () =>
      burnCurve.points.map((pt) => ({
        day: pt.day,
        date: pt.date,
        actual:
          pt.actualCumulativePln !== null
            ? Number(toDisplayAmount(pt.actualCumulativePln).toFixed(2))
            : null,
        projected:
          pt.projectedCumulativePln !== null
            ? Number(toDisplayAmount(pt.projectedCumulativePln).toFixed(2))
            : null,
        historicalAvg:
          pt.historicalAvgCumulativePln !== null
            ? Number(toDisplayAmount(pt.historicalAvgCumulativePln).toFixed(2))
            : null,
        dailySpend:
          pt.dailyNetSpendPln !== null
            ? Number(toDisplayAmount(pt.dailyNetSpendPln).toFixed(2))
            : null,
      })),
    [burnCurve.points, toDisplayAmount]
  );

  const paceDeltaDisplay =
    burnCurve.paceDeltaPln !== null
      ? toDisplayAmount(burnCurve.paceDeltaPln)
      : null;

  const maskMoney = (amount: number, opts?: { signed?: boolean; compact?: boolean }) =>
    privacyBlur ? '•••' : formatMoney(amount, displayCurrency, opts);

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Flame className="w-4 h-4 text-[#f97316]" />
            <h2 className="text-sm font-semibold">
              Monthly Pace (&ldquo;Burn Curve&rdquo;) · {burnCurve.monthLabel}
            </h2>

            {burnCurve.paceStatus === 'below_usual' && paceDeltaDisplay !== null && (
              <Badge tone="positive">
                <TrendingDown className="w-3 h-3" />
                <span>
                  On pace: {maskMoney(paceDeltaDisplay, { signed: true })} below usual
                </span>
              </Badge>
            )}
            {burnCurve.paceStatus === 'above_usual' && paceDeltaDisplay !== null && (
              <Badge tone="amber">
                <TrendingUp className="w-3 h-3" />
                <span>
                  {maskMoney(paceDeltaDisplay, { signed: true })} ahead of usual pace
                </span>
              </Badge>
            )}
            {burnCurve.paceStatus === 'on_track' && (
              <Badge tone="sky">
                On track with {burnCurve.priorMonthsUsed.length}M usual pace
              </Badge>
            )}
            {burnCurve.paceStatus === 'no_history' && (
              <Badge tone="neutral">No prior month baseline yet</Badge>
            )}
          </div>

          <p className="text-xs text-[var(--text-secondary)]">
            Cumulative Real Net Spending by day of month
            {burnCurve.priorMonthsUsed.length > 0
              ? ` vs ${burnCurve.priorMonthsUsed.length}-month historical average`
              : ''}
            {burnCurve.isInProgressMonth && (
              <>
                {' · '}Est. month-end:{' '}
                <strong className="text-[var(--text-primary)]">
                  <MoneyValue
                    amount={toDisplayAmount(burnCurve.projectedEndOfMonthPln)}
                    currency={displayCurrency}
                  />
                </strong>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="hidden sm:flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-[#f97316]" />
              {burnCurve.monthLabel}
            </span>
            {burnCurve.isInProgressMonth && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 border-t-2 border-dashed border-[#fb923c]" />
                Projected
              </span>
            )}
            {burnCurve.priorMonthsUsed.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 border-t-2 border-dashed border-[#64748b]" />
                {burnCurve.priorMonthsUsed.length}M Avg
              </span>
            )}
          </div>

          {/* Historical Baseline Window Selector (3M | 6M | All) */}
          <div
            className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px]"
            title="Select how many prior months form the historical baseline curve"
          >
            {LOOKBACK_OPTIONS.map((opt) => (
              <button
                key={String(opt.value)}
                type="button"
                onClick={() => setLookbackWindow(opt.value)}
                className={cn(
                  'px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer tabular-nums',
                  lookbackWindow === opt.value
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {showMonthPicker && availableMonths.length > 1 && onSelectMonthKey && (
            <select
              aria-label="Select month for Burn Curve"
              value={targetMonthKey}
              onChange={(e) => onSelectMonthKey(e.target.value)}
              className="wp-input h-7.5 px-2 text-xs"
            >
              {[...availableMonths].reverse().map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <div className="h-[235px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={chartData}
            margin={{ top: 8, right: 12, left: 2, bottom: 2 }}
          >
            <defs>
              <linearGradient id="burnCurveGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#f97316" stopOpacity={0.26} />
                <stop offset="95%" stopColor="#f97316" stopOpacity={0.01} />
              </linearGradient>
            </defs>

            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              stroke="var(--border-subtle)"
            />

            <XAxis
              dataKey="day"
              tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
              tickFormatter={(d: number) => `D${d}`}
              axisLine={false}
              tickLine={false}
              minTickGap={14}
            />

            <YAxis
              width={66}
              tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(val: number) =>
                maskMoney(val, { compact: true })
              }
            />

            <Tooltip
              content={({ active, payload }) => {
                if (!active || !payload || payload.length === 0) return null;
                const pt = payload[0]?.payload as (typeof chartData)[number] | undefined;
                if (!pt) return null;

                return (
                  <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl border border-[var(--border-strong)] min-w-[200px] tabular-nums">
                    <div className="font-semibold text-[var(--text-primary)] pb-1 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
                      <span>Day {pt.day} ({pt.date})</span>
                      {pt.dailySpend !== null && pt.dailySpend !== 0 && (
                        <span className="text-[11px] font-normal text-[var(--text-muted)]">
                          Day: {maskMoney(pt.dailySpend, { signed: true })}
                        </span>
                      )}
                    </div>

                    {pt.actual !== null && (
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-[var(--text-secondary)]">
                          Cumulative Spend:
                        </span>
                        <span className="font-semibold text-[#f97316]">
                          {maskMoney(pt.actual)}
                        </span>
                      </div>
                    )}

                    {pt.actual === null && pt.projected !== null && (
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-[var(--text-secondary)]">
                          Projected Spend:
                        </span>
                        <span className="font-semibold text-[#fb923c]">
                          {maskMoney(pt.projected)}
                        </span>
                      </div>
                    )}

                    {pt.historicalAvg !== null && (
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-[var(--text-secondary)]">
                          Usual {burnCurve.priorMonthsUsed.length}M Pace:
                        </span>
                        <span className="font-medium text-[var(--text-primary)]">
                          {maskMoney(pt.historicalAvg)}
                        </span>
                      </div>
                    )}

                    {pt.actual !== null && pt.historicalAvg !== null && (
                      <div className="pt-1 border-t border-[var(--border-subtle)] flex items-center justify-between gap-4">
                        <span className="text-[var(--text-secondary)]">
                          Pace Variance:
                        </span>
                        <span
                          className={
                            pt.actual - pt.historicalAvg <= 0
                              ? 'font-semibold text-[var(--positive)]'
                              : 'font-semibold text-amber-400'
                          }
                        >
                          {maskMoney(pt.actual - pt.historicalAvg, { signed: true })}
                        </span>
                      </div>
                    )}
                  </div>
                );
              }}
            />

            {burnCurve.priorMonthsUsed.length > 0 && (
              <Line
                type="monotone"
                dataKey="historicalAvg"
                name="3M Historical Avg"
                stroke="#64748b"
                strokeWidth={1.75}
                strokeDasharray="4 4"
                dot={false}
                isAnimationActive={false}
              />
            )}

            {burnCurve.isInProgressMonth && (
              <Line
                type="monotone"
                dataKey="projected"
                name="Projected EOM"
                stroke="#fb923c"
                strokeWidth={1.75}
                strokeDasharray="5 4"
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
            )}

            <Area
              type="monotone"
              dataKey="actual"
              name="Actual Cumulative Spend"
              stroke="#f97316"
              strokeWidth={2.25}
              fill="url(#burnCurveGrad)"
              dot={false}
              activeDot={{ r: 4, fill: '#f97316' }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}
