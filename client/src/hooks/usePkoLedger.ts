import { useCallback, useEffect, useState } from 'react';
import {
  cleanPkoRemittanceAndMerchant,
  isPaymentGatewayName,
  type MerchantTriageGroup,
} from '@shared/pkoRemittance';
import type {
  CreatePkoCategoryRuleInput,
  ExpenseCategory,
  ExpenseDirection,
  PkoCategoryRule,
  PkoTransaction,
  UpdatePkoTransactionInput,
} from '@shared/schemas';
import { useWealth } from '../context/WealthContext';
import { api } from '../lib/api';

export interface PendingRulePrompt {
  merchantPattern: string;
  cleanMerchantName?: string | null;
  category: ExpenseCategory;
  direction: ExpenseDirection;
  isExcluded: boolean;
}

export function buildRulePromptForTx(
  prevTx: PkoTransaction,
  updatedTx: PkoTransaction,
  wasExplicitRename: boolean
): PendingRulePrompt | null {
  const cleanLabel = updatedTx.merchantName.trim();
  if (cleanLabel.length < 2 || isPaymentGatewayName(cleanLabel)) {
    return null;
  }

  const rawDerived = cleanPkoRemittanceAndMerchant(
    updatedTx.rawRemittance,
    updatedTx.rawCounterparty
  ).merchantName.trim();
  const rawHaystack = [
    rawDerived,
    updatedTx.rawCounterparty ?? '',
    updatedTx.rawRemittance ?? '',
  ]
    .join(' ')
    .toLowerCase();

  const canUseRawDerived =
    rawDerived.length >= 2 &&
    rawDerived !== 'PKO Transaction' &&
    rawDerived !== 'Unknown Merchant' &&
    !isPaymentGatewayName(rawDerived);

  let matchPattern = cleanLabel;
  if (wasExplicitRename) {
    const prevClean = prevTx.merchantName.trim();
    if (
      prevClean.length >= 2 &&
      prevClean !== 'PKO Transaction' &&
      prevClean !== 'Unknown Merchant' &&
      !isPaymentGatewayName(prevClean) &&
      rawHaystack.includes(prevClean.toLowerCase())
    ) {
      matchPattern = prevClean;
    } else if (canUseRawDerived) {
      matchPattern = rawDerived;
    } else if (prevClean.length >= 2 && !isPaymentGatewayName(prevClean)) {
      matchPattern = prevClean;
    }
  } else if (
    prevTx.isManualOverride &&
    !rawHaystack.includes(cleanLabel.toLowerCase()) &&
    canUseRawDerived
  ) {
    matchPattern = rawDerived;
  }

  if (matchPattern.length < 2 || isPaymentGatewayName(matchPattern)) {
    return null;
  }

  return {
    merchantPattern: matchPattern,
    cleanMerchantName: cleanLabel,
    category: updatedTx.category,
    direction: updatedTx.direction,
    isExcluded: updatedTx.isExcluded,
  };
}

/**
 * Single source-of-truth hook for PKO transactions, rules, sync controls, and incremental edits.
 * Eliminates duplicate `/api/pko/transactions` downloads on page mount and updates local transaction
 * rows incrementally on single/bulk edits unless a rule retroactively changed historical unverified rows.
 */
