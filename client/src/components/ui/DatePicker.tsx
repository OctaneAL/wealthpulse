import React, { useEffect, useRef, useState } from 'react';
import { Calendar as CalendarIcon } from 'lucide-react';
import { DayPicker } from 'react-day-picker';
import 'react-day-picker/style.css';
import { formatDisplayDate, isValidDateString, parseDateParts } from '@shared/dates';
import { cn } from '../../lib/utils';

function dateStringToLocalNoon(dateStr: string): Date {
  const { year, month, day } = parseDateParts(dateStr);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function localDayToDateString(d: Date): string {
  const year = String(d.getFullYear()).padStart(4, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function DatePicker({
  value,
  onChange,
  placeholder = 'Select date',
  highlightedDates = [],
  allowClear = false,
  id,
  className,
}: {
  value: string | null;
  onChange: (nextDateStr: string | null) => void;
  placeholder?: string;
  highlightedDates?: string[];
  allowClear?: boolean;
  id?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const selectedDate =
    value && isValidDateString(value) ? dateStringToLocalNoon(value) : undefined;

  const highlightedModifier = highlightedDates
    .filter(isValidDateString)
    .map(dateStringToLocalNoon);

  return (
    <div ref={containerRef} className={cn('relative inline-block', className)}>
      <button
        id={id}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="wp-input h-9 px-3 text-sm inline-flex items-center justify-between gap-2.5 w-full min-w-[165px] cursor-pointer hover:border-[var(--border-strong)]"
      >
        <span className="inline-flex items-center gap-2 tabular-nums">
          <CalendarIcon className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
          {value && isValidDateString(value) ? (
            <span className="font-medium text-[var(--text-primary)]">
              {formatDisplayDate(value, 'medium')}
            </span>
          ) : (
            <span className="text-[var(--text-muted)]">{placeholder}</span>
          )}
        </span>
        {value && (
          <span className="text-[11px] font-mono-num text-[var(--text-muted)]">{value}</span>
        )}
      </button>

      {open && (
        <div className="absolute left-0 mt-1.5 z-40 wp-card p-3 shadow-xl min-w-[285px]">
          <DayPicker
            className="wp-daypicker text-xs"
            mode="single"
            selected={selectedDate}
            defaultMonth={selectedDate}
            modifiers={{ hasSnapshot: highlightedModifier }}
            modifiersStyles={{
              hasSnapshot: {
                fontWeight: 700,
                textDecoration: 'underline',
                textDecorationColor: 'var(--accent-primary)',
                textUnderlineOffset: '3px',
              },
            }}
            onSelect={(day) => {
              if (day) {
                onChange(localDayToDateString(day));
                setOpen(false);
              } else if (allowClear) {
                onChange(null);
                setOpen(false);
              }
            }}
          />
          {allowClear && value && (
            <div className="pt-2 mt-1 border-t border-[var(--border-subtle)] flex justify-end">
              <button
                type="button"
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
                className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2 py-1 cursor-pointer"
              >
                Clear date
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
