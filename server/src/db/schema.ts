import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type { AccountType, Currency, DebtStatus, FxRates, Pillar } from '../../../shared/schemas';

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
