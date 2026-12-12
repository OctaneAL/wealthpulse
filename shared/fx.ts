import {
  CURRENCIES,
  type Account,
  type Currency,
  type FxRates,
  type Pillar,
  type Snapshot,
} from './schemas';

/**
 * Units of currency per 1 USD.
 */
export const FALLBACK_FX_RATES: FxRates = {
  USD: 1,
  PLN: 4.02,
  EUR: 0.92,
  UAH: 39.5,
};

export const CURRENCY_META: Record<
  Currency,
  { symbol: string; label: string; position: 'prefix' | 'suffix' }
> = {
  PLN: { symbol: 'zł', label: 'Polish Złoty', position: 'suffix' },
  USD: { symbol: '$', label: 'US Dollar', position: 'prefix' },
  EUR: { symbol: '€', label: 'Euro', position: 'prefix' },
  UAH: { symbol: '₴', label: 'Ukrainian Hryvnia', position: 'suffix' },
};

export function cycleCurrency(current: Currency): Currency {
  const idx = CURRENCIES.indexOf(current);
  return CURRENCIES[(idx + 1) % CURRENCIES.length];
}

export function isValidFxRates(candidate: unknown): candidate is FxRates {
  if (!candidate || typeof candidate !== 'object') return false;
  const obj = candidate as Record<string, unknown>;
  return (
    typeof obj.USD === 'number' &&
    obj.USD > 0 &&
    typeof obj.PLN === 'number' &&
    obj.PLN > 0 &&
    typeof obj.EUR === 'number' &&
    obj.EUR > 0 &&
    typeof obj.UAH === 'number' &&
    obj.UAH > 0
  );
}

export function getEffectiveFxRates(
  snapshotRates?: FxRates | null,
  latestRates?: FxRates | null
): { rates: FxRates; usedFallback: boolean } {
  if (isValidFxRates(snapshotRates)) {
    return { rates: snapshotRates, usedFallback: false };
  }
  if (isValidFxRates(latestRates)) {
    return { rates: latestRates, usedFallback: true };
  }
  return { rates: FALLBACK_FX_RATES, usedFallback: true };
}

/**
 * Returns multiplier `rate` such that `amountInFrom * rate = amountInTo`.
 * Since FxRates are quoted per 1 USD (1 USD = rates[C] units of C):
 * 1 unit of `from` = (1 / rates[from]) USD = (rates[to] / rates[from]) units of `to`.
 */
export function getCrossRate(
  from: Currency,
  to: Currency,
  snapshotRates?: FxRates | null,
  latestRates?: FxRates | null
): number {
  if (from === to) return 1;
  const { rates } = getEffectiveFxRates(snapshotRates, latestRates);
  return rates[to] / rates[from];
}

export function convertCurrency(
  amount: number,
  from: Currency,
  to: Currency,
  snapshotRates?: FxRates | null,
  latestRates?: FxRates | null
): number {
  if (!Number.isFinite(amount) || amount === 0) return 0;
  if (from === to) return amount;
  return amount * getCrossRate(from, to, snapshotRates, latestRates);
}

export function formatMoney(
  amount: number,
  currency: Currency,
  options?: { compact?: boolean; signed?: boolean; decimals?: number }
): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const meta = CURRENCY_META[currency];
  const sign = safe < 0 ? '-' : options?.signed && safe > 0 ? '+' : '';
  const abs = Math.abs(safe);

  let formattedNum: string;
  if (options?.compact && abs >= 1_000_000) {
    formattedNum = `${(abs / 1_000_000).toFixed(2)}M`;
  } else if (options?.compact && abs >= 10_000) {
    formattedNum = `${(abs / 1_000).toFixed(1)}k`;
  } else {
    const decimals = options?.decimals ?? 2;
    formattedNum = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(abs);
  }

  return meta.position === 'prefix'
    ? `${sign}${meta.symbol}${formattedNum}`
    : `${sign}${formattedNum} ${meta.symbol}`;
}

export interface SnapshotValuation {
  netWorth: number;
  pillars: Record<Pillar, number>;
  byCurrencyBase: Record<Currency, number>;
  byCurrencyNative: Record<Currency, number>;
  byAccountBase: Record<string, number>;
  usedFallbackFx: boolean;
}

export function computeSnapshotValuation(
  snapshot: Pick<Snapshot, 'balances' | 'fxRates'>,
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates?: FxRates | null
): SnapshotValuation {
  const { rates, usedFallback } = getEffectiveFxRates(snapshot.fxRates, latestRates);
  const accountsById = new Map(accounts.map((a) => [a.id, a]));

  const pillars: Record<Pillar, number> = {
    liquid: 0,
    investment: 0,
    blocked: 0,
  };
  const byCurrencyBase: Record<Currency, number> = {
    PLN: 0,
    USD: 0,
    EUR: 0,
    UAH: 0,
  };
  const byCurrencyNative: Record<Currency, number> = {
    PLN: 0,
    USD: 0,
    EUR: 0,
    UAH: 0,
  };
  const byAccountBase: Record<string, number> = {};

  let netWorth = 0;

  for (const [accountId, rawBalance] of Object.entries(snapshot.balances)) {
    const account = accountsById.get(accountId);
    if (!account) continue;
    const balance = Number(rawBalance);
    if (!Number.isFinite(balance)) continue;

    const baseVal = convertCurrency(balance, account.currency, baseCurrency, rates, latestRates);
    netWorth += baseVal;
    pillars[account.pillar] += baseVal;
    byCurrencyBase[account.currency] += baseVal;
    byCurrencyNative[account.currency] += balance;
    byAccountBase[accountId] = baseVal;
  }

  return {
    netWorth,
    pillars,
    byCurrencyBase,
    byCurrencyNative,
    byAccountBase,
    usedFallbackFx: usedFallback,
  };
}

