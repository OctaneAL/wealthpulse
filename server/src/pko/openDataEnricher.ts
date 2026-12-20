import { cleanPkoRemittanceAndMerchant, isPaymentGatewayName } from '../../../shared/pko';
import type { CreditDebitIndicator, ExpenseCategory } from '../../../shared/schemas';
import { OSM_POLAND_BRAND_INDEX } from './osmPolandBrands.generated';

export interface OsmBrandMatch {
  brandName: string;
  category: ExpenseCategory;
  isRecurring: boolean;
}

export interface OpenDataEnrichmentInput {
  id: string;
  bookingDate: string;
  creditDebitIndicator: CreditDebitIndicator;
  merchantName: string;
  rawCounterparty: string | null;
  rawRemittance: string;
  counterpartyAccount?: string | null;
}

export interface OpenDataEnrichmentMatch {
  category: ExpenseCategory;
  merchantName: string;
  isRecurring: boolean;
  aiConfidence: number;
  source: 'krs_pkd' | 'osm_poi';
  detailHint: string;
}

const USER_AGENT = 'WealthPulsePersonalFinance/2.0 (self-hosted personal ledger)';
const MAX_NETWORK_ENRICHMENTS_PER_RUN = 20;
const NOMINATIM_MIN_INTERVAL_MS = 1050;

// In-memory caches across sync & re-analyze runs (keyed by normalized account/NIP/KRS or merchant+city)
const pkdByIdentifierCache = new Map<string, OpenDataEnrichmentMatch | null>();
const osmPoiCache = new Map<string, OpenDataEnrichmentMatch | null>();

export function foldPolishDiacritics(str: string): string {
  return str
    .replace(/ą/g, 'a')
    .replace(/ć/g, 'c')
    .replace(/ę/g, 'e')
    .replace(/ł/g, 'l')
    .replace(/ń/g, 'n')
    .replace(/ó/g, 'o')
    .replace(/ś/g, 's')
    .replace(/ź/g, 'z')
    .replace(/ż/g, 'z')
    .replace(/Ą/g, 'A')
    .replace(/Ć/g, 'C')
    .replace(/Ę/g, 'E')
    .replace(/Ł/g, 'L')
    .replace(/Ń/g, 'N')
    .replace(/Ó/g, 'O')
    .replace(/Ś/g, 'S')
    .replace(/Ź/g, 'Z')
    .replace(/Ż/g, 'Z');
}

export function tokenizeMerchantPhrase(raw: string): string[] {
  const lower = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9ąćęłńóśźż&+]+/g, ' ')
    .trim();
  if (!lower) return [];
  return lower.split(/\s+/).filter(Boolean);
}

const INVOICE_NETTO_CONTEXT_TOKENS = new Set([
  'kwota',
  'wartosc',
  'cena',
  'stawka',
  'razem',
  'suma',
  'faktura',
  'fv',
  'vat',
  'brutto',
  'podatek',
  'pln',
]);

function isAmbiguousSingleTokenOsmFalsePositive(
  foldedToken: string,
  tokens: readonly string[],
  idx: number
): boolean {
  if (foldedToken === 'mobile' || foldedToken === 'mobil') {
    return true;
  }
  if (foldedToken === 'apple' || foldedToken === 'google') {
    const next = idx + 1 < tokens.length ? foldPolishDiacritics(tokens[idx + 1]) : '';
    if (next === 'pay' || next === 'wallet') {
      return true;
    }
  }
  if (foldedToken === 'netto') {
    const prev = idx > 0 ? foldPolishDiacritics(tokens[idx - 1]) : '';
    const next = idx + 1 < tokens.length ? foldPolishDiacritics(tokens[idx + 1]) : '';
    if (
      INVOICE_NETTO_CONTEXT_TOKENS.has(prev) ||
      INVOICE_NETTO_CONTEXT_TOKENS.has(next) ||
      /^\d+(?:[.,]\d+)?$/.test(next)
    ) {
      return true;
    }
  }
  return false;
}

