import React from 'react';
import { formatDistanceToNow } from 'date-fns';
import { AlertTriangle, Clock, History, Landmark, RefreshCw } from 'lucide-react';
import type { Currency, PkoSyncStatusResponse } from '@shared/schemas';
import { cn } from '../../lib/utils';
import { Badge, Button, Card, MoneyValue } from '../ui/primitives';

interface PkoSyncHealthStripProps {
  pkoStatus: PkoSyncStatusResponse | null;
  syncingDays: number | null;
  startingAuth: boolean;
  pendingCount: number;
  pendingTotalPln: number;
  displayCurrency: Currency;
  toDisplayAmount: (pln: number) => number;
  onStartConnect: () => void;
  onSync: (days: number) => void;
  onViewPendingHolds?: () => void;
}

export function PkoSyncHealthStrip({
  pkoStatus,
  syncingDays,
  startingAuth,
  pendingCount,
  pendingTotalPln,
  displayCurrency,
  toDisplayAmount,
  onStartConnect,
  onSync,
  onViewPendingHolds,
}: PkoSyncHealthStripProps) {
  const isBusySyncing = syncingDays !== null || Boolean(pkoStatus?.syncInProgress);
  const consentExpired = pkoStatus?.lastSyncStatus === 'consent_expired';
  const consentExpiring = pkoStatus?.lastSyncStatus === 'consent_expiring';

  return (
    <Card className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[var(--accent-primary-soft)] flex items-center justify-center shrink-0">
            <Landmark className="w-4.5 h-4.5 text-[var(--accent-primary)]" />
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-sm text-[var(--text-primary)]">
                {pkoStatus?.aspspName || 'PKO Bank Polski'}
              </span>

              {pkoStatus?.accountIbanMasked ? (
                <span className="font-mono-num text-[var(--text-secondary)] bg-[var(--bg-elevated)] px-2 py-0.5 rounded-md border border-[var(--border-subtle)]">
                  {pkoStatus.accountIbanMasked}
                </span>
              ) : (
                <Badge tone="neutral">Not Linked</Badge>
              )}

              {pkoStatus?.connected && !consentExpired && !consentExpiring && (
                <Badge tone="positive">PSD2 Active</Badge>
              )}
              {consentExpiring && (
                <Badge tone="amber">
                  Consent Expiring ({pkoStatus?.consentDaysRemaining ?? 0}d left)
                </Badge>
              )}
              {consentExpired && <Badge tone="negative">Consent Expired</Badge>}
              {pkoStatus?.syncInProgress && (
                <Badge tone="fx">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  Syncing...
                </Badge>
              )}

              {pendingCount > 0 ? (
                <button
                  type="button"
                  onClick={onViewPendingHolds}
                  title="Live unbooked card holds (blokady) included in spending and replaced automatically once PKO settles them"
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-400 border border-amber-500/30 hover:bg-amber-500/25 transition-colors cursor-pointer tabular-nums"
                >
                  <Clock className="w-3 h-3" />
                  <span>
                    {pendingCount} Pending Hold{pendingCount === 1 ? '' : 's'} (
                    <MoneyValue
                      amount={toDisplayAmount(pendingTotalPln)}
                      currency={displayCurrency}
                    />
                    )
                  </span>
                </button>
              ) : (pkoStatus?.blockedHoldsTotal ?? 0) > 0 ? (
                <span
                  title="Total unsettled card blocks (blokady kartowe = Booked balance minus Available balance). Enable Banking's PolishAPI integration only exposes itemized merchants once PKO settles each charge (1–3 days), at which point WealthPulse places it on its real purchase date."
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-400 border border-amber-500/30 tabular-nums"
                >
                  <Clock className="w-3 h-3" />
                  <span>
                    Card holds:{' '}
                    <MoneyValue
                      amount={toDisplayAmount(pkoStatus!.blockedHoldsTotal!)}
                      currency={displayCurrency}
                    />
                  </span>
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)] mt-1 tabular-nums">
              <span>
                Last sync:{' '}
                {pkoStatus?.lastSyncAt
                  ? formatDistanceToNow(new Date(pkoStatus.lastSyncAt), { addSuffix: true })
                  : 'never'}
              </span>
              {pkoStatus?.consentDaysRemaining !== null &&
                pkoStatus?.consentDaysRemaining !== undefined && (
                  <span>
                    Consent: {Math.max(0, pkoStatus.consentDaysRemaining)}d remaining
                  </span>
                )}
              {pkoStatus?.latestBalance != null && (
                <span>
                  Available Balance:{' '}
                  <strong className="text-[var(--text-primary)]">
                    <MoneyValue amount={pkoStatus.latestBalance} currency="PLN" />
                  </strong>
                </span>
              )}
              {pkoStatus?.bookedBalance != null &&
                (pkoStatus.blockedHoldsTotal ?? 0) > 0 && (
                  <span>
                    Booked:{' '}
                    <strong className="text-[var(--text-secondary)]">
                      <MoneyValue amount={pkoStatus.bookedBalance} currency="PLN" />
                    </strong>
                  </span>
                )}
              {pkoStatus?.blockedHoldsTotal === 0 && pkoStatus?.bookedBalance != null && (
                <span>Card holds: 0,00 zł</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            id="pko-connect-renew-btn"
            variant={
              !pkoStatus?.connected || consentExpired || consentExpiring
                ? 'primary'
                : 'secondary'
            }
            size="sm"
            disabled={!pkoStatus?.configured || startingAuth}
            onClick={onStartConnect}
          >
            <Landmark className="w-3.5 h-3.5" />
            <span>
              {startingAuth
                ? 'Redirecting...'
                : pkoStatus?.connected
                  ? 'Renew PKO'
                  : 'Connect PKO'}
            </span>
          </Button>

          <Button
            id="pko-sync-14d-btn"
            variant="secondary"
            size="sm"
            disabled={!pkoStatus?.connected || isBusySyncing}
            onClick={() => onSync(14)}
          >
            <RefreshCw className={cn('w-3.5 h-3.5', syncingDays === 14 && 'animate-spin')} />
            <span>{syncingDays === 14 ? 'Syncing 14d...' : 'Sync Now (14d)'}</span>
          </Button>

          <Button
            id="pko-backfill-180d-btn"
            variant="secondary"
            size="sm"
            disabled={!pkoStatus?.connected || isBusySyncing}
            onClick={() => onSync(180)}
          >
            <History className={cn('w-3.5 h-3.5', syncingDays === 180 && 'animate-spin')} />
            <span>{syncingDays === 180 ? 'Backfilling 180d...' : 'Backfill 180d'}</span>
          </Button>
        </div>
      </div>

      {!pkoStatus?.configured && (
        <div className="wp-panel px-3.5 py-2.5 text-xs text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2">
          <span>
            Configure <code className="font-mono-num">ENABLE_BANKING_APP_ID</code>,{' '}
            <code className="font-mono-num">ENABLE_BANKING_PRIVATE_KEY</code>, and{' '}
            <code className="font-mono-num">ENABLE_BANKING_REDIRECT_URL</code> on Railway to enable live PKO PSD2 syncing.
          </span>
        </div>
      )}

      {(consentExpiring || consentExpired) && (
        <div
          className={cn(
            'px-3.5 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2',
            consentExpired
              ? 'bg-[var(--negative-soft)] text-[var(--negative)] border-rose-500/30'
              : 'bg-amber-500/12 text-amber-400 border-amber-500/30'
          )}
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {consentExpired
              ? 'Your PKO Bank Polski PSD2 consent has expired. Click "Renew PKO" to re-authorize without losing any historical transactions.'
              : `Your PKO Bank Polski PSD2 consent expires in ${pkoStatus?.consentDaysRemaining ?? 0} day(s). Renew early to keep daily automated sync uninterrupted.`}
          </span>
          <Button size="sm" variant="primary" onClick={onStartConnect}>
            Renew Consent
          </Button>
        </div>
      )}

      {pkoStatus?.lastSyncStatus === 'error' && pkoStatus.lastSyncMessage && (
        <div className="px-3.5 py-2 rounded-xl bg-[var(--negative-soft)] text-[var(--negative)] text-xs">
          Sync error: {pkoStatus.lastSyncMessage}
        </div>
      )}
    </Card>
  );
}
