import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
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
  Sun,
  Target,
} from 'lucide-react';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';

interface PaletteAction {
  id: string;
  group: 'Navigation' | 'Quick Actions';
  label: string;
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  run: () => void;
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
    logout,
  } = useWealth();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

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
        label: 'Go to Expenses (Milestone 2 Preview)',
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        (a.shortcut && a.shortcut.toLowerCase() === q)
    );
  }, [actions, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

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
            placeholder="Type a command or jump to page..."
            className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="px-1.5 py-0.5 text-[10px] rounded bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[340px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              No matching commands found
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
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4 text-[var(--text-muted)]" />
                      <span>{item.label}</span>
                    </span>
                    {item.shortcut && (
                      <kbd className="px-1.5 py-0.5 text-[11px] font-mono-num rounded bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                        {item.shortcut}
                      </kbd>
                    )}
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