function scanTokensAgainstOsmIndex(tokens: readonly string[]): OsmBrandMatch | null {
  if (tokens.length === 0) return null;
  const maxN = Math.min(5, tokens.length);

  // Longest N-gram wins (e.g. "ziko apteka" or "koleje mazowieckie" over shorter 1-word matches)
  for (let n = maxN; n >= 1; n--) {
    for (let i = 0; i <= tokens.length - n; i++) {
      const phrase = tokens.slice(i, i + n).join(' ');
      const folded = foldPolishDiacritics(phrase);
      if (n === 1 && isAmbiguousSingleTokenOsmFalsePositive(folded, tokens, i)) {
        continue;
      }
      const directHit = OSM_POLAND_BRAND_INDEX[phrase] ?? OSM_POLAND_BRAND_INDEX[folded];
      if (directHit) {
        return {
          brandName: directHit[0],
          category: directHit[1],
          isRecurring: directHit[2] === 1,
        };
      }
    }
  }

  return null;
}

/**
 * Offline 0-ms lookup against 2,000+ Poland & Global brands compiled from OpenStreetMap `name-suggestion-index`.
 * Prioritizes cleaned merchantName & counterparty, and only scans full remittance text when the merchant
 * is generic or a payment gateway (never letting stray remittance words clobber a real extracted business name).
 */
export function matchOsmPolandBrandIndex(
  merchantName: string,
  rawCounterparty?: string | null,
  rawRemittance?: string | null
): OsmBrandMatch | null {
  const trimmedMerchant = (merchantName || '').trim();
  const merchantIsGenericOrGateway =
    !trimmedMerchant ||
    trimmedMerchant === 'PKO Transaction' ||
    trimmedMerchant === 'Unknown Merchant' ||
    isPaymentGatewayName(trimmedMerchant);

  if (!merchantIsGenericOrGateway) {
    const merchantHit = scanTokensAgainstOsmIndex(tokenizeMerchantPhrase(trimmedMerchant));
    if (merchantHit) return merchantHit;
  }

  if (rawCounterparty && !isPaymentGatewayName(rawCounterparty)) {
    const counterpartyHit = scanTokensAgainstOsmIndex(
      tokenizeMerchantPhrase(rawCounterparty)
    );
    if (counterpartyHit) return counterpartyHit;
  }

  if (rawRemittance) {
    // 1. If remittance contains an explicit POS `Adres:` merchant segment, scanning that store segment is safe
    const adresMatch =
      /Adres\s*:\s*(.+?)(?=\s+(?:Tytuł|Tytul|Data|Nr karty|Kwota|Kurs|Numer)\s*:|$)/i.exec(
        rawRemittance
      );
    if (adresMatch?.[1]) {
      const { merchantName: cleanedAdres } = cleanPkoRemittanceAndMerchant(
        `Adres: ${adresMatch[1]}`,
        null
      );
      if (
        cleanedAdres &&
        cleanedAdres !== 'PKO Transaction' &&
        !isPaymentGatewayName(cleanedAdres)
      ) {
        const adresHit = scanTokensAgainstOsmIndex(tokenizeMerchantPhrase(cleanedAdres));
        if (adresHit) return adresHit;
      }
    }

    // 2. Only scan full cleanedRemittance (`Tytuł:` etc.) when merchantName is generic or a payment gateway!
    if (merchantIsGenericOrGateway) {
      const { cleanedRemittance } = cleanPkoRemittanceAndMerchant(rawRemittance, null);
      const remHit = scanTokensAgainstOsmIndex(tokenizeMerchantPhrase(cleanedRemittance));
      if (remHit) return remHit;
    }
  }

  return null;
}

/**
 * Maps an OpenStreetMap `(key, value)` POI tag (from Nominatim or Overpass)
 * to a WealthPulse `ExpenseCategory`.
 */
