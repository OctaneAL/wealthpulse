import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { eq, inArray } from 'drizzle-orm';
import { ZodError } from 'zod';
import { computeSnapshotValuation } from '../../shared/fx';
import {
  CreateAccountInputSchema,
  CreateDebtInputSchema,
  CreateMilestoneInputSchema,
  DateStringSchema,
  ReorderIdsInputSchema,
  SettlePersonDebtsInputSchema,
  UpdateAccountInputSchema,
  UpdateDebtInputSchema,
  UpdateMilestoneInputSchema,
  UpdateSettingsInputSchema,
  UpdateSnapshotNoteInputSchema,
  UpsertSnapshotInputSchema,
} from '../../shared/schemas';
import {
  createLoginHandler,
  defaultLoginRateLimiter,
  LoginRateLimiter,
  logoutHandler,
  meHandler,
  requireAuth,
} from './auth';
import type { AppDb } from './db/client';
import {
  accounts,
  debts,
  milestones,
  snapshotBalances,
  snapshots,
} from './db/schema';
import { fxService, type FxService } from './fx';
import { runFirestoreImport } from './importer';
import { analyzeMilestonesWithAiFallback } from './milestones-ai';
import { enableBankingClient, type EnableBankingClient } from './pko/enableBanking';
import { createPkoApiRouter, createPkoCallbackHandler } from './pko/routes';
import {
  getPkoStatusResponse,
  listPkoRules,
  listPkoTransactions,
} from './pko/syncService';
import {
  backfillMissingSnapshotFxRates,
  ensureUserSettings,
  getSnapshotById,
  getWarsawToday,
  listAccounts,
  listDebts,
  listMilestones,
  listSnapshotsWithBalances,
  serializeAccount,
  serializeDebt,
  serializeMilestone,
  updateBaseCurrency,
} from './repository';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function resolveClientDistFolder(): string | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'client/dist'),
    path.resolve(currentDir, '../../client/dist'),
    path.resolve(currentDir, '../client/dist'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return null;
}

export interface CreateAppOptions {
  db: AppDb;
  fx?: FxService;
  loginLimiter?: LoginRateLimiter;
  ebClient?: EnableBankingClient;
}

