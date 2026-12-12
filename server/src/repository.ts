import { asc, desc, eq } from 'drizzle-orm';
import { getTodayInTimeZone } from '../../shared/dates';
import type {
  Account,
  Currency,
  Debt,
  Milestone,
  Snapshot,
  UserSettings,
} from '../../shared/schemas';
import type { AppDb } from './db/client';
import {
  accounts,
  debts,
  milestones,
  snapshotBalances,
  snapshots,
  userSettings,
} from './db/schema';
import { isFirestoreImportConfigured } from './importer';

export function serializeAccount(row: typeof accounts.$inferSelect): Account {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    pillar: row.pillar,
    currency: row.currency,
    color: row.color,
    isPkoLinked: row.isPkoLinked,
    isArchived: row.isArchived,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

export function serializeDebt(row: typeof debts.$inferSelect): Debt {
  return {
    id: row.id,
    personName: row.personName,
    amount: Number(row.amount),
    currency: row.currency,
    reason: row.reason,
    date: row.date,
    status: row.status,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

export function serializeMilestone(row: typeof milestones.$inferSelect): Milestone {
  return {
    id: row.id,
    title: row.title,
    targetAmount: Number(row.targetAmount),
    currency: row.currency,
    createdDate: row.createdDate,
    targetDate: row.targetDate ?? null,
    accomplishedDate: row.accomplishedDate ?? null,
    isAccomplished: row.isAccomplished,
    sortOrder: row.sortOrder,
  };
}

export async function ensureUserSettings(db: AppDb): Promise<UserSettings> {
  const existing = await db
    .select()
    .from(userSettings)
    .where(eq(userSettings.id, 1))
    .limit(1);

  let row = existing[0];
  if (!row) {
    const inserted = await db
      .insert(userSettings)
      .values({ id: 1, baseCurrency: 'PLN', updatedAt: new Date() })
      .onConflictDoNothing()
      .returning();
    row =
      inserted[0] ??
      (await db.select().from(userSettings).where(eq(userSettings.id, 1)).limit(1))[0];
  }

  return {
    id: row.id,
    baseCurrency: row.baseCurrency,
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    firestoreImportConfigured: isFirestoreImportConfigured(),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  };
}

export async function updateBaseCurrency(db: AppDb, baseCurrency: Currency): Promise<UserSettings> {
  await ensureUserSettings(db);
  await db
    .update(userSettings)
    .set({ baseCurrency, updatedAt: new Date() })
    .where(eq(userSettings.id, 1));
  return ensureUserSettings(db);
}

export async function listAccounts(db: AppDb): Promise<Account[]> {
  const rows = await db
    .select()
    .from(accounts)
    .orderBy(asc(accounts.sortOrder), asc(accounts.createdAt));
  return rows.map(serializeAccount);
}

export async function listSnapshotsWithBalances(db: AppDb): Promise<Snapshot[]> {
  const [snapRows, balRows] = await Promise.all([
    db.select().from(snapshots).orderBy(asc(snapshots.date)),
    db.select().from(snapshotBalances),
  ]);

  const balancesBySnap = new Map<string, Record<string, number>>();
  for (const b of balRows) {
    let bucket = balancesBySnap.get(b.snapshotId);
    if (!bucket) {
      bucket = {};
      balancesBySnap.set(b.snapshotId, bucket);
    }
    bucket[b.accountId] = Number(b.balance);
  }

  return snapRows.map((row) => ({
    id: row.id,
    date: row.date,
    note: row.note ?? null,
    debtsTotalBase: row.debtsTotalBase !== null ? Number(row.debtsTotalBase) : null,
    baseCurrency: row.baseCurrency,
    fxRates: row.fxRates ?? null,
    balances: balancesBySnap.get(row.id) ?? {},
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  }));
}

export async function getSnapshotById(db: AppDb, id: string): Promise<Snapshot | null> {
  const rows = await db.select().from(snapshots).where(eq(snapshots.id, id)).limit(1);
  const row = rows[0];
  if (!row) return null;

  const balRows = await db
    .select()
    .from(snapshotBalances)
    .where(eq(snapshotBalances.snapshotId, id));
  const balances: Record<string, number> = {};
  for (const b of balRows) {
    balances[b.accountId] = Number(b.balance);
  }

  return {
    id: row.id,
    date: row.date,
    note: row.note ?? null,
    debtsTotalBase: row.debtsTotalBase !== null ? Number(row.debtsTotalBase) : null,
    baseCurrency: row.baseCurrency,
    fxRates: row.fxRates ?? null,
    balances,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

export async function listDebts(db: AppDb): Promise<Debt[]> {
  const rows = await db
    .select()
    .from(debts)
    .orderBy(asc(debts.status), desc(debts.date), desc(debts.createdAt));
  return rows.map(serializeDebt);
}

export async function listMilestones(db: AppDb): Promise<Milestone[]> {
  const rows = await db
    .select()
    .from(milestones)
    .orderBy(asc(milestones.sortOrder), asc(milestones.createdDate));
  return rows.map(serializeMilestone);
}

export function getWarsawToday(): string {
  return getTodayInTimeZone('Europe/Warsaw');
}
