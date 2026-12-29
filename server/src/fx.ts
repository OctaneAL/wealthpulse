import {
  FALLBACK_FX_RATES,
  parseCurrencyApiResponse,
} from '../../shared/fx';
import type { FxQuoteResponse, FxRates } from '../../shared/schemas';

export const PRIMARY_FX_URL =
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json';
export const SECONDARY_FX_URL =
  'https://latest.currency-api.pages.dev/v1/currencies/usd.json';
export const FX_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
export const MAX_HISTORICAL_FX_CACHE_ENTRIES = 500;

export class FxService {
  private cachedRates: FxRates | null = null;
  private cachedAtMs = 0;
  private inflight: Promise<FxQuoteResponse> | null = null;
  private readonly historicalCache = new Map<string, FxRates>();

  constructor(
    private readonly ttlMs = FX_CACHE_TTL_MS,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async getRates(nowMs: number = Date.now()): Promise<FxQuoteResponse> {
    if (this.cachedRates && nowMs - this.cachedAtMs < this.ttlMs) {
      return {
        rates: this.cachedRates,
        source: 'cache',
        fetchedAt: new Date(this.cachedAtMs).toISOString(),
      };
    }

    if (this.inflight) {
      return this.inflight;
    }

    this.inflight = this.fetchFreshRates(nowMs).finally(() => {
      this.inflight = null;
    });

    return this.inflight;
  }

  /**
   * Fetches exact date-matched historical FX rates for `'YYYY-MM-DD'`, returning `null`
   * if the historical CDN archives do not have that date (or are offline) so backfills
   * never stamp today's rates onto older historical snapshots.
   */
  async fetchHistoricalRatesOrNull(
    dateStr: string,
    todayStr: string,
    nowMs: number = Date.now()
  ): Promise<{ rates: FxRates; source: 'live' | 'cache' } | null> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return null;
    }

    if (dateStr >= todayStr) {
      const live = await this.getRates(nowMs);
      return live.source !== 'fallback'
        ? { rates: live.rates, source: live.source }
        : null;
    }

    const cached = this.historicalCache.get(dateStr);
    if (cached) {
      return { rates: cached, source: 'cache' };
    }

    const historicalUrls = [
      `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${dateStr}/v1/currencies/usd.json`,
      `https://${dateStr}.currency-api.pages.dev/v1/currencies/usd.json`,
    ];

    for (const url of historicalUrls) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await this.fetchImpl(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });

        if (!res.ok) continue;
        const json = await res.json();
        const parsed = parseCurrencyApiResponse(json);
        if (parsed) {
          if (this.historicalCache.size >= MAX_HISTORICAL_FX_CACHE_ENTRIES) {
            const oldestKey = this.historicalCache.keys().next().value;
            if (oldestKey !== undefined) {
              this.historicalCache.delete(oldestKey);
            }
          }
          this.historicalCache.set(dateStr, parsed);
          return { rates: parsed, source: 'live' };
        }
      } catch {
        // Try secondary historical mirror
      } finally {
        clearTimeout(timeout);
      }
    }

    return null;
  }

  /**
   * Fetches historical FX rates for a backdated `'YYYY-MM-DD'` snapshot date,
   * falling back gracefully to live/cached/fallback rates if historical data is unavailable.
   */
  async getRatesForDate(
    dateStr: string,
    todayStr: string,
    nowMs: number = Date.now()
  ): Promise<FxQuoteResponse> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || dateStr >= todayStr) {
      return this.getRates(nowMs);
    }

    const exact = await this.fetchHistoricalRatesOrNull(dateStr, todayStr, nowMs);
    if (exact) {
      return {
        rates: exact.rates,
        source: exact.source,
        fetchedAt: new Date(nowMs).toISOString(),
      };
    }

    return this.getRates(nowMs);
  }

  private async fetchFreshRates(nowMs: number): Promise<FxQuoteResponse> {
    for (const url of [PRIMARY_FX_URL, SECONDARY_FX_URL]) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await this.fetchImpl(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });

        if (!res.ok) continue;
        const json = await res.json();
        const parsed = parseCurrencyApiResponse(json);
        if (parsed) {
          this.cachedRates = parsed;
          this.cachedAtMs = nowMs;
          return {
            rates: parsed,
            source: 'live',
            fetchedAt: new Date(nowMs).toISOString(),
          };
        }
      } catch {
        // Try secondary URL or fallback
      } finally {
        clearTimeout(timeout);
      }
    }

    if (this.cachedRates) {
      return {
        rates: this.cachedRates,
        source: 'cache',
        fetchedAt: new Date(this.cachedAtMs).toISOString(),
      };
    }

    return {
      rates: FALLBACK_FX_RATES,
      source: 'fallback',
      fetchedAt: new Date(nowMs).toISOString(),
    };
  }
}

export const fxService = new FxService();
