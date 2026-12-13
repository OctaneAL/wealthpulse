import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { sql } from 'drizzle-orm';
import { getTodayInTimeZone, normalizeToDateString } from '../../shared/dates';
import { isValidFxRates } from '../../shared/fx';
import {
  ACCOUNT_TYPES,
  CURRENCIES,
  PILLARS,
  type AccountType,
  type Currency,
  type DebtStatus,
  type FirestoreImportSummary,
  type FxRates,
  type Pillar,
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

const DEFAULT_ACCOUNT_COLORS = [
  '#10B981',
  '#0EA5E9',
  '#F59E0B',
  '#14B8A6',
  '#3B82F6',
  '#EF4444',
  '#84CC16',
  '#06B6D4',
  '#F97316',
  '#64748B',
];

export interface RawFirestoreDoc {
  id: string;
  data: Record<string, unknown>;
}

export interface FirestoreRawPayload {
  userDoc: Record<string, unknown> | null;
  categories: RawFirestoreDoc[];
  snapshots: RawFirestoreDoc[];
  debts: RawFirestoreDoc[];
  milestones: RawFirestoreDoc[];
}

export interface MappedAccountRow {
  id: string;
  name: string;
  type: AccountType;
  pillar: Pillar;
  currency: Currency;
  color: string;
  isPkoLinked: boolean;
  isArchived: boolean;
  sortOrder: number;
}

export interface MappedSnapshotRow {
  id: string; // 'YYYY-MM-DD'
  date: string; // 'YYYY-MM-DD'
  note: string | null;
  debtsTotalBase: string | null;
  baseCurrency: Currency;
  fxRates: FxRates | null;
  balances: Array<{ accountId: string; balance: string }>;
}

export interface MappedDebtRow {
  id: string;
  personName: string;
  amount: string;
  currency: Currency;
  reason: string;
  date: string;
  status: DebtStatus;
}

export interface MappedMilestoneRow {
  id: string;
  title: string;
  targetAmount: string;
  currency: Currency;
  createdDate: string;
  targetDate: string | null;
  accomplishedDate: string | null;
  isAccomplished: boolean;
  sortOrder: number;
}

export interface MappedImportPayload {
  baseCurrency: Currency;
  accounts: MappedAccountRow[];
  snapshots: MappedSnapshotRow[];
  debts: MappedDebtRow[];
  milestones: MappedMilestoneRow[];
  stats: {
    duplicatesMerged: number;
    orphanedBalancesSkipped: number;
    balancesImported: number;
    activeDebtsImported: number;
    settledDebtsImported: number;
    pkoLinkedAccountName: string | null;
  };
}

export function isFirestoreImportConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() &&
      env.FIRESTORE_DATABASE_ID?.trim() &&
      env.FIREBASE_USER_UID?.trim()
  );
}

function normalizeCurrency(raw: unknown, fallback: Currency = 'PLN'): Currency {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase();
    if ((CURRENCIES as readonly string[]).includes(upper)) {
      return upper as Currency;
    }
  }
  return fallback;
}

function normalizeAccountType(raw: unknown, name: string): AccountType {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if ((ACCOUNT_TYPES as readonly string[]).includes(lower)) {
      return lower as AccountType;
    }
    if (['checking', 'savings', 'konto', 'deposit'].includes(lower)) {
      return 'bank';
    }
    if (['wallet', 'gotowka', 'gotówka'].includes(lower)) {
      return 'cash';
    }
    if (['brokerage', 'stocks', 'crypto', 'etf', 'bonds', 'ike', 'ikze'].includes(lower)) {
      return 'investment';
    }
  }
  if (/invest|stock|crypto|akcj|etf|obligacj|ike|xtb|binance/i.test(name)) {
    return 'investment';
  }
  if (/bank|pko|mbank|ing|santander|revolut|pekao|millennium/i.test(name)) {
    return 'bank';
  }
  if (/cash|gotów|gotow|portfel/i.test(name)) {
    return 'cash';
  }
  return 'other';
}

function extractTimestampOrder(data: Record<string, unknown>): number {
  for (const key of ['updatedAt', 'createdAt', 'timestamp']) {
    const val = data[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string') {
      const t = Date.parse(val);
      if (!Number.isNaN(t)) return t;
    }
    if (val && typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      if (typeof obj.toMillis === 'function') {
        return (obj.toMillis as () => number)();
      }
      if (typeof obj._seconds === 'number') return obj._seconds * 1000;
      if (typeof obj.seconds === 'number') return obj.seconds * 1000;
    }
  }
  return 0;
}

function parseFiniteMoney(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const normalized = raw.trim().replace(/\s+/g, '').replace(',', '.');
    const num = Number(normalized);
    if (Number.isFinite(num)) return num;
  }
  return null;
}

