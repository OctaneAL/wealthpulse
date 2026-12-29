import { z } from 'zod';
import { isValidDateString } from './dates';

export const CURRENCIES = ['PLN', 'USD', 'EUR', 'UAH'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const ACCOUNT_TYPES = ['cash', 'bank', 'investment', 'other'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const PILLARS = ['liquid', 'investment', 'blocked'] as const;
export type Pillar = (typeof PILLARS)[number];

export const DEBT_STATUSES = ['active', 'settled'] as const;
export type DebtStatus = (typeof DEBT_STATUSES)[number];

export const CurrencySchema = z.enum(CURRENCIES);
export const AccountTypeSchema = z.enum(ACCOUNT_TYPES);
export const PillarSchema = z.enum(PILLARS);
export const DebtStatusSchema = z.enum(DEBT_STATUSES);

export const DateStringSchema = z
  .string()
  .refine(isValidDateString, { message: 'Expected a valid calendar date in YYYY-MM-DD format' });

export const FxRatesSchema = z.object({
  USD: z.literal(1).or(z.number().positive()).transform(() => 1 as const),
  PLN: z.number().positive(),
  EUR: z.number().positive(),
  UAH: z.number().positive(),
});

export interface FxRates {
  USD: 1;
  PLN: number;
  EUR: number;
  UAH: number;
}

export interface UserSettings {
  id: number;
  baseCurrency: Currency;
  updatedAt: string;
  firestoreImportConfigured?: boolean;
  geminiConfigured?: boolean;
}

export const UpdateSettingsInputSchema = z.object({
  baseCurrency: CurrencySchema,
});
export type UpdateSettingsInput = z.infer<typeof UpdateSettingsInputSchema>;

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  pillar: Pillar;
  currency: Currency;
  color: string;
  isPkoLinked: boolean;
  isArchived: boolean;
  sortOrder: number;
  createdAt: string;
}

export const CreateAccountInputSchema = z.object({
  name: z.string().trim().min(1, 'Account name is required').max(100),
  type: AccountTypeSchema,
  pillar: PillarSchema,
  currency: CurrencySchema,
  color: z.string().trim().min(4).max(32).default('#10B981'),
  isPkoLinked: z.boolean().optional().default(false),
  isArchived: z.boolean().optional().default(false),
  sortOrder: z.number().int().optional(),
});
export type CreateAccountInput = z.infer<typeof CreateAccountInputSchema>;

export const UpdateAccountInputSchema = CreateAccountInputSchema.partial();
export type UpdateAccountInput = z.infer<typeof UpdateAccountInputSchema>;

export const ReorderIdsInputSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
});

export interface Snapshot {
  id: string; // 'YYYY-MM-DD'
  date: string; // 'YYYY-MM-DD'
  note: string | null;
  debtsTotalBase: number | null;
  baseCurrency: Currency;
  fxRates: FxRates | null;
  balances: Record<string, number>;
  createdAt: string;
}

export const UpsertSnapshotInputSchema = z.object({
  date: DateStringSchema,
  note: z.string().max(1000).nullable().optional(),
  balances: z.record(z.string().min(1), z.number().finite()),
});
export type UpsertSnapshotInput = z.infer<typeof UpsertSnapshotInputSchema>;

export const UpdateSnapshotNoteInputSchema = z.object({
  note: z.string().max(1000).nullable(),
});
export type UpdateSnapshotNoteInput = z.infer<typeof UpdateSnapshotNoteInputSchema>;

export interface Debt {
  id: string;
  personName: string;
  amount: number; // positive = owed to me, negative = I owe
  currency: Currency;
  reason: string;
  date: string; // 'YYYY-MM-DD'
  status: DebtStatus;
  createdAt: string;
}

export const CreateDebtInputSchema = z.object({
  personName: z.string().trim().min(1, 'Person name is required').max(120),
  amount: z
    .number()
    .finite()
    .refine((v) => v !== 0, { message: 'Amount cannot be zero' }),
  currency: CurrencySchema,
  reason: z.string().trim().max(500).default(''),
  date: DateStringSchema,
  status: DebtStatusSchema.optional().default('active'),
});
export type CreateDebtInput = z.infer<typeof CreateDebtInputSchema>;

export const UpdateDebtInputSchema = CreateDebtInputSchema.partial();
export type UpdateDebtInput = z.infer<typeof UpdateDebtInputSchema>;

