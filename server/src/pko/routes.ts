import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { eq } from 'drizzle-orm';
import { isValidDateString } from '../../../shared/dates';
import {
  BulkUpdatePkoTransactionsInputSchema,
  CreatePkoCategoryRuleInputSchema,
  ReanalyzePkoTransactionsInputSchema,
  TriggerPkoSyncInputSchema,
  UpdatePkoTransactionInputSchema,
} from '../../../shared/schemas';
import { constantTimeStringEqual } from '../auth';
import type { AppDb } from '../db/client';
import { pkoCategoryRules, pkoSyncStatus } from '../db/schema';
import {
  ConsentExpiredError,
  enableBankingClient,
  extractInteractivePsuHeaders,
  type EnableBankingClient,
} from './enableBanking';
import {
  bulkUpdatePkoTransactions,
  computeAdaptiveSyncLookbackDays,
  createOrUpdatePkoRuleAndApply,
  ensurePkoSyncStatusRow,
  getPkoStatusResponse,
  listPkoRules,
  listPkoTransactions,
  reanalyzePkoTransactions,
  SyncAlreadyRunningError,
  syncPkoAccount,
  updatePkoTransactionManualOverride,
} from './syncService';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createPkoCallbackHandler(
  db: AppDb,
  ebClient: EnableBankingClient = enableBankingClient
) {
  return asyncHandler(async (req, res) => {
    const errorParam = typeof req.query.error === 'string' ? req.query.error : null;
    const errorDesc =
      typeof req.query.error_description === 'string'
        ? req.query.error_description.slice(0, 240)
        : errorParam?.slice(0, 120) ?? null;

    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';

    const statusRow = await ensurePkoSyncStatusRow(db);

    if (
      !state ||
      !statusRow.pendingAuthState ||
      !constantTimeStringEqual(state, statusRow.pendingAuthState)
    ) {
      res.redirect('/expenses?pko=invalid_state');
      return;
    }

    if (errorParam) {
      await db
        .update(pkoSyncStatus)
        .set({
          pendingAuthState: null,
          lastSyncStatus: 'error',
          lastSyncMessage: `Bank authorization cancelled or failed: ${errorDesc}`,
        })
        .where(eq(pkoSyncStatus.id, 1));
      res.redirect('/expenses?pko=error');
      return;
    }

    if (!code) {
      res.redirect('/expenses?pko=invalid_state');
      return;
    }

    await db
      .update(pkoSyncStatus)
      .set({ pendingAuthState: null })
      .where(eq(pkoSyncStatus.id, 1));

    try {
      const isFirstConnect = !statusRow.lastSyncAt && !statusRow.lastSyncedDateFrom;
      const session = await ebClient.createSession(code);

      const finalConsentUntil =
        session.consentValidUntil ?? statusRow.consentValidUntil ?? null;
      const lookbackDays = isFirstConnect
        ? 180
        : computeAdaptiveSyncLookbackDays(statusRow.lastSyncAt, 14);

      await db
        .update(pkoSyncStatus)
        .set({
          sessionId: session.sessionId,
          accountUid: session.accountUid,
          accountIbanMasked: session.accountIbanMasked,
          currency: 'PLN',
          aspspName: session.aspspName,
          consentValidUntil: finalConsentUntil,
          lastSyncStatus: 'ok',
          lastSyncMessage: isFirstConnect
            ? 'Connected PKO Bank Polski — running initial 180-day backfill...'
            : `Renewed PKO Bank Polski consent — syncing last ${lookbackDays} days...`,
        })
        .where(eq(pkoSyncStatus.id, 1));

      void syncPkoAccount(db, { days: lookbackDays, client: ebClient }).catch((err) => {
        console.error('[pko-callback] Background sync after callback failed:', err);
      });

      res.redirect('/expenses?pko=connected');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to exchange PKO authorization code';
      await db
        .update(pkoSyncStatus)
        .set({
          lastSyncStatus: 'error',
          lastSyncMessage: msg,
        })
        .where(eq(pkoSyncStatus.id, 1));
      res.redirect('/expenses?pko=error');
    }
  });
}