export function mapOsmTagToExpenseCategory(
  osmKey: string,
  osmValue: string
): { category: ExpenseCategory; isRecurring: boolean } | null {
  const k = osmKey.toLowerCase().trim();
  const v = osmValue.toLowerCase().trim();

  // Groceries
  if (
    k === 'shop' &&
    [
      'supermarket',
      'convenience',
      'bakery',
      'butcher',
      'pastry',
      'greengrocer',
      'deli',
      'cheese',
      'seafood',
      'frozen_food',
      'alcohol',
      'wine',
      'beverages',
      'tea',
      'coffee',
      'chocolate',
      'confectionery',
      'health_food',
      'spices',
      'farm',
      'wholesale',
    ].includes(v)
  ) {
    return { category: 'Groceries', isRecurring: false };
  }

  // Dining & Coffee
  if (
    k === 'amenity' &&
    [
      'restaurant',
      'fast_food',
      'cafe',
      'bar',
      'pub',
      'ice_cream',
      'food_court',
      'biergarten',
    ].includes(v)
  ) {
    return { category: 'Dining & Coffee', isRecurring: false };
  }

  // Transport & Fuel
  if (
    (k === 'amenity' &&
      [
        'fuel',
        'charging_station',
        'parking',
        'parking_space',
        'car_wash',
        'car_rental',
        'car_sharing',
        'bicycle_rental',
        'taxi',
        'bus_station',
        'ferry_terminal',
      ].includes(v)) ||
    k === 'public_transport' ||
    k === 'railway' ||
    (k === 'shop' &&
      ['car_repair', 'car_parts', 'tyres', 'bicycle', 'motorcycle_repair'].includes(v))
  ) {
    return { category: 'Transport & Fuel', isRecurring: false };
  }

  // Health & Fitness
  if (
    (k === 'amenity' &&
      ['pharmacy', 'dentist', 'doctors', 'clinic', 'hospital', 'veterinary'].includes(
        v
      )) ||
    k === 'healthcare' ||
    (k === 'leisure' &&
      ['fitness_centre', 'sports_centre', 'swimming_pool', 'sauna', 'spa'].includes(v)) ||
    (k === 'shop' &&
      [
        'optician',
        'medical_supply',
        'hearing_aids',
        'nutrition_supplements',
        'hairdresser',
        'beauty',
        'massage',
      ].includes(v))
  ) {
    return {
      category: 'Health & Fitness',
      isRecurring: k === 'leisure' && v === 'fitness_centre',
    };
  }

  // Entertainment & Travel
  if (
    (k === 'tourism' &&
      [
        'hotel',
        'hostel',
        'guest_house',
        'motel',
        'apartment',
        'chalet',
        'museum',
        'gallery',
        'theme_park',
        'zoo',
        'aquarium',
        'attraction',
      ].includes(v)) ||
    (k === 'amenity' &&
      ['cinema', 'theatre', 'nightclub', 'arts_centre', 'casino', 'events_venue'].includes(
        v
      )) ||
    (k === 'leisure' &&
      [
        'amusement_arcade',
        'bowling_alley',
        'escape_game',
        'indoor_play',
        'trampoline_park',
        'water_park',
        'stadium',
        'ice_rink',
        'dance',
      ].includes(v)) ||
    (k === 'shop' && ['travel_agency', 'ticket', 'bookmaker'].includes(v))
  ) {
    return { category: 'Entertainment & Travel', isRecurring: false };
  }

  // Subscriptions & Digital
  if (
    (k === 'shop' && ['mobile_phone', 'telecommunication'].includes(v)) ||
    (k === 'office' && ['telecommunication', 'it'].includes(v))
  ) {
    return { category: 'Subscriptions & Digital', isRecurring: true };
  }

  // Housing & Utilities
  if (
    (k === 'shop' && ['laundry', 'dry_cleaning', 'gas'].includes(v)) ||
    (k === 'office' && ['estate_agent', 'property_management', 'energy_supplier', 'water_utility'].includes(v))
  ) {
    return { category: 'Housing & Utilities', isRecurring: false };
  }

  // Taxes & Fees
  if (
    (k === 'office' && ['government', 'tax_advisor', 'notary', 'lawyer', 'insurance'].includes(v)) ||
    (k === 'amenity' && ['townhall', 'courthouse'].includes(v))
  ) {
    return { category: 'Taxes & Fees', isRecurring: false };
  }

  // Shopping & Gear
  if (
    (k === 'shop' &&
      ![
        'car',
        'truck',
        'money_lender',
        'pawnbroker',
      ].includes(v)) ||
    (k === 'amenity' && ['parcel_locker', 'post_office', 'post_depot'].includes(v)) ||
    (k === 'craft' && ['tailor', 'shoemaker', 'watchmaker', 'jeweller', 'optician', 'photographer'].includes(v))
  ) {
    return { category: 'Shopping & Gear', isRecurring: false };
  }

  return null;
}

