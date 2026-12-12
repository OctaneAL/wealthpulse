import React, { useEffect } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Command,
  Eye,
  EyeOff,
  HandCoins,
  LayoutDashboard,
  LogOut,
  Moon,
  PlusCircle,
  Receipt,
  Settings,
  Sun,
  Target,
  TrendingUp,
  X,
} from 'lucide-react';
import { CURRENCIES } from '@shared/schemas';
import { useWealth } from '../context/WealthContext';
import { cn } from '../lib/utils';
import { CommandPalette } from './CommandPalette';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', mobileLabel: 'Overview', icon: LayoutDashboard },
  { to: '/charts', label: 'Analytics', mobileLabel: 'Charts', icon: BarChart3 },
  { to: '/update', label: 'Log Snapshot', mobileLabel: 'Update', icon: PlusCircle, shortcut: 'N' },
  { to: '/debts', label: 'Debts', mobileLabel: 'Debts', icon: HandCoins },
  { to: '/milestones', label: 'Milestones', mobileLabel: 'Goals', icon: Target },
  { to: '/expenses', label: 'Expenses', mobileLabel: 'Expenses', icon: Receipt },
  { to: '/settings', label: 'Settings', mobileLabel: 'Settings', icon: Settings },
];

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    baseCurrency,
    setBaseCurrency,
    cycleBaseCurrency,
    privacyBlur,
    togglePrivacyBlur,
    theme,
    toggleTheme,
    commandPaletteOpen,
    setCommandPaletteOpen,
    logout,
    toasts,
    dismissToast,
  } = useWealth();

  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const current = NAV_ITEMS.find((i) => i.to === location.pathname);
    document.title = current
      ? `${current.label} — WealthPulse`
      : 'WealthPulse — Personal Wealth Analytics';
  }, [location.pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }

      if (commandPaletteOpen) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;

      const key = e.key.toLowerCase();
      if (key === 'n') {
        e.preventDefault();
        navigate('/update');
      } else if (key === 'b') {
        e.preventDefault();
        togglePrivacyBlur();
      } else if (key === 'c') {
        e.preventDefault();
        void cycleBaseCurrency();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandPaletteOpen, cycleBaseCurrency, navigate, setCommandPaletteOpen, togglePrivacyBlur]);

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Slim Left Sidebar (Desktop) */}
      <aside className="hidden md:flex md:w-56 lg:w-60 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky top-0 h-screen">
        <div className="h-14 px-4 flex items-center justify-between border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-[var(--accent-primary-soft)] flex items-center justify-center">
              <TrendingUp className="w-4 h-4 text-[var(--accent-primary)]" />
            </div>
            <span className="font-semibold text-sm tracking-tight">WealthPulse</span>
          </div>
          <button
            id="sidebar-cmdk-btn"
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title="Command Palette (Cmd/Ctrl + K)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
          >
            <Command className="w-3 h-3" />
            <span>K</span>
          </button>
        </div>

        <nav className="flex-1 px-2.5 py-3 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  cn(
                    'flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]/60'
                  )
                }
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4" />
                  <span>{item.label}</span>
                </span>
                {item.shortcut && (
                  <kbd className="px-1.5 py-0.2 text-[10px] font-mono-num rounded bg-[var(--bg-canvas)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                    {item.shortcut}
                  </kbd>
                )}
              </NavLink>
            );
          })}
        </nav>

        {/* Bottom Controls: Currency Switcher, Blur, Theme, Logout */}
        <div className="p-3 border-t border-[var(--border-subtle)] space-y-2.5">
          <div>
            <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1 px-0.5">
              <span>Base Currency</span>
              <kbd className="font-mono-num">C</kbd>
            </div>
            <div className="grid grid-cols-4 gap-1 p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              {CURRENCIES.map((cur) => (
                <button
                  key={cur}
                  type="button"
                  onClick={() => void setBaseCurrency(cur)}
                  className={cn(
                    'py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer',
                    baseCurrency === cur
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {cur}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-1">
            <button
              id="sidebar-blur-btn"
              type="button"
              onClick={togglePrivacyBlur}
              title="Toggle Privacy Blur (B)"
              className={cn(
                'flex-1 h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 border cursor-pointer transition-colors',
                privacyBlur
                  ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] border-transparent'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)]'
              )}
            >
              {privacyBlur ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{privacyBlur ? 'Hidden' : 'Visible'}</span>
            </button>

            <button
              id="sidebar-theme-btn"
              type="button"
              onClick={toggleTheme}
              title="Switch Theme"
              className="h-8 w-8 rounded-lg inline-flex items-center justify-center bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            <button
              id="sidebar-logout-btn"
              type="button"
              onClick={() => void logout()}
              title="Lock Vault"
              className="h-8 w-8 rounded-lg inline-flex items-center justify-center bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--negative)] border border-[var(--border-subtle)] cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Top Header */}
      <header className="md:hidden sticky top-0 z-30 h-13 px-4 flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-[var(--accent-primary-soft)] flex items-center justify-center">
            <TrendingUp className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
          </div>
          <span className="font-semibold text-sm">WealthPulse</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void cycleBaseCurrency()}
            className="h-7 px-2 rounded-md text-xs font-semibold bg-[var(--bg-elevated)] border border-[var(--border-subtle)]"
          >
            {baseCurrency}
          </button>
          <button
            type="button"
            onClick={togglePrivacyBlur}
            aria-label="Toggle privacy blur"
            className="h-7 w-7 rounded-md inline-flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-subtle)]"
          >
            {privacyBlur ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            className="h-7 w-7 rounded-md inline-flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-subtle)]"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            aria-label="Open command palette"
            className="h-7 w-7 rounded-md inline-flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-subtle)]"
          >
            <Command className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 pb-20 md:pb-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6">{children}</div>
      </main>

      {/* Fixed Mobile Bottom Navigation Bar */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 h-15 bg-[var(--bg-surface)]/95 backdrop-blur border-t border-[var(--border-subtle)] grid grid-cols-7 px-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                cn(
                  'flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors',
                  isActive ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]'
                )
              }
            >
              <Icon className="w-4 h-4" />
              <span className="truncate max-w-full">{item.mobileLabel}</span>
            </NavLink>
          );
        })}
      </nav>

      {/* Command Palette */}
      <CommandPalette />

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-18 md:bottom-5 right-4 z-50 flex flex-col gap-2 max-w-xs">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={cn(
                'wp-card px-3.5 py-2.5 text-xs font-medium flex items-center justify-between gap-3 shadow-lg',
                t.tone === 'error' && 'text-[var(--negative)]',
                t.tone === 'success' && 'text-[var(--text-primary)]'
              )}
            >
              <span>{t.title}</span>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