export function createPkoApiRouter(
  db: AppDb,
  ebClient: EnableBankingClient = enableBankingClient
): express.Router {
  const router = express.Router();

  router.get(
    '/status',
    asyncHandler(async (_req, res) => {
      res.json(await getPkoStatusResponse(db));
    })
  );

  router.post(
    '/auth/start',
    asyncHandler(async (req, res) => {
      const state = crypto.randomBytes(24).toString('hex');
      const fallbackRedirect = `${req.protocol}://${req.get('host')}/auth/callback`;
      const overrideRedirect = process.env.ENABLE_BANKING_REDIRECT_URL?.trim() || fallbackRedirect;

      const started = await ebClient.startAuthorization(state, overrideRedirect);
      await ensurePkoSyncStatusRow(db);

      // Do not overwrite consentValidUntil until /auth/callback exchanges a valid authorization code
      await db
        .update(pkoSyncStatus)
        .set({
          pendingAuthState: state,
          aspspName: started.aspspName,
        })
        .where(eq(pkoSyncStatus.id, 1));

      res.json({
        url: started.url,
        validUntil: started.validUntil.toISOString(),
        consentDays: started.consentDays,
      });
    })
  );

  router.post(
    '/sync',
    asyncHandler(async (req, res) => {
      const { days } = TriggerPkoSyncInputSchema.parse(req.body ?? {});
      const psuHeaders = extractInteractivePsuHeaders(req);
      try {
        const result = await syncPkoAccount(db, { days, client: ebClient, psuHeaders });
        const status = await getPkoStatusResponse(db);
        res.json({ result, status });
      } catch (err) {
        if (err instanceof SyncAlreadyRunningError) {
          res.status(409).json({ error: err.message });
          return;
        }
        if (err instanceof ConsentExpiredError) {
          const status = await getPkoStatusResponse(db);
          res.status(403).json({
            error: err.message,
            code: 'CONSENT_EXPIRED',
            status,
          });
          return;
        }
        throw err;
      }
    })
  );

  router.post(
    '/reanalyze',
    asyncHandler(async (req, res) => {
      const { scope } = ReanalyzePkoTransactionsInputSchema.parse(req.body ?? {});
      const out = await reanalyzePkoTransactions(db, scope);
      res.json(out);
    })
  );

  router.get(
    '/transactions',
    asyncHandler(async (req, res) => {
      const dateFrom =
        typeof req.query.dateFrom === 'string' && isValidDateString(req.query.dateFrom)
          ? req.query.dateFrom
          : undefined;
      const dateTo =
        typeof req.query.dateTo === 'string' && isValidDateString(req.query.dateTo)
          ? req.query.dateTo
          : undefined;

      const items = await listPkoTransactions(db, { dateFrom, dateTo });
      res.json(items);
    })
  );

  router.post(
    '/transactions/bulk-update',
    asyncHandler(async (req, res) => {
      const input = BulkUpdatePkoTransactionsInputSchema.parse(req.body);
      const out = await bulkUpdatePkoTransactions(db, input);
      res.json(out);
    })
  );

  router.patch(
    '/transactions/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const patch = UpdatePkoTransactionInputSchema.parse(req.body);
      const updated = await updatePkoTransactionManualOverride(db, id, patch);
      if (!updated) {
        res.status(404).json({ error: 'Transaction not found' });
        return;
      }
      res.json(updated);
    })
  );

  router.get(
    '/rules',
    asyncHandler(async (_req, res) => {
      res.json(await listPkoRules(db));
    })
  );

  router.post(
    '/rules',
    asyncHandler(async (req, res) => {
      const input = CreatePkoCategoryRuleInputSchema.parse(req.body);
      const out = await createOrUpdatePkoRuleAndApply(db, input);
      res.status(201).json(out);
    })
  );

  router.delete(
    '/rules/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const deleted = await db
        .delete(pkoCategoryRules)
        .where(eq(pkoCategoryRules.id, id))
        .returning();

      if (deleted.length === 0) {
        res.status(404).json({ error: 'Category rule not found' });
        return;
      }
      res.json({ ok: true, id });
    })
  );

  return router;
}
