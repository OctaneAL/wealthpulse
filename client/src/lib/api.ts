import type {
  Account,
  BootstrapPayload,
  BulkUpdatePkoTransactionsInput,
  BulkUpdatePkoTransactionsResponse,
  CreateAccountInput,
  CreateDebtInput,
  CreateMilestoneInput,
  CreatePkoCategoryRuleInput,
  Currency,
  Debt,
  FirestoreImportSummary,
  Milestone,
  MilestoneAnalysisResponse,
  PkoCategoryRule,
  PkoSyncRunResult,
  PkoSyncStatusResponse,
  PkoTransaction,
  ReanalyzePkoTransactionsResponse,
  Snapshot,
  UpdateAccountInput,
  UpdateDebtInput,
  UpdateMilestoneInput,
  UpdatePkoTransactionInput,
  UpsertSnapshotInput,
  UserSettings,
} from '@shared/schemas';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let unauthorizedCallback: (() => void) | null = null;

export function setOnUnauthorized(cb: (() => void) | null): void {
  unauthorizedCallback = cb;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (res.status === 401) {
    if (path !== '/api/auth/login' && path !== '/api/auth/me') {
      unauthorizedCallback?.();
    }
    const errBody = await res.json().catch(() => ({}));
    throw new ApiError(errBody.error || 'Unauthorized', 401, errBody.code);
  }

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new ApiError(
      errBody.error || `Request failed (${res.status})`,
      res.status,
      errBody.code
    );
  }

  return res.json() as Promise<T>;
}

export const api = {
  checkMe: () => request<{ authenticated: boolean }>('/api/auth/me'),
  login: (password: string) =>
    request<{ ok: boolean; authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () =>
    request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  bootstrap: () => request<BootstrapPayload>('/api/bootstrap'),

  getSettings: () => request<UserSettings>('/api/settings'),
  updateBaseCurrency: (baseCurrency: Currency) =>
    request<UserSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ baseCurrency }),
    }),

  createAccount: (input: CreateAccountInput) =>
    request<Account>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateAccount: (id: string, patch: UpdateAccountInput) =>
    request<Account>(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  reorderAccounts: (ids: string[]) =>
    request<Account[]>('/api/accounts/reorder', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  deleteAccount: (id: string) =>
    request<{ ok: boolean; id: string }>(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  upsertSnapshot: (input: UpsertSnapshotInput) =>
    request<Snapshot>(`/api/snapshots/${encodeURIComponent(input.date)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  updateSnapshotNote: (id: string, note: string | null) =>
    request<Snapshot>(`/api/snapshots/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ note }),
    }),
  deleteSnapshot: (id: string) =>
    request<{ ok: boolean; id: string }>(`/api/snapshots/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  backfillSnapshotFx: () =>
    request<{
      summary: import('@shared/schemas').SnapshotFxBackfillSummary;
      snapshots: Snapshot[];
    }>('/api/snapshots/backfill-fx', {
      method: 'POST',
    }),

  createDebt: (input: CreateDebtInput) =>
    request<Debt>('/api/debts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateDebt: (id: string, patch: UpdateDebtInput) =>
    request<Debt>(`/api/debts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteDebt: (id: string) =>
    request<{ ok: boolean; id: string }>(`/api/debts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  settlePersonDebts: (personName: string) =>
    request<{ ok: boolean; settledCount: number; debts: Debt[] }>('/api/debts/settle-person', {
      method: 'POST',
      body: JSON.stringify({ personName }),
    }),

  createMilestone: (input: CreateMilestoneInput) =>
    request<Milestone>('/api/milestones', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateMilestone: (id: string, patch: UpdateMilestoneInput) =>
    request<Milestone>(`/api/milestones/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  reorderMilestones: (ids: string[]) =>
    request<Milestone[]>('/api/milestones/reorder', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  deleteMilestone: (id: string) =>
    request<{ ok: boolean; id: string }>(`/api/milestones/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  analyzeMilestones: () =>
    request<MilestoneAnalysisResponse>('/api/milestones/analyze', {
      method: 'POST',
    }),

  importFirestore: () =>
    request<FirestoreImportSummary>('/api/import/firestore', {
      method: 'POST',
    }),

  // PKO Bank Polski PSD2 Sync & Expenses API (Milestone 2)
  getPkoStatus: () => request<PkoSyncStatusResponse>('/api/pko/status'),
  startPkoAuth: () =>
    request<{ url: string; validUntil: string; consentDays: number }>('/api/pko/auth/start', {
      method: 'POST',
    }),
  syncPko: (days = 14) =>
    request<{ result: PkoSyncRunResult; status: PkoSyncStatusResponse }>('/api/pko/sync', {
      method: 'POST',
      body: JSON.stringify({ days }),
    }),
  getPkoTransactions: (params?: { dateFrom?: string; dateTo?: string }) => {
    const qs = new URLSearchParams();
    if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.set('dateTo', params.dateTo);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<PkoTransaction[]>(`/api/pko/transactions${suffix}`);
  },
  updatePkoTransaction: (id: string, patch: UpdatePkoTransactionInput) =>
    request<PkoTransaction>(`/api/pko/transactions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  bulkUpdatePkoTransactions: (input: BulkUpdatePkoTransactionsInput) =>
    request<BulkUpdatePkoTransactionsResponse>('/api/pko/transactions/bulk-update', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  reanalyzePkoTransactions: (scope: 'all_unverified' | 'only_other' = 'all_unverified') =>
    request<ReanalyzePkoTransactionsResponse>('/api/pko/reanalyze', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    }),
  getPkoRules: () => request<PkoCategoryRule[]>('/api/pko/rules'),
  createPkoRule: (input: CreatePkoCategoryRuleInput) =>
    request<{ rule: PkoCategoryRule; retroactivelyUpdatedCount: number }>('/api/pko/rules', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deletePkoRule: (id: string) =>
    request<{ ok: boolean; id: string }>(`/api/pko/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