function extractRawFxRates(data: Record<string, unknown>): FxRates | null {
  const candidate = data.fxRates ?? data.rates ?? null;
  if (!candidate || typeof candidate !== 'object') return null;
  const obj = candidate as Record<string, unknown>;
  const pln = Number(obj.PLN ?? obj.pln);
  const eur = Number(obj.EUR ?? obj.eur);
  const uah = Number(obj.UAH ?? obj.uah);
  const normalized = { USD: 1 as const, PLN: pln, EUR: eur, UAH: uah };
  return isValidFxRates(normalized) ? normalized : null;
}

const SETTLED_STATUS_KEYWORDS = new Set([
  'settled',
  'paid',
  'paidoff',
  'paid_off',
  'paid off',
  'payed',
  'repaid',
  'returned',
  'resolved',
  'completed',
  'complete',
  'accomplished',
  'closed',
  'done',
  'finished',
  'archived',
  'inactive',
  'cleared',
  'forgiven',
  'cancelled',
  'canceled',
  'rozliczone',
  'rozliczony',
  'spłacone',
  'splacone',
  'spłacony',
  'splacony',
  'zwrócone',
  'zwrocone',
  'opłacone',
  'oplacone',
  'zakończone',
  'zakonczone',
  'zamknięte',
  'zamkniete',
  'погашено',
  'повернуто',
  'закрито',
  'оплачено',
  'виконано',
  'розраховано',
]);

const POSITIVE_SETTLED_KEY_RE =
  /^(is|was|hasbeen|already)?(settled|paid|paidoff|payed|repaid|returned|resolved|completed|complete|accomplished|done|finished|closed|cleared|archived|forgiven|settledback|paidback)$/;

const INVERTED_ACTIVE_KEY_RE = /^(is)?(active|open|pending|unpaid|outstanding)$/;

const SETTLED_DATE_KEY_RE =
  /^((settled|paid|payed|repaid|returned|resolved|completed|accomplished|closed|archived|cleared)(at|date|on|time|timestamp)|date(settled|paid|payed|repaid|returned|resolved|completed|accomplished|closed|archived))$/;

function parseTruthyFlag(val: unknown): boolean | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val !== 0 : null;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (!s) return null;
    if (['true', '1', 'yes', 'y', 'settled', 'paid'].includes(s)) return true;
    if (['false', '0', 'no', 'n', 'active', 'unpaid'].includes(s)) return false;
    if (normalizeToDateString(val) !== null) return true;
    return null;
  }
  if (typeof val === 'object') {
    if (normalizeToDateString(val) !== null) return true;
  }
  return null;
}

export function resolveFirestoreDebtStatus(
  data: Record<string, unknown>,
  effectiveAmount: number,
  rawPrimaryAmount: number | null
): DebtStatus {
  // If primary `amount` was zeroed out while `originalAmount` / `initialAmount` held the historical principal
  if (rawPrimaryAmount === 0 && Math.abs(effectiveAmount) > 0) {
    return 'settled';
  }

  let hasExplicitFalseSettledFlag = false;
  let hasSettlementTimestamp = false;

  for (const [rawKey, val] of Object.entries(data)) {
    const keyNorm = rawKey.replace(/[_-\s]/g, '').toLowerCase();

    // 1. Explicit status / state string (case-insensitive)
    if (['status', 'state', 'debtstatus', 'settlementstatus', 'stage'].includes(keyNorm)) {
      if (typeof val === 'string') {
        const normVal = val.trim().toLowerCase();
        if (SETTLED_STATUS_KEYWORDS.has(normVal)) {
          return 'settled';
        }
      }
    }

    // 2. Positive settled/paid/returned/resolved/completed/archived flags
    if (POSITIVE_SETTLED_KEY_RE.test(keyNorm)) {
      const flag = parseTruthyFlag(val);
      if (flag === true) return 'settled';
      if (flag === false) hasExplicitFalseSettledFlag = true;
    }

    // 3. Inverted active/open/pending/unpaid flags (e.g. isActive: false, active: false)
    if (INVERTED_ACTIVE_KEY_RE.test(keyNorm)) {
      const flag = parseTruthyFlag(val);
      if (flag === false) return 'settled';
    }

    // 4. Remaining / paid balance fields
    if (
      [
        'remainingamount',
        'remaining',
        'amountleft',
        'lefttopay',
        'unpaidamount',
        'balanceleft',
      ].includes(keyNorm)
    ) {
      const rem = parseFiniteMoney(val);
      if (rem !== null && Math.abs(rem) < 0.005 && Math.abs(effectiveAmount) > 0) {
        return 'settled';
      }
    }

    if (
      ['paidamount', 'payedamount', 'settledamount', 'repaidamount', 'returnedamount'].includes(
        keyNorm
      )
    ) {
      const paidNum = parseFiniteMoney(val);
      if (
        paidNum !== null &&
        Math.abs(effectiveAmount) > 0 &&
        Math.abs(paidNum) >= Math.abs(effectiveAmount) - 0.005
      ) {
        return 'settled';
      }
    }

    // 5. Settlement date / timestamp fields (e.g. settledDate, settledAt, paidDate, paidAt)
    if (SETTLED_DATE_KEY_RE.test(keyNorm)) {
      if (
        val !== null &&
        val !== undefined &&
        val !== '' &&
        val !== false &&
        val !== 0 &&
        (normalizeToDateString(val) !== null || (typeof val === 'string' && val.trim().length > 0))
      ) {
        hasSettlementTimestamp = true;
      }
    }
  }

  if (hasSettlementTimestamp && !hasExplicitFalseSettledFlag) {
    return 'settled';
  }

  // 6. Nested settlement object if present
  if (data.settlement && typeof data.settlement === 'object') {
    const nested = resolveFirestoreDebtStatus(
      data.settlement as Record<string, unknown>,
      effectiveAmount,
      null
    );
    if (nested === 'settled') return 'settled';
  }

  return 'active';
}