/**
 * Maps an official Polish `PKD` (Polska Klasyfikacja Działalności / EU NACE Rev. 2) code
 * from KRS (`kodDzial`, `kodKlasa`, `opis`) to a WealthPulse `ExpenseCategory`.
 */
export function mapPkdToExpenseCategory(
  kodDzialRaw: string,
  kodKlasaRaw?: string | null,
  opisRaw?: string | null
): { category: ExpenseCategory; isRecurring: boolean } | null {
  const dzial = kodDzialRaw.trim().padStart(2, '0');
  const klasa = (kodKlasaRaw || '').trim().replace(/\D/g, '').slice(0, 2);
  const fullPrefix = klasa ? `${dzial}.${klasa}` : dzial;
  const opis = (opisRaw || '').toLowerCase();

  // Division 56: Food & beverage service activities (Restaurants, cafes, catering, bars)
  if (dzial === '56') {
    return { category: 'Dining & Coffee', isRecurring: false };
  }

  // Division 47: Retail trade (except motor vehicles) — inspect 4-digit PKD class!
  if (dzial === '47') {
    if (
      fullPrefix === '47.11' ||
      fullPrefix.startsWith('47.2') // 47.21..47.29 fruit/veg, meat, bakery, beverages, groceries
    ) {
      return { category: 'Groceries', isRecurring: false };
    }
    if (fullPrefix === '47.30') {
      return { category: 'Transport & Fuel', isRecurring: false };
    }
    if (fullPrefix === '47.73' || fullPrefix === '47.74') {
      // Pharmacies & medical/orthopedic retail
      return { category: 'Health & Fitness', isRecurring: false };
    }
    // Electronics (47.4x, 47.54), DIY/hardware (47.52), furniture (47.59), books/sports (47.6x), clothes/shoes/cosmetics (47.71, 47.72, 47.75), e-commerce (47.91)
    return { category: 'Shopping & Gear', isRecurring: false };
  }

  // Bakeries & food manufacturing with direct retail (10.71, 10.72)
  if (fullPrefix === '10.71' || fullPrefix === '10.72') {
    return { category: 'Groceries', isRecurring: false };
  }

  // Land/water transport & mobility (49 = rail, city transit, taxi; 52.21 = parking/tolls)
  if (dzial === '49' || dzial === '50' || fullPrefix === '52.21' || fullPrefix === '77.11') {
    return { category: 'Transport & Fuel', isRecurring: false };
  }

  // Air transport (51), Accommodation/hotels (55), Travel agencies (79), Culture/cinemas/events/amusement (59.14, 90, 91, 93.2)
  if (
    dzial === '51' ||
    dzial === '55' ||
    dzial === '79' ||
    dzial === '90' ||
    dzial === '91' ||
    fullPrefix === '59.14' ||
    fullPrefix.startsWith('93.2')
  ) {
    return { category: 'Entertainment & Travel', isRecurring: false };
  }

  // Healthcare (86 = hospitals, medical, dental), Sports/fitness clubs (93.11, 93.13), Hairdressing & beauty/SPA (96.02, 96.04)
  if (
    dzial === '86' ||
    fullPrefix === '93.11' ||
    fullPrefix === '93.13' ||
    fullPrefix === '96.02' ||
    fullPrefix === '96.04'
  ) {
    return {
      category: 'Health & Fitness',
      isRecurring: fullPrefix === '93.13',
    };
  }

  // Utilities (35 = electricity/gas/heating, 36 = water, 37 = sewage, 38 = waste) & Real estate / housing cooperatives / rent (68.20, 68.32, 81.10)
  if (
    dzial === '35' ||
    dzial === '36' ||
    dzial === '37' ||
    dzial === '38' ||
    fullPrefix === '68.20' ||
    fullPrefix === '68.32' ||
    fullPrefix === '81.10'
  ) {
    return { category: 'Housing & Utilities', isRecurring: true };
  }

  // Telecommunications (61), Streaming/portals/hosting/SaaS (63.11, 63.12, 58.29, 60.20)
  if (
    dzial === '61' ||
    fullPrefix === '63.11' ||
    fullPrefix === '58.29' ||
    fullPrefix === '60.20'
  ) {
    return { category: 'Subscriptions & Digital', isRecurring: true };
  }

  // Postal & courier activities (53 — e.g. InPost, DPD)
  if (dzial === '53') {
    return { category: 'Shopping & Gear', isRecurring: false };
  }

  // Public administration (84) & Insurance (65.12)
  if (dzial === '84' || fullPrefix === '65.12') {
    return { category: 'Taxes & Fees', isRecurring: false };
  }

  // Fallback check on Polish PKD description text if division was broad (e.g. wholesale+retail 46)
  if (opis.includes('restaurac') || opis.includes('gastronom')) {
    return { category: 'Dining & Coffee', isRecurring: false };
  }
  if (opis.includes('aptecz') || opis.includes('lekarsk') || opis.includes('stomatolog')) {
    return { category: 'Health & Fitness', isRecurring: false };
  }

  return null;
}

