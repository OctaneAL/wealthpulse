import crypto from 'node:crypto';
import cron, { type ScheduledTask } from 'node-cron';
import { asc, count, desc, eq, gte, inArray, lte, and } from 'drizzle-orm';
import {
  addDaysToDateString,
  getTodayInTimeZone,
  normalizeToDateString,
} from '../../../shared/dates';
import {
  cleanPkoRemittanceAndMerchant,
  extractPkoExecutionDateFromRemittance,
  isPaymentGatewayName,
  matchUserCategoryRule,
  resolveRuleApplicationForIndicator,
} from '../../../shared/pko';
import type {
  BulkUpdatePkoTransactionsInput,
  BulkUpdatePkoTransactionsResponse,
  CreatePkoCategoryRuleInput,
  CreditDebitIndicator,
  PkoCategoryRule,
  PkoSyncHealthStatus,
  PkoSyncRunResult,
  PkoSyncStatusResponse,
  PkoTransaction,
  ReanalyzePkoTransactionsResponse,
  UpdatePkoTransactionInput,
} from '../../../shared/schemas';
import type { AppDb } from '../db/client';
import {
  pkoCategoryRules,
  pkoSyncStatus,
  pkoTransactions,
} from '../db/schema';
import {
  categorizeNewTransactionsWithGemini,
  type CategorizerInputItem,
  type CategorizerOutputItem,
  type UserCategorizationExample,
} from './categorizer';
import {
  ConsentExpiredError,
  enableBankingClient,
  isEnableBankingConfigured,
  PKO_ASPSP_NAME,
  type EnableBankingClient,
  type EnableBankingRawTransaction,
} from './enableBanking';

export interface NormalizedPkoTransaction {
  id: string;
  nullBalanceFallbackId?: string;
  bookingDate: string;
  valueDate: string | null;
  amount: number;
  signedAmount: number;
  currency: 'PLN';
  creditDebitIndicator: CreditDebitIndicator;
  fallbackMerchantName: string;
  rawCounterparty: string | null;
  rawRemittance: string;
  counterpartyAccount: string | null;
  balanceAfter: number | null;
}

function sanitizeReferenceId(rawRef: string): string {
  return rawRef
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96);
}

export function buildFallbackTransactionHashId(params: {
  bookingDate: string;
  amount: number;
  indicator: CreditDebitIndicator;
  rawRemittance: string;
  balanceAfter: number | null;
  sameDayIndex: number;
}): string {
  const amountFixed = params.amount.toFixed(2);
  const balStr = params.balanceAfter !== null ? params.balanceAfter.toFixed(2) : '';
  const payload = `${params.bookingDate}|${amountFixed}|${params.indicator}|${params.rawRemittance}|${balStr}|${params.sameDayIndex}`;
  const hex24 = crypto.createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 24);
  return `pko_hash_${hex24}`;
}

/**
 * Filters raw Enable Banking PSD2 transactions strictly to booked rows (`BOOK` or missing status with `booking_date`),
 * skips `'PDNG'` holds, cleans Polish PKO remittance strings, and assigns deterministic IDs.
 */
