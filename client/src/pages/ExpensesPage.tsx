import React from 'react';
import { Link } from 'react-router-dom';
import { FileUp, Landmark, Layers, Receipt, ShieldCheck } from 'lucide-react';
import { Badge, Card } from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';

export function ExpensesPage() {
  const { accounts } = useWealth();
  const pkoLinked = accounts.find((a) => a.isPkoLinked && !a.isArchived) ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">Expenses &amp; Cashflow</h1>
            <Badge tone="fx">Milestone 2</Badge>
          </div>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            PKO BP statement ingestion, rule-based categorization, and monthly burn analytics
          </p>
        </div>
      </div>

      <Card className="p-6 space-y-5">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[var(--accent-primary-soft)] flex items-center justify-center shrink-0">
            <Receipt className="w-5 h-5 text-[var(--accent-primary)]" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold">Ready for Milestone 2 Cashflow Engine</h2>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed max-w-2xl">
              WealthPulse v2 separates point-in-time net worth snapshots from transactional bank
              ledger imports so expense tracking never corrupts or creates fake wealth snapshots.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
          <div className="wp-panel p-4 space-y-2">
            <FileUp className="w-4 h-4 text-[var(--accent-primary)]" />
            <div className="text-xs font-semibold">PKO BP Statement Import</div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Idempotent CSV / XML transaction parser with deterministic hash deduplication across
              overlapping statement exports.
            </p>
          </div>

          <div className="wp-panel p-4 space-y-2">
            <Layers className="w-4 h-4 text-[#38bdf8]" />
            <div className="text-xs font-semibold">Smart Merchant Categorization</div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Instant merchant keyword rules with optional Gemini batch categorization and internal
              transfer exclusion.
            </p>
          </div>

          <div className="wp-panel p-4 space-y-2">
            <ShieldCheck className="w-4 h-4 text-[#fbbf24]" />
            <div className="text-xs font-semibold">Opt-In PKO Balance Hint</div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Surfaces the latest statement closing balance as an opt-in pre-fill hint inside the
              Fast Snapshot Logger.
            </p>
          </div>
        </div>

        <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-[var(--text-secondary)]">
            <Landmark className="w-4 h-4 text-[var(--text-muted)]" />
            {pkoLinked ? (
              <span>
                PKO Linked Account:{' '}
                <strong className="text-[var(--text-primary)]">
                  {pkoLinked.name} ({pkoLinked.currency})
                </strong>
              </span>
            ) : (
              <span>No account is marked as PKO-linked yet.</span>
            )}
          </div>

          <Link
            to="/settings"
            className="text-xs font-medium text-[var(--accent-primary)] hover:underline"
          >
            Configure PKO Link in Settings →
          </Link>
        </div>
      </Card>
    </div>
  );
}