/**
 * Extracts city name from PKO Bank Polski POS remittance string (`Miasto: WARSZAWA Adres: ...`).
 */
export function extractPkoCityFromRemittance(rawRemittance: string): string | null {
  const match =
    /Miasto\s*:\s*([A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż.-]+(?:\s+[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż.-]+)?)(?=\s+(?:Adres|Tytuł|Tytul|Kraj|Data|Nr|Lokalizacja)\b|[,;]|$)/i.exec(
      rawRemittance
    );
  if (!match || !match[1]) return null;
  const city = match[1].trim();
  return city.length >= 2 ? city : null;
}

function extractPolishNrb26(accountRaw?: string | null): string | null {
  if (!accountRaw) return null;
  const compact = accountRaw.replace(/\s+/g, '').toUpperCase();
  const stripped = compact.startsWith('PL') ? compact.slice(2) : compact;
  return /^\d{26}$/.test(stripped) ? stripped : null;
}

function extractKrsOrNipFromText(text: string): { krs?: string; nip?: string } {
  const krsMatch = /\bKRS\s*:?\s*(\d{10})\b/i.exec(text);
  const nipMatch =
    /\bNIP\s*:?\s*(\d{3}[-\s]?\d{3}[-\s]?\d{2}[-\s]?\d{2}|\d{3}[-\s]?\d{2}[-\s]?\d{2}[-\s]?\d{3}|\d{10})\b/i.exec(
      text
    );
  return {
    krs: krsMatch?.[1],
    nip: nipMatch?.[1]?.replace(/\D/g, ''),
  };
}

function looksLikeBusinessCounterparty(
  merchantName: string,
  rawCounterparty: string | null,
  rawRemittance: string
): boolean {
  if (/Przelew\s+na\s+telefon/i.test(rawRemittance)) return false;
  const combined = `${merchantName} ${rawCounterparty || ''}`;
  if (isPaymentGatewayName(combined)) return false;
  return /\b(?:sp\.?\s*z\s*o\.?\s*o\.?|s\.?\s*a\.?|sp\.?\s*k\.?|sp\.?\s*j\.?|spółka|spolka|f\.?h\.?u\.?|p\.?h\.?u\.?|przedsiębiorstwo|przedsiebiorstwo|zakład|zaklad|wspólnota|wspolnota|spółdzielnia|spoldzielnia|fundacja|stowarzyszenie|centrum|klinika|gabinet|sklep|salon)\b/i.test(
    combined
  );
}

async function fetchJsonWithTimeout(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs = 3500
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text || text.trim().startsWith('<')) return null;
    return JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves a Polish company's official `PKD` business activity via:
 * 1) Direct KRS number (if present in remittance), OR
 * 2) Ministry of Finance VAT White List (`wl-api.mf.gov.pl`) by NIP or 26-digit Polish bank account -> KRS -> `api-krs.ms.gov.pl`.
 */
