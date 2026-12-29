import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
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
  Calendar,
  Globe2,
  Layers,
  MessageSquareText,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  buildAllocationDriftSeries,
  buildMonthlyVelocitySeries,
  buildTimelineSeries,
  computeCurrencyExposure,
  computeRangeAttributionSummary,
  filterMonthlyVelocityForRange,
  sortSnapshotsAsc,
  type AllocationDriftPoint,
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

const PILLAR_SERIES = [
  { key: 'liquid', pctKey: 'liquidPct', label: 'Liquid', color: '#38bdf8' },
  { key: 'investment', pctKey: 'investmentPct', label: 'Investments', color: '#fbbf24' },
  { key: 'blocked', pctKey: 'blockedPct', label: 'Blocked', color: '#94a3b8' },
] as const;

const CURRENCY_SERIES = [
  { key: 'PLN', pctKey: 'PLNPct', label: 'PLN', color: '#10b981' },
  { key: 'USD', pctKey: 'USDPct', label: 'USD', color: '#38bdf8' },
  { key: 'EUR', pctKey: 'EURPct', label: 'EUR', color: '#fbbf24' },
  { key: 'UAH', pctKey: 'UAHPct', label: 'UAH', color: '#14b8a6' },
] as const;

const CURRENCY_COLORS: Record<string, string> = {
  PLN: '#10b981',
  USD: '#38bdf8',
  EUR: '#fbbf24',
  UAH: '#14b8a6',
};

