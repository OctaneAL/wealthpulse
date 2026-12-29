import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Database,
  Download,
  Edit2,
  FileSpreadsheet,
  Keyboard,
  Landmark,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  ACCOUNT_TYPES,
  CURRENCIES,
  PILLARS,
  type Account,
  type AccountType,
  type Currency,
  type FirestoreImportSummary,
  type Pillar,
} from '@shared/schemas';
import {
  Badge,
  Button,
  Card,
  Modal,
  PillarBadge,
  Switch,
} from '../components/ui/primitives';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';

const COLOR_SWATCHES = [
  '#10B981',
  '#0EA5E9',
  '#F59E0B',
  '#14B8A6',
  '#3B82F6',
  '#EF4444',
  '#84CC16',
  '#06B6D4',
  '#F97316',
  '#64748B',
];

export function SettingsPage() {
  const {
    settings,
    baseCurrency,
    setBaseCurrency,
    accounts,
    snapshots,
    createAccount,
    updateAccount,
    reorderAccounts,
    deleteAccount,
    importFirestore,
    backfillSnapshotFx,
    privacyBlur,
    togglePrivacyBlur,
    theme,
    toggleTheme,
    pushToast,
  } = useWealth();

  const [showArchived, setShowArchived] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);

  // Account form state
  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>('bank');
  const [pillar, setPillar] = useState<Pillar>('liquid');
  const [currency, setCurrency] = useState<Currency>('PLN');
  const [color, setColor] = useState(COLOR_SWATCHES[0]);
  const [isPkoLinked, setIsPkoLinked] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Firestore import & FX backfill state
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<FirestoreImportSummary | null>(null);
  const [backfillingFx, setBackfillingFx] = useState(false);

  const missingFxSnapshotsCount = useMemo(
    () => snapshots.filter((s) => !s.fxRates).length,
    [snapshots]
  );

  const editingAccountHasBalances = useMemo(
    () =>
      Boolean(
        editingAccount && snapshots.some((s) => editingAccount.id in s.balances)
      ),
    [editingAccount, snapshots]
  );

  const orderedAccounts = useMemo(
    () =>
      [...accounts]
        .filter((a) => (showArchived ? true : !a.isArchived))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [accounts, showArchived]
  );

  const archivedCount = useMemo(
    () => accounts.filter((a) => a.isArchived).length,
    [accounts]
  );

  const openCreateModal = () => {
    setEditingAccount(null);
    setName('');
    setType('bank');
    setPillar('liquid');
    setCurrency(baseCurrency);
    setColor(COLOR_SWATCHES[accounts.length % COLOR_SWATCHES.length]);
    setIsPkoLinked(false);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (acc: Account) => {
    setEditingAccount(acc);
    setName(acc.name);
    setType(acc.type);
    setPillar(acc.pillar);
    setCurrency(acc.currency);
    setColor(acc.color);
    setIsPkoLinked(acc.currency === 'PLN' && acc.isPkoLinked);
    setFormError(null);
    setModalOpen(true);
  };

  const handleTypeChange = (nextType: AccountType) => {
    setType(nextType);
    if (!editingAccount) {
      if (nextType === 'investment') setPillar('investment');
      else if (nextType === 'bank' || nextType === 'cash') setPillar('liquid');
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Account name is required');
      return;
    }

    const safePkoLinked = currency === 'PLN' ? isPkoLinked : false;
    setSubmitting(true);
    setFormError(null);
    try {
      if (editingAccount) {
        await updateAccount(editingAccount.id, {
          name: name.trim(),
          type,
          pillar,
          ...(editingAccountHasBalances ? {} : { currency }),
          color,
          isPkoLinked: safePkoLinked,
        });
      } else {
        await createAccount({
          name: name.trim(),
          type,
          pillar,
          currency,
          color,
          isPkoLinked: safePkoLinked,
          isArchived: false,
        });
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save account');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMoveAccount = async (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= orderedAccounts.length) return;
    const visibleIds = orderedAccounts.map((a) => a.id);
    [visibleIds[idx], visibleIds[targetIdx]] = [visibleIds[targetIdx], visibleIds[idx]];
    const hiddenIds = accounts
      .filter((a) => !visibleIds.includes(a.id))
      .map((a) => a.id);
    await reorderAccounts([...visibleIds, ...hiddenIds]);
  };

  const handleFirestoreImport = async () => {
    setImporting(true);
    try {
      const res = await importFirestore();
      setImportSummary(res);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Firestore import failed', 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleBackfillFx = async () => {
    setBackfillingFx(true);
    try {
      await backfillSnapshotFx();
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : 'Failed to backfill historical FX rates',
        'error'
      );
    } finally {
      setBackfillingFx(false);
    }
  };

  const firestoreConfigured = Boolean(settings?.firestoreImportConfigured);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Settings &amp; Data</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Accounts management · Idempotent Firestore migration · Full JSON &amp; CSV backups
          </p>
        </div>

        <Button id="add-account-btn" variant="primary" onClick={openCreateModal}>
          <Plus className="w-4 h-4" />
          <span>Add Account</span>
        </Button>
      </div>

      {/* Accounts CRUD Card */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Accounts ({accounts.length})</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Assign explicit Liquid, Investment, or Blocked pillars and currency
            </p>
          </div>

          {archivedCount > 0 && (
            <Switch
              id="toggle-show-archived"
              checked={showArchived}
              onCheckedChange={setShowArchived}
              label={`Show Archived (${archivedCount})`}
            />
          )}
        </div>

        {orderedAccounts.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-muted)]">
            No accounts configured yet. Add an account or run the Firestore importer below.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {orderedAccounts.map((acc, idx) => (
              <div
                key={acc.id}
                className={cn(
                  'px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs',
                  acc.isArchived && 'opacity-55'
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: acc.color }}
                  />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        {acc.name}
                      </span>
                      <span className="font-mono-num text-[var(--text-muted)]">
                        {acc.currency}
                      </span>
                      <PillarBadge pillar={acc.pillar} />
                      {acc.isPkoLinked && (
                        <Badge tone="sky">
                          <Landmark className="w-3 h-3" />
                          PKO Linked
                        </Badge>
                      )}
                      {acc.isArchived && <Badge tone="neutral">Archived</Badge>}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] capitalize mt-0.5">
                      Type: {acc.type}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => void handleMoveAccount(idx, -1)}
                    aria-label="Move account up"
                    className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-25 cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === orderedAccounts.length - 1}
                    onClick={() => void handleMoveAccount(idx, 1)}
                    aria-label="Move account down"
                    className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-25 cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(acc)}
                    aria-label="Edit account"
                    className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void updateAccount(acc.id, { isArchived: !acc.isArchived })
                    }
                    title={acc.isArchived ? 'Unarchive account' : 'Archive account'}
                    className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                  >
                    {acc.isArchived ? (
                      <ArchiveRestore className="w-3.5 h-3.5" />
                    ) : (
                      <Archive className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        window.confirm(
                          `Permanently delete account "${acc.name}" and its historical snapshot balances? Consider archiving instead if you want to preserve past history.`
                        )
                      ) {
                        void deleteAccount(acc.id);
                      }
                    }}
                    aria-label="Delete account"
                    className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--negative)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Migration & Backups Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Read-Only Firestore -> Postgres Importer */}
        <Card className="p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--accent-primary-soft)] flex items-center justify-center">
                <Database className="w-4 h-4 text-[var(--accent-primary)]" />
              </div>
              <div>
                <h2 className="text-sm font-semibold">Firestore → PostgreSQL Importer</h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Read-only, transactional &amp; idempotent migration
                </p>
              </div>
            </div>
            <Badge tone={firestoreConfigured ? 'positive' : 'neutral'}>
              {firestoreConfigured ? 'Configured' : 'Env Not Set'}
            </Badge>
          </div>

          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            Reads <code className="font-mono-num">/users/&#123;uid&#125;</code>,{' '}
            <code className="font-mono-num">/categories</code>,{' '}
            <code className="font-mono-num">/snapshots</code>,{' '}
            <code className="font-mono-num">/debts</code>, and{' '}
            <code className="font-mono-num">/milestones</code> from your named Firestore database,
            normalizing all dates strictly to <code className="font-mono-num">YYYY-MM-DD</code> and
            upserting safely without duplicates.
          </p>

          {!firestoreConfigured && (
            <div className="wp-panel p-3 text-[11px] text-[var(--text-secondary)] space-y-1">
              <div className="font-medium text-[var(--text-primary)]">
                Set these environment variables on Railway to enable 1-click import:
              </div>
              <div className="font-mono-num text-[var(--text-muted)]">
                FIREBASE_SERVICE_ACCOUNT_JSON · FIRESTORE_DATABASE_ID · FIREBASE_USER_UID
              </div>
            </div>
          )}

          {importSummary && (
            <div className="wp-panel p-3.5 space-y-2 text-xs">
              <div className="font-semibold text-[var(--positive)]">
                Import Completed Successfully
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] tabular-nums">
                <div>Accounts: <strong>{importSummary.accountsImported}</strong></div>
                <div>Snapshots: <strong>{importSummary.snapshotsImported}</strong></div>
                <div>Balances: <strong>{importSummary.balancesImported}</strong></div>
                <div>Deduped Days: <strong>{importSummary.duplicatesMerged}</strong></div>
                <div>Orphans Skipped: <strong>{importSummary.orphanedBalancesSkipped}</strong></div>
                <div>
                  Debts:{' '}
                  <strong>
                    {importSummary.debtsImported}
                  </strong>{' '}
                  <span className="text-[var(--text-muted)]">
                    ({importSummary.activeDebtsImported} active, {importSummary.settledDebtsImported} settled)
                  </span>
                </div>
                <div>Milestones: <strong>{importSummary.milestonesImported}</strong></div>
                <div>Base Cur: <strong>{importSummary.baseCurrency}</strong></div>
                {importSummary.fxBackfilledCount !== undefined && (
                  <div>FX Backfilled: <strong>{importSummary.fxBackfilledCount}</strong></div>
                )}
              </div>
              {importSummary.pkoLinkedAccountName && (
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Auto-linked PKO account: <strong>{importSummary.pkoLinkedAccountName}</strong>
                </div>
              )}
            </div>
          )}

          <div>
            <Button
              id="import-firestore-btn"
              variant="primary"
              disabled={!firestoreConfigured || importing}
              onClick={() => void handleFirestoreImport()}
            >
              <Database className="w-4 h-4" />
              <span>{importing ? 'Importing from Firestore...' : 'Import from Firestore'}</span>
            </Button>
          </div>
        </Card>

        {/* 1-Click Full JSON & CSV Export + Historical FX Backfill */}
        <Card className="p-5 space-y-4 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--bg-elevated)] flex items-center justify-center">
                <Download className="w-4 h-4 text-[var(--text-primary)]" />
              </div>
              <div>
                <h2 className="text-sm font-semibold">1-Click Data Portability &amp; FX Repair</h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Open JSON &amp; CSV backups plus date-matched historical FX rate backfilling
                </p>
              </div>
            </div>

            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Export a complete structured JSON backup of all settings, accounts, snapshots, stored
              FX rates, debts, milestones, PKO transactions, and category rules — or download
              spreadsheet-ready CSV exports of historical snapshots and PKO expenses.
            </p>

            <div className="wp-panel p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                  <span>Historical Snapshot FX Rates</span>
                  {snapshots.length > 0 && (
                    <Badge tone={missingFxSnapshotsCount === 0 ? 'positive' : 'amber'}>
                      {missingFxSnapshotsCount === 0
                        ? `All ${snapshots.length} complete`
                        : `${missingFxSnapshotsCount} missing FX`}
                    </Badge>
                  )}
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Stamps date-matched historical USD/PLN/EUR/UAH rates onto legacy snapshots so Real
                  Savings vs. FX attribution is exact.
                </p>
              </div>

              <Button
                id="backfill-snapshot-fx-btn"
                size="sm"
                variant={missingFxSnapshotsCount > 0 ? 'primary' : 'secondary'}
                disabled={backfillingFx || snapshots.length === 0}
                onClick={() => void handleBackfillFx()}
              >
                <RefreshCw className={cn('w-3.5 h-3.5', backfillingFx && 'animate-spin')} />
                <span>
                  {backfillingFx
                    ? 'Backfilling FX...'
                    : missingFxSnapshotsCount > 0
                      ? `Backfill FX (${missingFxSnapshotsCount})`
                      : 'Verify Historical FX'}
                </span>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <a
              id="export-json-link"
              href="/api/export/json"
              className="inline-flex items-center justify-center h-9 px-3.5 text-sm font-medium rounded-lg gap-2 bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>Export Full JSON</span>
            </a>

            <a
              id="export-csv-link"
              href="/api/export/csv"
              className="inline-flex items-center justify-center h-9 px-3.5 text-sm font-medium rounded-lg gap-2 bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Export Snapshots CSV</span>
            </a>

            <a
              id="export-expenses-csv-link"
              href="/api/export/expenses-csv"
              className="inline-flex items-center justify-center h-9 px-3.5 text-sm font-medium rounded-lg gap-2 bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Export Expenses CSV</span>
            </a>
          </div>
        </Card>
      </div>

      {/* Preferences & Keyboard Shortcuts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card className="p-5 space-y-4">
          <h2 className="text-sm font-semibold">Preferences</h2>

          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-secondary)]">Base Display Currency</span>
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              {CURRENCIES.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => void setBaseCurrency(c)}
                  className={cn(
                    'px-2.5 py-1 font-semibold rounded-md cursor-pointer',
                    baseCurrency === c
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)]'
                  )}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-secondary)]">Dark Theme</span>
            <Switch checked={theme === 'dark'} onCheckedChange={() => toggleTheme()} />
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-secondary)]">Privacy Blur Mode</span>
            <Switch checked={privacyBlur} onCheckedChange={() => togglePrivacyBlur()} />
          </div>
        </Card>

        <Card className="p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[var(--text-secondary)]" />
            <h2 className="text-sm font-semibold">Global Keyboard Shortcuts</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            {[
              { key: '⌘K / Ctrl+K', desc: 'Open Command Palette' },
              { key: 'N', desc: 'Jump to Daily Snapshot Logger' },
              { key: 'B', desc: 'Toggle Privacy Blur' },
              { key: 'C', desc: 'Cycle Base Currency' },
            ].map((item) => (
              <div
                key={item.key}
                className="wp-panel px-3 py-2 flex items-center justify-between gap-2"
              >
                <span className="text-[var(--text-secondary)]">{item.desc}</span>
                <kbd className="px-1.5 py-0.5 text-[11px] font-mono-num rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                  {item.key}
                </kbd>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Add / Edit Account Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingAccount ? 'Edit Account' : 'Create Account'}
      >
        <form onSubmit={handleSaveAccount} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Account Name
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. PKO BP Main, XTB ETF, Revolut USD..."
              className="wp-input w-full h-9 px-3 text-sm"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Type
              </label>
              <select
                value={type}
                onChange={(e) => handleTypeChange(e.target.value as AccountType)}
                className="wp-input w-full h-9 px-2.5 text-sm capitalize"
              >
                {ACCOUNT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Pillar
              </label>
              <select
                value={pillar}
                onChange={(e) => setPillar(e.target.value as Pillar)}
                className="wp-input w-full h-9 px-2.5 text-sm capitalize"
              >
                {PILLARS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Currency
              </label>
              <select
                value={currency}
                disabled={editingAccountHasBalances}
                title={
                  editingAccountHasBalances
                    ? 'Cannot change currency of an account with recorded snapshot balances'
                    : undefined
                }
                onChange={(e) => {
                  const nextCur = e.target.value as Currency;
                  setCurrency(nextCur);
                  if (nextCur !== 'PLN') {
                    setIsPkoLinked(false);
                  }
                }}
                className={cn(
                  'wp-input w-full h-9 px-2.5 text-sm',
                  editingAccountHasBalances && 'opacity-60 cursor-not-allowed'
                )}
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              {editingAccountHasBalances && (
                <div className="text-[10px] text-[var(--text-muted)] mt-1">
                  Locked (has snapshots)
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Color Accent
            </label>
            <div className="flex flex-wrap items-center gap-2">
              {COLOR_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  onClick={() => setColor(swatch)}
                  style={{ backgroundColor: swatch }}
                  className={cn(
                    'w-6 h-6 rounded-full cursor-pointer transition-transform',
                    color.toLowerCase() === swatch.toLowerCase() &&
                      'ring-2 ring-offset-2 ring-[var(--text-primary)] ring-offset-[var(--bg-surface)] scale-110'
                  )}
                />
              ))}
            </div>
          </div>

          <div
            className={cn(
              'wp-panel p-3 flex items-center justify-between gap-3',
              currency !== 'PLN' && 'opacity-60'
            )}
          >
            <div>
              <div className="text-xs font-medium text-[var(--text-primary)]">
                Link for PKO BP Balance Hint
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                {currency === 'PLN'
                  ? 'Marks this PLN account for opt-in PKO statement balance reconciliation'
                  : 'Requires PLN account currency'}
              </div>
            </div>
            <Switch
              checked={currency === 'PLN' && isPkoLinked}
              onCheckedChange={(checked) => {
                if (currency === 'PLN') {
                  setIsPkoLinked(checked);
                }
              }}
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
              {submitting ? 'Saving...' : editingAccount ? 'Save Account' : 'Create Account'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