export async function resolvePolishCompanyPkd(
  tx: OpenDataEnrichmentInput,
  fetchFn: typeof fetch = fetch
): Promise<OpenDataEnrichmentMatch | null> {
  if (tx.creditDebitIndicator !== 'DBIT') return null;

  const combinedText = `${tx.rawCounterparty || ''} ${tx.rawRemittance}`;
  if (isPaymentGatewayName(tx.merchantName) || isPaymentGatewayName(tx.rawCounterparty || '')) {
    return null;
  }

  const { krs: directKrs, nip } = extractKrsOrNipFromText(combinedText);
  const nrb26 = looksLikeBusinessCounterparty(
    tx.merchantName,
    tx.rawCounterparty,
    tx.rawRemittance
  )
    ? extractPolishNrb26(tx.counterpartyAccount)
    : null;

  const cacheKey = directKrs
    ? `krs:${directKrs}`
    : nip
      ? `nip:${nip}`
      : nrb26
        ? `nrb:${nrb26}`
        : null;
  if (!cacheKey) return null;

  if (pkdByIdentifierCache.has(cacheKey)) {
    return pkdByIdentifierCache.get(cacheKey) ?? null;
  }

  let krsNumber = directKrs ?? null;
  let officialName: string | null = null;
  const dateParam = tx.bookingDate || new Date().toISOString().slice(0, 10);

  if (!krsNumber && (nip || nrb26)) {
    const mfUrl = nip
      ? `https://wl-api.mf.gov.pl/api/search/nip/${nip}?date=${dateParam}`
      : `https://wl-api.mf.gov.pl/api/search/bank-account/${nrb26}?date=${dateParam}`;
    const mfData = (await fetchJsonWithTimeout(mfUrl, fetchFn)) as {
      result?: {
        subject?: { name?: string; krs?: string | null };
        subjects?: Array<{ name?: string; krs?: string | null }>;
      };
    } | null;

    const subject =
      mfData?.result?.subject ?? mfData?.result?.subjects?.[0] ?? null;
    if (subject?.krs && /^\d{10}$/.test(subject.krs)) {
      krsNumber = subject.krs;
    }
    if (subject?.name) {
      officialName = subject.name;
    }
  }

  if (!krsNumber) {
    pkdByIdentifierCache.set(cacheKey, null);
    return null;
  }

  const krsUrl = `https://api-krs.ms.gov.pl/api/krs/OdpisAktualny/${krsNumber}?rejestr=P&format=json`;
  const krsData = (await fetchJsonWithTimeout(krsUrl, fetchFn)) as {
    odpis?: {
      dane?: {
        dzial1?: { danePodmiotu?: { nazwa?: string } };
        dzial3?: {
          przedmiotDzialalnosci?: {
            przedmiotPrzewazajacejDzialalnosci?: Array<{
              kodDzial?: string;
              kodKlasa?: string;
              kodPodklasa?: string;
              opis?: string;
            }>;
            przedmiotPozostalejDzialalnosci?: Array<{
              kodDzial?: string;
              kodKlasa?: string;
              kodPodklasa?: string;
              opis?: string;
            }>;
          };
        };
      };
    };
  } | null;

  const dzial3 = krsData?.odpis?.dane?.dzial3?.przedmiotDzialalnosci;
  const primaryPkd =
    dzial3?.przedmiotPrzewazajacejDzialalnosci?.[0] ??
    dzial3?.przedmiotPozostalejDzialalnosci?.[0];

  if (!primaryPkd?.kodDzial) {
    pkdByIdentifierCache.set(cacheKey, null);
    return null;
  }

  const mapped = mapPkdToExpenseCategory(
    primaryPkd.kodDzial,
    primaryPkd.kodKlasa,
    primaryPkd.opis
  );
  if (!mapped) {
    pkdByIdentifierCache.set(cacheKey, null);
    return null;
  }

  const pkdCode = [
    primaryPkd.kodDzial,
    primaryPkd.kodKlasa,
    primaryPkd.kodPodklasa,
  ]
    .filter(Boolean)
    .join('.');

  const rawCompanyName =
    officialName || krsData?.odpis?.dane?.dzial1?.danePodmiotu?.nazwa || tx.merchantName;
  const { merchantName: cleanedOfficial } = cleanPkoRemittanceAndMerchant(
    '',
    rawCompanyName
  );

  const hasGenericFallback =
    !tx.merchantName ||
    tx.merchantName === 'PKO Transaction' ||
    tx.merchantName === 'Unknown Merchant';

  const result: OpenDataEnrichmentMatch = {
    category: mapped.category,
    merchantName: hasGenericFallback ? cleanedOfficial || tx.merchantName : tx.merchantName,
    isRecurring: mapped.isRecurring,
    aiConfidence: 0.91,
    source: 'krs_pkd',
    detailHint: `KRS ${krsNumber} PKD ${pkdCode}: ${primaryPkd.opis || ''}`.trim(),
  };

  pkdByIdentifierCache.set(cacheKey, result);
  return result;
}

