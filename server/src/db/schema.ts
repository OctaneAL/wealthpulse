import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type {
  AccountType,
  CreditDebitIndicator,
  Currency,
  DebtStatus,
  ExpenseCategory,
  ExpenseDirection,
  FxRates,
  Pillar,
  PkoSyncHealthStatus,
} from '../../../shared/schemas';

export const userSettings = pgTable('user_settings', {
  id: integer('id').primaryKey().default(1),
  baseCurrency: text('base_currency').$type<Currency>().notNull().default('PLN'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const accounts = pgTable('accounts', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').$type<AccountType>().notNull(),
  pillar: text('pillar').$type<Pillar>().notNull(),
  currency: text('currency').$type<Currency>().notNull(),
  color: text('color').notNull(),
  isPkoLinked: boolean('is_pko_linked').notNull().default(false),
  isArchived: boolean('is_archived').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const snapshots = pgTable('snapshots', {
  id: text('id').primaryKey(), // strict 'YYYY-MM-DD'
  date: text('date').notNull(), // strict 'YYYY-MM-DD'
  note: text('note'),
  debtsTotalBase: numeric('debts_total_base', { precision: 18, scale: 2 }),
  baseCurrency: text('base_currency').$type<Currency>().notNull().default('PLN'),
  fxRates: jsonb('fx_rates').$type<FxRates | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const snapshotBalances = pgTable(
  'snapshot_balances',
  {
    snapshotId: text('snapshot_id')
      .notNull()
      .references(() => snapshots.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    balance: numeric('balance', { precision: 18, scale: 2 }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.snapshotId, table.accountId] })]
);

export const debts = pgTable('debts', {
  id: text('id').primaryKey(),
  personName: text('person_name').notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  currency: text('currency').$type<Currency>().notNull(),
  reason: text('reason').notNull().default(''),
  date: text('date').notNull(), // 'YYYY-MM-DD'
  status: text('status').$type<DebtStatus>().notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const milestones = pgTable('milestones', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  targetAmount: numeric('target_amount', { precision: 18, scale: 2 }).notNull(),
  currency: text('currency').$type<Currency>().notNull(),
  createdDate: text('created_date').notNull(), // 'YYYY-MM-DD'
  targetDate: text('target_date'),
  accomplishedDate: text('accomplished_date'),
  isAccomplished: boolean('is_accomplished').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const pkoSyncStatus = pgTable('pko_sync_status', {
  id: integer('id').primaryKey().default(1),
  sessionId: text('session_id'),
  accountUid: text('account_uid'),
  accountIbanMasked: text('account_iban_masked'),
  currency: text('currency').$type<'PLN'>().notNull().default('PLN'),
  aspspName: text('aspsp_name').notNull().default('PKO Bank Polski'),
  consentValidUntil: timestamp('consent_valid_until', { withTimezone: true }),
  pendingAuthState: text('pending_auth_state'),
  latestBalance: numeric('latest_balance', { precision: 18, scale: 2 }),
  latestBalanceAt: timestamp('latest_balance_at', { withTimezone: true }),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastSyncStatus: text('last_sync_status')
    .$type<PkoSyncHealthStatus>()
    .notNull()
    .default('never_synced'),
  lastSyncMessage: text('last_sync_message'),
  lastSyncedDateFrom: text('last_synced_date_from'),
});

export const pkoTransactions = pgTable(
  'pko_transactions',
  {
    id: text('id').primaryKey(),
    bookingDate: text('booking_date').notNull(), // 'YYYY-MM-DD'
    valueDate: text('value_date'), // nullable 'YYYY-MM-DD'
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(), // positive
    signedAmount: numeric('signed_amount', { precision: 18, scale: 2 }).notNull(), // negative for DBIT, positive for CRDT
    currency: text('currency').$type<'PLN'>().notNull().default('PLN'),
    creditDebitIndicator: text('credit_debit_indicator')
      .$type<CreditDebitIndicator>()
      .notNull(),
    direction: text('direction').$type<ExpenseDirection>().notNull(),
    category: text('category').$type<ExpenseCategory>().notNull(),
    merchantName: text('merchant_name').notNull(),
    rawCounterparty: text('raw_counterparty'),
    rawRemittance: text('raw_remittance').notNull(),
    counterpartyAccount: text('counterparty_account'),
    balanceAfter: numeric('balance_after', { precision: 18, scale: 2 }),
    isExcluded: boolean('is_excluded').notNull().default(false),
    isManualOverride: boolean('is_manual_override').notNull().default(false),
    isRecurring: boolean('is_recurring').notNull().default(false),
    aiConfidence: real('ai_confidence'),
    userNote: text('user_note'),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pko_tx_booking_date_idx').on(table.bookingDate),
    index('pko_tx_category_idx').on(table.category),
    index('pko_tx_direction_idx').on(table.direction),
    index('pko_tx_merchant_name_idx').on(table.merchantName),
  ]
);

export const pkoCategoryRules = pgTable('pko_category_rules', {
  id: text('id').primaryKey(),
  matchPattern: text('match_pattern').notNull(),
  category: text('category').$type<ExpenseCategory>().notNull(),
  direction: text('direction').$type<ExpenseDirection>(),
  isExcluded: boolean('is_excluded'),
  cleanMerchantName: text('clean_merchant_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
