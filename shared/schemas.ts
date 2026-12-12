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

export interface BootstrapPayload {
  settings: UserSettings;
  accounts: Account[];
  snapshots: Snapshot[];
  debts: Debt[];
  milestones: Milestone[];
  fx: FxQuoteResponse;
}
