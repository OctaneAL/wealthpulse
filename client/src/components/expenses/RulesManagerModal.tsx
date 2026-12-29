import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  EXPENSE_CATEGORIES,
  type CreatePkoCategoryRuleInput,
  type ExpenseCategory,
  type ExpenseDirection,
  type PkoCategoryRule,
} from '@shared/schemas';
import { formatPlainModeLabel } from './MerchantGroupTriage';
import { Badge, Button, Modal, Switch } from '../ui/primitives';

const RULE_DIRECTION_OPTIONS: Array<{ value: '' | ExpenseDirection; label: string }> = [
  { value: '', label: 'Auto (from Money Out / In)' },
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Real Income' },
  { value: 'offset', label: 'Refund / Bill Split' },
  { value: 'transfer', label: 'Ignore / Transfer' },
];

interface RulesManagerModalProps {
  open: boolean;
  onClose: () => void;
  rules: readonly PkoCategoryRule[];
  savingRule: boolean;
  onCreateRule: (input: CreatePkoCategoryRuleInput) => Promise<boolean>;
  onDeleteRule: (rule: PkoCategoryRule) => Promise<void>;
}

export function RulesManagerModal({
  open,
  onClose,
  rules,
  savingRule,
  onCreateRule,
  onDeleteRule,
}: RulesManagerModalProps) {
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleCategory, setNewRuleCategory] = useState<ExpenseCategory>('Groceries');
  const [newRuleDirection, setNewRuleDirection] = useState<'' | ExpenseDirection>('');
  const [newRuleCleanMerchant, setNewRuleCleanMerchant] = useState('');
  const [newRuleExcluded, setNewRuleExcluded] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRulePattern.trim()) return;
    const ok = await onCreateRule({
      matchPattern: newRulePattern.trim(),
      category: newRuleCategory,
      direction: newRuleDirection || null,
      isExcluded: newRuleExcluded ? true : null,
      cleanMerchantName: newRuleCleanMerchant.trim() || null,
    });
    if (ok) {
      setNewRulePattern('');
      setNewRuleCleanMerchant('');
      setNewRuleDirection('');
      setNewRuleExcluded(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Merchant Categorization Rules"
      subtitle="Substring rules take top priority over Gemini AI and retroactively update unverified rows."
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-5">
        <form onSubmit={handleSubmit} className="wp-panel p-4 space-y-3">
          <div className="text-xs font-semibold">Create Rule</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                Substring Match Pattern
              </label>
              <input
                type="text"
                required
                value={newRulePattern}
                onChange={(e) => setNewRulePattern(e.target.value)}
                placeholder="e.g. BIEDRONKA, ZDROFIT, REVOLUT..."
                className="wp-input w-full h-8.5 px-2.5 text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                Clean Merchant Rename (Optional)
              </label>
              <input
                type="text"
                value={newRuleCleanMerchant}
                onChange={(e) => setNewRuleCleanMerchant(e.target.value)}
                placeholder="e.g. Biedronka"
                className="wp-input w-full h-8.5 px-2.5 text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                Category
              </label>
              <select
                value={newRuleCategory}
                onChange={(e) => setNewRuleCategory(e.target.value as ExpenseCategory)}
                className="wp-input w-full h-8.5 px-2 text-xs"
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                Force Mode (Optional)
              </label>
              <select
                value={newRuleDirection}
                onChange={(e) =>
                  setNewRuleDirection(e.target.value as '' | ExpenseDirection)
                }
                className="wp-input w-full h-8.5 px-2 text-xs"
              >
                {RULE_DIRECTION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-2 pb-0.5">
              <Switch
                checked={newRuleExcluded}
                onCheckedChange={setNewRuleExcluded}
                label="Ignore"
              />
              <Button type="submit" size="sm" variant="primary" disabled={savingRule}>
                <Plus className="w-3.5 h-3.5" />
                <span>{savingRule ? 'Saving...' : 'Add Rule'}</span>
              </Button>
            </div>
          </div>
        </form>

        <div className="space-y-2">
          <div className="text-xs font-medium text-[var(--text-secondary)]">
            Saved Rules ({rules.length})
          </div>

          {rules.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              No custom rules saved yet. Categorize any group in &ldquo;Group by Merchant&rdquo; or edit a transaction to save a 1-click rule.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden max-h-72 overflow-y-auto">
              {rules.map((r) => (
                <div
                  key={r.id}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs bg-[var(--bg-surface)]"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] font-mono-num text-[11px]">
                        {r.matchPattern}
                      </code>
                      <span>→</span>
                      <span className="font-semibold">{r.category}</span>
                      {r.direction && (
                        <Badge tone="fx">
                          {formatPlainModeLabel(r.direction, Boolean(r.isExcluded))}
                        </Badge>
                      )}
                      {!r.direction && r.isExcluded && (
                        <Badge tone="neutral">Ignored</Badge>
                      )}
                    </div>
                    {r.cleanMerchantName && (
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        Renames merchant to: {r.cleanMerchantName}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => void onDeleteRule(r)}
                    aria-label="Delete rule"
                    className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--negative)] hover:bg-[var(--bg-elevated)] cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