export function normalizeEnableBankingTransactions(
  rawList: readonly EnableBankingRawTransaction[]
): NormalizedPkoTransaction[] {
  const normalized: NormalizedPkoTransaction[] = [];
  const signatureCounts = new Map<string, number>();
  const nullBalanceSignatureCounts = new Map<string, number>();
  const usedIds = new Set<string>();

  for (const raw of rawList) {
    const rawStatus = typeof raw.status === 'string' ? raw.status.trim().toUpperCase() : '';
    if (rawStatus === 'PDNG') continue;
    if (rawStatus && rawStatus !== 'BOOK') continue;

    const bookingDate = normalizeToDateString(raw.booking_date, 'Europe/Warsaw');
    if (!bookingDate) continue;

    const rawAmtNum = Number(raw.transaction_amount?.amount);
    if (!Number.isFinite(rawAmtNum) || rawAmtNum === 0) continue;

    const rawInd =
      typeof raw.credit_debit_indicator === 'string'
        ? raw.credit_debit_indicator.trim().toUpperCase()
        : '';
    const indicator: CreditDebitIndicator =
      rawInd === 'CRDT' ? 'CRDT' : rawInd === 'DBIT' ? 'DBIT' : rawAmtNum < 0 ? 'DBIT' : 'CRDT';

    const positiveAmount = Number(Math.abs(rawAmtNum).toFixed(2));
    const signedAmount = indicator === 'DBIT' ? -positiveAmount : positiveAmount;

    const remittanceParts: string[] = [];
    if (Array.isArray(raw.remittance_information)) {
      for (const line of raw.remittance_information) {
        if (typeof line === 'string' && line.trim()) {
          remittanceParts.push(line.trim());
        }
      }
    } else if (
      typeof raw.remittance_information === 'string' &&
      raw.remittance_information.trim()
    ) {
      remittanceParts.push(raw.remittance_information.trim());
    }
    if (
      remittanceParts.length === 0 &&
      typeof raw.additional_information === 'string' &&
      raw.additional_information.trim()
    ) {
      remittanceParts.push(raw.additional_information.trim());
    }
    if (
      remittanceParts.length === 0 &&
      typeof raw.bank_transaction_code?.description === 'string' &&
      raw.bank_transaction_code.description.trim()
    ) {
      remittanceParts.push(raw.bank_transaction_code.description.trim());
    }

    const rawRemittance = remittanceParts.join(' ').replace(/\s+/g, ' ').trim();

    const txDateCandidate = normalizeToDateString(raw.transaction_date, 'Europe/Warsaw');
    const valDateCandidate = normalizeToDateString(raw.value_date, 'Europe/Warsaw');
    const remittanceExecDate = extractPkoExecutionDateFromRemittance(
      rawRemittance,
      bookingDate
    );

    const valueDate =
      (txDateCandidate && txDateCandidate < bookingDate ? txDateCandidate : null) ??
      remittanceExecDate ??
      txDateCandidate ??
      valDateCandidate;

    const rawCounterparty =
      indicator === 'DBIT'
        ? (raw.creditor?.name ?? raw.debtor?.name ?? null)?.trim() || null
        : (raw.debtor?.name ?? raw.creditor?.name ?? null)?.trim() || null;

    const counterpartyAccount =
      indicator === 'DBIT'
        ? (
            raw.creditor_account?.iban ??
            raw.creditor_account?.other?.identification ??
            null
          )?.trim() || null
        : (
            raw.debtor_account?.iban ??
            raw.debtor_account?.other?.identification ??
            null
          )?.trim() || null;

    const balNum =
      raw.balance_after_transaction?.amount !== undefined &&
      raw.balance_after_transaction?.amount !== null
        ? Number(raw.balance_after_transaction.amount)
        : NaN;
    const balanceAfter = Number.isFinite(balNum) ? Number(balNum.toFixed(2)) : null;

    const { merchantName: fallbackMerchantName } = cleanPkoRemittanceAndMerchant(
      rawRemittance,
      rawCounterparty
    );

    // Deterministic ID calculation
    const candidateRef = raw.entry_reference?.trim() || raw.transaction_id?.trim() || '';
    const sanitizedRef =
      candidateRef && !['0', 'null', 'undefined', 'n/a', 'none'].includes(candidateRef.toLowerCase())
        ? sanitizeReferenceId(candidateRef)
        : '';

    let id: string;
    let nullBalanceFallbackId: string | undefined;
    if (sanitizedRef.length >= 3) {
      const baseRefId = `pko_${sanitizedRef}`;
      if (!usedIds.has(baseRefId)) {
        id = baseRefId;
      } else {
        let suffix = 1;
        while (usedIds.has(`${baseRefId}_${suffix}`)) {
          suffix++;
        }
        id = `${baseRefId}_${suffix}`;
      }
    } else {
      const tupleSignature = `${bookingDate}|${positiveAmount.toFixed(2)}|${indicator}|${rawRemittance}|${balanceAfter !== null ? balanceAfter.toFixed(2) : ''}`;
      const sameDayIndex = signatureCounts.get(tupleSignature) ?? 0;
      signatureCounts.set(tupleSignature, sameDayIndex + 1);

      id = buildFallbackTransactionHashId({
        bookingDate,
        amount: positiveAmount,
        indicator,
        rawRemittance,
        balanceAfter,
        sameDayIndex,
      });

      if (balanceAfter !== null) {
        const nullBalTuple = `${bookingDate}|${positiveAmount.toFixed(2)}|${indicator}|${rawRemittance}|`;
        const nullBalIndex = nullBalanceSignatureCounts.get(nullBalTuple) ?? 0;
        nullBalanceSignatureCounts.set(nullBalTuple, nullBalIndex + 1);
        nullBalanceFallbackId = buildFallbackTransactionHashId({
          bookingDate,
          amount: positiveAmount,
          indicator,
          rawRemittance,
          balanceAfter: null,
          sameDayIndex: nullBalIndex,
        });
      }
    }

    usedIds.add(id);

    normalized.push({
      id,
      ...(nullBalanceFallbackId ? { nullBalanceFallbackId } : {}),
      bookingDate,
      valueDate,
      amount: positiveAmount,
      signedAmount,
      currency: 'PLN',
      creditDebitIndicator: indicator,
      fallbackMerchantName,
      rawCounterparty,
      rawRemittance,
      counterpartyAccount,
      balanceAfter,
    });
  }

  return normalized;
}

export interface PlannedNewTransactionRow {
  id: string;
  bookingDate: string;
  valueDate: string | null;
  amount: string;
  signedAmount: string;
  currency: 'PLN';
  creditDebitIndicator: CreditDebitIndicator;
  direction: PkoTransaction['direction'];
  category: PkoTransaction['category'];
  merchantName: string;
  rawCounterparty: string | null;
  rawRemittance: string;
  counterpartyAccount: string | null;
  balanceAfter: string | null;
  isExcluded: boolean;
  isManualOverride: false;
  isRecurring: boolean;
  aiConfidence: number | null;
  userNote: null;
}

export interface PlannedSyncDiff {
  toInsert: PlannedNewTransactionRow[];
  balanceAfterUpdates: Array<{ id: string; balanceAfter: string }>;
  existingSkippedCount: number;
  rulesMatchedCount: number;
  geminiCategorizedCount: number;
  fallbackCategorizedCount: number;
}

/**
 * Pure planner that separates brand-new transactions from existing DB rows:
 * - Existing rows are NEVER sent to Gemini and `isManualOverride = true` rows are NEVER overwritten.
 * - Brand-new rows check user substring rules first, then batch to Gemini (or Polish fallback).
 */
