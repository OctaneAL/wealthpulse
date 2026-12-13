import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Edit2,
  HandCoins,
  Plus,
  Trash2,
  User,
} from 'lucide-react';
import { formatDisplayDate, getTodayInTimeZone } from '@shared/dates';
import { convertCurrency } from '@shared/fx';
import { CURRENCIES, type Currency, type Debt } from '@shared/schemas';
import { DatePicker } from '../components/ui/DatePicker';
import {
  Badge,
  Button,
  Card,
  Modal,
  MoneyValue,
} from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';

type StatusFilter = 'active' | 'settled' | 'all';

export function DebtsPage() {
  const {
    debts,
    baseCurrency,
    fx,
    createDebt,
    updateDebt,
    deleteDebt,
    settlePersonDebts,
  } = useWealth();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingDebt, setEditingDebt] = useState<Debt | null>(null);

  // Form state
  const [direction, setDirection] = useState<'owed_to_me' | 'i_owe'>('owed_to_me');
  const [personName, setPersonName] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [currency, setCurrency] = useState<Currency>(baseCurrency);
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(getTodayInTimeZone('Europe/Warsaw'));
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Aggregate Owed to Me vs I Owe by per-person net active balance so bilateral offsets
  // within one person's tab net cleanly instead of inflating both sides.
  const summary = useMemo(() => {
    const netByPerson = new Map<string, number>();
    for (const d of debts) {
      if (d.status !== 'active') continue;
      const key = d.personName.trim().toLowerCase();
      const valBase = convertCurrency(d.amount, d.currency, baseCurrency, null, fx.rates);
      netByPerson.set(key, (netByPerson.get(key) ?? 0) + valBase);
    }

    let receivablesBase = 0;
    let payablesBase = 0;
    for (const netVal of netByPerson.values()) {
      if (netVal > 0.005) receivablesBase += netVal;
      else if (netVal < -0.005) payablesBase += netVal;
    }

    return {
      receivablesBase,
      payablesBase,
      netBase: receivablesBase + payablesBase,
    };
  }, [baseCurrency, debts, fx.rates]);

  const existingPeople = useMemo(
    () => Array.from(new Set(debts.map((d) => d.personName))).sort(),
    [debts]
  );

  const personGroups = useMemo(() => {
    const filtered = debts.filter((d) =>
      statusFilter === 'all' ? true : d.status === statusFilter
    );

    const map = new Map<
      string,
      {
        personName: string;
        items: Debt[];
        activeCount: number;
        activeNetBase: number;
      }
    >();

    for (const d of filtered) {
      const key = d.personName.trim().toLowerCase();
      let group = map.get(key);
      if (!group) {
        group = { personName: d.personName, items: [], activeCount: 0, activeNetBase: 0 };
        map.set(key, group);
      }
      group.items.push(d);
      if (d.status === 'active') {
        group.activeCount += 1;
        group.activeNetBase += convertCurrency(
          d.amount,
          d.currency,
          baseCurrency,
          null,
          fx.rates
        );
      }
    }

    return Array.from(map.values()).sort(
      (a, b) =>
        Math.abs(b.activeNetBase) - Math.abs(a.activeNetBase) ||
        b.items.length - a.items.length
    );
  }, [baseCurrency, debts, fx.rates, statusFilter]);

  const openCreateModal = () => {
    setEditingDebt(null);
    setDirection('owed_to_me');
    setPersonName('');
    setAmountStr('');
    setCurrency(baseCurrency);
    setReason('');
    setDate(getTodayInTimeZone('Europe/Warsaw'));
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (debt: Debt) => {
    setEditingDebt(debt);
    setDirection(debt.amount >= 0 ? 'owed_to_me' : 'i_owe');
    setPersonName(debt.personName);
    setAmountStr(String(Math.abs(debt.amount)));
    setCurrency(debt.currency);
    setReason(debt.reason);
    setDate(debt.date);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSaveDebt = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedPerson = personName.trim();
    if (!trimmedPerson) {
      setFormError('Person name is required');
      return;
    }
    const rawNum = Number(amountStr.replace(',', '.'));
    if (!Number.isFinite(rawNum) || rawNum <= 0) {
      setFormError('Enter a positive amount');
      return;
    }

    const signedAmount = direction === 'owed_to_me' ? Math.abs(rawNum) : -Math.abs(rawNum);
    setSubmitting(true);
    setFormError(null);

    try {
      if (editingDebt) {
        await updateDebt(editingDebt.id, {
          personName: trimmedPerson,
          amount: signedAmount,
          currency,
          reason: reason.trim(),
          date,
        });
      } else {
        await createDebt({
          personName: trimmedPerson,
          amount: signedAmount,
          currency,
          reason: reason.trim(),
          date,
          status: 'active',
        });
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save debt');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (debt: Debt) => {
    const nextStatus = debt.status === 'active' ? 'settled' : 'active';
    await updateDebt(debt.id, { status: nextStatus });
  };

  const handleDelete = async (debt: Debt) => {
    if (!window.confirm(`Delete debt entry with ${debt.personName}?`)) return;
    await deleteDebt(debt.id);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Debts &amp; IOUs</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Person-grouped receivables &amp; payables · Isolated from historical snapshots
          </p>
        </div>

        <Button id="add-debt-btn" variant="primary" onClick={openCreateModal}>
          <Plus className="w-4 h-4" />
          <span>Add Entry</span>
        </Button>
      </div>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="p-4">
          <div className="text-xs text-[var(--text-secondary)]">Owed to Me (Active)</div>
          <div className="text-xl font-bold text-[var(--positive)] mt-1">
            <MoneyValue amount={summary.receivablesBase} currency={baseCurrency} />
          </div>
        </Card>

        <Card className="p-4">
          <div className="text-xs text-[var(--text-secondary)]">I Owe (Active)</div>
          <div className="text-xl font-bold text-[var(--negative)] mt-1">
            <MoneyValue amount={summary.payablesBase} currency={baseCurrency} />
          </div>
        </Card>

        <Card className="p-4">
          <div className="text-xs text-[var(--text-secondary)]">Net Position ({baseCurrency})</div>
          <div
            className={cn(
              'text-xl font-bold mt-1',
              summary.netBase >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
            )}
          >
            <MoneyValue amount={summary.netBase} currency={baseCurrency} signed />
          </div>
        </Card>
      </div>

      {/* Filter Bar */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          {(['active', 'settled', 'all'] as const).map((tab) => {
            const count =
              tab === 'all'
                ? debts.length
                : debts.filter((d) => d.status === tab).length;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={cn(
                  'px-3 py-1 text-xs font-medium rounded-md capitalize cursor-pointer transition-colors tabular-nums',
                  statusFilter === tab
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                {tab} ({count})
              </button>
            );
          })}
        </div>

        <span className="text-xs text-[var(--text-muted)] tabular-nums">
          {personGroups.length} {personGroups.length === 1 ? 'person' : 'people'}
        </span>
      </div>

      {/* Person-Grouped Cards */}
      {personGroups.length === 0 ? (
        <Card className="p-10 text-center space-y-2">
          <HandCoins className="w-6 h-6 text-[var(--text-muted)] mx-auto" />
          <p className="text-xs text-[var(--text-muted)]">
            No {statusFilter !== 'all' ? statusFilter : ''} debt records found.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {personGroups.map((group) => (
            <Card key={group.personName} className="p-0 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
                    <User className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold">{group.personName}</div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      {group.items.length} {group.items.length === 1 ? 'entry' : 'entries'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  {group.activeCount > 0 && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Mark all ${group.activeCount} active entry(s) with ${group.personName} as settled?`
                          )
                        ) {
                          void settlePersonDebts(group.personName);
                        }
                      }}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                      <span>Settle All</span>
                    </Button>
                  )}

                  <div className="text-right">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Active Net
                    </div>
                    <div
                      className={cn(
                        'text-sm font-mono-num font-semibold',
                        group.activeNetBase > 0
                          ? 'text-[var(--positive)]'
                          : group.activeNetBase < 0
                            ? 'text-[var(--negative)]'
                            : 'text-[var(--text-muted)]'
                      )}
                    >
                      <MoneyValue
                        amount={group.activeNetBase}
                        currency={baseCurrency}
                        signed={group.activeNetBase !== 0}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="divide-y divide-[var(--border-subtle)]">
                {group.items.map((item) => {
                  const isReceivable = item.amount > 0;
                  const isSettled = item.status === 'settled';
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        'px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs',
                        isSettled && 'opacity-55'
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <button
                          type="button"
                          onClick={() => void handleToggleStatus(item)}
                          title={isSettled ? 'Mark as active' : 'Mark as settled'}
                          className="text-[var(--text-muted)] hover:text-[var(--accent-primary)] cursor-pointer shrink-0"
                        >
                          {isSettled ? (
                            <CheckCircle2 className="w-4 h-4 text-[var(--accent-primary)]" />
                          ) : (
                            <Circle className="w-4 h-4" />
                          )}
                        </button>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={cn(
                                'font-medium text-[var(--text-primary)]',
                                isSettled && 'line-through'
                              )}
                            >
                              {item.reason || (isReceivable ? 'Loan / Receivable' : 'Borrowed / Payable')}
                            </span>
                            <Badge tone={isSettled ? 'neutral' : isReceivable ? 'positive' : 'negative'}>
                              {isSettled ? 'Settled' : isReceivable ? 'Owed to me' : 'I owe'}
                            </Badge>
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                            {formatDisplayDate(item.date)} ({item.date})
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <span
                          className={cn(
                            'font-mono-num font-semibold text-sm',
                            isReceivable ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                          )}
                        >
                          <MoneyValue amount={item.amount} currency={item.currency} signed />
                        </span>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditModal(item)}
                            aria-label="Edit debt"
                            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(item)}
                            aria-label="Delete debt"
                            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--negative)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Create / Edit Debt Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingDebt ? 'Edit Debt Entry' : 'Add Debt Entry'}
        subtitle="Positive = owed to you · Negative = you owe"
      >
        <form onSubmit={handleSaveDebt} className="space-y-4">
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setDirection('owed_to_me')}
              className={cn(
                'py-2 text-xs font-semibold rounded-lg cursor-pointer transition-colors',
                direction === 'owed_to_me'
                  ? 'bg-[var(--positive-soft)] text-[var(--positive)]'
                  : 'text-[var(--text-secondary)]'
              )}
            >
              Owed to Me (+)
            </button>
            <button
              type="button"
              onClick={() => setDirection('i_owe')}
              className={cn(
                'py-2 text-xs font-semibold rounded-lg cursor-pointer transition-colors',
                direction === 'i_owe'
                  ? 'bg-[var(--negative-soft)] text-[var(--negative)]'
                  : 'text-[var(--text-secondary)]'
              )}
            >
              I Owe (−)
            </button>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Person / Counterparty
            </label>
            <input
              list="existing-debt-people"
              type="text"
              required
              value={personName}
              onChange={(e) => setPersonName(e.target.value)}
              placeholder="e.g. Marek, Anna..."
              className="wp-input w-full h-9 px-3 text-sm"
            />
            <datalist id="existing-debt-people">
              {existingPeople.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Amount
              </label>
              <input
                type="text"
                inputMode="decimal"
                required
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                placeholder="500.00"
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Date
              </label>
              <DatePicker
                value={date}
                onChange={(d) => d && setDate(d)}
                className="w-full"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Reason / Note
              </label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Shared trip, dinner, loan..."
                className="wp-input w-full h-9 px-3 text-sm"
              />
            </div>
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
              {submitting ? 'Saving...' : editingDebt ? 'Save Changes' : 'Add Entry'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
