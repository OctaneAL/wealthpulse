import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { cycleCurrency, FALLBACK_FX_RATES } from '@shared/fx';
import type {
  Account,
  CreateAccountInput,
  CreateDebtInput,
  CreateMilestoneInput,
  Currency,
  Debt,
  FirestoreImportSummary,
  FxQuoteResponse,
  Milestone,
  PkoSyncStatusResponse,
  PkoTransaction,
  Snapshot,
  UpdateAccountInput,
  UpdateDebtInput,
  UpdateMilestoneInput,
  UpsertSnapshotInput,
  UserSettings,
} from '@shared/schemas';
import { api, ApiError, setOnUnauthorized } from '../lib/api';

export type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated';
export type ThemeMode = 'dark' | 'light';

export interface ToastItem {
  id: string;
  title: string;
  tone: 'success' | 'error' | 'info';
}

interface WealthContextValue {
  authStatus: AuthStatus;
  loadingData: boolean;
  settings: UserSettings | null;
  baseCurrency: Currency;
  accounts: Account[];
  snapshots: Snapshot[];
  debts: Debt[];
  milestones: Milestone[];
  fx: FxQuoteResponse;
  pkoStatus: PkoSyncStatusResponse | null;
  pkoTransactions: PkoTransaction[];
  pkoTransactionsLoaded: boolean;
  pkoRules: import('@shared/schemas').PkoCategoryRule[];
  pkoRulesLoaded: boolean;
  privacyBlur: boolean;
  theme: ThemeMode;
  commandPaletteOpen: boolean;
  toasts: ToastItem[];

  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshData: () => Promise<void>;
  refreshPkoStatus: () => Promise<PkoSyncStatusResponse | null>;
  refreshPkoTransactions: () => Promise<PkoTransaction[]>;
  refreshPkoRules: () => Promise<import('@shared/schemas').PkoCategoryRule[]>;
  ensurePkoRulesLoaded: () => Promise<import('@shared/schemas').PkoCategoryRule[]>;
  setPkoTransactions: React.Dispatch<React.SetStateAction<PkoTransaction[]>>;
  setPkoRules: React.Dispatch<React.SetStateAction<import('@shared/schemas').PkoCategoryRule[]>>;

  setBaseCurrency: (currency: Currency) => Promise<void>;
  cycleBaseCurrency: () => Promise<void>;
  togglePrivacyBlur: () => void;
  toggleTheme: () => void;
  setCommandPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  pushToast: (title: string, tone?: ToastItem['tone']) => void;
  dismissToast: (id: string) => void;

  createAccount: (input: CreateAccountInput) => Promise<Account>;
  updateAccount: (id: string, patch: UpdateAccountInput) => Promise<Account>;
  reorderAccounts: (ids: string[]) => Promise<void>;
  deleteAccount: (id: string) => Promise<void>;

  saveSnapshot: (input: UpsertSnapshotInput) => Promise<Snapshot>;
  updateSnapshotNote: (id: string, note: string | null) => Promise<Snapshot>;
  deleteSnapshot: (id: string) => Promise<void>;

  createDebt: (input: CreateDebtInput) => Promise<Debt>;
  updateDebt: (id: string, patch: UpdateDebtInput) => Promise<Debt>;
  deleteDebt: (id: string) => Promise<void>;
  settlePersonDebts: (personName: string) => Promise<void>;

  createMilestone: (input: CreateMilestoneInput) => Promise<Milestone>;
  updateMilestone: (id: string, patch: UpdateMilestoneInput) => Promise<Milestone>;
  reorderMilestones: (ids: string[]) => Promise<void>;
  deleteMilestone: (id: string) => Promise<void>;

  importFirestore: () => Promise<FirestoreImportSummary>;
  backfillSnapshotFx: () => Promise<import('@shared/schemas').SnapshotFxBackfillSummary>;
}

const WealthContext = createContext<WealthContextValue | null>(null);

const STORAGE_BLUR_KEY = 'wp_privacy_blur';
const STORAGE_THEME_KEY = 'wp_theme';

