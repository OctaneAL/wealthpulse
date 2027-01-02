import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  buildMonthlyVelocitySeries,
  buildTimelineSeries,
  computeRangeAttributionSummary,
  filterMonthlyVelocityForRange,
  sortSnapshotsAsc,
  type RangeAccountAttributionItem,
  type TimelineChartPoint,
  type TimeRangeKey,
} from '@shared/analytics';
import { formatDisplayDate, getTodayInTimeZone, utcNoonMsToDate } from '@shared/dates';
import { convertCurrency, formatMoney } from '@shared/fx';
import { Badge, Card, MoneyValue, PillarBadge, Switch } from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';

const RANGES: TimeRangeKey[] = ['30D', '90D', '6M', '1Y', 'ALL'];

export function ChartsPage() {
  const {
    accounts,
    snapshots,
    milestones,
    baseCurrency,
    fx,
    privacyBlur,
  } = useWealth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [range, setRange] = useState<TimeRangeKey>('ALL');
  const [zeroBaseline, setZeroBaseline] = useState(false);
  const [showForecast, setShowForecast] = useState(false);
  const [showMilestoneLine, setShowMilestoneLine] = useState(true);
  // Show Net Worth, Liquid, and Investments all enabled by default
  const [visibleSeries, setVisibleSeries] = useState({
    netWorth: true,
    liquid: true,
    investment: true,
    blocked: false,
  });
  const [highlightedEventDate, setHighlightedEventDate] = useState<string | null>(null);

  // Support global Cmd/Ctrl+K jump to a specific snapshot (?highlight=YYYY-MM-DD)
  useEffect(() => {
    const highlightParam = searchParams.get('highlight');
    if (!highlightParam) return;
    setRange('ALL');
    setHighlightedEventDate(highlightParam);
    const cleaned = new URLSearchParams(searchParams);
    cleaned.delete('highlight');
    setSearchParams(cleaned, { replace: true });
  }, [searchParams, setSearchParams]);

  const todayWarsaw = useMemo(() => getTodayInTimeZone('Europe/Warsaw'), []);
  const sortedSnapshots = useMemo(() => sortSnapshotsAsc(snapshots), [snapshots]);

  const rangeAttribution = useMemo(
    () =>
      computeRangeAttributionSummary(
        sortedSnapshots,
        accounts,
        baseCurrency,
        fx.rates,
        range
      ),
    [accounts, baseCurrency, fx.rates, range, sortedSnapshots]
  );

  const timelineData = useMemo(
    () =>
      buildTimelineSeries(
        sortedSnapshots,
        accounts,
        baseCurrency,
        fx.rates,
        range,
        showForecast
      ),
    [accounts, baseCurrency, fx.rates, range, showForecast, sortedSnapshots]
  );

  const highlightedPoint = useMemo(
    () =>
      timelineData.find(
        (pt): pt is TimelineChartPoint & { netWorth: number } =>
          !pt.isForecast &&
          pt.date === highlightedEventDate &&
          typeof pt.netWorth === 'number'
      ) ?? null,
    [highlightedEventDate, timelineData]
  );

  const nextMilestoneTargetBase = useMemo(() => {
    const active = [...milestones]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .find((m) => !m.isAccomplished);
    if (!active) return null;
    const targetBase = convertCurrency(
      active.targetAmount,
      active.currency,
      baseCurrency,
      null,
      fx.rates
    );
    return {
      title: active.title,
      value: Number(targetBase.toFixed(2)),
    };
  }, [baseCurrency, fx.rates, milestones]);

  // Compute auto-padded Y-axis domain ([min * 0.97, max * 1.03]) or Zero Baseline
  const yDomain = useMemo<[number, number]>(() => {
    const values: number[] = [];
    for (const pt of timelineData) {
      if (visibleSeries.netWorth && typeof pt.netWorth === 'number') values.push(pt.netWorth);
      if (visibleSeries.liquid && typeof pt.liquid === 'number') values.push(pt.liquid);
      if (visibleSeries.investment && typeof pt.investment === 'number') {
        values.push(pt.investment);
      }
      if (visibleSeries.blocked && typeof pt.blocked === 'number') {
        values.push(pt.blocked);
      }
      if (showForecast && typeof pt.forecastNetWorth === 'number') {
        values.push(pt.forecastNetWorth);
      }
    }

    if (values.length > 0 && showMilestoneLine && nextMilestoneTargetBase) {
      values.push(nextMilestoneTargetBase.value);
    }

    if (values.length === 0) return [0, 1000];
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);

    if (zeroBaseline) {
      const upper = maxVal <= 0 ? 100 : Math.ceil(maxVal * 1.05);
      return [Math.min(0, Math.floor(minVal * 1.03)), upper];
    }

    if (Math.abs(maxVal - minVal) < 1) {
      const pad = Math.max(50, Math.abs(maxVal) * 0.05);
      return [Math.floor(minVal - pad), Math.ceil(maxVal + pad)];
    }

    const low = minVal >= 0 ? Math.floor(minVal * 0.97) : Math.floor(minVal * 1.03);
    const high = maxVal >= 0 ? Math.ceil(maxVal * 1.03) : Math.ceil(maxVal * 0.97);
    return [low, high];
  }, [
    nextMilestoneTargetBase,
    showForecast,
    showMilestoneLine,
    timelineData,
    visibleSeries,
    zeroBaseline,
  ]);

  const allMonthlyVelocity = useMemo(
    () =>
      buildMonthlyVelocitySeries(
        sortedSnapshots,
        accounts,
        baseCurrency,
        fx.rates,
        todayWarsaw
      ),
    [accounts, baseCurrency, fx.rates, sortedSnapshots, todayWarsaw]
  );

  const monthlyVelocity = useMemo(() => {
    const filtered = filterMonthlyVelocityForRange(
      allMonthlyVelocity,
      sortedSnapshots,
      range
    );
    const indexByMonth = new Map(
      allMonthlyVelocity.map((pt, idx) => [pt.month, idx])
    );

    return filtered.map((pt) => {
      const fullIdx = indexByMonth.get(pt.month) ?? 0;
      const completedWindow: number[] = [];
      for (let j = fullIdx; j >= 0 && completedWindow.length < 3; j--) {
        const candidate = allMonthlyVelocity[j];
        if (!candidate.isPartialMonth) {
          completedWindow.push(candidate.totalDelta);
        }
      }
      const rolling3mTotalAvg =
        completedWindow.length > 0
          ? Number(
              (
                completedWindow.reduce((sum, v) => sum + v, 0) /
                completedWindow.length
              ).toFixed(2)
            )
          : pt.totalDelta;

      return {
        ...pt,
        rolling3mTotalAvg,
      };
    });
  }, [allMonthlyVelocity, range, sortedSnapshots]);

  const waterfallAccounts = useMemo(
    () =>
      rangeAttribution.perAccount
        .filter((a) => Math.abs(a.totalDeltaBase) > 0.01)
        .slice(0, 10),
    [rangeAttribution.perAccount]
  );

  const rangeSummaryMetrics = useMemo(() => {
    const histPts = timelineData.filter((pt) => !pt.isForecast);
    const startPt = histPts[0] ?? null;
    const endPt = histPts[histPts.length - 1] ?? null;
    const hasInterval = histPts.length >= 2 && startPt && endPt;

    const startLiquid = startPt?.liquid ?? 0;
    const endLiquid = endPt?.liquid ?? 0;
    const startInvestment = startPt?.investment ?? 0;
    const endInvestment = endPt?.investment ?? 0;

    const liquidDelta = hasInterval
      ? Number((endLiquid - startLiquid).toFixed(2))
      : 0;
    const investmentDelta = hasInterval
      ? Number((endInvestment - startInvestment).toFixed(2))
      : 0;
    const monthlyNetWorthPace =
      rangeAttribution.spanDays > 0
        ? Number(
            (
              (rangeAttribution.totalNetWorthDelta / rangeAttribution.spanDays) *
              30.4375
            ).toFixed(2)
          )
        : 0;

    return {
      liquidCurrent: endLiquid,
      liquidDelta,
      investmentCurrent: endInvestment,
      investmentDelta,
      monthlyNetWorthPace,
    };
  }, [rangeAttribution.spanDays, rangeAttribution.totalNetWorthDelta, timelineData]);

  const toggleSeries = (key: keyof typeof visibleSeries) => {
    setVisibleSeries((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.netWorth && !next.liquid && !next.investment && !next.blocked) {
        return prev;
      }
      return next;
    });
  };

  const maskAxis = (val: number) =>
    privacyBlur ? '•••' : formatMoney(val, baseCurrency, { compact: true, decimals: 0 });

  if (sortedSnapshots.length === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Wealth Analytics</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Portfolio growth · Monthly savings · Account breakdown
          </p>
        </div>
        <Card className="p-10 text-center text-xs text-[var(--text-muted)]">
          Log or import snapshots to unlock historical wealth charts.
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Wealth Analytics</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Portfolio growth · Monthly savings · Account breakdown
          </p>
        </div>

        {/* Global Time Range Selector (controls entire page) */}
        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={cn(
                'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer',
                range === r
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {/* Period Summary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span>Net Worth Change ({range})</span>
            {rangeAttribution.totalDeltaPct !== null && !privacyBlur && (
              <Badge
                tone={
                  rangeAttribution.totalNetWorthDelta >= 0 ? 'positive' : 'negative'
                }
              >
                {rangeAttribution.totalNetWorthDelta > 0 ? '+' : ''}
                {rangeAttribution.totalDeltaPct.toFixed(1)}%
              </Badge>
            )}
          </div>
          <div
            className={cn(
              'text-lg font-bold font-mono-num tracking-tight',
              rangeAttribution.totalNetWorthDelta > 0
                ? 'text-[var(--positive)]'
                : rangeAttribution.totalNetWorthDelta < 0
                  ? 'text-[var(--negative)]'
                  : 'text-[var(--text-primary)]'
            )}
          >
            <MoneyValue
              amount={rangeAttribution.totalNetWorthDelta}
              currency={baseCurrency}
              signed
            />
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {rangeAttribution.startDate && rangeAttribution.endDate
              ? `${formatDisplayDate(rangeAttribution.startDate, 'short')} → ${formatDisplayDate(rangeAttribution.endDate, 'short')} (${rangeAttribution.spanDays}d)`
              : 'Single snapshot logged'}
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span>Monthly Growth Pace</span>
          </div>
          <div
            className={cn(
              'text-lg font-bold font-mono-num tracking-tight',
              rangeSummaryMetrics.monthlyNetWorthPace > 0
                ? 'text-[var(--text-primary)]'
                : rangeSummaryMetrics.monthlyNetWorthPace < 0
                  ? 'text-[var(--negative)]'
                  : 'text-[var(--text-secondary)]'
            )}
          >
            <MoneyValue
              amount={rangeSummaryMetrics.monthlyNetWorthPace}
              currency={baseCurrency}
              signed
            />
            <span className="text-xs font-normal text-[var(--text-muted)]">/mo</span>
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            Average monthly net worth change over {range}
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#38bdf8]" />
              <span>Liquid Change ({range})</span>
            </span>
          </div>
          <div
            className={cn(
              'text-lg font-bold font-mono-num tracking-tight',
              rangeSummaryMetrics.liquidDelta > 0
                ? 'text-[#38bdf8]'
                : rangeSummaryMetrics.liquidDelta < 0
                  ? 'text-[var(--negative)]'
                  : 'text-[var(--text-primary)]'
            )}
          >
            <MoneyValue
              amount={rangeSummaryMetrics.liquidDelta}
              currency={baseCurrency}
              signed
            />
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            Now:{' '}
            <MoneyValue
              amount={rangeSummaryMetrics.liquidCurrent}
              currency={baseCurrency}
            />
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#fbbf24]" />
              <span>Investments Change ({range})</span>
            </span>
          </div>
          <div
            className={cn(
              'text-lg font-bold font-mono-num tracking-tight',
              rangeSummaryMetrics.investmentDelta > 0
                ? 'text-[#fbbf24]'
                : rangeSummaryMetrics.investmentDelta < 0
                  ? 'text-[var(--negative)]'
                  : 'text-[var(--text-primary)]'
            )}
          >
            <MoneyValue
              amount={rangeSummaryMetrics.investmentDelta}
              currency={baseCurrency}
              signed
            />
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            Now:{' '}
            <MoneyValue
              amount={rangeSummaryMetrics.investmentCurrent}
              currency={baseCurrency}
            />
          </div>
        </Card>
      </div>

      {/* 1. Net Worth Trajectory */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold mr-2">Net Worth Trajectory</h2>
            {[
              { key: 'netWorth' as const, label: 'Net Worth', color: '#10b981' },
              { key: 'liquid' as const, label: 'Liquid', color: '#38bdf8' },
              { key: 'investment' as const, label: 'Investments', color: '#fbbf24' },
              { key: 'blocked' as const, label: 'Blocked', color: '#94a3b8' },
            ].map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => toggleSeries(s.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-opacity cursor-pointer',
                  visibleSeries[s.key]
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border-[var(--border-subtle)]'
                    : 'opacity-40 bg-transparent text-[var(--text-muted)] border-[var(--border-subtle)]'
                )}
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                <span>{s.label}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <Switch
              id="toggle-zero-baseline"
              checked={zeroBaseline}
              onCheckedChange={setZeroBaseline}
              label="Zero Baseline"
            />
            <Switch
              id="toggle-forecast"
              checked={showForecast}
              onCheckedChange={setShowForecast}
              label="90D Forecast"
            />
            {nextMilestoneTargetBase && (
              <Switch
                id="toggle-milestone-ref"
                checked={showMilestoneLine}
                onCheckedChange={setShowMilestoneLine}
                label="Goal Line"
              />
            )}
          </div>
        </div>

        <div className="h-[340px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={timelineData} margin={{ top: 10, right: 16, left: 6, bottom: 4 }}>
              <defs>
                <linearGradient id="nwGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.28} />
                  <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="liqGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.16} />
                  <stop offset="95%" stopColor="#38bdf8" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="invGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#fbbf24" stopOpacity={0.16} />
                  <stop offset="95%" stopColor="#fbbf24" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="blkGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#94a3b8" stopOpacity={0.16} />
                  <stop offset="95%" stopColor="#94a3b8" stopOpacity={0} />
                </linearGradient>
              </defs>

              <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />

              <XAxis
                dataKey="epochMs"
                type="number"
                scale="time"
                domain={['dataMin', 'dataMax']}
                tickFormatter={(ms: number) =>
                  formatDisplayDate(
                    utcNoonMsToDate(ms),
                    range === '30D' || range === '90D' ? 'short' : 'axis'
                  )
                }
                stroke="var(--chart-axis)"
                fontSize={11}
                tickLine={false}
                axisLine={false}
                minTickGap={36}
              />

              <YAxis
                domain={yDomain}
                tickFormatter={maskAxis}
                stroke="var(--chart-axis)"
                fontSize={11}
                tickLine={false}
                axisLine={false}
                width={68}
              />

              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const pt = payload[0].payload as TimelineChartPoint;
                  return (
                    <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl min-w-[195px]">
                      <div className="flex items-center justify-between gap-3 pb-1 border-b border-[var(--border-subtle)]">
                        <span className="font-semibold">{formatDisplayDate(pt.date)}</span>
                        {pt.isForecast && <Badge tone="fx">Forecast</Badge>}
                      </div>
                      {!pt.isForecast && visibleSeries.netWorth && pt.netWorth !== undefined && (
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Net Worth</span>
                          <span className="font-mono-num font-semibold text-[#10b981]">
                            <MoneyValue amount={pt.netWorth} currency={baseCurrency} />
                          </span>
                        </div>
                      )}
                      {!pt.isForecast && visibleSeries.liquid && pt.liquid !== undefined && (
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Liquid</span>
                          <span className="font-mono-num text-[#38bdf8]">
                            <MoneyValue amount={pt.liquid} currency={baseCurrency} />
                          </span>
                        </div>
                      )}
                      {!pt.isForecast &&
                        visibleSeries.investment &&
                        pt.investment !== undefined && (
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-[var(--text-secondary)]">Investments</span>
                            <span className="font-mono-num text-[#fbbf24]">
                              <MoneyValue amount={pt.investment} currency={baseCurrency} />
                            </span>
                          </div>
                        )}
                      {!pt.isForecast &&
                        visibleSeries.blocked &&
                        pt.blocked !== undefined && (
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-[var(--text-secondary)]">Blocked</span>
                            <span className="font-mono-num text-[#94a3b8]">
                              <MoneyValue amount={pt.blocked} currency={baseCurrency} />
                            </span>
                          </div>
                        )}
                      {showForecast && pt.forecastNetWorth !== undefined && pt.isForecast && (
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Projected NW</span>
                          <span className="font-mono-num font-semibold text-[#22d3ee]">
                            <MoneyValue amount={pt.forecastNetWorth} currency={baseCurrency} />
                          </span>
                        </div>
                      )}
                      {pt.note && (
                        <div className="pt-1 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] max-w-[240px]">
                          {pt.note}
                        </div>
                      )}
                    </div>
                  );
                }}
              />

              {showMilestoneLine && nextMilestoneTargetBase && (
                <ReferenceLine
                  y={nextMilestoneTargetBase.value}
                  stroke="#10b981"
                  strokeDasharray="4 4"
                  strokeOpacity={0.65}
                  label={{
                    value: `Goal: ${nextMilestoneTargetBase.title}`,
                    position: 'insideTopRight',
                    fill: 'var(--text-secondary)',
                    fontSize: 11,
                  }}
                />
              )}

              {visibleSeries.blocked && (
                <Area
                  type="monotone"
                  dataKey="blocked"
                  stroke="#94a3b8"
                  strokeWidth={1.75}
                  fill="url(#blkGrad)"
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              )}

              {visibleSeries.liquid && (
                <Area
                  type="monotone"
                  dataKey="liquid"
                  stroke="#38bdf8"
                  strokeWidth={1.75}
                  fill="url(#liqGrad)"
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              )}

              {visibleSeries.investment && (
                <Area
                  type="monotone"
                  dataKey="investment"
                  stroke="#fbbf24"
                  strokeWidth={1.75}
                  fill="url(#invGrad)"
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              )}

              {visibleSeries.netWorth && (
                <Area
                  type="monotone"
                  dataKey="netWorth"
                  stroke="#10b981"
                  strokeWidth={2.25}
                  fill="url(#nwGrad)"
                  dot={timelineData.length <= 35 ? { r: 2.5, fill: '#10b981' } : false}
                  activeDot={{ r: 4.5 }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              )}

              {showForecast && (
                <Area
                  type="monotone"
                  dataKey="forecastNetWorth"
                  stroke="#22d3ee"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                  fill="none"
                  dot={{ r: 2.5, fill: '#22d3ee' }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              )}

              {highlightedPoint && (
                <ReferenceDot
                  x={highlightedPoint.epochMs}
                  y={highlightedPoint.netWorth}
                  r={6}
                  fill="#10b981"
                  stroke="#ffffff"
                  strokeWidth={2}
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* Highlighted Snapshot Banner (when jumped to via Command Palette search) */}
        {highlightedPoint && (
          <div className="pt-3 border-t border-[var(--border-subtle)]">
            <div className="wp-panel px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-[var(--text-primary)] mr-2">
                  {formatDisplayDate(highlightedPoint.date)}:
                </span>
                <span className="text-[var(--text-secondary)]">
                  {highlightedPoint.note || 'Highlighted snapshot'}
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="font-mono-num font-semibold text-[var(--accent-primary)]">
                  <MoneyValue
                    amount={highlightedPoint.netWorth}
                    currency={baseCurrency}
                  />
                </span>
                <button
                  type="button"
                  onClick={() => setHighlightedEventDate(null)}
                  aria-label="Clear highlighted snapshot"
                  className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* 2. Monthly Wealth Changes */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>Monthly Net Worth Growth ({range})</span>
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Month-by-month net worth change alongside 3-month rolling average
            </p>
          </div>

          <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#10b981]" />
              Monthly Change
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-[#fbbf24]" />
              3M Average
            </span>
          </div>
        </div>

        {monthlyVelocity.length === 0 ? (
          <div className="py-10 text-center text-xs text-[var(--text-muted)]">
            Log at least two snapshots to view monthly wealth growth.
          </div>
        ) : (
          <div className="h-[290px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={monthlyVelocity}
                margin={{ top: 10, right: 16, left: 6, bottom: 4 }}
              >
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="monthLabel"
                  stroke="var(--chart-axis)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  tickFormatter={maskAxis}
                  stroke="var(--chart-axis)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  width={68}
                />
                <ReferenceLine y={0} stroke="var(--border-strong)" />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const row = payload[0].payload as (typeof monthlyVelocity)[number];
                    return (
                      <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl min-w-[195px]">
                        <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--border-subtle)]">
                          <span className="font-semibold">{row.monthLabel}</span>
                          {row.isPartialMonth && <Badge tone="amber">In Progress</Badge>}
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Net Worth Change</span>
                          <span
                            className={cn(
                              'font-mono-num font-semibold',
                              row.totalDelta >= 0
                                ? 'text-[#10b981]'
                                : 'text-[var(--negative)]'
                            )}
                          >
                            <MoneyValue amount={row.totalDelta} currency={baseCurrency} signed />
                          </span>
                        </div>
                        <div className="flex justify-between gap-4 pt-1 border-t border-[var(--border-subtle)]">
                          <span className="text-[var(--text-secondary)]">3M Average</span>
                          <span className="font-mono-num text-[#fbbf24]">
                            <MoneyValue
                              amount={row.rolling3mTotalAvg}
                              currency={baseCurrency}
                              signed
                            />
                          </span>
                        </div>
                      </div>
                    );
                  }}
                />
                <Bar
                  dataKey="totalDelta"
                  radius={[3, 3, 0, 0]}
                  maxBarSize={38}
                  isAnimationActive={false}
                >
                  {monthlyVelocity.map((entry) => (
                    <Cell
                      key={entry.month}
                      fill={entry.totalDelta >= 0 ? '#10b981' : '#ef4444'}
                    />
                  ))}
                </Bar>
                <Line
                  type="monotone"
                  dataKey="rolling3mTotalAvg"
                  stroke="#fbbf24"
                  strokeWidth={2}
                  dot={{ r: 3, fill: '#fbbf24' }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      {/* 3. Account Growth Breakdown */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>Account Growth Breakdown ({range})</span>
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              How much each account changed over {range}
            </p>
          </div>

          <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#10b981]" />
              Increase
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#ef4444]" />
              Decrease
            </span>
          </div>
        </div>

        {sortedSnapshots.length < 2 || waterfallAccounts.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            Log at least two snapshots with balance changes in this range to view account breakdown.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-5 items-start">
            <div
              className="lg:col-span-3 w-full"
              style={{ height: `${Math.max(220, waterfallAccounts.length * 38)}px` }}
            >
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={waterfallAccounts}
                  layout="vertical"
                  margin={{ top: 6, right: 16, left: 6, bottom: 6 }}
                >
                  <CartesianGrid
                    stroke="var(--chart-grid)"
                    strokeDasharray="3 3"
                    horizontal={false}
                  />
                  <XAxis
                    type="number"
                    tickFormatter={maskAxis}
                    stroke="var(--chart-axis)"
                    fontSize={10}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="accountName"
                    width={118}
                    stroke="var(--chart-axis)"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                  />
                  <ReferenceLine x={0} stroke="var(--border-strong)" />
                  <Tooltip
                    cursor={{ fill: 'var(--bg-elevated)', opacity: 0.45 }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const acc = payload[0].payload as RangeAccountAttributionItem;
                      const nativeDelta = Number(
                        (acc.endBalanceNative - acc.startBalanceNative).toFixed(2)
                      );
                      return (
                        <div className="wp-card p-3 text-xs shadow-xl space-y-1.5 min-w-[205px]">
                          <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--border-subtle)]">
                            <span className="inline-flex items-center gap-1.5 font-semibold">
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{ backgroundColor: acc.color }}
                              />
                              <span>{acc.accountName}</span>
                            </span>
                            <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                              {acc.currency}
                            </span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-[var(--text-secondary)]">Change ({baseCurrency})</span>
                            <span
                              className={cn(
                                'font-mono-num font-semibold',
                                acc.totalDeltaBase >= 0
                                  ? 'text-[#10b981]'
                                  : 'text-[var(--negative)]'
                              )}
                            >
                              <MoneyValue
                                amount={acc.totalDeltaBase}
                                currency={baseCurrency}
                                signed
                              />
                            </span>
                          </div>
                          {acc.currency !== baseCurrency &&
                            Math.abs(nativeDelta) >= 0.01 && (
                              <div className="flex justify-between gap-4">
                                <span className="text-[var(--text-secondary)]">
                                  Change ({acc.currency})
                                </span>
                                <span className="font-mono-num text-[var(--text-primary)]">
                                  <MoneyValue
                                    amount={nativeDelta}
                                    currency={acc.currency}
                                    signed
                                  />
                                </span>
                              </div>
                            )}
                          <div className="flex justify-between gap-4 pt-1 border-t border-[var(--border-subtle)] text-[11px]">
                            <span className="text-[var(--text-muted)]">Current Balance</span>
                            <span className="font-mono-num text-[var(--text-secondary)]">
                              <MoneyValue
                                amount={acc.endBalanceNative}
                                currency={acc.currency}
                              />
                            </span>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar
                    dataKey="totalDeltaBase"
                    radius={[0, 3, 3, 0]}
                    maxBarSize={20}
                    isAnimationActive={false}
                  >
                    {waterfallAccounts.map((entry) => (
                      <Cell
                        key={entry.accountId}
                        fill={entry.totalDeltaBase >= 0 ? '#10b981' : '#ef4444'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="lg:col-span-2 space-y-2 max-h-[380px] overflow-y-auto pr-1">
              {rangeAttribution.perAccount.map((acc) => {
                const nativeDelta = Number(
                  (acc.endBalanceNative - acc.startBalanceNative).toFixed(2)
                );
                return (
                  <div
                    key={acc.accountId}
                    className="wp-panel px-3 py-2.5 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: acc.color }}
                        />
                        <span className="font-semibold truncate">{acc.accountName}</span>
                        <PillarBadge pillar={acc.pillar} />
                      </div>
                      <span
                        className={cn(
                          'font-mono-num font-semibold shrink-0',
                          acc.totalDeltaBase > 0
                            ? 'text-[var(--positive)]'
                            : acc.totalDeltaBase < 0
                              ? 'text-[var(--negative)]'
                              : 'text-[var(--text-secondary)]'
                        )}
                      >
                        <MoneyValue
                          amount={acc.totalDeltaBase}
                          currency={baseCurrency}
                          signed
                        />
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        Now:{' '}
                        <MoneyValue amount={acc.endBalanceNative} currency={acc.currency} />
                      </span>
                      {acc.currency !== baseCurrency &&
                        Math.abs(nativeDelta) >= 0.01 && (
                          <span>
                            <MoneyValue
                              amount={nativeDelta}
                              currency={acc.currency}
                              signed
                            />
                          </span>
                        )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
