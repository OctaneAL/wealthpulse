import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Calculator,
  Check,
  Clock,
  Landmark,
  RotateCcw,
  Save,
} from 'lucide-react';
import {
  computeAccountStaleness,
  evaluateTypoGuard,
  sortSnapshotsAsc,
  type TypoGuardResult,
} from '@shared/analytics';
import { getTodayInTimeZone, isValidDateString } from '@shared/dates';
import { computeSnapshotValuation, convertCurrency, formatMoney } from '@shared/fx';
import { evaluateInlineMath } from '@shared/math';
import type { Pillar } from '@shared/schemas';
import { DatePicker } from '../components/ui/DatePicker';
import {
  Badge,
  Button,
  Card,
  Modal,
  MoneyValue,
  PillarBadge,
} from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';

function formatRelativeAge(isoStr: string | null | undefined): string | null {
  if (!isoStr) return null;
  const parsedMs = new Date(isoStr).getTime();
  if (Number.isNaN(parsedMs)) return null;
  const diffMin = Math.max(0, Math.floor((Date.now() - parsedMs) / 60_000));
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function UpdateSnapshotPage() {
  const { accounts, snapshots, baseCurrency, fx, pkoStatus, privacyBlur, saveSnapshot } =
    useWealth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const initialDate = useMemo(() => {
    const param = searchParams.get('date');
    if (param && isValidDateString(param)) return param;
    return getTodayInTimeZone('Europe/Warsaw');
  }, [searchParams]);

  const [selectedDate, setSelectedDate] = useState<string>(initialDate);
  const [rawInputs, setRawInputs] = useState<Record<string, string>>({});
  const [committedValues, setCommittedValues] = useState<Record<string, number>>({});
  const [prefilledValues, setPrefilledValues] = useState<Record<string, number>>({});
  const [modifiedIds, setModifiedIds] = useState<Set<string>>(new Set());
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [typoGuardState, setTypoGuardState] = useState<{
    guard: TypoGuardResult;
    balancesToSave: Record<string, number>;
  } | null>(null);

  const pkoBalanceAge = useMemo(
    () => formatRelativeAge(pkoStatus?.latestBalanceAt),
    [pkoStatus?.latestBalanceAt]
  );

  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const sortedSnapshots = useMemo(() => sortSnapshotsAsc(snapshots), [snapshots]);

  const activeAccounts = useMemo(
    () =>
      accounts
        .filter((a) => !a.isArchived)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [accounts]
  );

  const existingForDate = useMemo(
    () => sortedSnapshots.find((s) => s.date === selectedDate) ?? null,
    [selectedDate, sortedSnapshots]
  );

  // Most recent snapshot strictly prior to selectedDate
  const priorSnapshot = useMemo(() => {
    for (let i = sortedSnapshots.length - 1; i >= 0; i--) {
      if (sortedSnapshots[i].date < selectedDate) {
        return sortedSnapshots[i];
      }
    }
    return null;
  }, [selectedDate, sortedSnapshots]);

  // Pre-fill balances whenever selectedDate or account list changes
  useEffect(() => {
    const fallbackSnap =
      priorSnapshot ?? sortedSnapshots[sortedSnapshots.length - 1] ?? null;

    const nextRaw: Record<string, string> = {};
    const nextNum: Record<string, number> = {};

    for (const acc of activeAccounts) {
      const val =
        existingForDate?.balances[acc.id] ??
        fallbackSnap?.balances[acc.id] ??
        0;
      const cleanVal = Number(Number(val).toFixed(2));
      nextNum[acc.id] = cleanVal;
      nextRaw[acc.id] = String(cleanVal);
    }

    setPrefilledValues(nextNum);
    setCommittedValues(nextNum);
    setRawInputs(nextRaw);
    setModifiedIds(new Set());
    setFieldErrors({});
    setNote(existingForDate?.note ?? '');
  }, [activeAccounts, existingForDate, priorSnapshot, selectedDate, sortedSnapshots]);

  const commitField = (accountId: string, rawText?: string): number | null => {
    const text = rawText ?? rawInputs[accountId] ?? '0';
    const baseForRelative = committedValues[accountId] ?? prefilledValues[accountId] ?? 0;
    const evaluated = evaluateInlineMath(text, baseForRelative);

    if (!evaluated.ok) {
      setFieldErrors((prev) => ({ ...prev, [accountId]: evaluated.error }));
      return null;
    }

    setFieldErrors((prev) => {
      if (!(accountId in prev)) return prev;
      const copy = { ...prev };
      delete copy[accountId];
      return copy;
    });

    const val = evaluated.value;
    setCommittedValues((prev) => ({ ...prev, [accountId]: val }));
    setRawInputs((prev) => ({ ...prev, [accountId]: String(val) }));

    const prefilled = prefilledValues[accountId] ?? 0;
    setModifiedIds((prev) => {
      const next = new Set(prev);
      if (Math.abs(val - prefilled) >= 0.005) {
        next.add(accountId);
      } else {
        next.delete(accountId);
      }
      return next;
    });

    return val;
  };

  const resetField = (accountId: string) => {
    const orig = prefilledValues[accountId] ?? 0;
    setCommittedValues((prev) => ({ ...prev, [accountId]: orig }));
    setRawInputs((prev) => ({ ...prev, [accountId]: String(orig) }));
    setModifiedIds((prev) => {
      const next = new Set(prev);
      next.delete(accountId);
      return next;
    });
    setFieldErrors((prev) => {
      const copy = { ...prev };
      delete copy[accountId];
      return copy;
    });
  };

  // Live preview balances (evaluate in-flight valid input or fall back to committed value,
  // preserving archived accounts' balances when editing an existing snapshot)
  const liveBalances = useMemo(() => {
    const out: Record<string, number> = {};
    for (const acc of activeAccounts) {
      const raw = rawInputs[acc.id] ?? '';
      const base = committedValues[acc.id] ?? prefilledValues[acc.id] ?? 0;
      const parsed = evaluateInlineMath(raw, base);
      out[acc.id] = parsed.ok ? parsed.value : committedValues[acc.id] ?? 0;
    }
    if (existingForDate) {
      for (const [accId, bal] of Object.entries(existingForDate.balances)) {
        if (!(accId in out)) {
          out[accId] = bal;
        }
      }
    }
    return out;
  }, [activeAccounts, committedValues, existingForDate, prefilledValues, rawInputs]);

  const liveValuation = useMemo(
    () =>
      computeSnapshotValuation(
        { balances: liveBalances, fxRates: existingForDate?.fxRates ?? fx.rates },
        accounts,
        baseCurrency,
        fx.rates
      ),
    [accounts, baseCurrency, existingForDate?.fxRates, fx.rates, liveBalances]
  );

  const priorValuation = useMemo(
    () =>
      priorSnapshot
        ? computeSnapshotValuation(priorSnapshot, accounts, baseCurrency, fx.rates)
        : null,
    [accounts, baseCurrency, fx.rates, priorSnapshot]
  );

  const totalLiveDeltaBase = priorValuation
    ? liveValuation.netWorth - priorValuation.netWorth
    : 0;

  const validateAllAndPrepareBalances = (): Record<string, number> | null => {
    const finalBalances: Record<string, number> = {};
    let hasError = false;

    for (const acc of activeAccounts) {
      const res = commitField(acc.id, rawInputs[acc.id]);
      if (res === null) {
        hasError = true;
      } else {
        finalBalances[acc.id] = res;
      }
    }

    if (hasError) return null;

    // Preserve archived accounts' balances if editing an existing snapshot that had them
    if (existingForDate) {
      for (const [accId, bal] of Object.entries(existingForDate.balances)) {
        if (!(accId in finalBalances)) {
          finalBalances[accId] = bal;
        }
      }
    }

    return finalBalances;
  };

  const executeSave = async (balancesToSave: Record<string, number>) => {
    setSaving(true);
    try {
      await saveSnapshot({
        date: selectedDate,
        note: note.trim() || null,
        balances: balancesToSave,
      });
      setTypoGuardState(null);
      navigate('/');
    } finally {
      setSaving(false);
    }
  };

  const handleRequestSave = async () => {
    const finalBalances = validateAllAndPrepareBalances();
    if (!finalBalances) return;

    const guard = evaluateTypoGuard(
      priorSnapshot,
      finalBalances,
      accounts,
      baseCurrency,
      fx.rates,
      fx.rates,
      0.15
    );

    if (guard.triggered) {
      setTypoGuardState({ guard, balancesToSave: finalBalances });
      return;
    }

    await executeSave(finalBalances);
  };

  const groupedByPillar = useMemo(() => {
    const groups: Array<{ pillar: Pillar; title: string; items: typeof activeAccounts }> = [
      {
        pillar: 'liquid',
        title: 'Liquid Accounts (Cash & Bank)',
        items: activeAccounts.filter((a) => a.pillar === 'liquid'),
      },
      {
        pillar: 'investment',
        title: 'Investments & Brokerage',
        items: activeAccounts.filter((a) => a.pillar === 'investment'),
      },
      {
        pillar: 'blocked',
        title: 'Blocked & Restricted Capital',
        items: activeAccounts.filter((a) => a.pillar === 'blocked'),
      },
    ];
    return groups.filter((g) => g.items.length > 0);
  }, [activeAccounts]);

  if (activeAccounts.length === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Log Daily Snapshot</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Fast balance logger with carry-forward and inline math
          </p>
        </div>
        <Card className="p-8 text-center space-y-3">
          <p className="text-xs text-[var(--text-secondary)]">
            Add at least one active account in Settings (or import from Firestore) before logging a snapshot.
          </p>
          <Button variant="primary" onClick={() => navigate('/settings')}>
            Go to Settings
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Date Picker */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">Log Daily Snapshot</h1>
            {existingForDate ? (
              <Badge tone="amber">Editing {selectedDate}</Badge>
            ) : (
              <Badge tone="positive">New Snapshot</Badge>
            )}
          </div>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Supports inline math:{' '}
            <code className="px-1 py-0.5 rounded bg-[var(--bg-elevated)] font-mono-num">
              12400 - 320
            </code>
            ,{' '}
            <code className="px-1 py-0.5 rounded bg-[var(--bg-elevated)] font-mono-num">
              5000 + 125.50
            </code>
            , or relative{' '}
            <code className="px-1 py-0.5 rounded bg-[var(--bg-elevated)] font-mono-num">
              +450
            </code>{' '}
            on Tab / Enter / Blur
          </p>
        </div>

        <div className="flex items-center gap-2">
          <DatePicker
            id="snapshot-date-picker"
            value={selectedDate}
            onChange={(d) => d && setSelectedDate(d)}
            highlightedDates={sortedSnapshots.map((s) => s.date)}
          />
          <Button
            size="md"
            variant="secondary"
            onClick={() => setSelectedDate(getTodayInTimeZone('Europe/Warsaw'))}
          >
            Today
          </Button>
        </div>
      </div>

      {/* Live Net Worth Preview Bar */}
      <Card className="p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-6">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
              Projected Net Worth ({baseCurrency})
            </div>
            <div className="text-2xl font-bold mt-0.5">
              <MoneyValue amount={liveValuation.netWorth} currency={baseCurrency} />
            </div>
          </div>

          {priorSnapshot && (
            <div>
              <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                vs Prior ({priorSnapshot.date})
              </div>
              <div
                className={cn(
                  'text-sm font-semibold mt-1',
                  totalLiveDeltaBase >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                )}
              >
                <MoneyValue amount={totalLiveDeltaBase} currency={baseCurrency} signed />
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
          <span>
            <strong className="text-[var(--text-primary)] tabular-nums">
              {modifiedIds.size}
            </strong>{' '}
            / {activeAccounts.length} modified
          </span>
          <Button
            id="save-snapshot-top-btn"
            variant="primary"
            disabled={saving}
            onClick={() => void handleRequestSave()}
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving...' : 'Save Snapshot'}</span>
          </Button>
        </div>
      </Card>

      {/* Account Balance Rows Grouped by Pillar */}
      <div className="space-y-5">
        {groupedByPillar.map((group) => (
          <Card key={group.pillar} className="p-0 overflow-hidden">
            <div className="px-5 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                {group.title}
              </span>
              <PillarBadge pillar={group.pillar} />
            </div>

            <div className="divide-y divide-[var(--border-subtle)]">
              {group.items.map((acc) => {
                const isModified = modifiedIds.has(acc.id);
                const rawText = rawInputs[acc.id] ?? '';
                const baseForRel = committedValues[acc.id] ?? prefilledValues[acc.id] ?? 0;
                const liveEval = evaluateInlineMath(rawText, baseForRel);
                const currentNum = liveEval.ok
                  ? liveEval.value
                  : committedValues[acc.id] ?? 0;

                const priorBal = Number(priorSnapshot?.balances[acc.id] ?? prefilledValues[acc.id] ?? 0);
                const nativeDelta = currentNum - priorBal;
                const staleness = computeAccountStaleness(
                  sortedSnapshots,
                  acc.id,
                  selectedDate
                );
                const err = fieldErrors[acc.id];

                const allOrderedIds = activeAccounts.map((a) => a.id);
                const currentIdx = allOrderedIds.indexOf(acc.id);

                return (
                  <div
                    key={acc.id}
                    className={cn(
                      'px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors',
                      isModified
                        ? 'bg-[var(--accent-primary-soft)]/35'
                        : 'bg-transparent hover:bg-[var(--bg-elevated)]/30'
                    )}
                  >
                    {/* Left: Account Info + Carry-Forward / Staleness State */}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: acc.color }}
                        />
                        <span className="text-sm font-medium text-[var(--text-primary)]">
                          {acc.name}
                        </span>
                        <span className="text-xs font-mono-num text-[var(--text-muted)]">
                          {acc.currency}
                        </span>

                        {isModified ? (
                          <Badge tone="positive">
                            <Check className="w-3 h-3" />
                            Modified
                          </Badge>
                        ) : (
                          <Badge tone="neutral">Carried forward</Badge>
                        )}

                        {!isModified && staleness.unchangedDays >= 1 && (
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium tabular-nums',
                              staleness.unchangedDays >= 14
                                ? 'bg-amber-500/15 text-amber-400'
                                : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                            )}
                          >
                            <Clock className="w-2.5 h-2.5" />
                            Unchanged {staleness.unchangedDays}d
                          </span>
                        )}
                      </div>

                      <div className="text-[11px] text-[var(--text-muted)] pl-4.5 flex items-center gap-3">
                        <span>
                          Prior:{' '}
                          <span className={cn(privacyBlur && 'privacy-blur')}>
                            {formatMoney(priorBal, acc.currency)}
                          </span>
                        </span>
                        {acc.currency !== baseCurrency && (
                          <span className={cn(privacyBlur && 'privacy-blur')}>
                            ≈{' '}
                            {formatMoney(
                              convertCurrency(currentNum, acc.currency, baseCurrency, fx.rates),
                              baseCurrency
                            )}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Right: Opt-In PKO Hint + Live Delta + Math Input + Reset */}
                    <div className="flex flex-wrap items-center gap-2.5 sm:justify-end">
                      {acc.isPkoLinked && pkoStatus?.latestBalance != null && (
                        <div
                          title={
                            pkoStatus.latestBalanceAt
                              ? `PKO balance synced at ${pkoStatus.latestBalanceAt}`
                              : undefined
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/12 border border-sky-500/25 text-xs text-sky-400 tabular-nums shrink-0"
                        >
                          <Landmark className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            PKO Live
                            {pkoBalanceAge ? ` (${pkoBalanceAge})` : ''}:
                          </span>
                          <span
                            className={cn(
                              'font-mono-num font-semibold',
                              privacyBlur && 'privacy-blur'
                            )}
                          >
                            {new Intl.NumberFormat('en-US', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            }).format(pkoStatus.latestBalance)}{' '}
                            PLN
                          </span>
                          <button
                            id={`apply-pko-live-${acc.id}`}
                            type="button"
                            onClick={() => {
                              commitField(acc.id, pkoStatus.latestBalance!.toFixed(2));
                            }}
                            className="ml-1 px-1.5 py-0.5 rounded bg-sky-500/20 hover:bg-sky-500/35 text-[11px] font-semibold text-sky-300 transition-colors cursor-pointer"
                          >
                            Apply
                          </button>
                        </div>
                      )}

                      {/* Live ± Delta Pill */}
                      {Math.abs(nativeDelta) >= 0.005 && (
                        <span
                          className={cn(
                            'px-2 py-1 rounded-md text-xs font-mono-num font-semibold shrink-0',
                            nativeDelta > 0
                              ? 'bg-[var(--positive-soft)] text-[var(--positive)]'
                              : 'bg-[var(--negative-soft)] text-[var(--negative)]',
                            privacyBlur && 'privacy-blur'
                          )}
                        >
                          {formatMoney(nativeDelta, acc.currency, { signed: true })}
                        </span>
                      )}

                      <div className="relative w-full sm:w-48">
                        <input
                          ref={(el) => {
                            inputRefs.current[acc.id] = el;
                          }}
                          id={`balance-input-${acc.id}`}
                          type="text"
                          inputMode="decimal"
                          value={rawText}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRawInputs((prev) => ({ ...prev, [acc.id]: val }));
                            if (fieldErrors[acc.id]) {
                              setFieldErrors((prev) => {
                                const copy = { ...prev };
                                delete copy[acc.id];
                                return copy;
                              });
                            }
                          }}
                          onFocus={(e) => {
                            setFocusedId(acc.id);
                            e.currentTarget.select();
                          }}
                          onBlur={() => {
                            setFocusedId((prev) => (prev === acc.id ? null : prev));
                            commitField(acc.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const res = commitField(acc.id);
                              if (res !== null) {
                                const nextId = allOrderedIds[currentIdx + 1];
                                if (nextId) {
                                  inputRefs.current[nextId]?.focus();
                                }
                              }
                            }
                          }}
                          className={cn(
                            'wp-input w-full h-9 pl-3 pr-11 text-right font-mono-num text-sm',
                            isModified && 'border-[var(--accent-primary)] font-semibold',
                            err && 'border-[var(--negative)]',
                            privacyBlur && focusedId !== acc.id && 'privacy-blur'
                          )}
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-mono-num text-[var(--text-muted)] pointer-events-none">
                          {acc.currency}
                        </span>

                        {liveEval.ok && liveEval.isExpression && (
                          <div className="text-[11px] text-[var(--accent-primary)] font-mono-num text-right mt-1 flex items-center justify-end gap-1">
                            <Calculator className="w-3 h-3" />
                            <span className={cn(privacyBlur && 'privacy-blur')}>
                              = {formatMoney(liveEval.value, acc.currency)}
                            </span>
                          </div>
                        )}
                        {err && (
                          <div className="text-[11px] text-[var(--negative)] text-right mt-1">
                            {err}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={!isModified}
                        onClick={() => resetField(acc.id)}
                        title="Reset to carried-forward balance"
                        className="h-9 w-8 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-20 disabled:pointer-events-none cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        ))}
      </div>

      {/* Optional Snapshot Note & Bottom Save */}
      <Card className="p-5 space-y-4">
        <div>
          <label
            htmlFor="snapshot-note-input"
            className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
          >
            Event Note (Optional — appears on the Wealth Analytics Event Timeline Strip)
          </label>
          <input
            id="snapshot-note-input"
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Received quarterly dividend, paid annual taxes, moved emergency fund..."
            className="wp-input w-full h-9 px-3 text-sm"
          />
        </div>

        <div className="flex items-center justify-end gap-2.5">
          <Button variant="ghost" onClick={() => navigate('/')}>
            Cancel
          </Button>
          <Button
            id="save-snapshot-bottom-btn"
            variant="primary"
            size="lg"
            disabled={saving}
            onClick={() => void handleRequestSave()}
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving Snapshot...' : `Save Snapshot (${selectedDate})`}</span>
          </Button>
        </div>
      </Card>

      {/* >15% Typo Guard Confirmation Modal */}
      <Modal
        open={Boolean(typoGuardState)}
        onClose={() => setTypoGuardState(null)}
        title="Large Net Worth Spike Detected (>15%)"
        subtitle="Verify there are no extra or missing zeros before saving this snapshot."
        maxWidthClass="max-w-lg"
      >
        {typoGuardState && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-amber-500/12 border border-amber-500/25 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <div className="font-semibold text-[var(--text-primary)]">
                  Net Worth changed by{' '}
                  <span className="tabular-nums">
                    {typoGuardState.guard.deltaPct >= 0 ? '+' : ''}
                    {typoGuardState.guard.deltaPct.toFixed(1)}%
                  </span>{' '}
                  <span className={cn(privacyBlur && 'privacy-blur')}>
                    ({formatMoney(typoGuardState.guard.deltaBase, baseCurrency, { signed: true })})
                  </span>
                </div>
                <div
                  className={cn(
                    'text-[var(--text-secondary)] tabular-nums',
                    privacyBlur && 'privacy-blur'
                  )}
                >
                  Prior: {formatMoney(typoGuardState.guard.prevNetWorth, baseCurrency)} → New:{' '}
                  {formatMoney(typoGuardState.guard.newNetWorth, baseCurrency)}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-[var(--text-secondary)]">
                Top Accounts Driving This Change:
              </div>
              <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden max-h-56 overflow-y-auto">
                {typoGuardState.guard.culprits.slice(0, 5).map((c) => (
                  <div
                    key={c.accountId}
                    className="px-3.5 py-2.5 flex items-center justify-between text-xs bg-[var(--bg-surface)]"
                  >
                    <div>
                      <div className="font-semibold">{c.accountName}</div>
                      <div
                        className={cn(
                          'text-[11px] text-[var(--text-muted)] font-mono-num',
                          privacyBlur && 'privacy-blur'
                        )}
                      >
                        {formatMoney(c.prevBalance, c.currency)} →{' '}
                        {formatMoney(c.newBalance, c.currency)}
                      </div>
                    </div>
                    <div
                      className={cn(
                        'font-mono-num font-semibold text-right',
                        c.deltaBase >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]',
                        privacyBlur && 'privacy-blur'
                      )}
                    >
                      <div>{formatMoney(c.deltaNative, c.currency, { signed: true })}</div>
                      {c.currency !== baseCurrency && (
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {formatMoney(c.deltaBase, baseCurrency, { signed: true })}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <Button variant="secondary" onClick={() => setTypoGuardState(null)}>
                Go Back &amp; Fix
              </Button>
              <Button
                id="confirm-typo-guard-save-btn"
                variant="primary"
                disabled={saving}
                onClick={() => void executeSave(typoGuardState.balancesToSave)}
              >
                {saving ? 'Saving...' : 'Confirm & Save Snapshot'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