/**
 * Pure, deterministic mapper transforming legacy Firestore documents into normalized
 * PostgreSQL entities ready for transactional upsert.
 */
export function mapFirestoreRawToEntities(
  raw: FirestoreRawPayload,
  fallbackToday: string = getTodayInTimeZone('Europe/Warsaw')
): MappedImportPayload {
  const userSettingsObj =
    raw.userDoc && typeof raw.userDoc.settings === 'object' && raw.userDoc.settings !== null
      ? (raw.userDoc.settings as Record<string, unknown>)
      : null;

  const baseCurrency = normalizeCurrency(
    raw.userDoc?.baseCurrency ??
      raw.userDoc?.currency ??
      raw.userDoc?.defaultCurrency ??
      userSettingsObj?.baseCurrency ??
      userSettingsObj?.currency,
    'PLN'
  );

  // 1. Map Categories -> Accounts
  const mappedAccounts: MappedAccountRow[] = [];
  const seenAccountIds = new Set<string>();

  raw.categories.forEach((doc, idx) => {
    const id = String(doc.id || doc.data.id || '').trim();
    if (!id || seenAccountIds.has(id)) return;
    seenAccountIds.add(id);

    const name = String(doc.data.name ?? doc.data.title ?? `Account ${idx + 1}`).trim();
    const rawType = typeof doc.data.type === 'string' ? doc.data.type.trim().toLowerCase() : '';
    const type = normalizeAccountType(doc.data.type, name);
    const isBlocked = Boolean(
      doc.data.isBlocked ?? doc.data.blocked ?? doc.data.pillar === 'blocked'
    );

    let pillar: Pillar;
    if (
      typeof doc.data.pillar === 'string' &&
      (PILLARS as readonly string[]).includes(doc.data.pillar)
    ) {
      pillar = doc.data.pillar as Pillar;
    } else {
      pillar = isBlocked
        ? 'blocked'
        : rawType === 'investment' ||
            type === 'investment' ||
            /invest|stock|crypto|akcj/i.test(name)
          ? 'investment'
          : 'liquid';
    }

    const currency = normalizeCurrency(doc.data.currency, baseCurrency);
    const color =
      typeof doc.data.color === 'string' && doc.data.color.trim().length >= 4
        ? doc.data.color.trim()
        : DEFAULT_ACCOUNT_COLORS[idx % DEFAULT_ACCOUNT_COLORS.length];
    const isArchived = Boolean(doc.data.isArchived ?? doc.data.archived ?? false);
    const sortOrder =
      typeof doc.data.sortOrder === 'number' && Number.isFinite(doc.data.sortOrder)
        ? Math.trunc(doc.data.sortOrder)
        : typeof doc.data.order === 'number' && Number.isFinite(doc.data.order)
          ? Math.trunc(doc.data.order)
          : idx;

    mappedAccounts.push({
      id,
      name,
      type,
      pillar,
      currency,
      color,
      isPkoLinked: false,
      isArchived,
      sortOrder,
    });
  });

  mappedAccounts.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

  // Auto-set isPkoLinked = true on the primary PLN bank account whose name matches /pko/i
  let pkoLinkedAccountName: string | null = null;
  const pkoCandidates = mappedAccounts.filter(
    (acc) => !acc.isArchived && acc.currency === 'PLN' && /pko/i.test(acc.name)
  );
  const primaryPko =
    pkoCandidates.find((acc) => acc.type === 'bank' && acc.pillar === 'liquid') ??
    pkoCandidates.find((acc) => acc.type === 'bank') ??
    pkoCandidates[0];

  if (primaryPko) {
    primaryPko.isPkoLinked = true;
    pkoLinkedAccountName = primaryPko.name;
  }

  const validAccountIds = new Set(mappedAccounts.map((a) => a.id));

  // 2. Map Snapshots -> Snapshots + SnapshotBalances (deduplicate same-day docs, skip orphaned account IDs)
  let duplicatesMerged = 0;
  let orphanedBalancesSkipped = 0;

  interface CandidateSnap {
    date: string;
    orderTs: number;
    note: string | null;
    debtsTotalBase: string | null;
    snapBaseCurrency: Currency;
    fxRates: FxRates | null;
    balancesMap: Map<string, number>;
  }

  const byDate = new Map<string, CandidateSnap>();

  for (const doc of raw.snapshots) {
    const normalizedDate =
      normalizeToDateString(doc.data.date ?? doc.id) ??
      normalizeToDateString(doc.data.createdAt);
    if (!normalizedDate) continue;

    const rawBalances = doc.data.balances ?? doc.data.values ?? doc.data.accounts ?? {};
    const balancesMap = new Map<string, number>();

    if (Array.isArray(rawBalances)) {
      for (const entry of rawBalances) {
        if (!entry || typeof entry !== 'object') continue;
        const item = entry as Record<string, unknown>;
        const accId = String(item.accountId ?? item.categoryId ?? item.id ?? '').trim();
        if (!accId) continue;
        if (!validAccountIds.has(accId)) {
          orphanedBalancesSkipped++;
          continue;
        }
        const val = parseFiniteMoney(item.balance ?? item.amount ?? item.value);
        if (val !== null) {
          balancesMap.set(accId, val);
        }
      }
    } else if (rawBalances && typeof rawBalances === 'object') {
      for (const [accIdRaw, balRaw] of Object.entries(rawBalances as Record<string, unknown>)) {
        const accId = accIdRaw.trim();
        if (!accId) continue;
        if (!validAccountIds.has(accId)) {
          orphanedBalancesSkipped++;
          continue;
        }
        const val = parseFiniteMoney(balRaw);
        if (val !== null) {
          balancesMap.set(accId, val);
        }
      }
    }

    const noteRaw = doc.data.note ?? doc.data.notes ?? doc.data.comment ?? null;
    const note =
      typeof noteRaw === 'string' && noteRaw.trim().length > 0 ? noteRaw.trim() : null;
    const debtsVal = parseFiniteMoney(doc.data.debtsTotalBase ?? doc.data.debtsTotal);
    const debtsTotalBase = debtsVal !== null ? debtsVal.toFixed(2) : null;
    const snapBaseCurrency = normalizeCurrency(
      doc.data.baseCurrency ?? doc.data.currency,
      baseCurrency
    );
    const fxRates = extractRawFxRates(doc.data);
    const orderTs = extractTimestampOrder(doc.data);

    const existing = byDate.get(normalizedDate);
    if (!existing) {
      byDate.set(normalizedDate, {
        date: normalizedDate,
        orderTs,
        note,
        debtsTotalBase,
        snapBaseCurrency,
        fxRates,
        balancesMap,
      });
    } else {
      duplicatesMerged++;
      // Merge deterministically: newer timestamp (or doc with >= entries on tie) wins, preserving non-empty note/fxRates
      const incomingIsNewer =
        orderTs > existing.orderTs ||
        (orderTs === existing.orderTs && balancesMap.size >= existing.balancesMap.size);

      if (incomingIsNewer) {
        const mergedBalances = new Map(existing.balancesMap);
        for (const [k, v] of balancesMap.entries()) {
          mergedBalances.set(k, v);
        }
        byDate.set(normalizedDate, {
          date: normalizedDate,
          orderTs,
          note: note ?? existing.note,
          debtsTotalBase: debtsTotalBase ?? existing.debtsTotalBase,
          snapBaseCurrency,
          fxRates: fxRates ?? existing.fxRates,
          balancesMap: mergedBalances,
        });
      } else {
        for (const [k, v] of balancesMap.entries()) {
          if (!existing.balancesMap.has(k)) {
            existing.balancesMap.set(k, v);
          }
        }
        if (!existing.note && note) existing.note = note;
        if (!existing.fxRates && fxRates) existing.fxRates = fxRates;
        if (!existing.debtsTotalBase && debtsTotalBase) existing.debtsTotalBase = debtsTotalBase;
      }
    }
  }

  let balancesImported = 0;
  const mappedSnapshots: MappedSnapshotRow[] = Array.from(byDate.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((item) => {
      const balances = Array.from(item.balancesMap.entries()).map(([accountId, val]) => ({
        accountId,
        balance: val.toFixed(2),
      }));
      balancesImported += balances.length;
      return {
        id: item.date,
        date: item.date,
        note: item.note,
        debtsTotalBase: item.debtsTotalBase,
        baseCurrency: item.snapBaseCurrency,
        fxRates: item.fxRates,
        balances,
      };
    });

  // 3. Map Debts (supports both explicit per-doc settled flags AND v1 running-ledger zero-balance checkpoints)
  const SETTLEMENT_REASON_RE =
    /\b(settlement|settle|paid\s*back|payback|returned\s*debt|returned|repaid|rozliczenie|rozliczono|spłata|splata|zwrot|погашено|повернуто|розрахунок)\b/i;

  interface IntermediateDebt {
    row: MappedDebtRow;
    cents: number;
    orderTs: number;
    isSettlementReason: boolean;
  }

  const intermediateDebts: IntermediateDebt[] = [];
  const seenDebtIds = new Set<string>();

  for (const doc of raw.debts) {
    const id = String(doc.id || doc.data.id || '').trim();
    if (!id || seenDebtIds.has(id)) continue;
    seenDebtIds.add(id);

    const rawPrimaryAmount = parseFiniteMoney(doc.data.amount ?? doc.data.value);
    const fallbackHistoricalAmount = parseFiniteMoney(
      doc.data.originalAmount ??
        doc.data.original_amount ??
        doc.data.initialAmount ??
        doc.data.initial_amount ??
        doc.data.totalAmount ??
        doc.data.total_amount
    );
    const effectiveRawAmount =
      rawPrimaryAmount !== null && rawPrimaryAmount !== 0
        ? rawPrimaryAmount
        : fallbackHistoricalAmount;

    if (effectiveRawAmount === null || effectiveRawAmount === 0) continue;

    const dirRaw = String(
      doc.data.type ?? doc.data.direction ?? doc.data.kind ?? ''
    )
      .trim()
      .toLowerCase();
    let signedAmount = effectiveRawAmount;
    if (
      signedAmount > 0 &&
      [
        'i_owe',
        'iowe',
        'i owe',
        'owe',
        'borrowed',
        'borrow',
        'payable',
        'liability',
        'outgoing_debt',
        'debt',
        'my_debt',
      ].includes(dirRaw)
    ) {
      signedAmount = -Math.abs(signedAmount);
    }

    const personName = String(
      doc.data.personName ??
        doc.data.person_name ??
        doc.data.person ??
        doc.data.counterparty ??
        doc.data.who ??
        doc.data.name ??
        'Unknown'
    ).trim();
    const currency = normalizeCurrency(doc.data.currency, baseCurrency);
    const reason = String(
      doc.data.reason ?? doc.data.description ?? doc.data.title ?? doc.data.note ?? ''
    ).trim();
    const date =
      normalizeToDateString(doc.data.date ?? doc.data.createdAt ?? doc.data.created_at) ??
      fallbackToday;
    const explicitStatus = resolveFirestoreDebtStatus(
      doc.data,
      effectiveRawAmount,
      rawPrimaryAmount
    );

    const row: MappedDebtRow = {
      id,
      personName: personName || 'Unknown',
      amount: signedAmount.toFixed(2),
      currency,
      reason,
      date,
      status: explicitStatus,
    };

    intermediateDebts.push({
      row,
      cents: Math.round(signedAmount * 100),
      orderTs: extractTimestampOrder(doc.data),
      isSettlementReason: SETTLEMENT_REASON_RE.test(reason),
    });
  }

  // Chronological running-ledger zero-balance checkpoint inference per (person, currency):
  // In v1 Firebase, settling a person's tab added an offsetting "Settlement" / "paid back" row
  // without toggling `status` on prior documents. Whenever a person's chronological running sum
  // hits 0.00, every entry up to that zero-balance checkpoint has been settled in full.
  const activeGroups = new Map<string, IntermediateDebt[]>();
  for (const item of intermediateDebts) {
    if (item.row.status === 'settled') continue;
    const key = `${item.row.personName.trim().toLowerCase()}|${item.row.currency}`;
    let list = activeGroups.get(key);
    if (!list) {
      list = [];
      activeGroups.set(key, list);
    }
    list.push(item);
  }

  for (const groupItems of activeGroups.values()) {
    const byDate = new Map<string, IntermediateDebt[]>();
    for (const item of groupItems) {
      let bucket = byDate.get(item.row.date);
      if (!bucket) {
        bucket = [];
        byDate.set(item.row.date, bucket);
      }
      bucket.push(item);
    }

    const sortedDates = Array.from(byDate.keys()).sort((a, b) => a.localeCompare(b));
    const orderedTimeline: IntermediateDebt[] = [];
    let runningCents = 0;
    let lastZeroIndex = -1;

    for (const dateKey of sortedDates) {
      const dayItems = byDate.get(dateKey)!;
      const daySumCents = dayItems.reduce((sum, x) => sum + x.cents, 0);

      // 1. If all entries on this calendar day bring the person's running balance to 0.00,
      //    every entry up through the end of this day is settled (e.g. lunch + evening settlement).
      if (runningCents + daySumCents === 0) {
        const orderedDay = [...dayItems].sort(
          (a, b) =>
            Number(a.isSettlementReason) - Number(b.isSettlementReason) ||
            a.orderTs - b.orderTs
        );
        for (const it of orderedDay) {
          orderedTimeline.push(it);
          runningCents += it.cents;
        }
        lastZeroIndex = orderedTimeline.length - 1;
        continue;
      }

      // 2. If a prior balance existed and settlement-labelled entries on this day clear it to 0.00
      //    before new same-day items open a fresh tab, settle up through the settlement entries.
      const settlementItems = dayItems.filter((x) => x.isSettlementReason);
      const nonSettlementItems = dayItems.filter((x) => !x.isSettlementReason);
      if (
        runningCents !== 0 &&
        settlementItems.length > 0 &&
        nonSettlementItems.length > 0 &&
        runningCents + settlementItems.reduce((s, x) => s + x.cents, 0) === 0
      ) {
        for (const it of settlementItems) {
          orderedTimeline.push(it);
          runningCents += it.cents;
        }
        lastZeroIndex = orderedTimeline.length - 1;

        for (const it of nonSettlementItems.sort((a, b) => a.orderTs - b.orderTs)) {
          orderedTimeline.push(it);
          runningCents += it.cents;
          if (runningCents === 0) {
            lastZeroIndex = orderedTimeline.length - 1;
          }
        }
        continue;
      }

      // 3. Default intra-day chronological order
      const orderedDay = [...dayItems].sort(
        (a, b) =>
          a.orderTs - b.orderTs ||
          Number(a.isSettlementReason) - Number(b.isSettlementReason)
      );
      for (const it of orderedDay) {
        orderedTimeline.push(it);
        runningCents += it.cents;
        if (runningCents === 0) {
          lastZeroIndex = orderedTimeline.length - 1;
        }
      }
    }

    if (lastZeroIndex >= 0) {
      for (let i = 0; i <= lastZeroIndex; i++) {
        orderedTimeline[i].row.status = 'settled';
      }
    }
  }

  const mappedDebts: MappedDebtRow[] = intermediateDebts.map((x) => x.row);
  let activeDebtsImported = 0;
  let settledDebtsImported = 0;
  for (const d of mappedDebts) {
    if (d.status === 'settled') settledDebtsImported++;
    else activeDebtsImported++;
  }

  // 4. Map Milestones
  const mappedMilestones: MappedMilestoneRow[] = [];
  const seenMilestoneIds = new Set<string>();

  raw.milestones.forEach((doc, idx) => {
    const id = String(doc.id || doc.data.id || '').trim();
    if (!id || seenMilestoneIds.has(id)) return;
    seenMilestoneIds.add(id);

    const targetVal = parseFiniteMoney(
      doc.data.targetAmount ?? doc.data.amount ?? doc.data.target ?? doc.data.goal
    );
    if (targetVal === null || targetVal <= 0) return;

    const title = String(doc.data.title ?? doc.data.name ?? `Milestone ${idx + 1}`).trim();
    const currency = normalizeCurrency(doc.data.currency, baseCurrency);
    const createdDate =
      normalizeToDateString(doc.data.createdDate ?? doc.data.createdAt) ?? fallbackToday;
    const targetDate = normalizeToDateString(doc.data.targetDate ?? doc.data.deadline);
    const accomplishedDate = normalizeToDateString(
      doc.data.accomplishedDate ?? doc.data.completedDate ?? doc.data.achievedDate
    );
    const isAccomplished = Boolean(
      doc.data.isAccomplished ??
        doc.data.accomplished ??
        doc.data.isCompleted ??
        doc.data.completed ??
        Boolean(accomplishedDate)
    );
    const sortOrder =
      typeof doc.data.sortOrder === 'number' && Number.isFinite(doc.data.sortOrder)
        ? Math.trunc(doc.data.sortOrder)
        : typeof doc.data.order === 'number' && Number.isFinite(doc.data.order)
          ? Math.trunc(doc.data.order)
          : idx;

    mappedMilestones.push({
      id,
      title,
      targetAmount: targetVal.toFixed(2),
      currency,
      createdDate,
      targetDate,
      accomplishedDate,
      isAccomplished,
      sortOrder,
    });
  });

  return {
    baseCurrency,
    accounts: mappedAccounts,
    snapshots: mappedSnapshots,
    debts: mappedDebts,
    milestones: mappedMilestones,
    stats: {
      duplicatesMerged,
      orphanedBalancesSkipped,
      balancesImported,
      activeDebtsImported,
      settledDebtsImported,
      pkoLinkedAccountName,
    },
  };
}

/**
 * Upserts all mapped entities atomically inside a single PostgreSQL transaction.
 * Re-running with identical or updated Firestore data never creates duplicate rows.
 */
export async function persistImportedEntities(
  db: AppDb,
  mapped: MappedImportPayload
): Promise<FirestoreImportSummary> {
  await db.transaction(async (tx) => {
    await tx
      .insert(userSettings)
      .values({
        id: 1,
        baseCurrency: mapped.baseCurrency,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userSettings.id,
        set: {
          baseCurrency: mapped.baseCurrency,
          updatedAt: new Date(),
        },
      });

    if (mapped.accounts.length > 0) {
      // If an imported account is auto-linked to PKO, clear prior PKO link first to keep uniqueness clean
      if (mapped.accounts.some((a) => a.isPkoLinked)) {
        await tx.update(accounts).set({ isPkoLinked: false });
      }

      for (const acc of mapped.accounts) {
        await tx
          .insert(accounts)
          .values(acc)
          .onConflictDoUpdate({
            target: accounts.id,
            set: {
              name: acc.name,
              type: acc.type,
              pillar: acc.pillar,
              currency: acc.currency,
              color: acc.color,
              isPkoLinked: acc.isPkoLinked,
              isArchived: acc.isArchived,
              sortOrder: acc.sortOrder,
            },
          });
      }
    }

    for (const snap of mapped.snapshots) {
      await tx
        .insert(snapshots)
        .values({
          id: snap.id,
          date: snap.date,
          note: snap.note,
          debtsTotalBase: snap.debtsTotalBase,
          baseCurrency: snap.baseCurrency,
          fxRates: snap.fxRates,
        })
        .onConflictDoUpdate({
          target: snapshots.id,
          set: {
            date: snap.date,
            note: sql`COALESCE(EXCLUDED.note, ${snapshots.note})`,
            debtsTotalBase: snap.debtsTotalBase,
            baseCurrency: snap.baseCurrency,
            fxRates: sql`COALESCE(EXCLUDED.fx_rates, ${snapshots.fxRates})`,
          },
        });

      for (const bal of snap.balances) {
        await tx
          .insert(snapshotBalances)
          .values({
            snapshotId: snap.id,
            accountId: bal.accountId,
            balance: bal.balance,
          })
          .onConflictDoUpdate({
            target: [snapshotBalances.snapshotId, snapshotBalances.accountId],
            set: {
              balance: bal.balance,
            },
          });
      }
    }

    for (const debt of mapped.debts) {
      await tx
        .insert(debts)
        .values(debt)
        .onConflictDoUpdate({
          target: debts.id,
          set: {
            personName: debt.personName,
            amount: debt.amount,
            currency: debt.currency,
            reason: debt.reason,
            date: debt.date,
            status: debt.status,
          },
        });
    }

    for (const ms of mapped.milestones) {
      await tx
        .insert(milestones)
        .values(ms)
        .onConflictDoUpdate({
          target: milestones.id,
          set: {
            title: ms.title,
            targetAmount: ms.targetAmount,
            currency: ms.currency,
            createdDate: ms.createdDate,
            targetDate: ms.targetDate,
            accomplishedDate: ms.accomplishedDate,
            isAccomplished: ms.isAccomplished,
            sortOrder: ms.sortOrder,
          },
        });
    }
  });

  return {
    accountsImported: mapped.accounts.length,
    snapshotsImported: mapped.snapshots.length,
    balancesImported: mapped.stats.balancesImported,
    duplicatesMerged: mapped.stats.duplicatesMerged,
    orphanedBalancesSkipped: mapped.stats.orphanedBalancesSkipped,
    debtsImported: mapped.debts.length,
    activeDebtsImported: mapped.stats.activeDebtsImported,
    settledDebtsImported: mapped.stats.settledDebtsImported,
    milestonesImported: mapped.milestones.length,
    baseCurrency: mapped.baseCurrency,
    pkoLinkedAccountName: mapped.stats.pkoLinkedAccountName,
  };
}

function parseServiceAccountJson(rawEnv: string): ServiceAccount {
  const trimmed = rawEnv.trim();
  const jsonText = trimmed.startsWith('{')
    ? trimmed
    : Buffer.from(trimmed, 'base64').toString('utf8');

  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  const privateKey =
    typeof parsed.private_key === 'string'
      ? parsed.private_key.replace(/\\n/g, '\n')
      : typeof parsed.privateKey === 'string'
        ? parsed.privateKey.replace(/\\n/g, '\n')
        : undefined;

  return {
    projectId: String(parsed.project_id ?? parsed.projectId ?? ''),
    clientEmail: String(parsed.client_email ?? parsed.clientEmail ?? ''),
    privateKey,
  };
}

function getReadOnlyFirestore(env: NodeJS.ProcessEnv = process.env): Firestore {
  const saRaw = env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const databaseId = env.FIRESTORE_DATABASE_ID?.trim();
  if (!saRaw || !databaseId) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON and FIRESTORE_DATABASE_ID are required');
  }

  const appName = 'wealthpulse-readonly-importer';
  const existing = getApps().find((a) => a.name === appName);
  const app =
    existing ??
    initializeApp(
      {
        credential: cert(parseServiceAccountJson(saRaw)),
      },
      appName
    );

  // CRITICAL: Connect explicitly to the named Firestore database ID (NOT "(default)")
  return getFirestore(app, databaseId);
}