export async function planPkoTransactionSync(params: {
  normalizedTxs: readonly NormalizedPkoTransaction[];
  existingById: ReadonlyMap<
    string,
    { id: string; isManualOverride: boolean; balanceAfter: string | null }
  >;
  rules: readonly PkoCategoryRule[];
  userExamples?: readonly UserCategorizationExample[];
  categorizer?: (
    items: readonly CategorizerInputItem[],
    userExamples?: readonly UserCategorizationExample[]
  ) => Promise<CategorizerOutputItem[]>;
}): Promise<PlannedSyncDiff> {
  const {
    normalizedTxs,
    existingById,
    rules,
    userExamples = [],
    categorizer = (items, examples) =>
      categorizeNewTransactionsWithGemini(items, process.env.GEMINI_API_KEY, examples),
  } = params;

  const toInsert: PlannedNewTransactionRow[] = [];
  const balanceAfterUpdates: Array<{ id: string; balanceAfter: string }> = [];
  const needsAiCategorization: Array<{
    tx: NormalizedPkoTransaction;
  }> = [];

  let existingSkippedCount = 0;
  let rulesMatchedCount = 0;

  for (const tx of normalizedTxs) {
    const existing =
      existingById.get(tx.id) ??
      (tx.nullBalanceFallbackId ? existingById.get(tx.nullBalanceFallbackId) : undefined);
    if (existing) {
      existingSkippedCount++;
      // Only fill missing balanceAfter metadata if bank newly supplied it; never touch user/override fields
      if (existing.balanceAfter === null && tx.balanceAfter !== null && !existing.isManualOverride) {
        balanceAfterUpdates.push({
          id: existing.id,
          balanceAfter: tx.balanceAfter.toFixed(2),
        });
      }
      continue;
    }

    const matchedRule = matchUserCategoryRule(
      {
        merchantName: tx.fallbackMerchantName,
        rawCounterparty: tx.rawCounterparty,
        rawRemittance: tx.rawRemittance,
      },
      rules
    );

    if (matchedRule) {
      rulesMatchedCount++;
      const resolved = resolveRuleApplicationForIndicator(
        matchedRule,
        tx.creditDebitIndicator
      );

      toInsert.push({
        id: tx.id,
        bookingDate: tx.bookingDate,
        valueDate: tx.valueDate,
        amount: tx.amount.toFixed(2),
        signedAmount: tx.signedAmount.toFixed(2),
        currency: 'PLN',
        creditDebitIndicator: tx.creditDebitIndicator,
        direction: resolved.direction,
        category: resolved.category,
        merchantName: matchedRule.cleanMerchantName?.trim() || tx.fallbackMerchantName,
        rawCounterparty: tx.rawCounterparty,
        rawRemittance: tx.rawRemittance,
        counterpartyAccount: tx.counterpartyAccount,
        balanceAfter: tx.balanceAfter !== null ? tx.balanceAfter.toFixed(2) : null,
        isExcluded: resolved.isExcluded,
        isManualOverride: false,
        isRecurring: false,
        aiConfidence: 1.0,
        userNote: null,
      });
    } else {
      needsAiCategorization.push({ tx });
    }
  }

  let geminiCategorizedCount = 0;
  let fallbackCategorizedCount = 0;

  if (needsAiCategorization.length > 0) {
    const aiInputs: CategorizerInputItem[] = needsAiCategorization.map(({ tx }) => ({
      id: tx.id,
      bookingDate: tx.bookingDate,
      amount: tx.amount,
      creditDebitIndicator: tx.creditDebitIndicator,
      fallbackMerchantName: tx.fallbackMerchantName,
      rawCounterparty: tx.rawCounterparty,
      rawRemittance: tx.rawRemittance,
      counterpartyAccount: tx.counterpartyAccount,
    }));

    const categorized = await categorizer(aiInputs, userExamples);
    const catById = new Map(categorized.map((c) => [c.id, c]));

    for (const { tx } of needsAiCategorization) {
      const cat = catById.get(tx.id);
      if (cat?.source === 'gemini') geminiCategorizedCount++;
      else fallbackCategorizedCount++;

      const direction =
        cat?.direction ?? (tx.creditDebitIndicator === 'CRDT' ? 'income' : 'expense');
      const category = cat?.category ?? 'Other';
      const isExcluded =
        direction === 'transfer' ? true : Boolean(cat?.isExcluded ?? false);

      toInsert.push({
        id: tx.id,
        bookingDate: tx.bookingDate,
        valueDate: tx.valueDate,
        amount: tx.amount.toFixed(2),
        signedAmount: tx.signedAmount.toFixed(2),
        currency: 'PLN',
        creditDebitIndicator: tx.creditDebitIndicator,
        direction,
        category,
        merchantName: cat?.merchantName || tx.fallbackMerchantName,
        rawCounterparty: tx.rawCounterparty,
        rawRemittance: tx.rawRemittance,
        counterpartyAccount: tx.counterpartyAccount,
        balanceAfter: tx.balanceAfter !== null ? tx.balanceAfter.toFixed(2) : null,
        isExcluded,
        isManualOverride: false,
        isRecurring: Boolean(cat?.isRecurring ?? false),
        aiConfidence: cat?.aiConfidence ?? null,
        userNote: null,
      });
    }
  }

  return {
    toInsert,
    balanceAfterUpdates,
    existingSkippedCount,
    rulesMatchedCount,
    geminiCategorizedCount,
    fallbackCategorizedCount,
  };
}

// In-memory sync lock
let syncInProgress = false;

export function isPkoSyncInProgress(): boolean {
  return syncInProgress;
}

export function computeConsentHealth(
  consentValidUntil: Date | null,
  currentStatus: PkoSyncHealthStatus,
  nowMs: number = Date.now()
): { effectiveStatus: PkoSyncHealthStatus; daysRemaining: number | null } {
  if (!consentValidUntil) {
    return { effectiveStatus: currentStatus, daysRemaining: null };
  }

  const diffMs = consentValidUntil.getTime() - nowMs;
  const daysRemaining = Math.ceil(diffMs / 86_400_000);

  if (diffMs <= 0 || currentStatus === 'consent_expired') {
    return { effectiveStatus: 'consent_expired', daysRemaining: Math.min(0, daysRemaining) };
  }

  if (daysRemaining < 10) {
    return {
      effectiveStatus: currentStatus === 'error' ? 'error' : 'consent_expiring',
      daysRemaining,
    };
  }

  return { effectiveStatus: currentStatus, daysRemaining };
}