export interface AccountAttributionItem {
  accountId: string;
  accountName: string;
  currency: Currency;
  prevBalance: number;
  currBalance: number;
  realGrowthBase: number;
  fxImpactBase: number;
  totalDeltaBase: number;
}

export interface FxAttributionResult {
  prevNetWorth: number;
  currNetWorth: number;
  totalNetWorthDelta: number;
  totalDeltaPct: number | null;
  realGrowth: number;
  fxImpact: number;
  perAccount: AccountAttributionItem[];
}

/**
 * Decomposes Net Worth change between S_prev and S_curr into:
 * - realGrowth: sum((bal_curr - bal_prev) * rate_prev)
 * - fxImpact: totalNetWorthDelta - realGrowth
 */
export function computeFxAttribution(
  prevSnapshot: Pick<Snapshot, 'balances' | 'fxRates'>,
  currSnapshot: Pick<Snapshot, 'balances' | 'fxRates'>,
  accounts: readonly Account[],
  baseCurrency: Currency,
  latestRates?: FxRates | null
): FxAttributionResult {
  const { rates: prevRates } = getEffectiveFxRates(prevSnapshot.fxRates, latestRates);
  const { rates: currRates } = getEffectiveFxRates(currSnapshot.fxRates, latestRates);

  let prevNetWorth = 0;
  let currNetWorth = 0;
  let realGrowth = 0;
  const perAccount: AccountAttributionItem[] = [];

  for (const account of accounts) {
    const prevBalRaw = prevSnapshot.balances[account.id] ?? 0;
    const currBalRaw = currSnapshot.balances[account.id] ?? 0;
    const prevBal = Number.isFinite(Number(prevBalRaw)) ? Number(prevBalRaw) : 0;
    const currBal = Number.isFinite(Number(currBalRaw)) ? Number(currBalRaw) : 0;

    if (prevBal === 0 && currBal === 0) continue;

    const ratePrev = getCrossRate(account.currency, baseCurrency, prevRates, latestRates);
    const rateCurr = getCrossRate(account.currency, baseCurrency, currRates, latestRates);

    const prevBase = prevBal * ratePrev;
    const currBase = currBal * rateCurr;
    const accountTotalDelta = currBase - prevBase;
    const accountRealGrowth = (currBal - prevBal) * ratePrev;
    const accountFxImpact = accountTotalDelta - accountRealGrowth;

    prevNetWorth += prevBase;
    currNetWorth += currBase;
    realGrowth += accountRealGrowth;

    perAccount.push({
      accountId: account.id,
      accountName: account.name,
      currency: account.currency,
      prevBalance: prevBal,
      currBalance: currBal,
      realGrowthBase: accountRealGrowth,
      fxImpactBase: accountFxImpact,
      totalDeltaBase: accountTotalDelta,
    });
  }

  const totalNetWorthDelta = currNetWorth - prevNetWorth;
  const fxImpact = totalNetWorthDelta - realGrowth;
  const totalDeltaPct =
    Math.abs(prevNetWorth) > 0.005 ? (totalNetWorthDelta / Math.abs(prevNetWorth)) * 100 : null;

  return {
    prevNetWorth,
    currNetWorth,
    totalNetWorthDelta,
    totalDeltaPct,
    realGrowth,
    fxImpact,
    perAccount,
  };
}

/**
 * Parses @fawazahmed0/currency-api response: { date: "...", usd: { pln: 4.02, eur: 0.92, uah: 39.5, ... } }
 */
export function parseCurrencyApiResponse(payload: unknown): FxRates | null {
  if (!payload || typeof payload !== 'object') return null;
  const usdObj = (payload as Record<string, unknown>).usd;
  if (!usdObj || typeof usdObj !== 'object') return null;

  const map = usdObj as Record<string, unknown>;
  const pln = Number(map.pln);
  const eur = Number(map.eur);
  const uah = Number(map.uah);

  if (
    !Number.isFinite(pln) ||
    pln <= 0 ||
    !Number.isFinite(eur) ||
    eur <= 0 ||
    !Number.isFinite(uah) ||
    uah <= 0
  ) {
    return null;
  }

  return {
    USD: 1,
    PLN: Number(pln.toFixed(6)),
    EUR: Number(eur.toFixed(6)),
    UAH: Number(uah.toFixed(6)),
  };
}
