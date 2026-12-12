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

export class FxService {
  private cachedRates: FxRates | null = null;
  private cachedAtMs = 0;
  private inflight: Promise<FxQuoteResponse> | null = null;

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

  private async fetchFreshRates(nowMs: number): Promise<FxQuoteResponse> {
    for (const url of [PRIMARY_FX_URL, SECONDARY_FX_URL]) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const res = await this.fetchImpl(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(timeout);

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