async function readCollectionForUser(
  firestore: Firestore,
  uid: string,
  collectionName: 'categories' | 'snapshots' | 'debts' | 'milestones'
): Promise<RawFirestoreDoc[]> {
  const byId = new Map<string, RawFirestoreDoc>();

  // 1. Check user-scoped subcollection: /users/{uid}/{collectionName}
  const subSnap = await firestore.collection(`users/${uid}/${collectionName}`).get();
  for (const doc of subSnap.docs) {
    byId.set(doc.id, { id: doc.id, data: doc.data() as Record<string, unknown> });
  }

  // 2. Also check root collection: /{collectionName}
  const rootSnap = await firestore.collection(collectionName).get();
  if (!rootSnap.empty) {
    const rootDocs = rootSnap.docs.map((d) => ({
      id: d.id,
      data: d.data() as Record<string, unknown>,
    }));
    const anyHasUserField = rootDocs.some(
      (d) => typeof d.data.userId === 'string' || typeof d.data.uid === 'string'
    );
    const matchingRoot = anyHasUserField
      ? rootDocs.filter((d) => (d.data.userId ?? d.data.uid) === uid)
      : subSnap.empty
        ? rootDocs
        : [];

    for (const doc of matchingRoot) {
      const existing = byId.get(doc.id);
      if (!existing) {
        byId.set(doc.id, doc);
      } else if (extractTimestampOrder(doc.data) > extractTimestampOrder(existing.data)) {
        byId.set(doc.id, doc);
      }
    }
  }

  return Array.from(byId.values());
}