export function usePkoLedger() {
  const {
    loadingData,
    pkoStatus,
    pkoTransactions: transactions,
    pkoTransactionsLoaded,
    pkoRules: rules,
    pkoRulesLoaded,
    refreshPkoStatus,
    refreshPkoTransactions,
    refreshPkoRules,
    ensurePkoRulesLoaded,
    setPkoTransactions: setTransactions,
    setPkoRules: setRules,
    pushToast,
  } = useWealth();

  const [loadingRules, setLoadingRules] = useState(false);
  const [syncingDays, setSyncingDays] = useState<number | null>(null);
  const [startingAuth, setStartingAuth] = useState(false);
  const [applyingBulk, setApplyingBulk] = useState(false);
  const [busyGroupKey, setBusyGroupKey] = useState<string | null>(null);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [rulePrompt, setRulePrompt] = useState<PendingRulePrompt | null>(null);
  const [applyingRulePrompt, setApplyingRulePrompt] = useState(false);
  const [savingRule, setSavingRule] = useState(false);

  // Lazy-load rules once without re-downloading transactions that WealthProvider already fetched
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!pkoRulesLoaded) {
        setLoadingRules(true);
        await ensurePkoRulesLoaded();
        if (!cancelled) setLoadingRules(false);
      }
      if (!pkoTransactionsLoaded && !loadingData) {
        await refreshPkoTransactions();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    ensurePkoRulesLoaded,
    loadingData,
    pkoRulesLoaded,
    pkoTransactionsLoaded,
    refreshPkoTransactions,
  ]);

  // Poll status while a background sync (e.g. post-OAuth 180-day backfill) is running
  useEffect(() => {
    if (!pkoStatus?.syncInProgress) return;
    const timer = setInterval(async () => {
      const next = await refreshPkoStatus();
      if (next && !next.syncInProgress) {
        await refreshPkoTransactions();
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [pkoStatus?.syncInProgress, refreshPkoStatus, refreshPkoTransactions]);

  const applyLocalBulkPatch = useCallback(
    (ids: readonly string[], patch: UpdatePkoTransactionInput) => {
      const idSet = new Set(ids);
      setTransactions((prev) =>
        prev.map((tx) => {
          if (!idSet.has(tx.id)) return tx;
          return {
            ...tx,
            isManualOverride: true,
            ...(patch.category !== undefined ? { category: patch.category } : {}),
            ...(patch.direction !== undefined ? { direction: patch.direction } : {}),
            ...(patch.isExcluded !== undefined ? { isExcluded: patch.isExcluded } : {}),
            ...(patch.merchantName !== undefined ? { merchantName: patch.merchantName } : {}),
            ...(patch.isRecurring !== undefined ? { isRecurring: patch.isRecurring } : {}),
            ...(patch.userNote !== undefined
              ? {
                  userNote:
                    patch.userNote && patch.userNote.trim() ? patch.userNote.trim() : null,
                }
              : {}),
          };
        })
      );
    },
    [setTransactions]
  );

  const startConnect = useCallback(async () => {
    setStartingAuth(true);
    try {
      const res = await api.startPkoAuth();
      window.location.href = res.url;
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : 'Failed to start PKO consent flow',
        'error'
      );
      setStartingAuth(false);
    }
  }, [pushToast]);

  const triggerSync = useCallback(
    async (days: number) => {
      setSyncingDays(days);
      try {
        const { result } = await api.syncPko(days);
        await Promise.all([refreshPkoTransactions(), refreshPkoStatus()]);
        const holdNote =
          (result.fetchedPendingCount ?? 0) > 0
            ? `, ${result.fetchedPendingCount} active hold(s)`
            : (result.blockedHoldsTotal ?? 0) > 0
              ? ` · Card holds: ${result.blockedHoldsTotal!.toFixed(2)} PLN`
              : '';
        pushToast(
          `Synced ${result.newCount} new transaction(s) (${result.fetchedBookedCount} booked checked${holdNote})`
        );
      } catch (err) {
        await refreshPkoStatus();
        pushToast(err instanceof Error ? err.message : 'PKO sync failed', 'error');
      } finally {
        setSyncingDays(null);
      }
    },
    [pushToast, refreshPkoStatus, refreshPkoTransactions]
  );

  const runReanalyze = useCallback(
    async (scope: 'all_unverified' | 'only_other') => {
      setReanalyzing(true);
      try {
        const res = await api.reanalyzePkoTransactions(scope);
        await refreshPkoTransactions();
        const dictCount = res.dictionaryAndOpenDataCount ?? 0;
        pushToast(
          `Re-analyzed ${res.totalEvaluated} row(s) · ${res.rulesMatchedCount} rules, ${dictCount} OSM/PKD lookups, ${res.geminiCategorizedCount} AI · ${res.stillNeedsReviewCount} left in review`
        );
        return true;
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : 'Failed to re-analyze transactions',
          'error'
        );
        return false;
      } finally {
        setReanalyzing(false);
      }
    },
    [pushToast, refreshPkoTransactions]
  );

  const patchTransaction = useCallback(
    async (tx: PkoTransaction, patch: UpdatePkoTransactionInput, offerRule = false) => {
      try {
        const updated = await api.updatePkoTransaction(tx.id, patch);
        setTransactions((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));

        if (offerRule) {
          const prompt = buildRulePromptForTx(tx, updated, patch.merchantName !== undefined);
          if (prompt) {
            setRulePrompt(prompt);
          }
        }
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : 'Failed to update transaction',
          'error'
        );
      }
    },
    [pushToast, setTransactions]
  );

  const applyMerchantGroupAction = useCallback(
    async (
      group: MerchantTriageGroup,
      patch: {
        category: ExpenseCategory;
        direction: ExpenseDirection;
        isExcluded: boolean;
      },
      saveAsRule: boolean
    ) => {
      setBusyGroupKey(group.groupKey);
      try {
        const ids = group.transactions.map((t) => t.id);
        const res = await api.bulkUpdatePkoTransactions({
          ids,
          patch,
          saveRule:
            saveAsRule && !group.isPaymentGateway
              ? {
                  matchPattern: group.merchantName,
                  cleanMerchantName: group.merchantName,
                }
              : null,
        });

        applyLocalBulkPatch(ids, patch);
        if (res.ruleSaved) {
          await refreshPkoRules();
          if (res.retroactivelyUpdatedCount > 0) {
            await refreshPkoTransactions();
          }
        }

        pushToast(
          `Verified ${res.updatedCount} "${group.merchantName}" tx(s) as ${patch.isExcluded ? 'Ignored / Transfer' : patch.category}${res.ruleSaved ? ' & saved rule' : ''}`
        );
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Bulk update failed', 'error');
      } finally {
        setBusyGroupKey(null);
      }
    },
    [applyLocalBulkPatch, pushToast, refreshPkoRules, refreshPkoTransactions]
  );

  const applyQuickTriage = useCallback(
    async (
      tx: PkoTransaction,
      patch: {
        category: ExpenseCategory;
        direction: ExpenseDirection;
        isExcluded: boolean;
      },
      applyToMatchingMerchant: boolean
    ) => {
      try {
        if (applyToMatchingMerchant && !isPaymentGatewayName(tx.merchantName)) {
          const norm = tx.merchantName.trim().toLowerCase();
          const matchingIds = transactions
            .filter(
              (r) =>
                r.id === tx.id ||
                (!r.isManualOverride &&
                  r.creditDebitIndicator === tx.creditDebitIndicator &&
                  r.merchantName.trim().toLowerCase() === norm)
            )
            .map((r) => r.id);

          const res = await api.bulkUpdatePkoTransactions({
            ids: matchingIds,
            patch,
            saveRule: {
              matchPattern: tx.merchantName.trim(),
              cleanMerchantName: tx.merchantName.trim(),
            },
          });

          applyLocalBulkPatch(matchingIds, patch);
          if (res.ruleSaved) {
            await refreshPkoRules();
            if (res.retroactivelyUpdatedCount > 0) {
              await refreshPkoTransactions();
            }
          }

          if (res.updatedCount > 1) {
            pushToast(
              `Verified ${res.updatedCount} "${tx.merchantName}" transactions & saved rule`
            );
          }
        } else {
          const updated = await api.updatePkoTransaction(tx.id, patch);
          setTransactions((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Failed to save triage choice', 'error');
      }
    },
    [
      applyLocalBulkPatch,
      pushToast,
      refreshPkoRules,
      refreshPkoTransactions,
      setTransactions,
      transactions,
    ]
  );

  const bulkVerifyTransactions = useCallback(
    async (selectedTxs: readonly PkoTransaction[]) => {
      if (selectedTxs.length === 0) return false;
      setApplyingBulk(true);
      try {
        const ids = selectedTxs.map((t) => t.id);
        const res = await api.bulkUpdatePkoTransactions({ ids, patch: {} });
        applyLocalBulkPatch(ids, {});
        pushToast(`Marked ${res.updatedCount} transaction(s) as verified`);
        return true;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Bulk verify failed', 'error');
        return false;
      } finally {
        setApplyingBulk(false);
      }
    },
    [applyLocalBulkPatch, pushToast]
  );

  const bulkIgnoreTransactions = useCallback(
    async (selectedTxs: readonly PkoTransaction[]) => {
      if (selectedTxs.length === 0) return false;
      setApplyingBulk(true);
      try {
        const ids = selectedTxs.map((t) => t.id);
        const patch: UpdatePkoTransactionInput = {
          category: 'Internal / Transfer',
          direction: 'transfer',
          isExcluded: true,
        };
        const res = await api.bulkUpdatePkoTransactions({ ids, patch });
        applyLocalBulkPatch(ids, patch);
        pushToast(`Marked ${res.updatedCount} transaction(s) as Ignored / Transfer`);
        return true;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Bulk update failed', 'error');
        return false;
      } finally {
        setApplyingBulk(false);
      }
    },
    [applyLocalBulkPatch, pushToast]
  );

  const bulkCategorizeTransactions = useCallback(
    async (selectedTxs: readonly PkoTransaction[], targetCategory: ExpenseCategory) => {
      if (selectedTxs.length === 0) return false;
      if (targetCategory === 'Internal / Transfer') {
        return bulkIgnoreTransactions(selectedTxs);
      }

      setApplyingBulk(true);
      try {
        const debitIds = selectedTxs
          .filter((t) => t.creditDebitIndicator === 'DBIT')
          .map((t) => t.id);
        const creditIds = selectedTxs
          .filter((t) => t.creditDebitIndicator === 'CRDT')
          .map((t) => t.id);

        let totalUpdated = 0;

        if (debitIds.length > 0) {
          const debitCat: ExpenseCategory =
            targetCategory === 'Salary & Income' ? 'Other' : targetCategory;
          const debitPatch: UpdatePkoTransactionInput = {
            category: debitCat,
            direction: 'expense',
            isExcluded: false,
          };
          const res = await api.bulkUpdatePkoTransactions({
            ids: debitIds,
            patch: debitPatch,
          });
          applyLocalBulkPatch(debitIds, debitPatch);
          totalUpdated += res.updatedCount;
        }

        if (creditIds.length > 0) {
          const isIncomeCat = targetCategory === 'Salary & Income';
          const creditPatch: UpdatePkoTransactionInput = {
            category: targetCategory,
            direction: isIncomeCat ? 'income' : 'offset',
            isExcluded: false,
          };
          const res = await api.bulkUpdatePkoTransactions({
            ids: creditIds,
            patch: creditPatch,
          });
          applyLocalBulkPatch(creditIds, creditPatch);
          totalUpdated += res.updatedCount;
        }

        pushToast(`Updated ${totalUpdated} transaction(s) to ${targetCategory}`);
        return true;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Bulk category update failed', 'error');
        return false;
      } finally {
        setApplyingBulk(false);
      }
    },
    [applyLocalBulkPatch, bulkIgnoreTransactions, pushToast]
  );

  const applyRulePrompt = useCallback(async () => {
    if (!rulePrompt) return;
    setApplyingRulePrompt(true);
    try {
      const ruleDirection: ExpenseDirection | null =
        rulePrompt.isExcluded || rulePrompt.direction === 'transfer'
          ? 'transfer'
          : rulePrompt.category === 'Salary & Income' || rulePrompt.direction === 'income'
            ? 'income'
            : null;

      const res = await api.createPkoRule({
        matchPattern: rulePrompt.merchantPattern,
        category: rulePrompt.category,
        direction: ruleDirection,
        isExcluded: rulePrompt.isExcluded,
        cleanMerchantName: rulePrompt.cleanMerchantName || rulePrompt.merchantPattern,
      });
      setRulePrompt(null);
      await refreshPkoRules();
      if (res.retroactivelyUpdatedCount > 0) {
        await refreshPkoTransactions();
      }
      pushToast(
        `Rule saved for "${res.rule.matchPattern}" (${res.retroactivelyUpdatedCount} unverified rows updated)`
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to create rule', 'error');
    } finally {
      setApplyingRulePrompt(false);
    }
  }, [pushToast, refreshPkoRules, refreshPkoTransactions, rulePrompt]);

  const createCustomRule = useCallback(
    async (input: CreatePkoCategoryRuleInput) => {
      setSavingRule(true);
      try {
        const res = await api.createPkoRule(input);
        await refreshPkoRules();
        if (res.retroactivelyUpdatedCount > 0) {
          await refreshPkoTransactions();
        }
        pushToast(
          `Rule created (${res.retroactivelyUpdatedCount} unverified rows updated)`
        );
        return true;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Failed to save rule', 'error');
        return false;
      } finally {
        setSavingRule(false);
      }
    },
    [pushToast, refreshPkoRules, refreshPkoTransactions]
  );

  const deleteRule = useCallback(
    async (rule: PkoCategoryRule) => {
      try {
        await api.deletePkoRule(rule.id);
        setRules((prev) => prev.filter((r) => r.id !== rule.id));
        pushToast(`Deleted rule "${rule.matchPattern}"`, 'info');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Failed to delete rule', 'error');
      }
    },
    [pushToast, setRules]
  );

  return {
    pkoStatus,
    transactions,
    rules,
    loadingTx: (loadingData && !pkoTransactionsLoaded) || loadingRules,
    syncingDays,
    startingAuth,
    applyingBulk,
    busyGroupKey,
    reanalyzing,
    rulePrompt,
    setRulePrompt,
    applyingRulePrompt,
    savingRule,
    refreshPkoStatus,
    startConnect,
    triggerSync,
    runReanalyze,
    patchTransaction,
    applyMerchantGroupAction,
    applyQuickTriage,
    bulkVerifyTransactions,
    bulkIgnoreTransactions,
    bulkCategorizeTransactions,
    applyRulePrompt,
    createCustomRule,
    deleteRule,
  };
}
