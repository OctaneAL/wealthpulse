import React, { useState } from 'react';
import { Eye, EyeOff, Lock, TrendingUp } from 'lucide-react';
import { useWealth } from '../context/WealthContext';
import { Button } from './ui/primitives';

export function LoginScreen() {
  const { login } = useWealth();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setError('Enter your vault password');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await login(password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-[var(--bg-canvas)]">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center text-center mb-7">
          <div className="w-11 h-11 rounded-xl bg-[var(--accent-primary-soft)] border border-[var(--border-subtle)] flex items-center justify-center mb-3">
            <TrendingUp className="w-5 h-5 text-[var(--accent-primary)]" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            WealthPulse
          </h1>
          <p className="text-xs text-[var(--text-secondary)] mt-1">
            Private multi-currency wealth &amp; FX attribution vault
          </p>
        </div>

        <form onSubmit={handleSubmit} className="wp-card p-6 space-y-4">
          <div>
            <label
              htmlFor="vault-password"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
            >
              Vault Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="vault-password"
                type={showPassword ? 'text' : 'password'}
                autoFocus
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter admin password"
                className="wp-input w-full h-10 pl-9 pr-10 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg text-xs bg-[var(--negative-soft)] text-[var(--negative)]">
              {error}
            </div>
          )}

          <Button
            id="login-submit-btn"
            type="submit"
            variant="primary"
            size="lg"
            disabled={submitting}
            className="w-full"
          >
            {submitting ? 'Unlocking...' : 'Unlock Vault'}
          </Button>
        </form>

        <p className="text-[11px] text-center text-[var(--text-muted)] mt-5">
          Protected with HMAC-SHA256 HttpOnly session cookie (30-day TTL)
        </p>
      </div>
    </div>
  );
}
