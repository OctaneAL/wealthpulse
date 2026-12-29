import crypto from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';

export const ENABLE_BANKING_BASE_URL = 'https://api.enablebanking.com';
export const PKO_ASPSP_NAME = 'PKO Bank Polski';
export const PKO_ASPSP_COUNTRY = 'PL';

export class EnableBankingError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly detail?: unknown
  ) {
    super(message);
    this.name = 'EnableBankingError';
  }
}

export class ConsentExpiredError extends EnableBankingError {
  constructor(message = 'PKO Bank Polski PSD2 consent has expired or been revoked', status = 401, detail?: unknown) {
    super(message, status, detail);
    this.name = 'ConsentExpiredError';
  }
}

export interface EnableBankingConfig {
  appId: string;
  privateKeyRaw: string;
  redirectUrl: string;
}

export function isEnableBankingConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.ENABLE_BANKING_APP_ID?.trim() &&
      env.ENABLE_BANKING_PRIVATE_KEY?.trim() &&
      env.ENABLE_BANKING_REDIRECT_URL?.trim()
  );
}

export function getEnableBankingConfig(
  env: NodeJS.ProcessEnv = process.env,
  fallbackRedirectUrl?: string
): EnableBankingConfig {
  const appId = env.ENABLE_BANKING_APP_ID?.trim();
  const privateKeyRaw = env.ENABLE_BANKING_PRIVATE_KEY?.trim();
  const redirectUrl = env.ENABLE_BANKING_REDIRECT_URL?.trim() || fallbackRedirectUrl;

  if (!appId || !privateKeyRaw || !redirectUrl) {
    throw new Error(
      'Enable Banking is not configured. Set ENABLE_BANKING_APP_ID, ENABLE_BANKING_PRIVATE_KEY, and ENABLE_BANKING_REDIRECT_URL.'
    );
  }

  return { appId, privateKeyRaw, redirectUrl };
}

/**
 * Safely normalizes ENABLE_BANKING_PRIVATE_KEY whether stored with literal newlines,
 * escaped `\n`, surrounding quotes, base64 encoding, PKCS#8, or PKCS#1 RSA PEM,
 * returning a canonical PKCS#8 PEM string ready for `jose.importPKCS8`.
 */
export function normalizePrivateKeyToPkcs8Pem(rawKey: string): string {
  let text = rawKey.trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }

  text = text.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n');

  if (!text.includes('-----BEGIN')) {
    const decoded = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf8').trim();
    text = decoded.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
  }

  const keyObject = crypto.createPrivateKey({
    key: text,
    format: 'pem',
  });

  return keyObject.export({ type: 'pkcs8', format: 'pem' }).toString();
}

export async function signEnableBankingJwt(
  appId: string,
  privateKeyRaw: string,
  nowMs: number = Date.now()
): Promise<string> {
  const pkcs8Pem = normalizePrivateKeyToPkcs8Pem(privateKeyRaw);
  const key = await importPKCS8(pkcs8Pem, 'RS256');
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + 3600;

  return new SignJWT({
    iss: 'enablebanking.com',
    aud: 'api.enablebanking.com',
  })
    .setProtectedHeader({
      typ: 'JWT',
      alg: 'RS256',
      kid: appId,
    })
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(key);
}

export function maskIban(rawIban?: string | null): string | null {
  if (!rawIban) return null;
  const compact = rawIban.replace(/\s+/g, '').toUpperCase();
  if (compact.length < 8) return compact;
  const prefix = compact.slice(0, 4);
  const suffix = compact.slice(-4);
  return `${prefix} •••• •••• ${suffix}`;
}

export interface EnableBankingAspspInfo {
  name: string;
  country: string;
  maxConsentDays: number;
}

export interface EnableBankingAuthStartResult {
  url: string;
  validUntil: Date;
  consentDays: number;
  aspspName: string;
}