function hasMeaningfulNameOverlap(queryMerchant: string, osmName: string): boolean {
  const qTokens = tokenizeMerchantPhrase(foldPolishDiacritics(queryMerchant)).filter(
    (t) => t.length >= 3
  );
  const osmTokens = tokenizeMerchantPhrase(foldPolishDiacritics(osmName)).filter(
    (t) => t.length >= 3
  );
  if (qTokens.length === 0 || osmTokens.length === 0) return false;

  return qTokens.some((qt) =>
    osmTokens.some((ot) => ot === qt || (qt.length >= 4 && ot.startsWith(qt)) || (ot.length >= 4 && qt.startsWith(ot)))
  );
}

let lastNominatimCallMs = 0;

async function waitPoliteNominatimWindow(): Promise<void> {
  const elapsed = Date.now() - lastNominatimCallMs;
  if (elapsed < NOMINATIM_MIN_INTERVAL_MS) {
    await new Promise((resolve) =>
      setTimeout(resolve, NOMINATIM_MIN_INTERVAL_MS - elapsed)
    );
  }
  lastNominatimCallMs = Date.now();
}

/**
 * Queries OpenStreetMap Poland (`nominatim.openstreetmap.org`) using the merchant name + `Miasto:` city
 * from PKO POS card remittances to identify independent local Polish restaurants, bakeries, pharmacies, salons & shops.
 */
export async function resolveOsmPolandPoi(
  tx: OpenDataEnrichmentInput,
  fetchFn: typeof fetch = fetch,
  skipRateDelay = false
): Promise<OpenDataEnrichmentMatch | null> {
  if (tx.creditDebitIndicator !== 'DBIT') return null;
  if (/Przelew\s+na\s+telefon/i.test(tx.rawRemittance)) return null;
  if (
    isPaymentGatewayName(tx.merchantName) ||
    (tx.rawCounterparty ? isPaymentGatewayName(tx.rawCounterparty) : false)
  ) {
    return null;
  }

  const merchantTokens = tokenizeMerchantPhrase(tx.merchantName).filter(
    (t) => t.length >= 3 && !/^\d+$/.test(t)
  );
  if (merchantTokens.length === 0) return null;

  const city = extractPkoCityFromRemittance(tx.rawRemittance);
  const queryMerchant = merchantTokens.slice(0, 4).join(' ');
  const cacheKey = `${foldPolishDiacritics(queryMerchant)}|${foldPolishDiacritics(
    (city || '').toLowerCase()
  )}`;

  if (osmPoiCache.has(cacheKey)) {
    return osmPoiCache.get(cacheKey) ?? null;
  }

  if (!skipRateDelay) {
    await waitPoliteNominatimWindow();
  }

  const params = new URLSearchParams({
    q: city ? `${tx.merchantName} ${city}` : tx.merchantName,
    countrycodes: 'pl',
    format: 'jsonv2',
    limit: '4',
  });
  const url = `https://nominatim.openstreetmap.org/search?${params.toString()}`;
  const data = (await fetchJsonWithTimeout(url, fetchFn)) as Array<{
    category?: string;
    type?: string;
    name?: string;
    display_name?: string;
  }> | null;

  if (!Array.isArray(data) || data.length === 0) {
    osmPoiCache.set(cacheKey, null);
    return null;
  }

  for (const hit of data) {
    if (!hit.category || !hit.type) continue;
    const candidateName = hit.name || hit.display_name?.split(',')[0] || '';
    if (!hasMeaningfulNameOverlap(tx.merchantName, candidateName)) {
      continue;
    }

    const mapped = mapOsmTagToExpenseCategory(hit.category, hit.type);
    if (!mapped) continue;

    const cleanOsmName =
      hit.name && hit.name.trim().length >= 2 && hit.name.trim().length <= 56
        ? hit.name.trim()
        : tx.merchantName;

    const match: OpenDataEnrichmentMatch = {
      category: mapped.category,
      merchantName: cleanOsmName,
      isRecurring: mapped.isRecurring,
      aiConfidence: 0.89,
      source: 'osm_poi',
      detailHint: `OSM Poland POI (${hit.category}=${hit.type}${city ? ` in ${city}` : ''})`,
    };
    osmPoiCache.set(cacheKey, match);
    return match;
  }

  osmPoiCache.set(cacheKey, null);
  return null;
}