export const SettlePersonDebtsInputSchema = z.object({
  personName: z.string().trim().min(1, 'Person name is required').max(120),
});
export type SettlePersonDebtsInput = z.infer<typeof SettlePersonDebtsInputSchema>;

export interface Milestone {
  id: string;
  title: string;
  targetAmount: number;
  currency: Currency;
  createdDate: string;
  targetDate: string | null;
  accomplishedDate: string | null;
  isAccomplished: boolean;
  sortOrder: number;
}

export const CreateMilestoneInputSchema = z.object({
  title: z.string().trim().min(1, 'Milestone title is required').max(160),
  targetAmount: z.number().positive('Target amount must be positive'),
  currency: CurrencySchema,
  createdDate: DateStringSchema.optional(),
  targetDate: DateStringSchema.nullable().optional(),
  accomplishedDate: DateStringSchema.nullable().optional(),
  isAccomplished: z.boolean().optional().default(false),
  sortOrder: z.number().int().optional(),
});
export type CreateMilestoneInput = z.infer<typeof CreateMilestoneInputSchema>;

export const UpdateMilestoneInputSchema = CreateMilestoneInputSchema.partial();
export type UpdateMilestoneInput = z.infer<typeof UpdateMilestoneInputSchema>;

export interface FxQuoteResponse {
  rates: FxRates;
  source: 'live' | 'cache' | 'fallback';
  fetchedAt: string;
}

export interface SnapshotFxBackfillSummary {
  evaluatedCount: number;
  updatedCount: number;
  skippedCount: number;
}

export interface FirestoreImportSummary {
  accountsImported: number;
  snapshotsImported: number;
  balancesImported: number;
  duplicatesMerged: number;
  orphanedBalancesSkipped: number;
  debtsImported: number;
  activeDebtsImported: number;
  settledDebtsImported: number;
  milestonesImported: number;
  baseCurrency: Currency;
  pkoLinkedAccountName: string | null;
  fxBackfilledCount?: number;
}

export interface MilestoneProjectionItem {
  milestoneId: string;
  title: string;
  targetAmount: number;
  currency: Currency;
  currentProgressPct: number;
  remainingInMilestoneCurrency: number;
  projectedDate: string | null;
  monthsEstimated: number | null;
  requiredMonthlyInBase: number | null;
  onTrackForTargetDate: boolean | null;
}

export interface MilestoneAnalysisResponse {
  source: 'gemini' | 'deterministic';
  summary: string;
  insights: string[];
  monthlyRealVelocityBase: number;
  baseCurrency: Currency;
  projections: MilestoneProjectionItem[];
  generatedAt: string;
}

export const PKO_SYNC_STATUSES = [
  'ok',
  'consent_expiring',
  'consent_expired',
  'error',
  'never_synced',
] as const;
export type PkoSyncHealthStatus = (typeof PKO_SYNC_STATUSES)[number];

export const CREDIT_DEBIT_INDICATORS = ['DBIT', 'CRDT'] as const;
export type CreditDebitIndicator = (typeof CREDIT_DEBIT_INDICATORS)[number];

export const EXPENSE_DIRECTIONS = ['expense', 'income', 'transfer', 'offset'] as const;
export type ExpenseDirection = (typeof EXPENSE_DIRECTIONS)[number];

