import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Calendar,
  Coins,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  HandCoins,
  LayoutDashboard,
  LogOut,
  Moon,
  PlusCircle,
  Receipt,
  Search,
  Settings,
  Store,
  Sun,
  Target,
} from 'lucide-react';
import { formatMoney } from '@shared/fx';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';

interface PaletteAction {
  id: string;
  group:
    | 'Navigation'
    | 'Quick Actions'
    | 'Merchants (Expenses)'
    | 'Snapshots (Timeline)';
  label: string;
  subtitle?: string;
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  run: () => void;
}

interface AggregatedPaletteMerchant {
  merchantName: string;
  category: string;
  txCount: number;
  totalAmountPln: number;
}

export function CommandPalette() {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    privacyBlur,
    togglePrivacyBlur,
    baseCurrency,
    cycleBaseCurrency,
    theme,
    toggleTheme,
    pkoTransactions,
    snapshots,
    logout,
  } = useWealth();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const itemRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const close = () => {
    setCommandPaletteOpen(false);
    setQuery('');
    setActiveIndex(0);
  };

  const actions = useMemo<PaletteAction[]>(
    () => [
      {
        id: 'nav-overview',
        group: 'Navigation',
        label: 'Go to Overview',
        icon: LayoutDashboard,
        run: () => navigate('/'),
      },
      {
        id: 'nav-update',
        group: 'Navigation',
        label: 'Log Daily Snapshot (Update Balances)',
        shortcut: 'N',
        icon: PlusCircle,
        run: () => navigate('/update'),
      },
      {
        id: 'nav-charts',
        group: 'Navigation',
        label: 'Go to Wealth Analytics & Charts',
        icon: BarChart3,
        run: () => navigate('/charts'),
      },
      {
        id: 'nav-debts',
        group: 'Navigation',
        label: 'Go to Debts (Receivables & Payables)',
        icon: HandCoins,
        run: () => navigate('/debts'),
      },
      {
        id: 'nav-milestones',
        group: 'Navigation',
        label: 'Go to Milestones & Velocity Goals',
        icon: Target,
        run: () => navigate('/milestones'),
      },
      {
        id: 'nav-expenses',
        group: 'Navigation',
        label: 'Go to Expenses & PKO Cashflow',
        icon: Receipt,
        run: () => navigate('/expenses'),
      },
      {
        id: 'nav-settings',
        group: 'Navigation',
        label: 'Go to Settings, Accounts & Firestore Import',
        icon: Settings,
        run: () => navigate('/settings'),
      },
      {
        id: 'act-blur',
        group: 'Quick Actions',
        label: privacyBlur ? 'Disable Privacy Blur' : 'Enable Privacy Blur',
        shortcut: 'B',
        icon: privacyBlur ? Eye : EyeOff,
        run: () => togglePrivacyBlur(),
      },
      {
        id: 'act-currency',
        group: 'Quick Actions',
        label: `Cycle Base Currency (Current: ${baseCurrency})`,
        shortcut: 'C',
        icon: Coins,
        run: () => void cycleBaseCurrency(),
      },
      {
        id: 'act-theme',
        group: 'Quick Actions',
        label: theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme',
        icon: theme === 'dark' ? Sun : Moon,
        run: () => toggleTheme(),
      },
      {
        id: 'act-export-json',
        group: 'Quick Actions',
        label: 'Download Full JSON Backup',
        icon: Download,
        run: () => {
          window.location.href = '/api/export/json';
        },
      },
      {
        id: 'act-export-csv',
        group: 'Quick Actions',
        label: 'Download Snapshots CSV Export',
        icon: FileSpreadsheet,
        run: () => {
          window.location.href = '/api/export/csv';
        },
      },
      {
        id: 'act-export-expenses-csv',
        group: 'Quick Actions',
        label: 'Download Expenses CSV Export',
        icon: Receipt,
        run: () => {
          window.location.href = '/api/export/expenses-csv';
        },
      },
      {
        id: 'act-logout',
        group: 'Quick Actions',
        label: 'Lock Vault (Sign Out)',
        icon: LogOut,
        run: () => void logout(),
      },
    ],
    [
      baseCurrency,
      cycleBaseCurrency,
      logout,
      navigate,
      privacyBlur,
      theme,
      togglePrivacyBlur,
      toggleTheme,
    ]
  );

  // Pre-aggregate unique PKO spending merchants (net of refunds/offsets, excluding transfers & income)
  const aggregatedMerchants = useMemo<AggregatedPaletteMerchant[]>(() => {
    const map = new Map<string, AggregatedPaletteMerchant>();
    for (const tx of pkoTransactions) {
      if (tx.isExcluded || tx.direction === 'transfer' || tx.direction === 'income') {
        continue;
      }
      const clean = tx.merchantName.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      const signedSpend = tx.direction === 'offset' ? -tx.amount : tx.amount;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          merchantName: clean,
          category: tx.category,
          txCount: tx.direction === 'expense' ? 1 : 0,
          totalAmountPln: signedSpend,
        });
      } else {
        if (tx.direction === 'expense') {
          existing.txCount += 1;
          existing.category = tx.category;
        }
        existing.totalAmountPln += signedSpend;
      }
    }
    return [...map.values()]
      .map((m) => ({
        ...m,
        txCount: Math.max(1, m.txCount),
        totalAmountPln: Math.max(0, m.totalAmountPln),
      }))
      .sort((a, b) => b.txCount - a.txCount || b.totalAmountPln - a.totalAmountPln);
  }, [pkoTransactions]);

  const sortedSnapshotsDesc = useMemo(
    () => [...snapshots].sort((a, b) => b.date.localeCompare(a.date)),
    [snapshots]
  );

  const filtered = useMemo<PaletteAction[]>(() => {
    const rawTrimmed = query.trim();
    const q = rawTrimmed.toLowerCase();
    if (!q) return actions;

    const matchedStatic = actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        (a.shortcut && a.shortcut.toLowerCase() === q)
    );

    const merchantItems: PaletteAction[] = [];
    if (q.length >= 2) {
      const matchedMerchants = aggregatedMerchants
        .filter(
          (m) =>
            m.merchantName.toLowerCase().includes(q) ||
            m.category.toLowerCase().includes(q)
        )
        .slice(0, 6);

      for (const m of matchedMerchants) {
        const amtText = privacyBlur
          ? '•••'
          : formatMoney(m.totalAmountPln, 'PLN', { compact: true });
        merchantItems.push({
          id: `merchant-${m.merchantName.toLowerCase()}`,
          group: 'Merchants (Expenses)',
          label: m.merchantName,
          subtitle: `${m.txCount} tx · ${m.category} · ${amtText}`,
          icon: Store,
          run: () =>
            navigate(`/expenses?q=${encodeURIComponent(m.merchantName)}`),
        });
      }

      if (
        pkoTransactions.length > 0 &&
        !matchedMerchants.some((m) => m.merchantName.toLowerCase() === q)
      ) {
        merchantItems.push({
          id: `merchant-query-raw`,
          group: 'Merchants (Expenses)',
          label: `Search Expenses ledger for "${rawTrimmed}"`,
          subtitle: 'Jump to /expenses',
          icon: Search,
          run: () => navigate(`/expenses?q=${encodeURIComponent(rawTrimmed)}`),
        });
      }
    }

    const snapshotItems: PaletteAction[] = [];
    if (q.length >= 2) {
      const matchedSnapshots = sortedSnapshotsDesc
        .filter(
          (s) =>
            (s.note && s.note.toLowerCase().includes(q)) ||
            s.date.toLowerCase().includes(q)
        )
        .slice(0, 6);

      for (const snap of matchedSnapshots) {
        snapshotItems.push({
          id: `snap-${snap.id}`,
          group: 'Snapshots (Timeline)',
          label: snap.note ? `${snap.date} — ${snap.note}` : `Snapshot ${snap.date}`,
          subtitle: 'Highlight on Wealth Analytics',
          icon: Calendar,
          run: () =>
            navigate(`/charts?highlight=${encodeURIComponent(snap.date)}`),
        });
      }
    }

    return [...matchedStatic, ...merchantItems, ...snapshotItems];
  }, [
    actions,
    aggregatedMerchants,
    navigate,
    pkoTransactions.length,
    privacyBlur,
    query,
    sortedSnapshotsDesc,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (commandPaletteOpen) {
      itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, commandPaletteOpen]);

  useEffect(() => {
    if (commandPaletteOpen) {
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [commandPaletteOpen]);

  if (!commandPaletteOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0
      );
      return;
    }
    if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      const target = filtered[activeIndex];
      close();
      target.run();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4 bg-black/60 backdrop-blur-[2px]"
      onClick={close}
    >
      <div
        className="wp-card w-full max-w-lg overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            ref={inputRef}
            id="command-palette-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search commands, merchants (Biedronka, Uber), or snapshot notes..."
            className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="px-1.5 py-0.5 text-[10px] rounded bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              No matching commands, merchants, or snapshots found
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const isSelected = idx === activeIndex;
              const prevGroup = idx > 0 ? filtered[idx - 1].group : null;
              return (
                <React.Fragment key={item.id}>
                  {item.group !== prevGroup && (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      {item.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      close();
                      item.run();
                    }}
                    className={cn(
                      'w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left text-sm transition-colors cursor-pointer',
                      isSelected
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]'
                    )}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.subtitle ? (
                      <span className="text-[11px] text-[var(--text-muted)] tabular-nums shrink-0 max-w-[200px] truncate">
                        {item.subtitle}
                      </span>
                    ) : item.shortcut ? (
                      <kbd className="px-1.5 py-0.5 text-[11px] font-mono-num rounded bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] shrink-0">
                        {item.shortcut}
                      </kbd>
                    ) : null}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