/**
 * Runs deduplicated KRS/PKD and OpenStreetMap Poland POI enrichment across unknown transactions
 * before falling back to Gemini AI, capping external lookups per batch so sync stays fast and rate-safe.
 */
export async function enrichUnmatchedTransactionsWithOpenData(
  items: readonly OpenDataEnrichmentInput[],
  fetchFn: typeof fetch = fetch,
  options?: { skipRateDelay?: boolean; maxNetworkLookups?: number }
): Promise<Map<string, OpenDataEnrichmentMatch>> {
  const resultsByTxId = new Map<string, OpenDataEnrichmentMatch>();
  if (items.length === 0) return resultsByTxId;

  const maxLookups = options?.maxNetworkLookups ?? MAX_NETWORK_ENRICHMENTS_PER_RUN;

  // Group items by normalized `(merchantName, city, counterpartyAccount)` so 10 swipes at a local cafe = 1 lookup
  const groups = new Map<string, OpenDataEnrichmentInput[]>();
  for (const item of items) {
    if (item.creditDebitIndicator !== 'DBIT') continue;
    const city = extractPkoCityFromRemittance(item.rawRemittance) || '';
    const sig = `${foldPolishDiacritics(item.merchantName.toLowerCase())}|${foldPolishDiacritics(
      city.toLowerCase()
    )}|${item.counterpartyAccount || ''}`;
    let list = groups.get(sig);
    if (!list) {
      list = [];
      groups.set(sig, list);
    }
    list.push(item);
  }

  let networkLookupsUsed = 0;

  for (const bucket of groups.values()) {
    if (networkLookupsUsed >= maxLookups) break;
    const rep = bucket[0];

    // 1. Try Polish KRS / MF VAT White List PKD resolution if company IBAN / NIP / KRS is present
    const pkdSizeBefore = pkdByIdentifierCache.size;
    const pkdMatch = await resolvePolishCompanyPkd(rep, fetchFn);
    if (pkdByIdentifierCache.size > pkdSizeBefore) {
      networkLookupsUsed++;
    }
    if (pkdMatch) {
      for (const tx of bucket) {
        resultsByTxId.set(tx.id, pkdMatch);
      }
      continue;
    }

    if (networkLookupsUsed >= maxLookups) break;

    // 2. Try OpenStreetMap Poland POI lookup (especially effective when POS card string has `Miasto:` or distinct shop name)
    const osmSizeBefore = osmPoiCache.size;
    const osmMatch = await resolveOsmPolandPoi(
      rep,
      fetchFn,
      Boolean(options?.skipRateDelay)
    );
    if (osmPoiCache.size > osmSizeBefore) {
      networkLookupsUsed++;
    }
    if (osmMatch) {
      for (const tx of bucket) {
        resultsByTxId.set(tx.id, osmMatch);
      }
    }
  }

  return resultsByTxId;
}

export function clearOpenDataCachesForTests(): void {
  pkdByIdentifierCache.clear();
  osmPoiCache.clear();
}
