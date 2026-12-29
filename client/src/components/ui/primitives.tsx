import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { formatMoney } from '@shared/fx';
import type { Currency, Pillar } from '@shared/schemas';
import { useWealth } from '../../context/WealthContext';
import { cn } from '../../lib/utils';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
  size?: 'sm' | 'md' | 'lg';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  children,
  ...props
}: ButtonProps) {
  const variantStyles: Record<NonNullable<ButtonProps['variant']>, string> = {
    primary:
      'bg-[var(--accent-primary)] text-white hover:brightness-110 active:brightness-95 shadow-sm border border-transparent',
    secondary:
      'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]',
    outline:
      'bg-transparent text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] border border-[var(--border-strong)]',
    ghost:
      'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] border border-transparent',
    danger:
      'bg-[var(--negative-soft)] text-[var(--negative)] hover:brightness-110 border border-transparent',
  };

  const sizeStyles: Record<NonNullable<ButtonProps['size']>, string> = {
    sm: 'h-8 px-2.5 text-xs rounded-lg gap-1.5',
    md: 'h-9 px-3.5 text-sm rounded-lg gap-2',
    lg: 'h-10 px-4 text-sm rounded-xl gap-2',
  };

  return (
    <button
      className={cn(
        'inline-flex items-center justify-center font-medium transition-all duration-150 cursor-pointer disabled:opacity-45 disabled:pointer-events-none select-none',
        variantStyles[variant],
        sizeStyles[size],
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function Card({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('wp-card p-5', className)} {...props}>
      {children}
    </div>
  );
}

export function Badge({
  tone = 'neutral',
  className,
  children,
}: {
  tone?: 'neutral' | 'positive' | 'negative' | 'fx' | 'amber' | 'sky';
  className?: string;
  children: React.ReactNode;
}) {
  const tones = {
    neutral: 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-subtle)]',
    positive: 'bg-[var(--positive-soft)] text-[var(--positive)] border-transparent',
    negative: 'bg-[var(--negative-soft)] text-[var(--negative)] border-transparent',
    fx: 'bg-[var(--fx-soft)] text-[var(--fx-accent)] border-transparent',
    amber: 'bg-amber-500/15 text-amber-400 border-transparent',
    sky: 'bg-sky-500/15 text-sky-400 border-transparent',
  };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-md border tabular-nums',
        tones[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export function PillarBadge({ pillar }: { pillar: Pillar }) {
  const map: Record<Pillar, { label: string; colorVar: string }> = {
    liquid: { label: 'Liquid', colorVar: 'var(--pillar-liquid)' },
    investment: { label: 'Investment', colorVar: 'var(--pillar-investment)' },
    blocked: { label: 'Blocked', colorVar: 'var(--pillar-blocked)' },
  };
  const item = map[pillar];
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium rounded-md bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
      <span
        className="w-1.5 h-1.5 rounded-full"
        style={{ backgroundColor: item.colorVar }}
      />
      {item.label}
    </span>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  label,
  id,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label?: string;
  id?: string;
}) {
  return (
    <label
      htmlFor={id}
      className="inline-flex items-center gap-2 cursor-pointer select-none text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    >
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onCheckedChange(!checked)}
        className={cn(
          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 cursor-pointer border',
          checked
            ? 'bg-[var(--accent-primary)] border-transparent'
            : 'bg-[var(--bg-muted)] border-[var(--border-subtle)]'
        )}
      >
        <span
          className={cn(
            'inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform duration-150',
            checked ? 'translate-x-4.5' : 'translate-x-0.5'
          )}
        />
      </button>
      {label && <span>{label}</span>}
    </label>
  );
}

export function MoneyValue({
  amount,
  currency,
  compact,
  signed,
  decimals,
  className,
}: {
  amount: number;
  currency: Currency;
  compact?: boolean;
  signed?: boolean;
  decimals?: number;
  className?: string;
}) {
  const { privacyBlur } = useWealth();
  return (
    <span
      className={cn(
        'tabular-nums',
        privacyBlur && 'privacy-blur',
        className
      )}
    >
      {formatMoney(amount, currency, { compact, signed, decimals })}
    </span>
  );
}

export function AttributionBadges({
  realGrowth,
  fxImpact,
  currency,
}: {
  realGrowth: number;
  fxImpact: number;
  currency: Currency;
}) {
  const { privacyBlur } = useWealth();
  const showRatesBadge = Math.abs(fxImpact) >= 1;

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      <Badge
        tone={realGrowth >= 0 ? 'positive' : 'negative'}
      >
        <span title="Real savings and investment gains (excluding exchange-rate moves)">
          Real:
        </span>
        <span className={cn('font-semibold', privacyBlur && 'privacy-blur')}>
          {formatMoney(realGrowth, currency, {
            signed: true,
            compact: Math.abs(realGrowth) >= 10000,
          })}
        </span>
      </Badge>
      {showRatesBadge && (
        <Badge tone="fx">
          <span title="Change caused by USD / EUR / UAH exchange-rate movements">
            Rates:
          </span>
          <span className={cn('font-semibold', privacyBlur && 'privacy-blur')}>
            {formatMoney(fxImpact, currency, {
              signed: true,
              compact: Math.abs(fxImpact) >= 10000,
            })}
          </span>
        </Badge>
      )}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  maxWidthClass = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidthClass?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className={cn(
          'wp-card w-full p-6 max-h-[90vh] overflow-y-auto animate-in fade-in zoom-in-95 duration-150',
          maxWidthClass
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">{title}</h2>
            {subtitle && (
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] p-6 overflow-y-auto flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[var(--border-subtle)]">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">{title}</h2>
            {subtitle && (
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 pt-4">{children}</div>
      </div>
    </div>
  );
}