export function WealthProvider({ children }: { children: React.ReactNode }) {
  const [authStatus, setAuthStatus] = useState<AuthStatus>('checking');
  const [loadingData, setLoadingData] = useState(false);

  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [debts, setDebts] = useState<Debt[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [fx, setFx] = useState<FxQuoteResponse>({
    rates: FALLBACK_FX_RATES,
    source: 'fallback',
    fetchedAt: new Date().toISOString(),
  });
  const [pkoStatus, setPkoStatus] = useState<PkoSyncStatusResponse | null>(null);
  const [pkoTransactions, setPkoTransactions] = useState<PkoTransaction[]>([]);
  const [pkoTransactionsLoaded, setPkoTransactionsLoaded] = useState(false);
  const [pkoRules, setPkoRules] = useState<import('@shared/schemas').PkoCategoryRule[]>([]);
  const [pkoRulesLoaded, setPkoRulesLoaded] = useState(false);

  const [privacyBlur, setPrivacyBlur] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_BLUR_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_THEME_KEY);
      return saved === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // ignore storage failure
    }
  }, [theme]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (title: string, tone: ToastItem['tone'] = 'success') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, tone }]);
      setTimeout(() => {
        dismissToast(id);
      }, 3600);
    },
    [dismissToast]
  );

  const refreshPkoTransactions = useCallback(async () => {
    try {
      const txs = await api.getPkoTransactions();
      setPkoTransactions(txs);
      setPkoTransactionsLoaded(true);
      return txs;
    } catch {
      return [];
    }
  }, []);

  const refreshPkoRules = useCallback(async () => {
    try {
      const rules = await api.getPkoRules();
      setPkoRules(rules);
      setPkoRulesLoaded(true);
      return rules;
    } catch {
      return [];
    }
  }, []);

  const ensurePkoRulesLoaded = useCallback(async () => {
    if (pkoRulesLoaded) return pkoRules;
    return refreshPkoRules();
  }, [pkoRules, pkoRulesLoaded, refreshPkoRules]);

  const refreshData = useCallback(async () => {
    setLoadingData(true);
    try {
      const [payload, txs] = await Promise.all([
        api.bootstrap(),
        api.getPkoTransactions().catch(() => [] as PkoTransaction[]),
      ]);
      setSettings(payload.settings);
      setAccounts(payload.accounts);
      setSnapshots(payload.snapshots);
      setDebts(payload.debts);
      setMilestones(payload.milestones);
      setFx(payload.fx);
      if (payload.pkoStatus) {
        setPkoStatus(payload.pkoStatus);
      }
      setPkoTransactions(txs);
      setPkoTransactionsLoaded(true);
    } finally {
      setLoadingData(false);
    }
  }, []);

  const refreshPkoStatus = useCallback(async () => {
    try {
      const next = await api.getPkoStatus();
      setPkoStatus(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    setOnUnauthorized(() => {
      setAuthStatus('unauthenticated');
    });
    return () => setOnUnauthorized(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await api.checkMe();
        if (cancelled) return;
        setAuthStatus('authenticated');
        await refreshData();
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          setAuthStatus('unauthenticated');
        } else {
          setAuthStatus('unauthenticated');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshData]);

  const login = useCallback(
    async (password: string) => {
      await api.login(password);
      setAuthStatus('authenticated');
      await refreshData();
    },
    [refreshData]
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthStatus('unauthenticated');
    setAccounts([]);
    setSnapshots([]);
    setDebts([]);
    setMilestones([]);
    setPkoTransactions([]);
    setPkoTransactionsLoaded(false);
    setPkoRules([]);
    setPkoRulesLoaded(false);
  }, []);

  const baseCurrency: Currency = settings?.baseCurrency ?? 'PLN';

  const setBaseCurrency = useCallback(
    async (next: Currency) => {
      setSettings((prev) => (prev ? { ...prev, baseCurrency: next } : prev));
      try {
        const updated = await api.updateBaseCurrency(next);
        setSettings(updated);
        pushToast(`Base currency set to ${next}`, 'info');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Failed to update currency', 'error');
      }
    },
    [pushToast]
  );

  const cycleBaseCurrency = useCallback(async () => {
    const next = cycleCurrency(baseCurrency);
    await setBaseCurrency(next);
  }, [baseCurrency, setBaseCurrency]);

  const togglePrivacyBlur = useCallback(() => {
    setPrivacyBlur((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_BLUR_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Account mutations
  const createAccount = useCallback(
    async (input: CreateAccountInput) => {
      const created = await api.createAccount(input);
      setAccounts((prev) => {
        const cleaned = created.isPkoLinked
          ? prev.map((a) => ({ ...a, isPkoLinked: false }))
          : prev;
        return [...cleaned, created].sort((a, b) => a.sortOrder - b.sortOrder);
      });
      pushToast(`Account "${created.name}" created`);
      return created;
    },
    [pushToast]
  );

  const updateAccount = useCallback(
    async (id: string, patch: UpdateAccountInput) => {
      const updated = await api.updateAccount(id, patch);
      setAccounts((prev) =>
        prev
          .map((a) => {
            if (a.id === id) return updated;
            if (updated.isPkoLinked) return { ...a, isPkoLinked: false };
            return a;
          })
          .sort((a, b) => a.sortOrder - b.sortOrder)
      );
      pushToast(`Account "${updated.name}" updated`);
      return updated;
    },
    [pushToast]
  );

  const reorderAccounts = useCallback(async (ids: string[]) => {
    const updated = await api.reorderAccounts(ids);
    setAccounts(updated);
  }, []);

  const deleteAccount = useCallback(
    async (id: string) => {
      await api.deleteAccount(id);
      setAccounts((prev) => prev.filter((a) => a.id !== id));
      setSnapshots((prev) =>
        prev.map((s) => {
          if (!(id in s.balances)) return s;
          const nextBalances = { ...s.balances };
          delete nextBalances[id];
          return { ...s, balances: nextBalances };
        })
      );
      pushToast('Account deleted', 'info');
    },
    [pushToast]
  );

  // Snapshot mutations
  const saveSnapshot = useCallback(
    async (input: UpsertSnapshotInput) => {
      const saved = await api.upsertSnapshot(input);
      setSnapshots((prev) => {
        const filtered = prev.filter((s) => s.id !== saved.id);
        return [...filtered, saved].sort((a, b) => a.date.localeCompare(b.date));
      });
      pushToast(`Snapshot for ${saved.date} saved`);
      return saved;
    },
    [pushToast]
  );

  const updateSnapshotNote = useCallback(
    async (id: string, note: string | null) => {
      const updated = await api.updateSnapshotNote(id, note);
      setSnapshots((prev) => prev.map((s) => (s.id === id ? updated : s)));
      pushToast('Snapshot note updated');
      return updated;
    },
    [pushToast]
  );

  const deleteSnapshot = useCallback(
    async (id: string) => {
      await api.deleteSnapshot(id);
      setSnapshots((prev) => prev.filter((s) => s.id !== id));
      pushToast(`Snapshot ${id} deleted`, 'info');
    },
    [pushToast]
  );

  // Debt mutations (never touch snapshots!)
  const createDebt = useCallback(
    async (input: CreateDebtInput) => {
      const created = await api.createDebt(input);
      const wasAutoSettled =
        created.status === 'settled' && (input.status ?? 'active') === 'active';

      setDebts((prev) => {
        const next = [created, ...prev];
        if (!wasAutoSettled) return next;
        const personKey = created.personName.trim().toLowerCase();
        return next.map((d) =>
          d.status === 'active' &&
          d.currency === created.currency &&
          d.personName.trim().toLowerCase() === personKey
            ? { ...d, status: 'settled' }
            : d
        );
      });

      pushToast(
        wasAutoSettled
          ? `Balance with ${created.personName} reached 0.00 — marked entries as settled`
          : 'Debt entry added'
      );
      return created;
    },
    [pushToast]
  );

  const updateDebt = useCallback(
    async (id: string, patch: UpdateDebtInput) => {
      const updated = await api.updateDebt(id, patch);
      setDebts((prev) => prev.map((d) => (d.id === id ? updated : d)));
      pushToast(
        patch.status
          ? `Marked debt as ${updated.status}`
          : 'Debt entry updated'
      );
      return updated;
    },
    [pushToast]
  );

  const deleteDebt = useCallback(
    async (id: string) => {
      await api.deleteDebt(id);
      setDebts((prev) => prev.filter((d) => d.id !== id));
      pushToast('Debt entry deleted', 'info');
    },
    [pushToast]
  );

  const settlePersonDebts = useCallback(
    async (personName: string) => {
      const res = await api.settlePersonDebts(personName);
      setDebts(res.debts);
      pushToast(`Settled ${res.settledCount} entry(s) with ${personName}`);
    },
    [pushToast]
  );

  // Milestone mutations
  const createMilestone = useCallback(
    async (input: CreateMilestoneInput) => {
      const created = await api.createMilestone(input);
      setMilestones((prev) => [...prev, created].sort((a, b) => a.sortOrder - b.sortOrder));
      pushToast(`Milestone "${created.title}" added`);
      return created;
    },
    [pushToast]
  );

  const updateMilestone = useCallback(
    async (id: string, patch: UpdateMilestoneInput) => {
      const updated = await api.updateMilestone(id, patch);
      setMilestones((prev) =>
        prev.map((m) => (m.id === id ? updated : m)).sort((a, b) => a.sortOrder - b.sortOrder)
      );
      pushToast(`Milestone "${updated.title}" updated`);
      return updated;
    },
    [pushToast]
  );

  const reorderMilestones = useCallback(async (ids: string[]) => {
    const updated = await api.reorderMilestones(ids);
    setMilestones(updated);
  }, []);

  const deleteMilestone = useCallback(
    async (id: string) => {
      await api.deleteMilestone(id);
      setMilestones((prev) => prev.filter((m) => m.id !== id));
      pushToast('Milestone deleted', 'info');
    },
    [pushToast]
  );

  const importFirestore = useCallback(async () => {
    const summary = await api.importFirestore();
    await refreshData();
    const fxNote =
      (summary.fxBackfilledCount ?? 0) > 0
        ? ` · ${summary.fxBackfilledCount} past exchange-rate snapshots synced`
        : '';
    pushToast(
      `Imported ${summary.accountsImported} accounts & ${summary.snapshotsImported} snapshots${fxNote}`
    );
    return summary;
  }, [pushToast, refreshData]);

  const backfillSnapshotFx = useCallback(async () => {
    const res = await api.backfillSnapshotFx();
    setSnapshots(res.snapshots);
    if (res.summary.evaluatedCount === 0) {
      pushToast('All snapshots already have historical exchange rates', 'info');
    } else {
      pushToast(
        `Synced historical exchange rates for ${res.summary.updatedCount} of ${res.summary.evaluatedCount} snapshot(s)`
      );
    }
    return res.summary;
  }, [pushToast]);

  const value = useMemo<WealthContextValue>(
    () => ({
      authStatus,
      loadingData,
      settings,
      baseCurrency,
      accounts,
      snapshots,
      debts,
      milestones,
      fx,
      pkoStatus,
      pkoTransactions,
      pkoTransactionsLoaded,
      pkoRules,
      pkoRulesLoaded,
      privacyBlur,
      theme,
      commandPaletteOpen,
      toasts,
      login,
      logout,
      refreshData,
      refreshPkoStatus,
      refreshPkoTransactions,
      refreshPkoRules,
      ensurePkoRulesLoaded,
      setPkoTransactions,
      setPkoRules,
      setBaseCurrency,
      cycleBaseCurrency,
      togglePrivacyBlur,
      toggleTheme,
      setCommandPaletteOpen,
      pushToast,
      dismissToast,
      createAccount,
      updateAccount,
      reorderAccounts,
      deleteAccount,
      saveSnapshot,
      updateSnapshotNote,
      deleteSnapshot,
      createDebt,
      updateDebt,
      deleteDebt,
      settlePersonDebts,
      createMilestone,
      updateMilestone,
      reorderMilestones,
      deleteMilestone,
      importFirestore,
      backfillSnapshotFx,
    }),
    [
      authStatus,
      loadingData,
      settings,
      baseCurrency,
      accounts,
      snapshots,
      debts,
      milestones,
      fx,
      pkoStatus,
      pkoTransactions,
      pkoTransactionsLoaded,
      pkoRules,
      pkoRulesLoaded,
      privacyBlur,
      theme,
      commandPaletteOpen,
      toasts,
      login,
      logout,
      refreshData,
      refreshPkoStatus,
      refreshPkoTransactions,
      refreshPkoRules,
      ensurePkoRulesLoaded,
      setBaseCurrency,
      cycleBaseCurrency,
      togglePrivacyBlur,
      toggleTheme,
      pushToast,
      dismissToast,
      createAccount,
      updateAccount,
      reorderAccounts,
      deleteAccount,
      saveSnapshot,
      updateSnapshotNote,
      deleteSnapshot,
      createDebt,
      updateDebt,
      deleteDebt,
      settlePersonDebts,
      createMilestone,
      updateMilestone,
      reorderMilestones,
      deleteMilestone,
      importFirestore,
      backfillSnapshotFx,
    ]
  );

  return <WealthContext.Provider value={value}>{children}</WealthContext.Provider>;
}

export function useWealth(): WealthContextValue {
  const ctx = useContext(WealthContext);
  if (!ctx) {
    throw new Error('useWealth must be used inside WealthProvider');
  }
  return ctx;
}
