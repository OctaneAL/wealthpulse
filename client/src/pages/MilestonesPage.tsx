import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Circle,
  Edit2,
  Plus,
  Sparkles,
  Target,
  Trash2,
} from 'lucide-react';
import { sortSnapshotsAsc } from '@shared/analytics';
import { formatDisplayDate } from '@shared/dates';
import { computeSnapshotValuation, convertCurrency } from '@shared/fx';
import {
  CURRENCIES,
  type Currency,
  type Milestone,
  type MilestoneAnalysisResponse,
} from '@shared/schemas';
import { DatePicker } from '../components/ui/DatePicker';
import {
  Badge,
  Button,
  Card,
  Modal,
  MoneyValue,
} from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { api } from '../lib/api';
import { cn } from '../lib/utils';

export function MilestonesPage() {
  const {
    milestones,
    snapshots,
    accounts,
    baseCurrency,
    fx,
    privacyBlur,
    createMilestone,
    updateMilestone,
    reorderMilestones,
    deleteMilestone,
    pushToast,
  } = useWealth();

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Milestone | null>(null);
  const [title, setTitle] = useState('');
  const [targetAmountStr, setTargetAmountStr] = useState('');
  const [currency, setCurrency] = useState<Currency>(baseCurrency);
  const [targetDate, setTargetDate] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<MilestoneAnalysisResponse | null>(null);

  const orderedMilestones = useMemo(
    () => [...milestones].sort((a, b) => a.sortOrder - b.sortOrder),
    [milestones]
  );

  const currentNetWorthBase = useMemo(() => {
    const sorted = sortSnapshotsAsc(snapshots);
    const latest = sorted[sorted.length - 1];
    if (!latest) return 0;
    return computeSnapshotValuation(latest, accounts, baseCurrency, fx.rates).netWorth;
  }, [accounts, baseCurrency, fx.rates, snapshots]);

  const openCreate = () => {
    setEditing(null);
    setTitle('');
    setTargetAmountStr('');
    setCurrency(baseCurrency);
    setTargetDate(null);
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (m: Milestone) => {
    setEditing(m);
    setTitle(m.title);
    setTargetAmountStr(String(m.targetAmount));
    setCurrency(m.currency);
    setTargetDate(m.targetDate);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError('Milestone title is required');
      return;
    }
    const amt = Number(targetAmountStr.replace(',', '.'));
    if (!Number.isFinite(amt) || amt <= 0) {
      setFormError('Target amount must be positive');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      if (editing) {
        await updateMilestone(editing.id, {
          title: title.trim(),
          targetAmount: amt,
          currency,
          targetDate,
        });
      } else {
        await createMilestone({
          title: title.trim(),
          targetAmount: amt,
          currency,
          targetDate,
          isAccomplished: false,
        });
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save milestone');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= orderedMilestones.length) return;
    const ids = orderedMilestones.map((m) => m.id);
    [ids[index], ids[targetIdx]] = [ids[targetIdx], ids[index]];
    await reorderMilestones(ids);
  };

  const handleToggleAccomplished = async (m: Milestone) => {
    await updateMilestone(m.id, { isAccomplished: !m.isAccomplished });
  };

  const handleAnalyze = async () => {
    setAnalyzing(true);
    try {
      const res = await api.analyzeMilestones();
      setAnalysis(res);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Analysis failed', 'error');
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Wealth Milestones</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Reorderable targets · Accomplishment tracking · Real-savings ETA projections
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            id="analyze-milestones-btn"
            variant="secondary"
            disabled={analyzing || orderedMilestones.length === 0}
            onClick={() => void handleAnalyze()}
          >
            <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>{analyzing ? 'Analyzing...' : 'Analyze Velocity & ETAs'}</span>
          </Button>
          <Button id="add-milestone-btn" variant="primary" onClick={openCreate}>
            <Plus className="w-4 h-4" />
            <span>New Milestone</span>
          </Button>
        </div>
      </div>

      {/* AI / Deterministic Analysis Card */}
      {analysis && (
        <Card className="p-5 space-y-3 border-[var(--border-strong)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
              <h2 className="text-sm font-semibold">Milestone Velocity Forecast</h2>
            </div>
            <Badge tone={analysis.source === 'gemini' ? 'positive' : 'fx'}>
              {analysis.source === 'gemini' ? 'Gemini 2.5 Flash' : 'Deterministic Math'}
            </Badge>
          </div>

          <p
            className={cn(
              'text-xs font-medium text-[var(--text-primary)] leading-relaxed',
              privacyBlur && 'privacy-blur'
            )}
          >
            {analysis.summary}
          </p>

          <ul
            className={cn(
              'space-y-1.5 text-xs text-[var(--text-secondary)] list-disc pl-4',
              privacyBlur && 'privacy-blur'
            )}
          >
            {analysis.insights.map((ins, i) => (
              <li key={i}>{ins}</li>
            ))}
          </ul>
        </Card>
      )}

      {/* Milestones List */}
      {orderedMilestones.length === 0 ? (
        <Card className="p-10 text-center space-y-3">
          <Target className="w-6 h-6 text-[var(--text-muted)] mx-auto" />
          <p className="text-xs text-[var(--text-muted)]">
            No milestones yet. Define your next net worth target to track progress across charts.
          </p>
        </Card>
      ) : (
        <div className="space-y-3">
          {orderedMilestones.map((m, idx) => {
            const nwInGoalCur = convertCurrency(
              currentNetWorthBase,
              baseCurrency,
              m.currency,
              null,
              fx.rates
            );
            const pct = m.isAccomplished
              ? 100
              : m.targetAmount > 0
                ? Math.min(100, Math.max(0, (nwInGoalCur / m.targetAmount) * 100))
                : 100;
            const remaining = Math.max(0, m.targetAmount - nwInGoalCur);
            const projected = analysis?.projections.find((p) => p.milestoneId === m.id);

            return (
              <Card
                key={m.id}
                className={cn('p-5 space-y-3 transition-opacity', m.isAccomplished && 'opacity-75')}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <button
                      type="button"
                      onClick={() => void handleToggleAccomplished(m)}
                      title={m.isAccomplished ? 'Reopen milestone' : 'Mark accomplished'}
                      className="mt-0.5 text-[var(--text-muted)] hover:text-[var(--accent-primary)] cursor-pointer"
                    >
                      {m.isAccomplished ? (
                        <CheckCircle2 className="w-5 h-5 text-[var(--accent-primary)]" />
                      ) : (
                        <Circle className="w-5 h-5" />
                      )}
                    </button>

                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            'text-sm font-semibold',
                            m.isAccomplished && 'line-through text-[var(--text-secondary)]'
                          )}
                        >
                          {m.title}
                        </span>
                        {m.isAccomplished ? (
                          <Badge tone="positive">
                            Accomplished{' '}
                            {m.accomplishedDate ? formatDisplayDate(m.accomplishedDate) : ''}
                          </Badge>
                        ) : idx === orderedMilestones.findIndex((x) => !x.isAccomplished) ? (
                          <Badge tone="fx">Active Focus</Badge>
                        ) : null}
                      </div>

                      <div className="text-xs text-[var(--text-secondary)] mt-1 flex flex-wrap items-center gap-3">
                        <span>
                          Target:{' '}
                          <strong className="text-[var(--text-primary)]">
                            <MoneyValue amount={m.targetAmount} currency={m.currency} />
                          </strong>
                        </span>
                        {m.targetDate && (
                          <span>Deadline: {formatDisplayDate(m.targetDate)}</span>
                        )}
                        {projected?.projectedDate && !m.isAccomplished && (
                          <span className="text-[var(--accent-primary)] font-medium">
                            Projected ETA: {formatDisplayDate(projected.projectedDate)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Reorder + Edit + Delete Controls */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => void handleMove(idx, -1)}
                      aria-label="Move milestone up"
                      className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-25 cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === orderedMilestones.length - 1}
                      onClick={() => void handleMove(idx, 1)}
                      aria-label="Move milestone down"
                      className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-25 cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(m)}
                      aria-label="Edit milestone"
                      className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (window.confirm(`Delete milestone "${m.title}"?`)) {
                          void deleteMilestone(m.id);
                        }
                      }}
                      aria-label="Delete milestone"
                      className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--negative)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="space-y-1.5 pl-8">
                  <div className="h-2 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span>
                      <MoneyValue amount={nwInGoalCur} currency={m.currency} /> ({pct.toFixed(1)}%)
                    </span>
                    {!m.isAccomplished && remaining > 0 && (
                      <span>
                        <MoneyValue amount={remaining} currency={m.currency} /> remaining
                      </span>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create / Edit Milestone Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit Milestone' : 'Create Wealth Milestone'}
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Goal Title
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. First 250,000 PLN, 100k USD Liquid + Invested..."
              className="wp-input w-full h-9 px-3 text-sm"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Target Amount
              </label>
              <input
                type="text"
                inputMode="decimal"
                required
                value={targetAmountStr}
                onChange={(e) => setTargetAmountStr(e.target.value)}
                placeholder="250000"
                className="wp-input w-full h-9 px-3 text-sm font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Currency
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value as Currency)}
                className="wp-input w-full h-9 px-2.5 text-sm"
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Target Deadline (Optional)
            </label>
            <DatePicker
              value={targetDate}
              onChange={setTargetDate}
              allowClear
              placeholder="Optional target date"
              className="w-full"
            />
          </div>

          {formError && (
            <div className="px-3 py-2 rounded-lg text-xs bg-[var(--negative-soft)] text-[var(--negative)]">
              {formError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? 'Saving...' : editing ? 'Save Milestone' : 'Create Milestone'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