export function createApp({
  db,
  fx = fxService,
  loginLimiter = defaultLoginRateLimiter,
  ebClient = enableBankingClient,
}: CreateAppOptions): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  // Public health check for Railway
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      version: '2.0.0',
      timestamp: new Date().toISOString(),
    });
  });

  // Enable Banking PSD2 OAuth redirect callback (validates single-use pendingAuthState)
  const pkoCallbackHandler = createPkoCallbackHandler(db, ebClient);
  app.get('/auth/callback', pkoCallbackHandler);

  // Public login endpoint (rate-limited)
  app.post('/api/auth/login', createLoginHandler(loginLimiter));

  // Protect all other /api/* endpoints
  app.use('/api', requireAuth);

  app.get('/api/auth/me', meHandler);
  app.post('/api/auth/logout', logoutHandler);

  // Mount PKO PSD2 API endpoints under /api/pko/*
  app.use('/api/pko', createPkoApiRouter(db, ebClient));

  // Full initial payload for fast 1-trip client load
  app.get(
    '/api/bootstrap',
    asyncHandler(async (_req, res) => {
      const [settings, accountList, snapshotList, debtList, milestoneList, fxQuote, pkoStatus] =
        await Promise.all([
          ensureUserSettings(db),
          listAccounts(db),
          listSnapshotsWithBalances(db),
          listDebts(db),
          listMilestones(db),
          fx.getRates(),
          getPkoStatusResponse(db),
        ]);

      res.json({
        settings,
        accounts: accountList,
        snapshots: snapshotList,
        debts: debtList,
        milestones: milestoneList,
        fx: fxQuote,
        pkoStatus,
      });
    })
  );

  app.get(
    '/api/fx',
    asyncHandler(async (_req, res) => {
      const quote = await fx.getRates();
      res.json(quote);
    })
  );

  // Settings
  app.get(
    '/api/settings',
    asyncHandler(async (_req, res) => {
      const settings = await ensureUserSettings(db);
      res.json(settings);
    })
  );

  app.patch(
    '/api/settings',
    asyncHandler(async (req, res) => {
      const parsed = UpdateSettingsInputSchema.parse(req.body);
      const updated = await updateBaseCurrency(db, parsed.baseCurrency);
      res.json(updated);
    })
  );

  // Accounts CRUD
  app.get(
    '/api/accounts',
    asyncHandler(async (_req, res) => {
      res.json(await listAccounts(db));
    })
  );

  app.post(
    '/api/accounts',
    asyncHandler(async (req, res) => {
      const input = CreateAccountInputSchema.parse(req.body);
      if (input.isPkoLinked && input.currency !== 'PLN') {
        res.status(400).json({ error: 'Only PLN accounts can be linked to PKO Bank Polski' });
        return;
      }
      const existing = await listAccounts(db);
      const nextSortOrder =
        input.sortOrder ??
        (existing.length > 0 ? Math.max(...existing.map((a) => a.sortOrder)) + 1 : 0);

      const id = crypto.randomUUID();
      const created = await db.transaction(async (tx) => {
        if (input.isPkoLinked) {
          await tx.update(accounts).set({ isPkoLinked: false });
        }
        const [row] = await tx
          .insert(accounts)
          .values({
            id,
            name: input.name,
            type: input.type,
            pillar: input.pillar,
            currency: input.currency,
            color: input.color,
            isPkoLinked: input.isPkoLinked ?? false,
            isArchived: input.isArchived ?? false,
            sortOrder: nextSortOrder,
          })
          .returning();
        return row;
      });

      res.status(201).json(serializeAccount(created));
    })
  );

  app.post(
    '/api/accounts/reorder',
    asyncHandler(async (req, res) => {
      const { ids } = ReorderIdsInputSchema.parse(req.body);
      await db.transaction(async (tx) => {
        for (let idx = 0; idx < ids.length; idx++) {
          await tx
            .update(accounts)
            .set({ sortOrder: idx })
            .where(eq(accounts.id, ids[idx]));
        }
      });
      res.json(await listAccounts(db));
    })
  );

  app.patch(
    '/api/accounts/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const patch = UpdateAccountInputSchema.parse(req.body);

      const [existingAcc] = await db
        .select()
        .from(accounts)
        .where(eq(accounts.id, id))
        .limit(1);

      if (!existingAcc) {
        res.status(404).json({ error: 'Account not found' });
        return;
      }

      const effectiveCurrency = patch.currency ?? existingAcc.currency;
      const effectivePkoLinked = patch.isPkoLinked ?? existingAcc.isPkoLinked;
      if (effectivePkoLinked && effectiveCurrency !== 'PLN') {
        res.status(400).json({ error: 'Only PLN accounts can be linked to PKO Bank Polski' });
        return;
      }

      if (patch.currency !== undefined && patch.currency !== existingAcc.currency) {
        const existingBalances = await db
          .select({ snapshotId: snapshotBalances.snapshotId })
          .from(snapshotBalances)
          .where(eq(snapshotBalances.accountId, id))
          .limit(1);
        if (existingBalances.length > 0) {
          res.status(400).json({
            error: 'Cannot change currency of an account with recorded snapshot balances',
          });
          return;
        }
      }

      const updated = await db.transaction(async (tx) => {
        if (patch.isPkoLinked === true) {
          await tx.update(accounts).set({ isPkoLinked: false });
        }
        const [row] = await tx
          .update(accounts)
          .set(patch)
          .where(eq(accounts.id, id))
          .returning();
        return row;
      });

      if (!updated) {
        res.status(404).json({ error: 'Account not found' });
        return;
      }

      res.json(serializeAccount(updated));
    })
  );

  app.delete(
    '/api/accounts/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const deleted = await db.delete(accounts).where(eq(accounts.id, id)).returning();
      if (deleted.length === 0) {
        res.status(404).json({ error: 'Account not found' });
        return;
      }
      res.json({ ok: true, id });
    })
  );

  // Snapshots CRUD
  app.get(
    '/api/snapshots',
    asyncHandler(async (_req, res) => {
      res.json(await listSnapshotsWithBalances(db));
    })
  );

  const upsertSnapshotHandler = async (req: Request, res: Response) => {
    const bodyWithDate =
      req.params.date && !req.body?.date ? { ...req.body, date: req.params.date } : req.body;
    const input = UpsertSnapshotInputSchema.parse(bodyWithDate);
    const snapDate = input.date;

    const todayWarsaw = getWarsawToday();

    const [settings, accountList, existingSnap] = await Promise.all([
      ensureUserSettings(db),
      listAccounts(db),
      getSnapshotById(db, snapDate),
    ]);

    const validAccountIds = new Set(accountList.map((a) => a.id));

    // Preserve historical fxRates if editing a past snapshot that already had stored rates;
    // otherwise fetch date-appropriate historical FX rates for backdated snapshots (or live today rates).
    let fxRatesToStore =
      existingSnap && existingSnap.fxRates && snapDate < todayWarsaw
        ? existingSnap.fxRates
        : null;
    if (!fxRatesToStore) {
      const fxQuote =
        snapDate < todayWarsaw && typeof fx.getRatesForDate === 'function'
          ? await fx.getRatesForDate(snapDate, todayWarsaw)
          : await fx.getRates();
      fxRatesToStore = fxQuote.rates;
    }

    const preservedDebtsTotalBase =
      existingSnap && existingSnap.debtsTotalBase !== null
        ? existingSnap.debtsTotalBase.toFixed(2)
        : null;

    const normalizedNote =
      input.note !== undefined
        ? input.note && input.note.trim()
          ? input.note.trim()
          : null
        : existingSnap?.note ?? null;

    await db.transaction(async (tx) => {
      await tx
        .insert(snapshots)
        .values({
          id: snapDate,
          date: snapDate,
          note: normalizedNote,
          debtsTotalBase: preservedDebtsTotalBase,
          baseCurrency: settings.baseCurrency,
          fxRates: fxRatesToStore,
        })
        .onConflictDoUpdate({
          target: snapshots.id,
          set: {
            date: snapDate,
            note: normalizedNote,
            debtsTotalBase: preservedDebtsTotalBase,
            baseCurrency: settings.baseCurrency,
            fxRates: fxRatesToStore,
          },
        });

      await tx.delete(snapshotBalances).where(eq(snapshotBalances.snapshotId, snapDate));

      const balanceRows = Object.entries(input.balances)
        .filter(([accId, val]) => validAccountIds.has(accId) && Number.isFinite(val))
        .map(([accountId, val]) => ({
          snapshotId: snapDate,
          accountId,
          balance: Number(val).toFixed(2),
        }));

      if (balanceRows.length > 0) {
        await tx.insert(snapshotBalances).values(balanceRows);
      }
    });

    const saved = await getSnapshotById(db, snapDate);
    res.status(existingSnap ? 200 : 201).json(saved);
  };

  app.post(
    '/api/snapshots/backfill-fx',
    asyncHandler(async (_req, res) => {
      const summary = await backfillMissingSnapshotFxRates(db, fx);
      const updatedSnapshots = await listSnapshotsWithBalances(db);
      res.json({ summary, snapshots: updatedSnapshots });
    })
  );

  app.post('/api/snapshots', asyncHandler(upsertSnapshotHandler));
  app.put('/api/snapshots/:date', asyncHandler(upsertSnapshotHandler));

  app.patch(
    '/api/snapshots/:id',
    asyncHandler(async (req, res) => {
      const id = DateStringSchema.parse(req.params.id);
      const { note } = UpdateSnapshotNoteInputSchema.parse(req.body);
      const cleanedNote = note && note.trim() ? note.trim() : null;

      const updated = await db
        .update(snapshots)
        .set({ note: cleanedNote })
        .where(eq(snapshots.id, id))
        .returning();

      if (updated.length === 0) {
        res.status(404).json({ error: 'Snapshot not found' });
        return;
      }

      res.json(await getSnapshotById(db, id));
    })
  );

  app.delete(
    '/api/snapshots/:id',
    asyncHandler(async (req, res) => {
      const id = DateStringSchema.parse(req.params.id);
      const deleted = await db.delete(snapshots).where(eq(snapshots.id, id)).returning();
      if (deleted.length === 0) {
        res.status(404).json({ error: 'Snapshot not found' });
        return;
      }
      res.json({ ok: true, id });
    })
  );

  // Debts CRUD (strictly isolated from snapshots — never creates or mutates snapshots)
  app.get(
    '/api/debts',
    asyncHandler(async (_req, res) => {
      res.json(await listDebts(db));
    })
  );

  app.post(
    '/api/debts',
    asyncHandler(async (req, res) => {
      const input = CreateDebtInputSchema.parse(req.body);
      const createdRow = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(debts)
          .values({
            id: crypto.randomUUID(),
            personName: input.personName,
            amount: input.amount.toFixed(2),
            currency: input.currency,
            reason: input.reason ?? '',
            date: input.date,
            status: input.status ?? 'active',
          })
          .returning();

        // If adding an active entry brings this person's active balance in that currency to 0.00,
        // automatically settle all active entries for (person, currency).
        if (inserted.status === 'active') {
          const activeRows = await tx
            .select()
            .from(debts)
            .where(eq(debts.status, 'active'));

          const personKey = input.personName.trim().toLowerCase();
          const matching = activeRows.filter(
            (r) =>
              r.currency === input.currency &&
              r.personName.trim().toLowerCase() === personKey
          );
          const sumCents = matching.reduce(
            (sum, r) => sum + Math.round(Number(r.amount) * 100),
            0
          );

          if (matching.length > 0 && sumCents === 0) {
            await tx
              .update(debts)
              .set({ status: 'settled' })
              .where(
                inArray(
                  debts.id,
                  matching.map((r) => r.id)
                )
              );
            return { ...inserted, status: 'settled' as const };
          }
        }

        return inserted;
      });

      res.status(201).json(serializeDebt(createdRow));
    })
  );

  app.post(
    '/api/debts/settle-person',
    asyncHandler(async (req, res) => {
      const { personName } = SettlePersonDebtsInputSchema.parse(req.body);
      const targetKey = personName.trim().toLowerCase();

      const activeRows = await db
        .select()
        .from(debts)
        .where(eq(debts.status, 'active'));

      const idsToSettle = activeRows
        .filter((r) => r.personName.trim().toLowerCase() === targetKey)
        .map((r) => r.id);

      if (idsToSettle.length > 0) {
        await db
          .update(debts)
          .set({ status: 'settled' })
          .where(inArray(debts.id, idsToSettle));
      }

      res.json({
        ok: true,
        settledCount: idsToSettle.length,
        debts: await listDebts(db),
      });
    })
  );

  app.patch(
    '/api/debts/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const patch = UpdateDebtInputSchema.parse(req.body);

      const updateValues: Partial<typeof debts.$inferInsert> = {};
      if (patch.personName !== undefined) updateValues.personName = patch.personName;
      if (patch.amount !== undefined) updateValues.amount = patch.amount.toFixed(2);
      if (patch.currency !== undefined) updateValues.currency = patch.currency;
      if (patch.reason !== undefined) updateValues.reason = patch.reason;
      if (patch.date !== undefined) updateValues.date = patch.date;
      if (patch.status !== undefined) updateValues.status = patch.status;

      const [row] = await db
        .update(debts)
        .set(updateValues)
        .where(eq(debts.id, id))
        .returning();

      if (!row) {
        res.status(404).json({ error: 'Debt not found' });
        return;
      }

      res.json(serializeDebt(row));
    })
  );

  app.delete(
    '/api/debts/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const deleted = await db.delete(debts).where(eq(debts.id, id)).returning();
      if (deleted.length === 0) {
        res.status(404).json({ error: 'Debt not found' });
        return;
      }
      res.json({ ok: true, id });
    })
  );

  // Milestones CRUD, reorder, and AI/deterministic projection analyzer
  app.get(
    '/api/milestones',
    asyncHandler(async (_req, res) => {
      res.json(await listMilestones(db));
    })
  );

  app.post(
    '/api/milestones',
    asyncHandler(async (req, res) => {
      const input = CreateMilestoneInputSchema.parse(req.body);
      const existing = await listMilestones(db);
      const nextSortOrder =
        input.sortOrder ??
        (existing.length > 0 ? Math.max(...existing.map((m) => m.sortOrder)) + 1 : 0);

      const today = getWarsawToday();
      const isAccomplished = input.isAccomplished ?? false;
      const accomplishedDate = isAccomplished
        ? input.accomplishedDate ?? today
        : input.accomplishedDate ?? null;

      const [row] = await db
        .insert(milestones)
        .values({
          id: crypto.randomUUID(),
          title: input.title,
          targetAmount: input.targetAmount.toFixed(2),
          currency: input.currency,
          createdDate: input.createdDate ?? today,
          targetDate: input.targetDate ?? null,
          accomplishedDate,
          isAccomplished,
          sortOrder: nextSortOrder,
        })
        .returning();

      res.status(201).json(serializeMilestone(row));
    })
  );

  app.post(
    '/api/milestones/reorder',
    asyncHandler(async (req, res) => {
      const { ids } = ReorderIdsInputSchema.parse(req.body);
      await db.transaction(async (tx) => {
        for (let idx = 0; idx < ids.length; idx++) {
          await tx
            .update(milestones)
            .set({ sortOrder: idx })
            .where(eq(milestones.id, ids[idx]));
        }
      });
      res.json(await listMilestones(db));
    })
  );

  app.post(
    '/api/milestones/analyze',
    asyncHandler(async (_req, res) => {
      const [settings, accountList, snapshotList, milestoneList, fxQuote] = await Promise.all([
        ensureUserSettings(db),
        listAccounts(db),
        listSnapshotsWithBalances(db),
        listMilestones(db),
        fx.getRates(),
      ]);

      const analysis = await analyzeMilestonesWithAiFallback({
        accounts: accountList,
        snapshots: snapshotList,
        milestones: milestoneList,
        baseCurrency: settings.baseCurrency,
        latestRates: fxQuote.rates,
      });

      res.json(analysis);
    })
  );

  app.patch(
    '/api/milestones/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const patch = UpdateMilestoneInputSchema.parse(req.body);

      const updateValues: Partial<typeof milestones.$inferInsert> = {};
      if (patch.title !== undefined) updateValues.title = patch.title;
      if (patch.targetAmount !== undefined) {
        updateValues.targetAmount = patch.targetAmount.toFixed(2);
      }
      if (patch.currency !== undefined) updateValues.currency = patch.currency;
      if (patch.createdDate !== undefined) updateValues.createdDate = patch.createdDate;
      if (patch.targetDate !== undefined) updateValues.targetDate = patch.targetDate;
      if (patch.sortOrder !== undefined) updateValues.sortOrder = patch.sortOrder;

      if (patch.isAccomplished !== undefined) {
        updateValues.isAccomplished = patch.isAccomplished;
        if (patch.isAccomplished) {
          updateValues.accomplishedDate =
            patch.accomplishedDate !== undefined ? patch.accomplishedDate : getWarsawToday();
        } else {
          updateValues.accomplishedDate = null;
        }
      } else if (patch.accomplishedDate !== undefined) {
        updateValues.accomplishedDate = patch.accomplishedDate;
      }

      const [row] = await db
        .update(milestones)
        .set(updateValues)
        .where(eq(milestones.id, id))
        .returning();

      if (!row) {
        res.status(404).json({ error: 'Milestone not found' });
        return;
      }

      res.json(serializeMilestone(row));
    })
  );

  app.delete(
    '/api/milestones/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      const deleted = await db.delete(milestones).where(eq(milestones.id, id)).returning();
      if (deleted.length === 0) {
        res.status(404).json({ error: 'Milestone not found' });
        return;
      }
      res.json({ ok: true, id });
    })
  );

  // Read-only Idempotent Firestore Importer (+ automatic historical FX backfill)
  app.post(
    '/api/import/firestore',
    asyncHandler(async (_req, res) => {
      const summary = await runFirestoreImport(db);
      const backfill = await backfillMissingSnapshotFxRates(db, fx).catch(() => ({
        evaluatedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
      }));
      res.json({
        ...summary,
        fxBackfilledCount: backfill.updatedCount,
      });
    })
  );

  // Full JSON & CSV Export
  app.get(
    '/api/export/json',
    asyncHandler(async (_req, res) => {
      const [
        settings,
        accountList,
        snapshotList,
        debtList,
        milestoneList,
        pkoTxList,
        pkoRuleList,
      ] = await Promise.all([
        ensureUserSettings(db),
        listAccounts(db),
        listSnapshotsWithBalances(db),
        listDebts(db),
        listMilestones(db),
        listPkoTransactions(db),
        listPkoRules(db),
      ]);

      const today = getWarsawToday();
      const payload = {
        version: '2.0.0',
        exportedAt: new Date().toISOString(),
        settings: {
          baseCurrency: settings.baseCurrency,
          updatedAt: settings.updatedAt,
        },
        accounts: accountList,
        snapshots: snapshotList,
        debts: debtList,
        milestones: milestoneList,
        pkoTransactions: pkoTxList,
        pkoCategoryRules: pkoRuleList,
      };

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="wealthpulse-export-${today}.json"`
      );
      res.send(JSON.stringify(payload, null, 2));
    })
  );

  app.get(
    '/api/export/csv',
    asyncHandler(async (_req, res) => {
      const [settings, accountList, snapshotList, fxQuote] = await Promise.all([
        ensureUserSettings(db),
        listAccounts(db),
        listSnapshotsWithBalances(db),
        fx.getRates(),
      ]);

      const headers = [
        'date',
        'note',
        'base_currency',
        `net_worth_${settings.baseCurrency.toLowerCase()}`,
        `liquid_${settings.baseCurrency.toLowerCase()}`,
        `investment_${settings.baseCurrency.toLowerCase()}`,
        `blocked_${settings.baseCurrency.toLowerCase()}`,
        'fx_usd',
        'fx_pln',
        'fx_eur',
        'fx_uah',
        ...accountList.map((a) => `${a.name} (${a.currency})`),
      ];

      const lines: string[] = [headers.map(escapeCsvCell).join(',')];

      for (const snap of snapshotList) {
        const val = computeSnapshotValuation(
          snap,
          accountList,
          settings.baseCurrency,
          fxQuote.rates
        );
        const row = [
          snap.date,
          snap.note ?? '',
          settings.baseCurrency,
          val.netWorth.toFixed(2),
          val.pillars.liquid.toFixed(2),
          val.pillars.investment.toFixed(2),
          val.pillars.blocked.toFixed(2),
          snap.fxRates?.USD ?? '',
          snap.fxRates?.PLN ?? '',
          snap.fxRates?.EUR ?? '',
          snap.fxRates?.UAH ?? '',
          ...accountList.map((a) =>
            snap.balances[a.id] !== undefined ? snap.balances[a.id].toFixed(2) : ''
          ),
        ];
        lines.push(row.map(escapeCsvCell).join(','));
      }

      const today = getWarsawToday();
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="wealthpulse-snapshots-${today}.csv"`
      );
      res.send(lines.join('\n'));
    })
  );

  app.get(
    '/api/export/expenses-csv',
    asyncHandler(async (_req, res) => {
      const txList = await listPkoTransactions(db);
      const headers = [
        'id',
        'booking_date',
        'value_date',
        'merchant_name',
        'category',
        'direction',
        'credit_debit_indicator',
        'amount_pln',
        'signed_amount_pln',
        'is_excluded',
        'is_manual_override',
        'is_recurring',
        'user_note',
        'raw_counterparty',
        'raw_remittance',
        'balance_after_pln',
      ];

      const lines: string[] = [headers.map(escapeCsvCell).join(',')];
      for (const tx of txList) {
        const row = [
          tx.id,
          tx.bookingDate,
          tx.valueDate ?? '',
          tx.merchantName,
          tx.category,
          tx.direction,
          tx.creditDebitIndicator,
          tx.amount.toFixed(2),
          tx.signedAmount.toFixed(2),
          tx.isExcluded,
          tx.isManualOverride,
          tx.isRecurring,
          tx.userNote ?? '',
          tx.rawCounterparty ?? '',
          tx.rawRemittance,
          tx.balanceAfter !== null ? tx.balanceAfter.toFixed(2) : '',
        ];
        lines.push(row.map(escapeCsvCell).join(','));
      }

      const today = getWarsawToday();
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="wealthpulse-expenses-${today}.csv"`
      );
      res.send(lines.join('\n'));
    })
  );

  // Unmatched /api/* 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Serve compiled Vite SPA from client/dist with SPA fallback
  const clientDist = resolveClientDistFolder();
  if (clientDist) {
    app.use(express.static(clientDist, { index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: err.errors.map((e) => `${e.path.join('.') || 'input'}: ${e.message}`).join('; '),
        issues: err.errors,
      });
      return;
    }

    console.error('[server] Unhandled error:', err);
    const message =
      process.env.NODE_ENV === 'production'
        ? 'Internal server error'
        : err instanceof Error
          ? err.message
          : 'Internal server error';
    res.status(500).json({ error: message });
  });

  // Suppress unused import warning if inArray is needed for extensions
  void inArray;

  return app;
}