export async function runFirestoreImport(
  db: AppDb,
  env: NodeJS.ProcessEnv = process.env
): Promise<FirestoreImportSummary> {
  if (!isFirestoreImportConfigured(env)) {
    throw new Error(
      'Firestore import is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON, FIRESTORE_DATABASE_ID, and FIREBASE_USER_UID.'
    );
  }

  const uid = env.FIREBASE_USER_UID!.trim();
  const firestore = getReadOnlyFirestore(env);

  const [userDocSnap, categoriesDocs, snapshotsDocs, debtsDocs, milestonesDocs] =
    await Promise.all([
      firestore.doc(`users/${uid}`).get(),
      readCollectionForUser(firestore, uid, 'categories'),
      readCollectionForUser(firestore, uid, 'snapshots'),
      readCollectionForUser(firestore, uid, 'debts'),
      readCollectionForUser(firestore, uid, 'milestones'),
    ]);

  const rawPayload: FirestoreRawPayload = {
    userDoc: userDocSnap.exists ? (userDocSnap.data() as Record<string, unknown>) : null,
    categories: categoriesDocs,
    snapshots: snapshotsDocs,
    debts: debtsDocs,
    milestones: milestonesDocs,
  };

  const mapped = mapFirestoreRawToEntities(rawPayload);

  if (debtsDocs.length > 0) {
    const debtFieldKeys = Array.from(
      new Set(debtsDocs.flatMap((d) => Object.keys(d.data)))
    ).sort();
    console.log(
      `[importer] Mapped ${mapped.debts.length} debts (${mapped.stats.activeDebtsImported} active, ${mapped.stats.settledDebtsImported} settled). Firestore debt keys: ${debtFieldKeys.join(', ')}`
    );
  }

  return persistImportedEntities(db, mapped);
}