type DriftDimension = 'pillar' | 'currency';
type DriftScaleMode = 'absolute' | 'share';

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
  const [showConstantFx, setShowConstantFx] = useState(true);
  const [showForecast, setShowForecast] = useState(false);
  const [showMilestoneLine, setShowMilestoneLine] = useState(true);
  // Default Net Worth Trajectory to Net Worth only so min(liquid) never crushes Y-axis zoom
  const [visibleSeries, setVisibleSeries] = useState({
    netWorth: true,
    liquid: false,
    investment: false,
    blocked: false,
  });
  const [driftDimension, setDriftDimension] = useState<DriftDimension>('pillar');
  const [driftScale, setDriftScale] = useState<DriftScaleMode>('share');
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
  const latestSnapshot = sortedSnapshots[sortedSnapshots.length - 1] ?? null;

  // Global range-scoped attribution summary + per-account decomposition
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

  const allocationDriftData = useMemo(
    () =>
      buildAllocationDriftSeries(
        sortedSnapshots,
        accounts,
        baseCurrency,
        fx.rates,
        range
      ),
    [accounts, baseCurrency, fx.rates, range, sortedSnapshots]
  );

  // Extract event timeline chips from historical points with notes
  const timelineEvents = useMemo(
    () =>
      timelineData.filter(
        (pt): pt is TimelineChartPoint & { note: string; netWorth: number } =>
          !pt.isForecast && Boolean(pt.note) && typeof pt.netWorth === 'number'
      ),
    [timelineData]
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

  // Next active milestone target converted to baseCurrency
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
      if (
        visibleSeries.netWorth &&
        showConstantFx &&
        typeof pt.constantFxNetWorth === 'number'
      ) {
        values.push(pt.constantFxNetWorth);
      }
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
    showConstantFx,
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

  const monthlyVelocity = useMemo(
    () => filterMonthlyVelocityForRange(allMonthlyVelocity, sortedSnapshots, range),
    [allMonthlyVelocity, range, sortedSnapshots]
  );

  const currencyExposure = useMemo(
    () => computeCurrencyExposure(latestSnapshot, accounts, baseCurrency, fx.rates),
    [accounts, baseCurrency, fx.rates, latestSnapshot]
  );

  // Per-account waterfall rows with meaningful movement over the selected range
  const waterfallAccounts = useMemo(
    () =>
      rangeAttribution.perAccount
        .filter(
          (a) =>
            Math.abs(a.totalDeltaBase) > 0.01 ||
            Math.abs(a.realGrowthBase) > 0.01 ||
            Math.abs(a.fxImpactBase) > 0.01
        )
        .slice(0, 10),
    [rangeAttribution.perAccount]
  );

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

  const maskPctAxis = (val: number) => (privacyBlur ? '••%' : `${Math.round(val)}%`);

  if (sortedSnapshots.length === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Wealth Analytics</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Proportional UTC-noon timelines, FX vs Real Savings attribution, and allocation drift
          </p>
        </div>
        <Card className="p-10 text-center text-xs text-[var(--text-muted)]">
          Log or import snapshots to unlock historical charts and FX attribution analytics.
        </Card>
      </div>
    );
  }

  const latestDriftPoint =
    allocationDriftData[allocationDriftData.length - 1] ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Wealth Analytics</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Global range attribution · Constant-FX trajectory · Allocation drift &amp; per-account drivers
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

      {/* Range Attribution KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span>Net Worth Delta ({range})</span>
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
            <span>Cumulative Real Growth</span>
            <Badge tone="positive">FX-Stripped</Badge>
          </div>
          <div
            className={cn(
              'text-lg font-bold font-mono-num tracking-tight',
              rangeAttribution.cumulativeRealGrowth > 0
                ? 'text-[#10b981]'
                : rangeAttribution.cumulativeRealGrowth < 0
                  ? 'text-[var(--negative)]'
                  : 'text-[var(--text-primary)]'
            )}
          >
            <MoneyValue
              amount={rangeAttribution.cumulativeRealGrowth}
              currency={baseCurrency}
              signed
            />
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            Pure native deposits, cashflow &amp; market gains
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span>Cumulative FX Impact</span>
            <Badge tone="fx">Currency</Badge>
          </div>
          <div className="text-lg font-bold font-mono-num tracking-tight text-[#22d3ee]">
            <MoneyValue
              amount={rangeAttribution.cumulativeFxImpact}
              currency={baseCurrency}
              signed
            />
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            Exchange-rate tailwind / headwind in {baseCurrency}
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span>Monthly Real Velocity</span>
            <span className="text-[11px] text-[var(--text-muted)] font-mono-num">
              / 30.4d
            </span>
          </div>
          <div
            className={cn(
              'text-lg font-bold font-mono-num tracking-tight',
              rangeAttribution.monthlyRealVelocity > 0
                ? 'text-[var(--text-primary)]'
                : rangeAttribution.monthlyRealVelocity < 0
                  ? 'text-[var(--negative)]'
                  : 'text-[var(--text-secondary)]'
            )}
          >
            <MoneyValue
              amount={rangeAttribution.monthlyRealVelocity}
              currency={baseCurrency}
              signed
            />
            <span className="text-xs font-normal text-[var(--text-muted)]">/mo</span>
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            Time-weighted real wealth pace over {range}
          </div>
        </Card>
      </div>

      {/* 1. Net Worth Trajectory (with Constant-FX Net Worth comparison line) */}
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
              id="toggle-constant-fx"
              checked={showConstantFx}
              onCheckedChange={setShowConstantFx}
              label="Constant-FX Line"
            />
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
                  const fxGap =
                    !pt.isForecast &&
                    typeof pt.netWorth === 'number' &&
                    typeof pt.constantFxNetWorth === 'number'
                      ? Number((pt.netWorth - pt.constantFxNetWorth).toFixed(2))
                      : null;

                  return (
                    <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl min-w-[215px]">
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
                      {!pt.isForecast &&
                        visibleSeries.netWorth &&
                        showConstantFx &&
                        pt.constantFxNetWorth !== undefined && (
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-[var(--text-secondary)]">
                              Constant-FX NW
                            </span>
                            <span className="font-mono-num text-[#a78bfa]">
                              <MoneyValue
                                amount={pt.constantFxNetWorth}
                                currency={baseCurrency}
                              />
                            </span>
                          </div>
                        )}
                      {showConstantFx && fxGap !== null && Math.abs(fxGap) > 0.5 && (
                        <div className="flex items-center justify-between gap-4 text-[11px]">
                          <span className="text-[var(--text-muted)]">Historical vs Today FX</span>
                          <span className="font-mono-num text-[#22d3ee]">
                            <MoneyValue amount={fxGap} currency={baseCurrency} signed />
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

              {visibleSeries.netWorth && showConstantFx && (
                <Area
                  type="monotone"
                  dataKey="constantFxNetWorth"
                  stroke="#a78bfa"
                  strokeWidth={1.75}
                  strokeDasharray="4 3"
                  fill="none"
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

        {/* Event Timeline Strip Below Chart */}
        {(timelineEvents.length > 0 || highlightedPoint) && (
          <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
            {timelineEvents.length > 0 && (
              <>
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  <MessageSquareText className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  <span>Annotated Snapshot Events ({timelineEvents.length})</span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {timelineEvents.map((ev) => {
                    const isSelected = highlightedEventDate === ev.date;
                    return (
                      <button
                        key={ev.date}
                        type="button"
                        onMouseEnter={() => setHighlightedEventDate(ev.date)}
                        onClick={() =>
                          setHighlightedEventDate((curr) =>
                            curr === ev.date ? null : ev.date
                          )
                        }
                        className={cn(
                          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer max-w-[260px]',
                          isSelected
                            ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] border-transparent font-medium'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)]'
                        )}
                      >
                        <Calendar className="w-3 h-3 shrink-0" />
                        <span className="font-mono-num text-[11px] shrink-0">
                          {formatDisplayDate(ev.date, 'short')}
                        </span>
                        <span className="truncate">{ev.note}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {highlightedPoint && (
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
            )}
          </div>
        )}
      </Card>

      {/* 2. Stacked Pillar & Currency Allocation Drift Over Time */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              {driftDimension === 'pillar' ? (
                <Layers className="w-4 h-4 text-[var(--accent-primary)]" />
              ) : (
                <Globe2 className="w-4 h-4 text-[var(--accent-primary)]" />
              )}
              <span>
                {driftDimension === 'pillar'
                  ? 'Pillar Allocation Drift Over Time'
                  : 'Currency Exposure Drift Over Time'}
              </span>
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              How your {driftDimension === 'pillar' ? 'Liquid, Investment & Blocked pillars' : 'PLN, USD, EUR & UAH exposure'} shifted across {range}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* By Pillar | By Currency toggle */}
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs">
              <button
                type="button"
                onClick={() => setDriftDimension('pillar')}
                className={cn(
                  'px-2.5 py-1 font-medium rounded-md cursor-pointer transition-colors',
                  driftDimension === 'pillar'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                By Pillar
              </button>
              <button
                type="button"
                onClick={() => setDriftDimension('currency')}
                className={cn(
                  'px-2.5 py-1 font-medium rounded-md cursor-pointer transition-colors',
                  driftDimension === 'currency'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                By Currency
              </button>
            </div>

            {/* 100% Share | Absolute toggle */}
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs">
              <button
                type="button"
                onClick={() => setDriftScale('share')}
                className={cn(
                  'px-2.5 py-1 font-medium rounded-md cursor-pointer transition-colors',
                  driftScale === 'share'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                100% Share
              </button>
              <button
                type="button"
                onClick={() => setDriftScale('absolute')}
                className={cn(
                  'px-2.5 py-1 font-medium rounded-md cursor-pointer transition-colors',
                  driftScale === 'absolute'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                Absolute ({baseCurrency})
              </button>
            </div>
          </div>
        </div>

        <div className="h-[260px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={allocationDriftData}
              margin={{ top: 10, right: 16, left: 6, bottom: 4 }}
            >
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
                domain={driftScale === 'share' ? [0, 100] : ['auto', 'auto']}
                tickFormatter={driftScale === 'share' ? maskPctAxis : maskAxis}
                stroke="var(--chart-axis)"
                fontSize={11}
                tickLine={false}
                axisLine={false}
                width={68}
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const pt = payload[0].payload as AllocationDriftPoint;
                  const activeDefs =
                    driftDimension === 'pillar' ? PILLAR_SERIES : CURRENCY_SERIES;
                  return (
                    <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl min-w-[210px]">
                      <div className="font-semibold pb-1 border-b border-[var(--border-subtle)]">
                        {formatDisplayDate(pt.date)}
                      </div>
                      {activeDefs.map((s) => {
                        const absVal = pt[s.key];
                        const pctVal = pt[s.pctKey];
                        if (absVal <= 0 && pctVal <= 0) return null;
                        return (
                          <div key={s.key} className="flex items-center justify-between gap-4">
                            <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{ backgroundColor: s.color }}
                              />
                              <span>{s.label}</span>
                            </span>
                            <span className="font-mono-num font-medium">
                              <MoneyValue amount={absVal} currency={baseCurrency} compact />{' '}
                              <span className="text-[var(--text-muted)]">
                                ({pctVal.toFixed(1)}%)
                              </span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                }}
              />
              {(driftDimension === 'pillar' ? PILLAR_SERIES : CURRENCY_SERIES).map((s) => (
                <Area
                  key={s.key}
                  type="monotone"
                  stackId="drift"
                  dataKey={driftScale === 'share' ? s.pctKey : s.key}
                  stroke={s.color}
                  strokeWidth={1.5}
                  fill={s.color}
                  fillOpacity={0.28}
                  dot={false}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* Latest Snapshot Legend Summary */}
        {latestDriftPoint && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
            {driftDimension === 'pillar'
              ? PILLAR_SERIES.map((s) => (
                  <div
                    key={s.key}
                    className="wp-panel px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: s.color }}
                      />
                      <span>{s.label}</span>
                    </span>
                    <span className="font-mono-num font-semibold">
                      {privacyBlur ? '••%' : `${latestDriftPoint[s.pctKey].toFixed(1)}%`}
                    </span>
                  </div>
                ))
              : currencyExposure.map((item) => (
                  <div
                    key={item.currency}
                    className="wp-panel px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{
                          backgroundColor: CURRENCY_COLORS[item.currency] ?? '#10b981',
                        }}
                      />
                      <div>
                        <div className="font-semibold">{item.currency}</div>
                        <div className="text-[10px] text-[var(--text-muted)] font-mono-num">
                          <MoneyValue amount={item.nativeAmount} currency={item.currency} />
                        </div>
                      </div>
                    </div>
                    <div className="text-right font-mono-num">
                      <div className="font-semibold">
                        {privacyBlur ? '••%' : `${item.percentage.toFixed(1)}%`}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        <MoneyValue amount={item.baseAmount} currency={baseCurrency} compact />
                      </div>
                    </div>
                  </div>
                ))}
          </div>
        )}
      </Card>

      {/* 3. Monthly Net Worth Velocity (Scoped to selected range) */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>Monthly Net Worth Velocity ({range})</span>
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Time-weighted monthly Real Savings vs FX Impact with FX-stripped 3-month rolling average
            </p>
          </div>

          <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#10b981]" />
              Real Savings
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#22d3ee]" />
              FX Impact
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-[#fbbf24]" />
              3M Real Avg
            </span>
          </div>
        </div>

        {monthlyVelocity.length === 0 ? (
          <div className="py-10 text-center text-xs text-[var(--text-muted)]">
            Log at least two snapshots to compute monthly net worth velocity.
          </div>
        ) : (
          <div className="h-[290px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={monthlyVelocity}
                stackOffset="sign"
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
                      <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl min-w-[205px]">
                        <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--border-subtle)]">
                          <span className="font-semibold">{row.monthLabel}</span>
                          {row.isPartialMonth && <Badge tone="amber">In Progress</Badge>}
                          {row.isInterpolated && <Badge tone="neutral">Time-Split</Badge>}
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Total Delta</span>
                          <span className="font-mono-num font-semibold">
                            <MoneyValue amount={row.totalDelta} currency={baseCurrency} signed />
                          </span>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Real Savings</span>
                          <span className="font-mono-num text-[#10b981]">
                            <MoneyValue amount={row.realGrowth} currency={baseCurrency} signed />
                          </span>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">FX Impact</span>
                          <span className="font-mono-num text-[#22d3ee]">
                            <MoneyValue amount={row.fxImpact} currency={baseCurrency} signed />
                          </span>
                        </div>
                        <div className="flex justify-between gap-4 pt-1 border-t border-[var(--border-subtle)]">
                          <span className="text-[var(--text-secondary)]">3M Real Avg</span>
                          <span className="font-mono-num text-[#fbbf24]">
                            <MoneyValue amount={row.rolling3mAvg} currency={baseCurrency} signed />
                          </span>
                        </div>
                      </div>
                    );
                  }}
                />
                <Bar
                  dataKey="realGrowth"
                  stackId="velocity"
                  fill="#10b981"
                  radius={[3, 3, 0, 0]}
                  maxBarSize={38}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="fxImpact"
                  stackId="velocity"
                  fill="#22d3ee"
                  radius={[3, 3, 0, 0]}
                  maxBarSize={38}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="rolling3mAvg"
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

      {/* 4. Per-Account Growth & FX Attribution Waterfall */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>Per-Account Growth &amp; FX Attribution ({range})</span>
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Which accounts drove your Net Worth change — split into Real Growth vs. FX Impact
            </p>
          </div>

          <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#10b981]" />
              Real Growth
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#22d3ee]" />
              FX Impact
            </span>
          </div>
        </div>

        {sortedSnapshots.length < 2 || waterfallAccounts.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            Log at least two snapshots with balance or FX movement in this range to view per-account attribution.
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
                  stackOffset="sign"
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
                      return (
                        <div className="wp-card p-3 text-xs shadow-xl space-y-1.5 min-w-[225px]">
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
                            <span className="text-[var(--text-secondary)]">Total Delta</span>
                            <span className="font-mono-num font-semibold">
                              <MoneyValue
                                amount={acc.totalDeltaBase}
                                currency={baseCurrency}
                                signed
                              />
                            </span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-[var(--text-secondary)]">Real Growth</span>
                            <span className="font-mono-num text-[#10b981]">
                              <MoneyValue
                                amount={acc.realGrowthBase}
                                currency={baseCurrency}
                                signed
                              />
                            </span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-[var(--text-secondary)]">FX Impact</span>
                            <span className="font-mono-num text-[#22d3ee]">
                              <MoneyValue
                                amount={acc.fxImpactBase}
                                currency={baseCurrency}
                                signed
                              />
                            </span>
                          </div>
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
                    dataKey="realGrowthBase"
                    stackId="acctAttr"
                    fill="#10b981"
                    radius={[0, 3, 3, 0]}
                    maxBarSize={20}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="fxImpactBase"
                    stackId="acctAttr"
                    fill="#22d3ee"
                    radius={[0, 3, 3, 0]}
                    maxBarSize={20}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="lg:col-span-2 space-y-2 max-h-[380px] overflow-y-auto pr-1">
              {rangeAttribution.perAccount.map((acc) => (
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
                      <MoneyValue amount={acc.endBalanceNative} currency={acc.currency} />
                    </span>
                    <div className="flex items-center gap-2.5">
                      <span className="text-[#10b981]">
                        Real:{' '}
                        <MoneyValue
                          amount={acc.realGrowthBase}
                          currency={baseCurrency}
                          signed
                          compact
                        />
                      </span>
                      {Math.abs(acc.fxImpactBase) > 0.01 && (
                        <span className="text-[#22d3ee]">
                          FX:{' '}
                          <MoneyValue
                            amount={acc.fxImpactBase}
                            currency={baseCurrency}
                            signed
                            compact
                          />
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
