import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Calendar,
  Gauge,
  MessageSquareText,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  buildMonthlyVelocitySeries,
  buildTimelineSeries,
  computeCurrencyExposure,
  sortSnapshotsAsc,
  type TimelineChartPoint,
  type TimeRangeKey,
} from '@shared/analytics';
import { formatDisplayDate, getTodayInTimeZone, utcNoonMsToDate } from '@shared/dates';
import {
  computeSnapshotValuation,
  convertCurrency,
  formatMoney,
} from '@shared/fx';
import { computeLiquidRunway } from '@shared/spendingIntelligence';
import { Badge, Card, MoneyValue, Switch } from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';

const RANGES: TimeRangeKey[] = ['30D', '90D', '6M', '1Y', 'ALL'];

const CURRENCY_COLORS: Record<string, string> = {
  PLN: '#10b981',
  USD: '#38bdf8',
  EUR: '#fbbf24',
  UAH: '#14b8a6',
};

export function ChartsPage() {
  const {
    accounts,
    snapshots,
    milestones,
    pkoStatus,
    pkoTransactions,
    baseCurrency,
    fx,
    privacyBlur,
  } = useWealth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [range, setRange] = useState<TimeRangeKey>('ALL');
  const [zeroBaseline, setZeroBaseline] = useState(false);
  const [showForecast, setShowForecast] = useState(false); // OFF by default per spec
  const [showMilestoneLine, setShowMilestoneLine] = useState(true);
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
  const latestSnapshot = sortedSnapshots[sortedSnapshots.length - 1] ?? null;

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

  const monthlyVelocity = useMemo(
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

  const latestValuation = useMemo(
    () =>
      latestSnapshot
        ? computeSnapshotValuation(latestSnapshot, accounts, baseCurrency, fx.rates)
        : null,
    [accounts, baseCurrency, fx.rates, latestSnapshot]
  );

  const liquidRunway = useMemo(
    () =>
      computeLiquidRunway({
        liquidPillarBase: latestValuation?.pillars.liquid ?? 0,
        baseCurrency,
        latestRates: fx.rates,
        pkoTransactions,
        todayStr: todayWarsaw,
        lastSyncAt: pkoStatus?.lastSyncAt,
      }),
    [
      baseCurrency,
      fx.rates,
      latestValuation?.pillars.liquid,
      pkoStatus?.lastSyncAt,
      pkoTransactions,
      todayWarsaw,
    ]
  );

  const pillarDonutData = useMemo(() => {
    if (!latestValuation) return [];
    return [
      {
        name: 'Liquid',
        value: Math.max(0, Number(latestValuation.pillars.liquid.toFixed(2))),
        color: '#38bdf8',
      },
      {
        name: 'Investments',
        value: Math.max(0, Number(latestValuation.pillars.investment.toFixed(2))),
        color: '#fbbf24',
      },
      {
        name: 'Blocked',
        value: Math.max(0, Number(latestValuation.pillars.blocked.toFixed(2))),
        color: '#94a3b8',
      },
    ].filter((d) => d.value > 0);
  }, [latestValuation]);

  const currencyExposure = useMemo(
    () => computeCurrencyExposure(latestSnapshot, accounts, baseCurrency, fx.rates),
    [accounts, baseCurrency, fx.rates, latestSnapshot]
  );

  const rankedAccounts = useMemo(() => {
    if (!latestSnapshot || !latestValuation) return [];
    return accounts
      .filter((a) => !a.isArchived)
      .map((a) => ({
        id: a.id,
        name: a.name,
        currency: a.currency,
        color: a.color,
        baseBalance: Number((latestValuation.byAccountBase[a.id] ?? 0).toFixed(2)),
      }))
      .filter((a) => a.baseBalance > 0)
      .sort((a, b) => b.baseBalance - a.baseBalance);
  }, [accounts, latestSnapshot, latestValuation]);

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
            Proportional UTC-noon timelines, FX vs Real Savings velocity, and currency exposure
          </p>
        </div>
        <Card className="p-10 text-center text-xs text-[var(--text-muted)]">
          Log or import snapshots to unlock historical charts and FX attribution analytics.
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
            True time-scaled timeline · Real savings vs FX attribution · Portfolio exposure
          </p>
        </div>

        {/* Time Range Selector */}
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

      {/* Cross-Wealth Liquid Runway KPI Strip (Read-Only PKO Burn Bridge) */}
      {pkoTransactions.length > 0 && (
        <Card
          className="p-4 flex flex-wrap items-center justify-between gap-4"
          title={
            liquidRunway.hasEnoughHistory && !privacyBlur
              ? `Liquid Pillar (${formatMoney(liquidRunway.liquidPillarBase, baseCurrency)}) ÷ Trailing ${liquidRunway.windowDays}d Avg Monthly Burn (${formatMoney(liquidRunway.avgMonthlyBurnBase ?? 0, baseCurrency)}/mo)`
              : 'Liquid Runway = Liquid Pillar Total ÷ Trailing Avg Monthly Real Net Spending'
          }
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-sky-500/12 border border-sky-500/25 flex items-center justify-center shrink-0">
              <Gauge className="w-4.5 h-4.5 text-sky-400" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Liquid Runway
                </span>
                {liquidRunway.hasEnoughHistory ? (
                  <Badge tone="sky">
                    {liquidRunway.isInfiniteRunway
                      ? '∞ mo runway'
                      : `${(liquidRunway.runwayMonths ?? 0).toFixed(1)} mo runway`}
                  </Badge>
                ) : (
                  <Badge tone="neutral">
                    Need 30d+ PKO history ({liquidRunway.historySpanDays}d synced)
                  </Badge>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                Liquid Pillar ÷ Trailing {liquidRunway.hasEnoughHistory ? `${liquidRunway.windowDays}d` : '180d'} Avg Monthly Real Net Spending
              </p>
            </div>
          </div>

          {liquidRunway.hasEnoughHistory && (
            <div className="flex flex-wrap items-center gap-5 text-xs tabular-nums">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Liquid Pillar
                </div>
                <div className="font-semibold text-[var(--text-primary)]">
                  <MoneyValue
                    amount={liquidRunway.liquidPillarBase}
                    currency={baseCurrency}
                  />
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Avg Monthly Burn
                </div>
                <div className="font-semibold text-[#f97316]">
                  <MoneyValue
                    amount={liquidRunway.avgMonthlyBurnBase ?? 0}
                    currency={baseCurrency}
                  />
                  <span className="text-[var(--text-muted)] font-normal">/mo</span>
                </div>
              </div>
              <Link
                to="/expenses"
                className="text-xs font-medium text-[var(--accent-primary)] hover:underline"
              >
                Inspect burn →
              </Link>
            </div>
          )}
        </Card>
      )}

      {/* 1. Net Worth Trend (AreaChart with UTC Noon time axis) */}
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
                  formatDisplayDate(utcNoonMsToDate(ms), range === '30D' || range === '90D' ? 'short' : 'axis')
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

        {/* Event Timeline Strip Below Chart (unclipped note chips + Cmd+K highlighted snapshot!) */}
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

      {/* 2. Monthly Net Worth Velocity (Real Savings vs FX Impact + 3M Rolling Average) */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>Monthly Net Worth Velocity</span>
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Decomposed into Real Savings vs FX Impact with 3-month rolling average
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
              3M Rolling Avg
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
                      <div className="wp-card p-3 text-xs space-y-1.5 shadow-xl min-w-[195px]">
                        <div className="font-semibold pb-1 border-b border-[var(--border-subtle)]">
                          {row.monthLabel}
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-[var(--text-secondary)]">Total Velocity</span>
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
                          <span className="text-[var(--text-secondary)]">3M Rolling Avg</span>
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

      {/* 3. Allocation & Currency Exposure Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Pillar Donut */}
        <Card className="p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold">Pillar Allocation</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Liquid vs Investment vs Blocked capital
            </p>
          </div>

          <div className="h-[190px]">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={pillarDonutData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={78}
                  paddingAngle={2}
                  isAnimationActive={false}
                >
                  {pillarDonutData.map((entry) => (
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
                          <MoneyValue amount={item.value} currency={baseCurrency} />
                        </div>
                      </div>
                    );
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div className="space-y-2">
            {pillarDonutData.map((p) => {
              const total = pillarDonutData.reduce((s, x) => s + x.value, 0);
              const pct = total > 0 ? (p.value / total) * 100 : 0;
              return (
                <div key={p.name} className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-2 text-[var(--text-secondary)]">
                    <span
                      className="w-2.5 h-2.5 rounded-full"
                      style={{ backgroundColor: p.color }}
                    />
                    <span>{p.name}</span>
                  </span>
                  <span className="font-mono-num font-medium">
                    <MoneyValue amount={p.value} currency={baseCurrency} compact />{' '}
                    <span className="text-[var(--text-muted)]">({pct.toFixed(1)}%)</span>
                  </span>
                </div>
              );
            })}
          </div>
        </Card>

        {/* Currency Exposure Breakdown */}
        <Card className="p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold">Currency Exposure</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Share of Net Worth by native account currency
            </p>
          </div>

          <div className="h-3 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden flex">
            {currencyExposure
              .filter((c) => c.percentage > 0)
              .map((c) => (
                <div
                  key={c.currency}
                  style={{
                    width: `${c.percentage}%`,
                    backgroundColor: CURRENCY_COLORS[c.currency] ?? '#10b981',
                  }}
                  title={`${c.currency}: ${c.percentage}%`}
                />
              ))}
          </div>

          <div className="space-y-2.5 pt-1">
            {currencyExposure.map((item) => (
              <div
                key={item.currency}
                className="wp-panel px-3.5 py-2.5 flex items-center justify-between text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: CURRENCY_COLORS[item.currency] }}
                  />
                  <div>
                    <div className="font-semibold">{item.currency}</div>
                    <div className="text-[11px] text-[var(--text-muted)] font-mono-num">
                      <MoneyValue amount={item.nativeAmount} currency={item.currency} />
                    </div>
                  </div>
                </div>
                <div className="text-right font-mono-num">
                  <div className="font-semibold">{item.percentage.toFixed(1)}%</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    <MoneyValue amount={item.baseAmount} currency={baseCurrency} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Card>

        {/* Ranked Account Balances Horizontal Bar Chart */}
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold">Ranked Accounts</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Converted to {baseCurrency}
              </p>
            </div>
            <Sparkles className="w-4 h-4 text-[var(--text-muted)]" />
          </div>

          {rankedAccounts.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              No positive account balances
            </div>
          ) : (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={rankedAccounts.slice(0, 8)}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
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
                    dataKey="name"
                    width={96}
                    stroke="var(--chart-axis)"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--bg-elevated)', opacity: 0.45 }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const acc = payload[0].payload as {
                        name: string;
                        currency: string;
                        color: string;
                        baseBalance: number;
                      };
                      return (
                        <div className="wp-card px-3 py-2 text-xs shadow-xl space-y-0.5">
                          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: acc.color }}
                            />
                            <span>{acc.name}</span>
                            <span className="text-[10px] font-mono-num text-[var(--text-muted)]">
                              ({acc.currency})
                            </span>
                          </div>
                          <div className="font-mono-num text-[var(--text-secondary)]">
                            <MoneyValue amount={acc.baseBalance} currency={baseCurrency} />
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="baseBalance" radius={[0, 4, 4, 0]} maxBarSize={22} isAnimationActive={false}>
                    {rankedAccounts.slice(0, 8).map((entry) => (
                      <Cell key={entry.id} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
