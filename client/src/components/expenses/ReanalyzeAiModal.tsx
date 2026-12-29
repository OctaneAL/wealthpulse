import React, { useState } from 'react';
import { Check, Sparkles } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Badge, Button, Modal } from '../ui/primitives';

interface ReanalyzeAiModalProps {
  open: boolean;
  onClose: () => void;
  reanalyzing: boolean;
  counts: {
    verified: number;
    unverified: number;
    onlyOther: number;
  };
  onRunReanalyze: (scope: 'all_unverified' | 'only_other') => Promise<boolean>;
}

export function ReanalyzeAiModal({
  open,
  onClose,
  reanalyzing,
  counts,
  onRunReanalyze,
}: ReanalyzeAiModalProps) {
  const [scope, setScope] = useState<'all_unverified' | 'only_other'>('all_unverified');

  const handleConfirm = async () => {
    const ok = await onRunReanalyze(scope);
    if (ok) onClose();
  };

  return (
    <Modal
      open={open}
      onClose={() => !reanalyzing && onClose()}
      title="Re-Analyze Unverified Transactions with AI"
      subtitle="Upgraded Polish merchant cleaner + your saved rules + deduplicated Gemini 2.5 Flash."
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-4 text-xs">
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => setScope('all_unverified')}
            className={cn(
              'w-full p-3.5 rounded-xl border text-left space-y-1 transition-all cursor-pointer',
              scope === 'all_unverified'
                ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)]'
                : 'bg-[var(--bg-elevated)]/50 border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text-primary)]">
                Re-analyze ALL Unverified transactions (Recommended)
              </span>
              <Badge tone="sky">{counts.unverified} rows</Badge>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Re-evaluates every row you haven&apos;t manually edited or confirmed — fixing{' '}
              <strong>both &ldquo;Other&rdquo; items AND wrong previous Gemini guesses</strong>{' '}
              (such as Przelewy24/PayU purchases or misclassified BLIK transfers).
            </p>
          </button>

          <button
            type="button"
            onClick={() => setScope('only_other')}
            className={cn(
              'w-full p-3.5 rounded-xl border text-left space-y-1 transition-all cursor-pointer',
              scope === 'only_other'
                ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)]'
                : 'bg-[var(--bg-elevated)]/50 border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text-primary)]">
                Only &ldquo;Other&rdquo; unverified transactions
              </span>
              <Badge tone="neutral">{counts.onlyOther} rows</Badge>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Only re-runs Rules + Gemini on unverified transactions currently sitting in
              &ldquo;Other&rdquo;, keeping existing AI categories untouched.
            </p>
          </button>
        </div>

        <div className="wp-panel p-3 flex items-center justify-between text-[11px] text-[var(--text-secondary)] tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <Check className="w-3.5 h-3.5 text-[var(--positive)]" />
            Protected (Verified by you):{' '}
            <strong className="text-[var(--text-primary)]">
              {counts.verified} rows
            </strong>
          </span>
          <span>
            Will evaluate:{' '}
            <strong className="text-[var(--text-primary)]">
              {scope === 'all_unverified' ? counts.unverified : counts.onlyOther} rows
            </strong>
          </span>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="secondary" disabled={reanalyzing} onClick={onClose}>
            Cancel
          </Button>
          <Button
            id="confirm-reanalyze-ai-btn"
            variant="primary"
            disabled={
              reanalyzing ||
              (scope === 'all_unverified'
                ? counts.unverified === 0
                : counts.onlyOther === 0)
            }
            onClick={() => void handleConfirm()}
          >
            <Sparkles className={cn('w-3.5 h-3.5', reanalyzing && 'animate-spin')} />
            <span>
              {reanalyzing ? 'Re-analyzing with AI...' : 'Run AI Re-Analysis'}
            </span>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