export const EXPENSE_CATEGORIES = [
  'Groceries',
  'Dining & Coffee',
  'Transport & Fuel',
  'Housing & Utilities',
  'Subscriptions & Digital',
  'Shopping & Gear',
  'Health & Fitness',
  'Entertainment & Travel',
  'Taxes & Fees',
  'Salary & Income',
  'Internal / Transfer',
  'Other',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const ExpenseDirectionSchema = z.enum(EXPENSE_DIRECTIONS);
export const ExpenseCategorySchema = z.enum(EXPENSE_CATEGORIES);

export interface PkoSyncStatusResponse {
  configured: boolean;
  connected: boolean;
  syncInProgress: boolean;
  sessionIdMasked: string | null;
  accountUid: string | null;
  accountIbanMasked: string | null;
  currency: 'PLN';
  aspspName: string;
  consentValidUntil: string | null;
  consentDaysRemaining: number | null;
  latestBalance: number | null;
  bookedBalance?: number | null;
  blockedHoldsTotal?: number | null;
  latestBalanceAt: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: PkoSyncHealthStatus;
  lastSyncMessage: string | null;
  lastSyncedDateFrom: string | null;
  totalTransactionsCount: number;
  pendingTransactionsCount?: number;
}

export interface PkoTransaction {
  id: string;
  bookingDate: string; // 'YYYY-MM-DD'
  valueDate: string | null;
  amount: number; // positive
  signedAmount: number; // negative for DBIT, positive for CRDT
  currency: 'PLN';
  creditDebitIndicator: CreditDebitIndicator;
  direction: ExpenseDirection;
  category: ExpenseCategory;
  merchantName: string;
  rawCounterparty: string | null;
  rawRemittance: string;
  counterpartyAccount: string | null;
  balanceAfter: number | null;
  isExcluded: boolean;
  isManualOverride: boolean;
  isRecurring: boolean;
  isPending?: boolean;
  aiConfidence: number | null;
  userNote: string | null;
  syncedAt: string;
}

export const UpdatePkoTransactionInputSchema = z.object({
  category: ExpenseCategorySchema.optional(),
  direction: ExpenseDirectionSchema.optional(),
  isExcluded: z.boolean().optional(),
  merchantName: z.string().trim().min(1).max(160).optional(),
  isRecurring: z.boolean().optional(),
  userNote: z.string().max(500).nullable().optional(),
});
export type UpdatePkoTransactionInput = z.infer<typeof UpdatePkoTransactionInputSchema>;

export interface PkoCategoryRule {
  id: string;
  matchPattern: string;
  category: ExpenseCategory;
  direction: ExpenseDirection | null;
  isExcluded: boolean | null;
  cleanMerchantName: string | null;
  createdAt: string;
}

export const CreatePkoCategoryRuleInputSchema = z.object({
  matchPattern: z.string().trim().min(1, 'Match pattern is required').max(160),
  category: ExpenseCategorySchema,
  direction: ExpenseDirectionSchema.nullable().optional(),
  isExcluded: z.boolean().nullable().optional(),
  cleanMerchantName: z.string().trim().max(160).nullable().optional(),
});
export type CreatePkoCategoryRuleInput = z.infer<typeof CreatePkoCategoryRuleInputSchema>;

export const TriggerPkoSyncInputSchema = z.object({
  days: z.number().int().min(1).max(365).optional().default(14),
});
export type TriggerPkoSyncInput = z.infer<typeof TriggerPkoSyncInputSchema>;

export interface PkoSyncRunResult {
  status: PkoSyncHealthStatus;
  daysLookback: number;
  dateFrom: string;
  fetchedBookedCount: number;
  fetchedPendingCount?: number;
  stalePendingRemovedCount?: number;
  newCount: number;
  existingSkippedCount: number;
  rulesMatchedCount: number;
  geminiCategorizedCount: number;
  fallbackCategorizedCount: number;
  latestBalance: number | null;
  bookedBalance?: number | null;
  blockedHoldsTotal?: number | null;
}

export const BulkUpdatePkoTransactionsInputSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(2000),
  patch: UpdatePkoTransactionInputSchema,
  saveRule: z
    .object({
      matchPattern: z.string().trim().min(2).max(160),
      cleanMerchantName: z.string().trim().max(160).nullable().optional(),
    })
    .nullable()
    .optional(),
});
export type BulkUpdatePkoTransactionsInput = z.infer<
  typeof BulkUpdatePkoTransactionsInputSchema
>;

export interface BulkUpdatePkoTransactionsResponse {
  updatedCount: number;
  ruleSaved: boolean;
  retroactivelyUpdatedCount: number;
}

export const ReanalyzePkoTransactionsInputSchema = z.object({
  scope: z.enum(['all_unverified', 'only_other']).default('all_unverified'),
});
export type ReanalyzePkoTransactionsInput = z.infer<
  typeof ReanalyzePkoTransactionsInputSchema
>;

export interface ReanalyzePkoTransactionsResponse {
  scope: 'all_unverified' | 'only_other';
  totalEvaluated: number;
  updatedCount: number;
  rulesMatchedCount: number;
  dictionaryAndOpenDataCount?: number;
  geminiCategorizedCount: number;
  fallbackCategorizedCount: number;
  stillNeedsReviewCount: number;
}

export interface BootstrapPayload {
  settings: UserSettings;
  accounts: Account[];
  snapshots: Snapshot[];
  debts: Debt[];
  milestones: Milestone[];
  fx: FxQuoteResponse;
  pkoStatus?: PkoSyncStatusResponse;
}