export function serializePkoTransaction(
  row: typeof pkoTransactions.$inferSelect
): PkoTransaction {
  return {
    id: row.id,
    bookingDate: row.bookingDate,
    valueDate: row.valueDate ?? null,
    amount: Number(row.amount),
    signedAmount: Number(row.signedAmount),
    currency: 'PLN',
    creditDebitIndicator: row.creditDebitIndicator,
    direction: row.direction,
    category: row.category,
    merchantName: row.merchantName,
    rawCounterparty: row.rawCounterparty ?? null,
    rawRemittance: row.rawRemittance,
    counterpartyAccount: row.counterpartyAccount ?? null,
    balanceAfter: row.balanceAfter !== null ? Number(row.balanceAfter) : null,
    isExcluded: row.isExcluded,
    isManualOverride: row.isManualOverride,
    isRecurring: row.isRecurring,
    aiConfidence: row.aiConfidence ?? null,
    userNote: row.userNote ?? null,
    syncedAt: row.syncedAt instanceof Date ? row.syncedAt.toISOString() : String(row.syncedAt),
  };
}

export function serializePkoCategoryRule(
  row: typeof pkoCategoryRules.$inferSelect
): PkoCategoryRule {
  return {
    id: row.id,
    matchPattern: row.matchPattern,
    category: row.category,
    direction: row.direction ?? null,
    isExcluded: row.isExcluded ?? null,
    cleanMerchantName: row.cleanMerchantName ?? null,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

export async function ensurePkoSyncStatusRow(db: AppDb) {
  const existing = await db
    .select()
    .from(pkoSyncStatus)
    .where(eq(pkoSyncStatus.id, 1))
    .limit(1);

  if (existing[0]) return existing[0];

  const inserted = await db
    .insert(pkoSyncStatus)
    .values({
      id: 1,
      currency: 'PLN',
      aspspName: PKO_ASPSP_NAME,
      lastSyncStatus: 'never_synced',
    })
    .onConflictDoNothing()
    .returning();

  return (
    inserted[0] ??
    (await db.select().from(pkoSyncStatus).where(eq(pkoSyncStatus.id, 1)).limit(1))[0]
  );
}

export async function getPkoStatusResponse(db: AppDb): Promise<PkoSyncStatusResponse> {
  const [row, countRows] = await Promise.all([
    ensurePkoSyncStatusRow(db),
    db.select({ total: count() }).from(pkoTransactions),
  ]);

  const totalTransactionsCount = Number(countRows[0]?.total ?? 0);
  const { effectiveStatus, daysRemaining } = computeConsentHealth(
    row.consentValidUntil,
    row.lastSyncStatus
  );

  const sessionIdMasked = row.sessionId
    ? `${row.sessionId.slice(0, 6)}…${row.sessionId.slice(-4)}`
    : null;

  return {
    configured: isEnableBankingConfigured(),
    connected: Boolean(row.sessionId && row.accountUid),
    syncInProgress,
    sessionIdMasked,
    accountUid: row.accountUid ?? null,
    accountIbanMasked: row.accountIbanMasked ?? null,
    currency: 'PLN',
    aspspName: row.aspspName || PKO_ASPSP_NAME,
    consentValidUntil: row.consentValidUntil ? row.consentValidUntil.toISOString() : null,
    consentDaysRemaining: daysRemaining,
    latestBalance: row.latestBalance !== null ? Number(row.latestBalance) : null,
    latestBalanceAt: row.latestBalanceAt ? row.latestBalanceAt.toISOString() : null,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastSyncStatus: effectiveStatus,
    lastSyncMessage: row.lastSyncMessage ?? null,
    lastSyncedDateFrom: row.lastSyncedDateFrom ?? null,
    totalTransactionsCount,
  };
}

export async function listPkoRules(db: AppDb): Promise<PkoCategoryRule[]> {
  const rows = await db
    .select()
    .from(pkoCategoryRules)
    .orderBy(desc(pkoCategoryRules.createdAt), asc(pkoCategoryRules.matchPattern));
  return rows.map(serializePkoCategoryRule);
}

export async function listPkoTransactions(
  db: AppDb,
  filters?: { dateFrom?: string; dateTo?: string }
): Promise<PkoTransaction[]> {
  const conditions = [];
  if (filters?.dateFrom) {
    conditions.push(gte(pkoTransactions.bookingDate, filters.dateFrom));
  }
  if (filters?.dateTo) {
    conditions.push(lte(pkoTransactions.bookingDate, filters.dateTo));
  }

  const query =
    conditions.length > 0
      ? db
          .select()
          .from(pkoTransactions)
          .where(and(...conditions))
          .orderBy(desc(pkoTransactions.bookingDate), desc(pkoTransactions.id))
      : db
          .select()
          .from(pkoTransactions)
          .orderBy(desc(pkoTransactions.bookingDate), desc(pkoTransactions.id));

  const rows = await query;
  return rows.map(serializePkoTransaction);
}

export async function updatePkoTransactionManualOverride(
  db: AppDb,
  id: string,
  patch: UpdatePkoTransactionInput
): Promise<PkoTransaction | null> {
  const updateSet: Partial<typeof pkoTransactions.$inferInsert> = {
    isManualOverride: true,
  };

  if (patch.category !== undefined) updateSet.category = patch.category;
  if (patch.direction !== undefined) updateSet.direction = patch.direction;
  if (patch.isExcluded !== undefined) updateSet.isExcluded = patch.isExcluded;
  if (patch.merchantName !== undefined) updateSet.merchantName = patch.merchantName;
  if (patch.isRecurring !== undefined) updateSet.isRecurring = patch.isRecurring;
  if (patch.userNote !== undefined) {
    updateSet.userNote = patch.userNote && patch.userNote.trim() ? patch.userNote.trim() : null;
  }

  const [updated] = await db
    .update(pkoTransactions)
    .set(updateSet)
    .where(eq(pkoTransactions.id, id))
    .returning();

  return updated ? serializePkoTransaction(updated) : null;
}

/**
 * Creates (or updates existing rule with identical matchPattern) in `pko_category_rules`,
 * and retroactively updates all non-overridden (`isManualOverride === false`) matching rows.
 */
export async function createOrUpdatePkoRuleAndApply(
  db: AppDb,
  input: CreatePkoCategoryRuleInput
): Promise<{ rule: PkoCategoryRule; retroactivelyUpdatedCount: number }> {
  const cleanPattern = input.matchPattern.trim();
  const existingRules = await db.select().from(pkoCategoryRules);
  const existingSame = existingRules.find(
    (r) => r.matchPattern.trim().toLowerCase() === cleanPattern.toLowerCase()
  );

  let savedRow: typeof pkoCategoryRules.$inferSelect;
  if (existingSame) {
    const [updated] = await db
      .update(pkoCategoryRules)
      .set({
        matchPattern: cleanPattern,
        category: input.category,
        direction: input.direction ?? null,
        isExcluded: input.isExcluded ?? null,
        cleanMerchantName: input.cleanMerchantName?.trim() || null,
      })
      .where(eq(pkoCategoryRules.id, existingSame.id))
      .returning();
    savedRow = updated;
  } else {
    const [inserted] = await db
      .insert(pkoCategoryRules)
      .values({
        id: crypto.randomUUID(),
        matchPattern: cleanPattern,
        category: input.category,
        direction: input.direction ?? null,
        isExcluded: input.isExcluded ?? null,
        cleanMerchantName: input.cleanMerchantName?.trim() || null,
      })
      .returning();
    savedRow = inserted;
  }

  const rule = serializePkoCategoryRule(savedRow);
  const allRules = await listPkoRules(db);

  // Retroactively update ONLY non-overridden (`isManualOverride === false`) rows where THIS rule wins longest-pattern precedence
  const nonOverridden = await db
    .select()
    .from(pkoTransactions)
    .where(eq(pkoTransactions.isManualOverride, false));

  const nonOverriddenById = new Map(nonOverridden.map((r) => [r.id, r]));
  const matchingIds: string[] = [];

  for (const row of nonOverridden) {
    const { merchantName: cleanedMerchant } = cleanPkoRemittanceAndMerchant(
      row.rawRemittance,
      row.rawCounterparty
    );
    const winningRule = matchUserCategoryRule(
      {
        merchantName: `${row.merchantName} | ${cleanedMerchant}`,
        rawCounterparty: row.rawCounterparty,
        rawRemittance: row.rawRemittance,
      },
      allRules
    );
    if (winningRule && winningRule.id === rule.id) {
      matchingIds.push(row.id);
    }
  }

  if (matchingIds.length > 0) {
    await db.transaction(async (tx) => {
      for (const txId of matchingIds) {
        const orig = nonOverriddenById.get(txId);
        if (!orig) continue;
        const resolved = resolveRuleApplicationForIndicator(
          rule,
          orig.creditDebitIndicator
        );

        await tx
          .update(pkoTransactions)
          .set({
            category: resolved.category,
            direction: resolved.direction,
            isExcluded: resolved.isExcluded,
            ...(rule.cleanMerchantName ? { merchantName: rule.cleanMerchantName } : {}),
          })
          .where(
            and(
              eq(pkoTransactions.id, txId),
              eq(pkoTransactions.isManualOverride, false)
            )
          );
      }
    });
  }

  return {
    rule,
    retroactivelyUpdatedCount: matchingIds.length,
  };
}

/**
 * Bulk-updates a set of transaction IDs, marks them user-verified (`isManualOverride = true`),
 * and optionally saves a merchant rule (skipping generic payment gateway names as rules).
 */
export async function bulkUpdatePkoTransactions(
  db: AppDb,
  input: BulkUpdatePkoTransactionsInput
): Promise<BulkUpdatePkoTransactionsResponse> {
  const { ids, patch, saveRule } = input;

  const updateSet: Partial<typeof pkoTransactions.$inferInsert> = {
    isManualOverride: true,
  };
  if (patch.category !== undefined) updateSet.category = patch.category;
  if (patch.direction !== undefined) updateSet.direction = patch.direction;
  if (patch.isExcluded !== undefined) updateSet.isExcluded = patch.isExcluded;
  if (patch.merchantName !== undefined) updateSet.merchantName = patch.merchantName;
  if (patch.isRecurring !== undefined) updateSet.isRecurring = patch.isRecurring;
  if (patch.userNote !== undefined) {
    updateSet.userNote = patch.userNote && patch.userNote.trim() ? patch.userNote.trim() : null;
  }

  const updatedRows = await db
    .update(pkoTransactions)
    .set(updateSet)
    .where(inArray(pkoTransactions.id, ids))
    .returning();

  let ruleSaved = false;
  let retroactivelyUpdatedCount = 0;

  if (
    saveRule &&
    saveRule.matchPattern.trim().length >= 2 &&
    !isPaymentGatewayName(saveRule.matchPattern)
  ) {
    const sampleRow = updatedRows[0];
    const effectiveCat = patch.category ?? sampleRow?.category;
    if (effectiveCat) {
      const effectiveExcluded = patch.isExcluded ?? sampleRow?.isExcluded ?? null;
      const rawDir = patch.direction ?? sampleRow?.direction ?? null;
      // Leave direction null for normal spending-category rules so DBIT purchases resolve to 'expense'
      // and CRDT store refunds resolve to 'offset' without cross-corrupting each other.
      const ruleDirection =
        effectiveCat === 'Internal / Transfer' || rawDir === 'transfer'
          ? 'transfer'
          : effectiveCat === 'Salary & Income' || rawDir === 'income'
            ? 'income'
            : null;

      const ruleRes = await createOrUpdatePkoRuleAndApply(db, {
        matchPattern: saveRule.matchPattern.trim(),
        category: effectiveCat,
        direction: ruleDirection,
        isExcluded: effectiveExcluded,
        cleanMerchantName:
          saveRule.cleanMerchantName?.trim() ||
          patch.merchantName?.trim() ||
          null,
      });
      ruleSaved = true;
      retroactivelyUpdatedCount = ruleRes.retroactivelyUpdatedCount;
    }
  }

  return {
    updatedCount: updatedRows.length,
    ruleSaved,
    retroactivelyUpdatedCount,
  };
}

async function buildUserFewShotExamples(
  db: AppDb,
  rules: readonly PkoCategoryRule[]
): Promise<UserCategorizationExample[]> {
  const examples: UserCategorizationExample[] = [];
  const seen = new Set<string>();

  for (const r of rules) {
    const key = r.matchPattern.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    examples.push({
      merchantOrPattern: r.matchPattern.trim(),
      category: r.category,
      direction: r.direction,
      isExcluded: Boolean(r.isExcluded ?? r.direction === 'transfer'),
    });
    if (examples.length >= 25) return examples;
  }

  const verifiedRows = await db
    .select()
    .from(pkoTransactions)
    .where(eq(pkoTransactions.isManualOverride, true))
    .orderBy(desc(pkoTransactions.bookingDate))
    .limit(50);

  for (const row of verifiedRows) {
    const key = row.merchantName.trim().toLowerCase();
    if (!key || seen.has(key) || isPaymentGatewayName(key)) continue;
    seen.add(key);
    examples.push({
      merchantOrPattern: row.merchantName.trim(),
      category: row.category,
      direction: row.direction,
      isExcluded: row.isExcluded,
    });
    if (examples.length >= 25) break;
  }

  return examples;
}

/**
 * Re-runs user rules, Polish remittance/legal-entity cleaning, and deduplicated Gemini categorization
 * across existing unverified (`isManualOverride === false`) transactions.
 * - `scope = 'all_unverified'` fixes BOTH `'Other'` rows AND wrong previous Gemini guesses!
 * - `scope = 'only_other'` re-analyzes only unverified rows currently in `'Other'`.
 * - Strictly preserves every user-verified (`isManualOverride === true`) row.
 */
async function reanalyzeCandidateRows(
  db: AppDb,
  candidates: Array<typeof pkoTransactions.$inferSelect>,
  scope: 'all_unverified' | 'only_other',
  customCategorizer?: (
    items: readonly CategorizerInputItem[],
    userExamples: readonly UserCategorizationExample[]
  ) => Promise<CategorizerOutputItem[]>
): Promise<ReanalyzePkoTransactionsResponse> {
  if (candidates.length === 0) {
    return {
      scope,
      totalEvaluated: 0,
      updatedCount: 0,
      rulesMatchedCount: 0,
      geminiCategorizedCount: 0,
      fallbackCategorizedCount: 0,
      stillNeedsReviewCount: 0,
    };
  }

  const rules = await listPkoRules(db);
  const userExamples = await buildUserFewShotExamples(db, rules);

  interface PendingRowUpdate {
    id: string;
    merchantName: string;
    category: PkoTransaction['category'];
    direction: PkoTransaction['direction'];
    isExcluded: boolean;
    isRecurring: boolean;
    aiConfidence: number | null;
  }

  const updates: PendingRowUpdate[] = [];
  const needsAi: Array<{
    row: typeof pkoTransactions.$inferSelect;
    cleanedMerchant: string;
  }> = [];

  let rulesMatchedCount = 0;

  for (const row of candidates) {
    const { merchantName: cleanedMerchant } = cleanPkoRemittanceAndMerchant(
      row.rawRemittance,
      row.rawCounterparty
    );

    const matchedRule = matchUserCategoryRule(
      {
        merchantName: cleanedMerchant,
        rawCounterparty: row.rawCounterparty,
        rawRemittance: row.rawRemittance,
      },
      rules
    );

    if (matchedRule) {
      rulesMatchedCount++;
      const resolved = resolveRuleApplicationForIndicator(
        matchedRule,
        row.creditDebitIndicator
      );

      updates.push({
        id: row.id,
        merchantName: matchedRule.cleanMerchantName?.trim() || cleanedMerchant,
        category: resolved.category,
        direction: resolved.direction,
        isExcluded: resolved.isExcluded,
        isRecurring: row.isRecurring,
        aiConfidence: 1.0,
      });
    } else {
      needsAi.push({ row, cleanedMerchant });
    }
  }

  let dictionaryAndOpenDataCount = 0;
  let geminiCategorizedCount = 0;
  let fallbackCategorizedCount = 0;

  if (needsAi.length > 0) {
    const aiInputs: CategorizerInputItem[] = needsAi.map(({ row, cleanedMerchant }) => ({
      id: row.id,
      bookingDate: row.bookingDate,
      amount: Number(row.amount),
      creditDebitIndicator: row.creditDebitIndicator,
      fallbackMerchantName: cleanedMerchant,
      rawCounterparty: row.rawCounterparty,
      rawRemittance: row.rawRemittance,
      counterpartyAccount: row.counterpartyAccount,
    }));

    const aiResults = customCategorizer
      ? await customCategorizer(aiInputs, userExamples)
      : await categorizeNewTransactionsWithGemini(
          aiInputs,
          process.env.GEMINI_API_KEY,
          userExamples
        );
    const byId = new Map(aiResults.map((r) => [r.id, r]));

    for (const { row, cleanedMerchant } of needsAi) {
      const cat = byId.get(row.id);
      if (cat?.source === 'gemini') {
        geminiCategorizedCount++;
      } else if (cat?.source === 'dictionary' || cat?.source === 'open_data') {
        dictionaryAndOpenDataCount++;
      } else {
        fallbackCategorizedCount++;
      }

      const direction =
        cat?.direction ?? (row.creditDebitIndicator === 'CRDT' ? 'income' : 'expense');
      const category = cat?.category ?? 'Other';
      const isExcluded =
        direction === 'transfer' ? true : Boolean(cat?.isExcluded ?? false);

      updates.push({
        id: row.id,
        merchantName: cat?.merchantName || cleanedMerchant,
        category,
        direction,
        isExcluded,
        isRecurring: Boolean(cat?.isRecurring ?? row.isRecurring),
        aiConfidence: cat?.aiConfidence ?? null,
      });
    }
  }

  let stillNeedsReviewCount = 0;
  for (const u of updates) {
    if (!u.isExcluded && (u.category === 'Other' || (u.aiConfidence !== null && u.aiConfidence < 0.55))) {
      stillNeedsReviewCount++;
    }
  }

  await db.transaction(async (tx) => {
    for (const upd of updates) {
      await tx
        .update(pkoTransactions)
        .set({
          merchantName: upd.merchantName,
          category: upd.category,
          direction: upd.direction,
          isExcluded: upd.isExcluded,
          isRecurring: upd.isRecurring,
          aiConfidence: upd.aiConfidence,
        })
        .where(
          and(
            eq(pkoTransactions.id, upd.id),
            eq(pkoTransactions.isManualOverride, false)
          )
        );
    }
  });

  return {
    scope,
    totalEvaluated: candidates.length,
    updatedCount: updates.length,
    rulesMatchedCount,
    dictionaryAndOpenDataCount,
    geminiCategorizedCount,
    fallbackCategorizedCount,
    stillNeedsReviewCount,
  };
}

export async function reanalyzePkoTransactions(
  db: AppDb,
  scope: 'all_unverified' | 'only_other' = 'all_unverified',
  customCategorizer?: (
    items: readonly CategorizerInputItem[],
    userExamples: readonly UserCategorizationExample[]
  ) => Promise<CategorizerOutputItem[]>
): Promise<ReanalyzePkoTransactionsResponse> {
  const candidates = await db
    .select()
    .from(pkoTransactions)
    .where(
      scope === 'only_other'
        ? and(
            eq(pkoTransactions.isManualOverride, false),
            eq(pkoTransactions.category, 'Other')
          )
        : eq(pkoTransactions.isManualOverride, false)
    );

  return reanalyzeCandidateRows(db, candidates, scope, customCategorizer);
}

/**
 * Idempotent self-heal for unverified transactions previously mislabelled as `"Mobil"` / `"Mobile"`
 * due to the OpenStreetMap `"mobile" -> "Mobil"` typo alias matching PKO phone/wallet payment notes.
 * Strictly ignores any user-verified (`isManualOverride === true`) rows.
 */
export async function repairMisclassifiedMobilTransactions(
  db: AppDb,
  customCategorizer?: (
    items: readonly CategorizerInputItem[],
    userExamples: readonly UserCategorizationExample[]
  ) => Promise<CategorizerOutputItem[]>
): Promise<number> {
  const candidates = await db
    .select()
    .from(pkoTransactions)
    .where(
      and(
        eq(pkoTransactions.isManualOverride, false),
        inArray(pkoTransactions.merchantName, ['Mobil', 'Mobile'])
      )
    );

  if (candidates.length === 0) return 0;

  const res = await reanalyzeCandidateRows(
    db,
    candidates,
    'all_unverified',
    customCategorizer
  );
  console.log(
    `[pko] Auto-repaired ${res.updatedCount} unverified "Mobil" transaction(s) with real merchant names.`
  );
  return res.updatedCount;
}

export class SyncAlreadyRunningError extends Error {
  constructor() {
    super('PKO Bank Polski sync is already in progress.');
    this.name = 'SyncAlreadyRunningError';
  }
}

export function computeAdaptiveSyncLookbackDays(
  lastSyncAt: Date | null,
  minDays = 14,
  nowMs: number = Date.now()
): number {
  if (!lastSyncAt || Number.isNaN(lastSyncAt.getTime())) {
    return 180;
  }
  const elapsedDays = Math.max(0, Math.ceil((nowMs - lastSyncAt.getTime()) / 86_400_000));
  return Math.min(180, Math.max(minDays, elapsedDays + 5));
}

/**
 * Executes an idempotent PKO Bank Polski balance + transactions sync.
 * STRICT NON-INTERFERENCE: Never touches `snapshots` or `snapshot_balances`.
 */
export async function syncPkoAccount(
  db: AppDb,
  options?: {
    days?: number;
    client?: EnableBankingClient;
  }
): Promise<PkoSyncRunResult> {
  if (syncInProgress) {
    throw new SyncAlreadyRunningError();
  }

  const daysLookback = Math.min(365, Math.max(1, options?.days ?? 14));
  const ebClient = options?.client ?? enableBankingClient;

  syncInProgress = true;
  try {
    const statusRow = await ensurePkoSyncStatusRow(db);
    if (!statusRow.accountUid || !statusRow.sessionId) {
      throw new Error('PKO Bank Polski account is not connected yet. Authorize PSD2 access first.');
    }

    const todayWarsaw = getTodayInTimeZone('Europe/Warsaw');
    const dateFrom = addDaysToDateString(todayWarsaw, -(daysLookback - 1));

    const [balanceResult, rawTransactions, rules] = await Promise.all([
      ebClient.fetchLatestBalance(statusRow.accountUid),
      ebClient.fetchAllTransactions(statusRow.accountUid, dateFrom),
      listPkoRules(db),
    ]);

    const userExamples = await buildUserFewShotExamples(db, rules);
    const normalizedTxs = normalizeEnableBankingTransactions(rawTransactions);
    const lookupIds = Array.from(
      new Set(
        normalizedTxs.flatMap((t) =>
          t.nullBalanceFallbackId ? [t.id, t.nullBalanceFallbackId] : [t.id]
        )
      )
    );

    const existingRows =
      lookupIds.length > 0
        ? await db
            .select({
              id: pkoTransactions.id,
              isManualOverride: pkoTransactions.isManualOverride,
              balanceAfter: pkoTransactions.balanceAfter,
            })
            .from(pkoTransactions)
            .where(inArray(pkoTransactions.id, lookupIds))
        : [];

    const existingById = new Map(existingRows.map((r) => [r.id, r]));

    const plan = await planPkoTransactionSync({
      normalizedTxs,
      existingById,
      rules,
      userExamples,
    });

    const now = new Date();
    const { effectiveStatus: healthStatus } = computeConsentHealth(
      statusRow.consentValidUntil,
      'ok',
      now.getTime()
    );

    const earliestSynced =
      statusRow.lastSyncedDateFrom && statusRow.lastSyncedDateFrom < dateFrom
        ? statusRow.lastSyncedDateFrom
        : dateFrom;

    await db.transaction(async (tx) => {
      if (plan.toInsert.length > 0) {
        await tx
          .insert(pkoTransactions)
          .values(plan.toInsert)
          .onConflictDoNothing();
      }

      for (const upd of plan.balanceAfterUpdates) {
        await tx
          .update(pkoTransactions)
          .set({ balanceAfter: upd.balanceAfter })
          .where(
            and(
              eq(pkoTransactions.id, upd.id),
              eq(pkoTransactions.isManualOverride, false)
            )
          );
      }

      await tx
        .update(pkoSyncStatus)
        .set({
          ...(balanceResult
            ? {
                latestBalance: balanceResult.amount.toFixed(2),
                latestBalanceAt: balanceResult.referenceAt,
              }
            : {}),
          lastSyncAt: now,
          lastSyncStatus: healthStatus,
          lastSyncMessage: `Synced ${plan.toInsert.length} new transaction(s) (${normalizedTxs.length} booked checked from ${dateFrom}).`,
          lastSyncedDateFrom: earliestSynced,
        })
        .where(eq(pkoSyncStatus.id, 1));
    });

    return {
      status: healthStatus,
      daysLookback,
      dateFrom,
      fetchedBookedCount: normalizedTxs.length,
      newCount: plan.toInsert.length,
      existingSkippedCount: plan.existingSkippedCount,
      rulesMatchedCount: plan.rulesMatchedCount,
      geminiCategorizedCount: plan.geminiCategorizedCount,
      fallbackCategorizedCount: plan.fallbackCategorizedCount,
      latestBalance: balanceResult
        ? balanceResult.amount
        : statusRow.latestBalance !== null
          ? Number(statusRow.latestBalance)
          : null,
    };
  } catch (err) {
    const isExpired = err instanceof ConsentExpiredError;
    const errStatus: PkoSyncHealthStatus = isExpired ? 'consent_expired' : 'error';
    const errMessage =
      err instanceof Error ? err.message : 'Unexpected PKO Bank Polski sync failure';

    await ensurePkoSyncStatusRow(db);
    await db
      .update(pkoSyncStatus)
      .set({
        lastSyncAt: new Date(),
        lastSyncStatus: errStatus,
        lastSyncMessage: errMessage,
      })
      .where(eq(pkoSyncStatus.id, 1));

    throw err;
  } finally {
    syncInProgress = false;
  }
}

let scheduledCronTask: ScheduledTask | null = null;

export function startPkoDailyCron(db: AppDb): ScheduledTask | null {
  if (process.env.ENABLE_INTERNAL_CRON !== 'true') {
    return null;
  }
  if (scheduledCronTask) {
    return scheduledCronTask;
  }

  // Daily at 05:30 UTC: adaptive rolling lookback (minimum 14d, up to 180d if offline) + balance refresh
  scheduledCronTask = cron.schedule(
    '30 5 * * *',
    async () => {
      try {
        const status = await ensurePkoSyncStatusRow(db);
        if (!status.accountUid || !status.sessionId || !isEnableBankingConfigured()) {
          return;
        }
        const lookbackDays = computeAdaptiveSyncLookbackDays(status.lastSyncAt, 14);
        console.log(`[pko-cron] Starting scheduled daily ${lookbackDays}-day PKO sync...`);
        const res = await syncPkoAccount(db, { days: lookbackDays });
        console.log(
          `[pko-cron] Completed: ${res.newCount} new tx, balance=${res.latestBalance ?? 'n/a'} PLN`
        );
      } catch (err) {
        console.error('[pko-cron] Scheduled PKO sync failed:', err);
      }
    },
    { timezone: 'UTC' }
  );

  console.log('[pko-cron] Scheduled daily PKO sync at 05:30 UTC (30 5 * * *).');
  return scheduledCronTask;
}