export interface EnableBankingRawAccount {
  uid?: string;
  account_id?: {
    iban?: string;
    other?: { identification?: string };
  };
  iban?: string;
  currency?: string;
  status?: string;
  cash_account_type?: string;
  name?: string;
}

export interface EnableBankingSessionResult {
  sessionId: string;
  accountUid: string;
  accountIbanMasked: string | null;
  currency: 'PLN';
  aspspName: string;
  consentValidUntil: Date | null;
}

export interface EnableBankingRawBalance {
  name?: string;
  balance_type?: string;
  balance_amount?: {
    amount?: string | number;
    currency?: string;
  };
  credit_limit_included?: boolean;
  credit_limit?: {
    amount?: string | number;
    currency?: string;
  };
  reference_date?: string;
  last_change_date_time?: string;
}

export interface EnableBankingRawTransaction {
  entry_reference?: string;
  transaction_id?: string;
  status?: string;
  booking_date?: string;
  value_date?: string;
  transaction_date?: string;
  credit_debit_indicator?: 'DBIT' | 'CRDT' | string;
  transaction_amount?: {
    amount?: string | number;
    currency?: string;
  };
  creditor?: { name?: string };
  creditor_account?: {
    iban?: string;
    other?: { identification?: string };
  };
  debtor?: { name?: string };
  debtor_account?: {
    iban?: string;
    other?: { identification?: string };
  };
  remittance_information?: string[] | string;
  additional_information?: string;
  note?: string;
  bank_transaction_code?: {
    description?: string;
    code?: string;
  };
  balance_after_transaction?: {
    amount?: string | number;
    currency?: string;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function selectActivePlnAccount(
  rawAccounts: readonly EnableBankingRawAccount[]
): { uid: string; ibanMasked: string | null } {
  const INACTIVE_STATUSES = new Set([
    'DISABLED',
    'DELETED',
    'BLOCKED',
    'INACTIVE',
    'CLOSED',
    'TERMINATED',
  ]);

  const activePln = rawAccounts.filter((acc) => {
    if (!acc.uid) return false;
    const cur = (acc.currency || '').trim().toUpperCase();
    if (cur !== 'PLN') return false;
    const st = (acc.status || '').trim().toUpperCase();
    if (st && INACTIVE_STATUSES.has(st)) return false;
    return true;
  });

  if (activePln.length === 0) {
    throw new Error(
      'No active PLN account was returned in the PKO Bank Polski session (inactive or non-PLN accounts were ignored).'
    );
  }

  // Prefer primary checking account (CACC) if labelled, otherwise first active PLN account
  const primary =
    activePln.find((a) => (a.cash_account_type || '').toUpperCase() === 'CACC') ?? activePln[0];

  const rawIban =
    primary.account_id?.iban ??
    primary.iban ??
    primary.account_id?.other?.identification ??
    null;

  return {
    uid: primary.uid!,
    ibanMasked: maskIban(rawIban),
  };
}

/**
 * Selects the real spendable ("Available" / PolishAPI `availableBalance` / "Dostępne środki")
 * PLN balance so unsettled PKO card holds ("blokady") are already deducted, falling back to
 * booked balance (`ITBD` / `CLBD`) only when an available/expected balance is absent.
 */
export function selectPrimaryBalance(
  balances: readonly EnableBankingRawBalance[]
): { amount: number; referenceAt: Date } | null {
  const plnBalances = balances.filter((b) => {
    const cur = (b.balance_amount?.currency || 'PLN').toUpperCase();
    const amt = Number(b.balance_amount?.amount);
    return cur === 'PLN' && Number.isFinite(amt);
  });

  if (plnBalances.length === 0) return null;

  // Prefer Available / Expected balances (card holds already subtracted) over Booked balances
  const priorityOrder = ['ITAV', 'CLAV', 'XPCD', 'VALU', 'ITBD', 'CLBD'];
  let chosen: EnableBankingRawBalance | undefined;

  for (const code of priorityOrder) {
    chosen = plnBalances.find((b) => (b.balance_type || '').toUpperCase() === code);
    if (chosen) break;
  }

  if (!chosen) {
    chosen =
      plnBalances.find((b) => /available|dostępne|dostepne/i.test(b.name ?? '')) ??
      plnBalances[0];
  }

  let rawAmount = Number(chosen.balance_amount!.amount);
  if (chosen.credit_limit_included) {
    const limitAmt = Number(chosen.credit_limit?.amount);
    const limitCur = (chosen.credit_limit?.currency || 'PLN').toUpperCase();
    if (limitCur === 'PLN' && Number.isFinite(limitAmt) && limitAmt > 0) {
      rawAmount -= limitAmt;
    }
  }

  const amount = Number(rawAmount.toFixed(2));
  const parsedTime = chosen.last_change_date_time
    ? new Date(chosen.last_change_date_time)
    : chosen.reference_date
      ? new Date(`${chosen.reference_date}T12:00:00Z`)
      : new Date();
  const referenceAt = Number.isNaN(parsedTime.getTime()) ? new Date() : parsedTime;

  return { amount, referenceAt };
}

export class EnableBankingClient {
  private cachedJwt: { token: string; expiresAtMs: number } | null = null;

  constructor(
    private readonly configGetter: () => EnableBankingConfig = () => getEnableBankingConfig(),
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly baseUrl: string = ENABLE_BANKING_BASE_URL
  ) {}

  private async getBearerToken(nowMs: number = Date.now()): Promise<string> {
    if (this.cachedJwt && this.cachedJwt.expiresAtMs - nowMs > 120_000) {
      return this.cachedJwt.token;
    }
    const { appId, privateKeyRaw } = this.configGetter();
    const token = await signEnableBankingJwt(appId, privateKeyRaw, nowMs);
    this.cachedJwt = {
      token,
      expiresAtMs: nowMs + 3600_000,
    };
    return token;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    pathWithQuery: string,
    body?: unknown
  ): Promise<T> {
    const maxRetries = 3;
    let attempt = 0;

    while (true) {
      const token = await this.getBearerToken();
      const url = `${this.baseUrl}${pathWithQuery}`;
      let res: Response;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20_000);
      try {
        res = await this.fetchImpl(url, {
          method,
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      } catch (networkErr) {
        if (attempt < maxRetries) {
          attempt++;
          await sleep(600 * Math.pow(2, attempt - 1));
          continue;
        }
        throw networkErr;
      } finally {
        clearTimeout(timeout);
      }

      if (res.status === 429 || res.status >= 500) {
        if (attempt < maxRetries) {
          attempt++;
          const retryAfterHeader = Number(res.headers.get('Retry-After'));
          const waitMs =
            Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 && retryAfterHeader <= 15
              ? retryAfterHeader * 1000
              : 600 * Math.pow(2, attempt - 1);
          await sleep(waitMs);
          continue;
        }
      }

      const payload: unknown = await res.json().catch(() => null);

      if (res.status === 401 || res.status === 403) {
        const rawMsg =
          payload && typeof payload === 'object'
            ? String(
                (payload as Record<string, unknown>).message ??
                  (payload as Record<string, unknown>).detail ??
                  ''
              ).trim()
            : '';
        const errMsg = rawMsg || 'PKO Bank Polski PSD2 consent expired or unauthorized';
        throw new ConsentExpiredError(errMsg, res.status, payload);
      }

      if (!res.ok) {
        const detailStr =
          payload && typeof payload === 'object'
            ? String(
                (payload as Record<string, unknown>).message ??
                  (payload as Record<string, unknown>).detail ??
                  JSON.stringify(payload)
              )
            : `HTTP ${res.status}`;
        throw new EnableBankingError(
          `Enable Banking ${method} ${pathWithQuery} failed (${res.status}): ${detailStr}`,
          res.status,
          payload
        );
      }

      return payload as T;
    }
  }

  async findPkoAspsp(): Promise<EnableBankingAspspInfo> {
    const data = await this.requestJson<{
      aspsps?: Array<{
        name?: string;
        country?: string;
        maximum_consent_validity?: number;
      }>;
    }>('GET', `/aspsps?country=${PKO_ASPSP_COUNTRY}`);

    const list = data?.aspsps ?? [];
    const exact =
      list.find((a) => (a.name || '').trim() === PKO_ASPSP_NAME) ??
      list.find((a) => /pko\s*bank\s*polski|^pko\s*bp$/i.test((a.name || '').trim()));

    if (!exact || !exact.name) {
      return {
        name: PKO_ASPSP_NAME,
        country: PKO_ASPSP_COUNTRY,
        maxConsentDays: 180,
      };
    }

    const rawValidity = Number(exact.maximum_consent_validity);
    let maxConsentDays = 180;
    if (Number.isFinite(rawValidity) && rawValidity > 0) {
      maxConsentDays = rawValidity > 1000 ? Math.floor(rawValidity / 86_400) : Math.floor(rawValidity);
    }

    return {
      name: exact.name,
      country: exact.country || PKO_ASPSP_COUNTRY,
      maxConsentDays: Math.max(1, maxConsentDays),
    };
  }

  async startAuthorization(
    state: string,
    overrideRedirectUrl?: string
  ): Promise<EnableBankingAuthStartResult> {
    const { redirectUrl } = this.configGetter();
    const finalRedirect = overrideRedirectUrl || redirectUrl;
    const aspsp = await this.findPkoAspsp();

    // Try 179d first; auto-fallback to 89d on 4xx
    const candidateDaysList = [179, 89];
    let lastError: unknown;

    for (let i = 0; i < candidateDaysList.length; i++) {
      const days = candidateDaysList[i];
      const validUntil = new Date(Date.now() + days * 86_400_000);

      try {
        const res = await this.requestJson<{ url?: string }>('POST', '/auth', {
          access: {
            valid_until: validUntil.toISOString(),
          },
          aspsp: {
            name: aspsp.name,
            country: PKO_ASPSP_COUNTRY,
          },
          state,
          redirect_url: finalRedirect,
          psu_type: 'personal',
        });

        if (!res?.url) {
          throw new Error('Enable Banking /auth response did not contain a redirect URL');
        }

        return {
          url: res.url,
          validUntil,
          consentDays: days,
          aspspName: aspsp.name,
        };
      } catch (err) {
        lastError = err;
        const is4xx =
          err instanceof EnableBankingError &&
          !(err instanceof ConsentExpiredError) &&
          err.status >= 400 &&
          err.status < 500;
        if (is4xx && i < candidateDaysList.length - 1) {
          continue;
        }
        throw err;
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Failed to start PKO authorization');
  }

  async createSession(code: string): Promise<EnableBankingSessionResult> {
    const res = await this.requestJson<{
      session_id?: string;
      accounts?: EnableBankingRawAccount[];
      access?: { valid_until?: string };
      aspsp?: { name?: string };
    }>('POST', '/sessions', { code });

    if (!res?.session_id) {
      throw new Error('Enable Banking /sessions did not return a session_id');
    }

    const picked = selectActivePlnAccount(res.accounts ?? []);
    const validUntilStr = res.access?.valid_until;
    const parsedValidUntil = validUntilStr ? new Date(validUntilStr) : null;

    return {
      sessionId: res.session_id,
      accountUid: picked.uid,
      accountIbanMasked: picked.ibanMasked,
      currency: 'PLN',
      aspspName: res.aspsp?.name || PKO_ASPSP_NAME,
      consentValidUntil:
        parsedValidUntil && !Number.isNaN(parsedValidUntil.getTime())
          ? parsedValidUntil
          : null,
    };
  }

  async fetchLatestBalance(
    accountUid: string
  ): Promise<{ amount: number; referenceAt: Date } | null> {
    const res = await this.requestJson<{ balances?: EnableBankingRawBalance[] }>(
      'GET',
      `/accounts/${encodeURIComponent(accountUid)}/balances`
    );
    return selectPrimaryBalance(res?.balances ?? []);
  }

  private async fetchTransactionsPaginated(
    accountUid: string,
    params: { dateFrom?: string; transactionStatus?: 'BOOK' | 'PDNG' | 'HOLD' }
  ): Promise<EnableBankingRawTransaction[]> {
    const all: EnableBankingRawTransaction[] = [];
    let continuationKey: string | undefined;
    const seenKeys = new Set<string>();
    const maxPages = 100;

    for (let page = 0; page < maxPages; page++) {
      const qs = new URLSearchParams();
      if (params.dateFrom) {
        qs.set('date_from', params.dateFrom);
      }
      if (params.transactionStatus) {
        qs.set('transaction_status', params.transactionStatus);
      }
      if (continuationKey) {
        qs.set('continuation_key', continuationKey);
      }

      const res = await this.requestJson<{
        transactions?: EnableBankingRawTransaction[];
        continuation_key?: string | null;
      }>('GET', `/accounts/${encodeURIComponent(accountUid)}/transactions?${qs.toString()}`);

      if (Array.isArray(res?.transactions)) {
        for (const item of res.transactions) {
          all.push(
            params.transactionStatus && !item.status?.trim()
              ? { ...item, status: params.transactionStatus }
              : item
          );
        }
      }

      const nextKey = res?.continuation_key?.trim();
      if (!nextKey || seenKeys.has(nextKey)) {
        break;
      }
      seenKeys.add(nextKey);
      continuationKey = nextKey;
    }

    return all;
  }

  async fetchAllTransactions(
    accountUid: string,
    dateFrom: string
  ): Promise<EnableBankingRawTransaction[]> {
    return this.fetchTransactionsPaginated(accountUid, { dateFrom });
  }

  /**
   * Fetches unbooked card holds (`HOLD` -> PolishAPI `/getHolds`, *blokady*) and pending items (`PDNG`).
   * Gracefully catches non-auth ASPSP errors (e.g. unsupported filter or rate-limit) so booked sync never breaks.
   */
  async fetchPendingAndHoldTransactions(
    accountUid: string,
    dateFrom: string
  ): Promise<{ transactions: EnableBankingRawTransaction[]; succeeded: boolean }> {
    const combined: EnableBankingRawTransaction[] = [];
    const seenKeys = new Set<string>();
    let anySucceeded = false;

    for (const status of ['HOLD', 'PDNG'] as const) {
      try {
        const rows = await this.fetchTransactionsPaginated(accountUid, {
          dateFrom,
          transactionStatus: status,
        });
        anySucceeded = true;
        for (const row of rows) {
          const refKey = row.entry_reference?.trim() || row.transaction_id?.trim() || '';
          const dedupKey = refKey
            ? `ref:${refKey}`
            : `sig:${row.transaction_date ?? row.value_date ?? row.booking_date ?? ''}|${row.transaction_amount?.amount ?? ''}|${row.credit_debit_indicator ?? ''}|${Array.isArray(row.remittance_information) ? row.remittance_information.join(' ') : row.remittance_information ?? ''}|${row.additional_information ?? ''}|${row.note ?? ''}`;
          if (refKey && seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);
          combined.push(row);
        }
      } catch (err) {
        if (err instanceof ConsentExpiredError) {
          throw err;
        }
        console.warn(
          `[pko] Non-fatal warning fetching ${status} transactions:`,
          err instanceof Error ? err.message : err
        );
      }
    }

    return { transactions: combined, succeeded: anySucceeded };
  }
}

export const enableBankingClient = new EnableBankingClient();
