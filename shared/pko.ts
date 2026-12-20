import {
  addDaysToDateString,
  diffCalendarDays,
  isValidDateString,
  parseDateParts,
} from './dates';
import {
  EXPENSE_CATEGORIES,
  type CreditDebitIndicator,
  type ExpenseCategory,
  type ExpenseDirection,
  type PkoCategoryRule,
  type PkoTransaction,
} from './schemas';

export const CATEGORY_COLORS: Record<ExpenseCategory, string> = {
  Groceries: '#10b981',
  'Dining & Coffee': '#f59e0b',
  'Transport & Fuel': '#38bdf8',
  'Housing & Utilities': '#14b8a6',
  'Subscriptions & Digital': '#06b6d4',
  'Shopping & Gear': '#f97316',
  'Health & Fitness': '#84cc16',
  'Entertainment & Travel': '#3b82f6',
  'Taxes & Fees': '#ef4444',
  'Salary & Income': '#22c55e',
  'Internal / Transfer': '#64748b',
  Other: '#94a3b8',
};

const KNOWN_UPPERCASE_TOKENS = new Set([
  'PKP',
  'PKO',
  'BP',
  'ZUS',
  'US',
  'UPC',
  'KFC',
  'H&M',
  'CCC',
  'RTV',
  'AGD',
  'DOZ',
  'LOT',
  'ZTM',
  'MPK',
  'PGE',
  'BLIK',
  'IKE',
  'IKZE',
  'XTB',
  'HBO',
  'ATM',
  'EUR',
  'USD',
  'PLN',
]);

export const PAYMENT_GATEWAY_RE =
  /(?:^|\s)(paypro|przelewy24|p24\b|payu|krajowy\s+integrator\s+p[łl]atno[śs]ci|tpay|autopay|blue\s*media|dotpay|imoje|ecard|polskie\s+ep[łl]atno[śs]ci|eservice|first\s*data|elavon|worldline|planet\s*pay)(?:\s|\.|$)/i;

const POLISH_LEGAL_BRAND_ALIASES: Array<{ pattern: RegExp; cleanName: string }> = [
  { pattern: /\bjeronimo\s+martins\s+drogerie\b/i, cleanName: 'Hebe' },
  { pattern: /\b(?:jeronimo\s+martins|jmp\s+s\.?a\.?)\b/i, cleanName: 'Biedronka' },
  { pattern: /\bterg\s+s\.?a\.?\b/i, cleanName: 'Media Expert' },
  { pattern: /\beuro-net\b/i, cleanName: 'RTV Euro AGD' },
  { pattern: /\botcf\s+s\.?a\.?\b/i, cleanName: '4F' },
  { pattern: /\bcity-nav\b/i, cleanName: 'Jakdojade' },
  { pattern: /\bastarium\b/i, cleanName: 'Koleo' },
  { pattern: /\bsky-?cash\s+poland\b/i, cleanName: 'SkyCash' },
  { pattern: /\bmobile\s+traffic\s+data\b/i, cleanName: 'moBILET' },
  { pattern: /\bbenefit\s+systems\b/i, cleanName: 'MultiSport' },
  { pattern: /\bamrest\b/i, cleanName: 'AmRest' },
  { pattern: /\bsfinks\s+polska\b/i, cleanName: 'Sphinx' },
  { pattern: /\btakeaway\.com\b/i, cleanName: 'Pyszne.pl' },
  { pattern: /\brestaurant\s+partner\s+polska\b/i, cleanName: 'Glovo' },
  { pattern: /\blagardere\s+travel\s+retail\b/i, cleanName: 'InMedio / Relay' },
  { pattern: /\bp4\s+sp\.?\s*z\s*o\.?\s*o\.?\b/i, cleanName: 'Play' },
  { pattern: /\bpolkomtel\b/i, cleanName: 'Plus' },
  { pattern: /\blpp\s+s\.?a\.?\b/i, cleanName: 'LPP (Reserved / Sinsay)' },
  { pattern: /\bagata\s+s\.?a\.?\b/i, cleanName: 'Agata Meble' },
  { pattern: /\bebilet\s+polska\b/i, cleanName: 'eBilet' },
  { pattern: /\blidl\s+sp\b/i, cleanName: 'Lidl' },
  { pattern: /\bkaufland\s+polska\b/i, cleanName: 'Kaufland' },
  { pattern: /\brossmann\s+sdp\b/i, cleanName: 'Rossmann' },
];

export function isPaymentGatewayName(text: string): boolean {
  return PAYMENT_GATEWAY_RE.test(text.trim());
}

function toCleanTitleCase(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return 'Unknown Merchant';

  const hasUpper = /[A-ZĄĆĘŁŃÓŚŹŻ]/.test(collapsed);
  const hasLower = /[a-ząćęłńóśźż]/.test(collapsed);
  if (hasUpper && hasLower) {
    return collapsed;
  }

  return collapsed
    .split(' ')
    .map((word) => {
      const upper = word.toUpperCase();
      if (KNOWN_UPPERCASE_TOKENS.has(upper)) return upper;
      if (word.length <= 1) return upper;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

function stripGatewayPrefix(text: string): string {
  // Turn "PAYU*ALLEGRO.PL" or "P24-JAKDOJADE" or "SUMUP *COFFEE BAR" into the underlying merchant
  return text
    .replace(
      /^(?:payu|paypro|przelewy24|p24|tpay|autopay|bluemedia|dotpay|sumup|zettle|izettle|stripe|sq)\s*[*_-]\s*/i,
      ''
    )
    .trim();
}

function stripPkoBoilerplate(input: string): string {
  let s = input;

  // Strip PKO card mask suffixes and original currency trailers
  s = s.replace(/Kwota w walucie oryginalnej.*$/i, ' ');
  s = s.replace(/Kurs przewalutowania.*$/i, ' ');
  s = s.replace(/Nr karty\s*:?\s*[0-9xX*\s-]{4,22}/gi, ' ');
  s = s.replace(/Karta\s*:?\s*[0-9xX*\s-]{4,22}/gi, ' ');
  s = s.replace(/\b\d{4,6}[xX*]{2,10}\d{2,4}\b/g, ' ');

  // Strip PKO payment method boilerplate phrases
  s = s.replace(/Tytuł\s*:\s*/gi, ' ');
  s = s.replace(/Tytul\s*:\s*/gi, ' ');
  s = s.replace(/Płatność\s+web\s*-\s*kod\s+mobilny/gi, ' ');
  s = s.replace(/Platnosc\s+web\s*-\s*kod\s+mobilny/gi, ' ');
  s = s.replace(/(?:Zakup|Płatność|Platnosc)\s+przy\s+u[żz]yciu\s+(?:kodu\s+mobilnego|telefonu|karty)/gi, ' ');
  s = s.replace(/Przelew\s+na\s+telefon\s+przychodz[ąa]cy\s*(?:zewn[ęe]trzny|wewn[ęe]trzny)?/gi, ' ');
  s = s.replace(/Przelew\s+na\s+telefon\s+wychodz[ąa]cy/gi, ' ');
  s = s.replace(/Płatność\s+kartą/gi, ' ');
  s = s.replace(/Platnosc\s+karta/gi, ' ');
  s = s.replace(/Płatność\s+zbliżeniowa(?:\s+(?:telefonem|kartą|mobilna))?/gi, ' ');
  s = s.replace(/Platnosc\s+zblizeniowa(?:\s+(?:telefonem|karta|mobilna))?/gi, ' ');
  s = s.replace(/Płatność\s+mobilna/gi, ' ');
  s = s.replace(/Platnosc\s+mobilna/gi, ' ');
  s = s.replace(/(?:-\s*)?\bkod\s+mobilny\b/gi, ' ');
  s = s.replace(/(?:-\s*)?\burz[ąa]dzenie\s+mobilne\b/gi, ' ');
  s = s.replace(/\b(?:Apple\s*Pay|Google\s*Pay|Garmin\s*Pay|Samsung\s*Pay|Xiaomi\s*Pay|Visa\s+Mobile)\b/gi, ' ');
  s = s.replace(/Płatność\s+BLIK/gi, ' ');
  s = s.replace(/Platnosc\s+BLIK/gi, ' ');
  s = s.replace(/Wypłata\s+z\s+bankomatu/gi, 'ATM Withdrawal ');
  s = s.replace(/Wyplata\s+z\s+bankomatu/gi, 'ATM Withdrawal ');

  // Strip PKO location segments ("Lokalizacja: Kraj: POLSKA Miasto: WARSZAWA Adres:")
  s = s.replace(
    /Lokalizacja\s*:\s*(?:Kraj\s*:\s*\S+\s*)?(?:Miasto\s*:\s*[^:\n]+?\s+)?Adres\s*:\s*/gi,
    ' '
  );
  s = s.replace(/Lokalizacja\s*:\s*/gi, ' ');
  s = s.replace(/Kraj\s*:\s*(?:POLSKA|PL|[A-Z]{2,20})\b/gi, ' ');
  s = s.replace(/Miasto\s*:\s*[^\s,;]+/gi, ' ');
  s = s.replace(/Adres\s*:\s*/gi, ' ');

  // Strip standalone dates, timestamps, and long PKO numeric settlement codes
  s = s.replace(/\b\d{2}[./-]\d{2}[./-]\d{4}\b/g, ' ');
  s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
  s = s.replace(/\b\d{2}:\d{2}(?::\d{2})?\b/g, ' ');
  s = s.replace(/\b[A-Z0-9]{2,4}-\d{6,}\b/gi, ' ');
  s = s.replace(/\b\d{6,}\b/g, ' ');

  // Strip leading/trailing punctuation artifacts
  s = s.replace(/^[\s,.;:/\-_*#|]+|[\s,.;:/\-_*#|]+$/g, '');
  s = s.replace(/\s{2,}/g, ' ').trim();

  return stripGatewayPrefix(s);
}

/**
 * Extracts a clean fallback merchantName and cleaned remittance summary
 * from Polish PKO Bank Polski raw remittance and counterparty strings.
 * Look through payment gateways (PayPro/Przelewy24, PayU, Tpay, Autopay) into the underlying store when available.
 */
export function cleanPkoRemittanceAndMerchant(
  rawRemittance: string,
  rawCounterparty?: string | null
): { merchantName: string; cleanedRemittance: string } {
  const remittance = (rawRemittance || '').replace(/\s+/g, ' ').trim();
  const counterparty = (rawCounterparty || '').replace(/\s+/g, ' ').trim();

  // Check well-known Polish corporate legal names across both counterparty & remittance
  const combinedRaw = `${counterparty} ${remittance}`;
  for (const alias of POLISH_LEGAL_BRAND_ALIASES) {
    if (alias.pattern.test(combinedRaw)) {
      return {
        merchantName: alias.cleanName,
        cleanedRemittance: stripPkoBoilerplate(remittance) || remittance,
      };
    }
  }

  let posAddressMerchant = '';
  const adresMatch =
    /Adres\s*:\s*(.+?)(?=\s+(?:Tytuł|Tytul|Data|Nr karty|Kwota|Kurs|Numer)\s*:|$)/i.exec(
      remittance
    );
  if (adresMatch && adresMatch[1]) {
    posAddressMerchant = stripPkoBoilerplate(adresMatch[1]);
  }

  const cleanedRemittance = stripPkoBoilerplate(remittance);
  const cleanedCounterparty = stripPkoBoilerplate(counterparty);

  const counterpartyIsGenericBank =
    !counterparty ||
    !cleanedCounterparty ||
    /^(?:PKO\s+BANK\s+POLSKI|PKO\s+BP|BANK\s+PKO|MOBILE|BLIK|KARTA)$/i.test(counterparty) ||
    /^(?:PKO\s+BANK\s+POLSKI|PKO\s+BP|BANK\s+PKO|MOBILE|BLIK|KARTA)$/i.test(cleanedCounterparty);

  const counterpartyIsGateway = isPaymentGatewayName(counterparty);

  let chosen = '';
  if (counterpartyIsGateway) {
    // Prefer real merchant extracted from Adres: or Tytuł: if meaningful letters remain
    const nonGatewayCandidate =
      posAddressMerchant && !isPaymentGatewayName(posAddressMerchant) && /[a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ]{3,}/.test(posAddressMerchant)
        ? posAddressMerchant
        : cleanedRemittance && !isPaymentGatewayName(cleanedRemittance) && /[a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ]{3,}/.test(cleanedRemittance)
          ? cleanedRemittance
          : '';
    chosen = nonGatewayCandidate || cleanedCounterparty || counterparty;
  } else if (!counterpartyIsGenericBank && cleanedCounterparty.length >= 2) {
    chosen = cleanedCounterparty;
  } else if (posAddressMerchant.length >= 2) {
    chosen = posAddressMerchant;
  } else if (cleanedRemittance.length >= 2) {
    chosen = cleanedRemittance;
  } else if (counterparty) {
    chosen = counterparty;
  } else {
    chosen = 'PKO Transaction';
  }

  chosen = stripGatewayPrefix(chosen)
    .replace(/\s+(?:NR|SKLEP|PUNKT|STACJA|TERMINAL|FILIA|ODDZIAL)\s*#?\d+[A-Z0-9-]*$/i, '')
    .replace(
      /\s+(?:(?:SPÓŁKA|SPOLKA)\s+Z\s+OGRANICZON[ĄA]\s+ODPOWIEDZIALNO[ŚS]CI[ĄA](?:\s+SP\.?\s*K\.?)?|(?:SPÓŁKA|SPOLKA)\s+(?:AKCYJNA|KOMANDYTOWA|KOMANDYTOWO-AKCYJNA|JAWNA)|SP\.?\s*Z\s*O\.?\s*O\.?(?:\s+SP\.?\s*K\.?)?|S\.?\s*A\.?|SP\.?\s*K\.?|SP\.?\s*J\.?)$/i,
      ''
    )
    .replace(/\s+(?:[A-Z]\d{3,}|\d{4,})$/i, '')
    .trim();

  if (chosen.length > 64) {
    chosen = chosen.slice(0, 64).trim();
  }

  return {
    merchantName: toCleanTitleCase(chosen || 'PKO Transaction'),
    cleanedRemittance: cleanedRemittance || remittance,
  };
}

function parsePolishOrIsoDateToken(token: string): string | null {
  const trimmed = token.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return isValidDateString(trimmed) ? trimmed : null;
  }
  const dmy = /^(\d{2})[./-](\d{2})[./-](\d{4})$/.exec(trimmed);
  if (dmy) {
    const candidate = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    return isValidDateString(candidate) ? candidate : null;
  }
  return null;
}

const PKO_CARD_OR_EXECUTION_DATE_PATTERNS: readonly RegExp[] = [
  /(?:Data\s+(?:i\s+czas\s+)?(?:transakcji|operacji|wykonania(?:\s+operacji)?)|Czas\s+wykonania)\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{2}[./-]\d{2}[./-]\d{4})\b/i,
  /(?:Płatność\s+kartą|Platnosc\s+karta|Płatność\s+zbliżeniowa|Platnosc\s+zblizeniowa|Wypłata\s+z\s+bankomatu|Wyplata\s+z\s+bankomatu|Płatność\s+BLIK|Platnosc\s+BLIK|Płatność\s+web\s*-\s*kod\s+mobilny|Platnosc\s+web\s*-\s*kod\s+mobilny|Zakup\s+przy\s+u[żz]yciu\s+kodu\s+mobilnego)\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{2}[./-]\d{2}[./-]\d{4})\b/i,
];

/**
 * Extracts an explicit card-swipe / ATM / BLIK execution date (`'YYYY-MM-DD'`) from a PKO BP
 * remittance string when it strictly precedes `bookingDate` by 1..30 days.
 * Never matches arbitrary invoice dates (`"Faktura z dnia 01.12.2026"`).
 */
export function extractPkoExecutionDateFromRemittance(
  rawRemittance: string | null | undefined,
  bookingDate: string
): string | null {
  if (!rawRemittance || !isValidDateString(bookingDate)) return null;

  for (const pattern of PKO_CARD_OR_EXECUTION_DATE_PATTERNS) {
    const match = pattern.exec(rawRemittance);
    if (!match?.[1]) continue;
    const parsed = parsePolishOrIsoDateToken(match[1]);
    if (!parsed) continue;
    const lagDays = diffCalendarDays(parsed, bookingDate);
    if (lagDays >= 1 && lagDays <= 30) {
      return parsed;
    }
  }

  return null;
}

/**
 * Returns the actual earlier purchase/operation date (`'YYYY-MM-DD'`) when a PKO transaction
 * settled 1..30 days after the purchase (e.g. a card hold unblocking 2 days later),
 * or `null` when purchase date and booking date are the same day.
 */
export function resolveEarlierPurchaseDate(
  tx: Pick<PkoTransaction, 'bookingDate' | 'valueDate' | 'rawRemittance'>
): string | null {
  if (!isValidDateString(tx.bookingDate)) return null;

  // 1. Prefer explicit card/execution date in PKO remittance (works retroactively even if stored valueDate === bookingDate)
  const fromRemittance = extractPkoExecutionDateFromRemittance(tx.rawRemittance, tx.bookingDate);
  if (fromRemittance) return fromRemittance;

  // 2. Fall back to stored valueDate / transaction_date when strictly 1..30 days earlier than bookingDate
  if (tx.valueDate && isValidDateString(tx.valueDate)) {
    const lagDays = diffCalendarDays(tx.valueDate, tx.bookingDate);
    if (lagDays >= 1 && lagDays <= 30) {
      return tx.valueDate;
    }
  }

  return null;
}

/**
 * Matches a transaction against user-defined substring rules (`pko_category_rules`).
 * Longest (most specific) matchPattern takes precedence on ties.
 */
export function matchUserCategoryRule(
  tx: {
    merchantName: string;
    rawCounterparty?: string | null;
    rawRemittance: string;
  },
  rules: readonly PkoCategoryRule[]
): PkoCategoryRule | null {
  if (rules.length === 0) return null;

  const haystack = [tx.merchantName, tx.rawCounterparty ?? '', tx.rawRemittance]
    .join(' | ')
    .toLowerCase();

  const sorted = [...rules].sort(
    (a, b) => b.matchPattern.trim().length - a.matchPattern.trim().length
  );

  for (const rule of sorted) {
    const pattern = rule.matchPattern.trim().toLowerCase();
    if (!pattern) continue;
    if (haystack.includes(pattern)) {
      return rule;
    }
  }

  return null;
}

/**
 * Resolves a matched user rule safely against the transaction's bank indicator (`DBIT` vs `CRDT`)
 * so an outgoing purchase (`DBIT`) can never be turned into `'offset'`/`'income'`, and an incoming
 * store refund (`CRDT`) matching a spending-category rule nets cleanly as `'offset'` instead of `'expense'`.
 */
export function resolveRuleApplicationForIndicator(
  rule: Pick<PkoCategoryRule, 'category' | 'direction' | 'isExcluded'>,
  indicator: CreditDebitIndicator
): {
  category: ExpenseCategory;
  direction: ExpenseDirection;
  isExcluded: boolean;
} {
  if (
    rule.category === 'Internal / Transfer' ||
    rule.direction === 'transfer' ||
    rule.isExcluded === true
  ) {
    return {
      category: rule.category,
      direction:
        rule.direction === 'transfer' || rule.category === 'Internal / Transfer'
          ? 'transfer'
          : indicator === 'CRDT'
            ? 'income'
            : 'expense',
      isExcluded: true,
    };
  }

  if (indicator === 'DBIT') {
    const safeCat: ExpenseCategory =
      rule.category === 'Salary & Income' ? 'Other' : rule.category;
    return {
      category: safeCat,
      direction: 'expense',
      isExcluded: Boolean(rule.isExcluded ?? false),
    };
  }

  // Incoming credit (CRDT)
  if (rule.category === 'Salary & Income' || rule.direction === 'income') {
    return {
      category: rule.category,
      direction: 'income',
      isExcluded: Boolean(rule.isExcluded ?? false),
    };
  }

  if (rule.direction === 'offset' || rule.category !== 'Other') {
    return {
      category: rule.category,
      direction: 'offset',
      isExcluded: Boolean(rule.isExcluded ?? false),
    };
  }

  return {
    category: 'Other',
    direction: 'income',
    isExcluded: Boolean(rule.isExcluded ?? false),
  };
}

/**
 * Returns true if a transaction has not been verified by the user (`!isManualOverride`)
 * and either fell into `'Other'` or had low AI confidence (`< 0.55`).
 */
export function isTransactionNeedsReview(
  tx: Pick<PkoTransaction, 'category' | 'isManualOverride' | 'isExcluded' | 'aiConfidence'>
): boolean {
  if (tx.isManualOverride) return false;
  if (tx.isExcluded) return false;
  if (tx.category === 'Other') return true;
  if (tx.aiConfidence !== null && tx.aiConfidence < 0.55) return true;
  return false;
}

export interface MerchantTriageGroup {
  groupKey: string;
  merchantName: string;
  creditDebitIndicator: CreditDebitIndicator;
  transactions: PkoTransaction[];
  txCount: number;
  unverifiedCount: number;
  needsReviewCount: number;
  totalAmountPln: number;
  dominantCategory: ExpenseCategory;
  dominantDirection: ExpenseDirection;
  dominantExcluded: boolean;
  hasMixedCategories: boolean;
  isPaymentGateway: boolean;
  sampleRemittance: string;
  latestBookingDate: string;
}

/**
 * Groups transactions by normalized `(merchantName, DBIT/CRDT)` so the user can review,
 * confirm, or re-categorize 30+ repeating purchases in a single click.
 */
export function groupTransactionsByMerchant(
  transactions: readonly PkoTransaction[]
): MerchantTriageGroup[] {
  const map = new Map<string, PkoTransaction[]>();

  for (const tx of transactions) {
    const normMerchant = tx.merchantName.trim().toLowerCase() || 'unknown';
    const key = `${tx.creditDebitIndicator}:${normMerchant}`;
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(tx);
  }

  const groups: MerchantTriageGroup[] = [];

  for (const [groupKey, list] of map.entries()) {
    const first = list[0];
    let totalAmountPln = 0;
    let unverifiedCount = 0;
    let needsReviewCount = 0;
    let latestBookingDate = first.bookingDate;
    let sampleRemittance = first.rawRemittance;

    const categoryCounts = new Map<string, number>();
    const modeCounts = new Map<string, { direction: ExpenseDirection; isExcluded: boolean; count: number }>();

    for (const tx of list) {
      totalAmountPln += Math.abs(tx.amount);
      if (!tx.isManualOverride) unverifiedCount++;
      if (isTransactionNeedsReview(tx)) needsReviewCount++;
      if (tx.bookingDate > latestBookingDate) latestBookingDate = tx.bookingDate;
      if (!sampleRemittance && tx.rawRemittance) sampleRemittance = tx.rawRemittance;

      categoryCounts.set(tx.category, (categoryCounts.get(tx.category) ?? 0) + 1);
      const modeKey = `${tx.direction}|${tx.isExcluded}`;
      const prevMode = modeCounts.get(modeKey);
      modeCounts.set(modeKey, {
        direction: tx.direction,
        isExcluded: tx.isExcluded,
        count: (prevMode?.count ?? 0) + 1,
      });
    }

    let dominantCategory: ExpenseCategory = first.category;
    let bestCatCount = -1;
    for (const [cat, cnt] of categoryCounts.entries()) {
      if (cnt > bestCatCount) {
        bestCatCount = cnt;
        dominantCategory = cat as ExpenseCategory;
      }
    }

    let dominantDirection: ExpenseDirection = first.direction;
    let dominantExcluded = first.isExcluded;
    let bestModeCount = -1;
    for (const entry of modeCounts.values()) {
      if (entry.count > bestModeCount) {
        bestModeCount = entry.count;
        dominantDirection = entry.direction;
        dominantExcluded = entry.isExcluded;
      }
    }

    const gatewayCheck =
      isPaymentGatewayName(first.merchantName) ||
      (first.rawCounterparty ? isPaymentGatewayName(first.rawCounterparty) && isPaymentGatewayName(first.merchantName) : false);

    groups.push({
      groupKey,
      merchantName: first.merchantName,
      creditDebitIndicator: first.creditDebitIndicator,
      transactions: list,
      txCount: list.length,
      unverifiedCount,
      needsReviewCount,
      totalAmountPln: Number(totalAmountPln.toFixed(2)),
      dominantCategory,
      dominantDirection,
      dominantExcluded,
      hasMixedCategories: categoryCounts.size > 1,
      isPaymentGateway: gatewayCheck,
      sampleRemittance,
      latestBookingDate,
    });
  }

  return groups.sort(
    (a, b) =>
      b.needsReviewCount - a.needsReviewCount ||
      b.unverifiedCount - a.unverifiedCount ||
      b.txCount - a.txCount ||
      b.totalAmountPln - a.totalAmountPln
  );
}

export type ExpenseTimelineMode =
  | 'month'
  | 'quarter'
  | 'year'
  | 'ytd'
  | 'all'
  | 'custom';

export type ExpenseTimelineGranularity = 'month' | 'quarter' | 'year';

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface ExpenseMonthOption {
  key: string; // 'YYYY-MM'
  year: string; // 'YYYY'
  month: number; // 1..12
  label: string; // 'Dec 2026'
  shortLabel: string; // "Dec '26"
  monthOnlyLabel: string; // 'Dec'
  txCount: number;
}

export interface ExpenseQuarterOption {
  key: string; // 'YYYY-Q1'..'YYYY-Q4'
  year: string; // 'YYYY'
  quarter: 1 | 2 | 3 | 4;
  label: string; // 'Q4 2026'
  shortLabel: string; // "Q4 '26"
  quarterOnlyLabel: string; // 'Q4'
  txCount: number;
}

export interface ExpenseYearOption {
  key: string; // 'YYYY'
  label: string; // '2026'
  txCount: number;
}

export interface AvailableExpensePeriods {
  months: ExpenseMonthOption[];
  quarters: ExpenseQuarterOption[];
  years: ExpenseYearOption[];
  minDate: string | null;
  maxDate: string | null;
}

export interface ExpensePeriodWindow {
  mode: ExpenseTimelineMode;
  activeKey: string | null;
  activeLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  daysInPeriod: number;
  prevDateFrom: string | null;
  prevDateTo: string | null;
}

function lastDayOfMonth(year: number, month: number): string {
  const probe = new Date(Date.UTC(year, month, 0, 12, 0, 0));
  const y = String(probe.getUTCFullYear()).padStart(4, '0');
  const m = String(probe.getUTCMonth() + 1).padStart(2, '0');
  const d = String(probe.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatMonthLabels(yearStr: string, month: number) {
  const mName = SHORT_MONTH_NAMES[month - 1] ?? 'Jan';
  const shortYear = yearStr.slice(-2);
  return {
    label: `${mName} ${yearStr}`,
    shortLabel: `${mName} '${shortYear}`,
    monthOnlyLabel: mName,
  };
}

function formatQuarterLabels(yearStr: string, quarter: 1 | 2 | 3 | 4) {
  const shortYear = yearStr.slice(-2);
  return {
    label: `Q${quarter} ${yearStr}`,
    shortLabel: `Q${quarter} '${shortYear}`,
    quarterOnlyLabel: `Q${quarter}`,
  };
}

/**
 * Scans transactions and returns ONLY the calendar months, quarters, and years
 * that actually contain transaction data, sorted chronologically ascending.
 */
export function extractAvailableExpensePeriods(
  allTransactions: readonly Pick<PkoTransaction, 'bookingDate'>[]
): AvailableExpensePeriods {
  const monthCounts = new Map<string, number>();
  const quarterCounts = new Map<string, number>();
  const yearCounts = new Map<string, number>();

  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const tx of allTransactions) {
    const d = tx.bookingDate;
    if (!isValidDateString(d)) continue;
    if (minDate === null || d < minDate) minDate = d;
    if (maxDate === null || d > maxDate) maxDate = d;

    const yearStr = d.slice(0, 4);
    const monthNum = Number(d.slice(5, 7));
    const monthKey = d.slice(0, 7);
    const quarterNum = (Math.floor((monthNum - 1) / 3) + 1) as 1 | 2 | 3 | 4;
    const quarterKey = `${yearStr}-Q${quarterNum}`;

    monthCounts.set(monthKey, (monthCounts.get(monthKey) ?? 0) + 1);
    quarterCounts.set(quarterKey, (quarterCounts.get(quarterKey) ?? 0) + 1);
    yearCounts.set(yearStr, (yearCounts.get(yearStr) ?? 0) + 1);
  }

  const months: ExpenseMonthOption[] = Array.from(monthCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, txCount]) => {
      const year = key.slice(0, 4);
      const month = Number(key.slice(5, 7));
      return {
        key,
        year,
        month,
        ...formatMonthLabels(year, month),
        txCount,
      };
    });

  const quarters: ExpenseQuarterOption[] = Array.from(quarterCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, txCount]) => {
      const year = key.slice(0, 4);
      const quarter = Number(key.slice(6, 7)) as 1 | 2 | 3 | 4;
      return {
        key,
        year,
        quarter,
        ...formatQuarterLabels(year, quarter),
        txCount,
      };
    });

  const years: ExpenseYearOption[] = Array.from(yearCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, txCount]) => ({
      key,
      label: key,
      txCount,
    }));

  return {
    months,
    quarters,
    years,
    minDate,
    maxDate,
  };
}

function maxDateInWindow(
  allTransactions: readonly Pick<PkoTransaction, 'bookingDate'>[],
  from: string,
  to: string
): string | null {
  let max: string | null = null;
  for (const tx of allTransactions) {
    if (tx.bookingDate >= from && tx.bookingDate <= to) {
      if (max === null || tx.bookingDate > max) max = tx.bookingDate;
    }
  }
  return max;
}

/**
 * Computes the active date window, effective burn-rate day count, and calendar-aligned
 * prior comparison window for `Month`, `Quarter`, `Year`, `YTD`, `All`, or `Custom`.
 */
export function computeExpenseTimelineWindow(
  mode: ExpenseTimelineMode,
  selectedKey: string | null,
  todayStr: string,
  allTransactions: readonly Pick<PkoTransaction, 'bookingDate'>[],
  customFrom?: string | null,
  customTo?: string | null
): ExpensePeriodWindow {
  const { year: todayYear, month: todayMonth } = parseDateParts(todayStr);
  const todayYearStr = String(todayYear).padStart(4, '0');
  const available = extractAvailableExpensePeriods(allTransactions);

  if (mode === 'all') {
    if (!available.minDate || !available.maxDate) {
      return {
        mode,
        activeKey: null,
        activeLabel: 'All History',
        dateFrom: null,
        dateTo: null,
        daysInPeriod: 1,
        prevDateFrom: null,
        prevDateTo: null,
      };
    }
    const days = Math.max(1, diffCalendarDays(available.minDate, available.maxDate) + 1);
    return {
      mode,
      activeKey: 'all',
      activeLabel: 'All History',
      dateFrom: available.minDate,
      dateTo: available.maxDate,
      daysInPeriod: days,
      prevDateFrom: null,
      prevDateTo: null,
    };
  }

  if (mode === 'month') {
    const fallbackMonthKey = `${todayYearStr}-${String(todayMonth).padStart(2, '0')}`;
    const validOption =
      (selectedKey
        ? available.months.find((m) => m.key === selectedKey)
        : undefined) ?? available.months[available.months.length - 1];

    const activeKey = validOption?.key ?? fallbackMonthKey;
    const y = Number(activeKey.slice(0, 4));
    const m = Number(activeKey.slice(5, 7));
    const yStr = String(y).padStart(4, '0');
    const mStr = String(m).padStart(2, '0');

    const monthStart = `${yStr}-${mStr}-01`;
    const monthEndFull = lastDayOfMonth(y, m);
    const isCurrentInProgress = todayStr >= monthStart && todayStr < monthEndFull;
    const latestTx = maxDateInWindow(allTransactions, monthStart, monthEndFull);
    const dateTo = isCurrentInProgress
      ? latestTx && latestTx > todayStr
        ? latestTx
        : todayStr
      : monthEndFull;

    const prevY = m === 1 ? y - 1 : y;
    const prevM = m === 1 ? 12 : m - 1;
    const prevStart = `${String(prevY).padStart(4, '0')}-${String(prevM).padStart(2, '0')}-01`;
    const prevEndFull = lastDayOfMonth(prevY, prevM);
    const prevDateTo = isCurrentInProgress
      ? (() => {
          const elapsed = diffCalendarDays(monthStart, dateTo);
          const paced = addDaysToDateString(prevStart, elapsed);
          return paced < prevEndFull ? paced : prevEndFull;
        })()
      : prevEndFull;

    const burnStart =
      available.minDate && available.minDate > monthStart && available.minDate <= dateTo
        ? available.minDate
        : monthStart;

    return {
      mode,
      activeKey,
      activeLabel: validOption?.label ?? formatMonthLabels(yStr, m).label,
      dateFrom: monthStart,
      dateTo,
      daysInPeriod: Math.max(1, diffCalendarDays(burnStart, dateTo) + 1),
      prevDateFrom: prevStart,
      prevDateTo,
    };
  }

  if (mode === 'quarter') {
    const todayQ = (Math.floor((todayMonth - 1) / 3) + 1) as 1 | 2 | 3 | 4;
    const fallbackQKey = `${todayYearStr}-Q${todayQ}`;
    const validOption =
      (selectedKey
        ? available.quarters.find((q) => q.key === selectedKey)
        : undefined) ?? available.quarters[available.quarters.length - 1];

    const activeKey = validOption?.key ?? fallbackQKey;
    const y = Number(activeKey.slice(0, 4));
    const q = Number(activeKey.slice(6, 7)) as 1 | 2 | 3 | 4;
    const yStr = String(y).padStart(4, '0');

    const startMonth = (q - 1) * 3 + 1;
    const endMonth = q * 3;
    const qStart = `${yStr}-${String(startMonth).padStart(2, '0')}-01`;
    const qEndFull = lastDayOfMonth(y, endMonth);
    const isCurrentInProgress = todayStr >= qStart && todayStr < qEndFull;
    const latestTx = maxDateInWindow(allTransactions, qStart, qEndFull);
    const dateTo = isCurrentInProgress
      ? latestTx && latestTx > todayStr
        ? latestTx
        : todayStr
      : qEndFull;

    const prevQ = (q === 1 ? 4 : q - 1) as 1 | 2 | 3 | 4;
    const prevY = q === 1 ? y - 1 : y;
    const prevStartMonth = (prevQ - 1) * 3 + 1;
    const prevEndMonth = prevQ * 3;
    const prevStart = `${String(prevY).padStart(4, '0')}-${String(prevStartMonth).padStart(2, '0')}-01`;
    const prevEndFull = lastDayOfMonth(prevY, prevEndMonth);
    const prevDateTo = isCurrentInProgress
      ? (() => {
          const elapsed = diffCalendarDays(qStart, dateTo);
          const paced = addDaysToDateString(prevStart, elapsed);
          return paced < prevEndFull ? paced : prevEndFull;
        })()
      : prevEndFull;

    const burnStart =
      available.minDate && available.minDate > qStart && available.minDate <= dateTo
        ? available.minDate
        : qStart;

    return {
      mode,
      activeKey,
      activeLabel: validOption?.label ?? formatQuarterLabels(yStr, q).label,
      dateFrom: qStart,
      dateTo,
      daysInPeriod: Math.max(1, diffCalendarDays(burnStart, dateTo) + 1),
      prevDateFrom: prevStart,
      prevDateTo,
    };
  }

  if (mode === 'year') {
    const validOption =
      (selectedKey
        ? available.years.find((yr) => yr.key === selectedKey)
        : undefined) ?? available.years[available.years.length - 1];

    const activeKey = validOption?.key ?? todayYearStr;
    const y = Number(activeKey);
    const yStart = `${activeKey}-01-01`;
    const yEndFull = `${activeKey}-12-31`;
    const isCurrentInProgress = todayStr >= yStart && todayStr < yEndFull;
    const latestTx = maxDateInWindow(allTransactions, yStart, yEndFull);
    const dateTo = isCurrentInProgress
      ? latestTx && latestTx > todayStr
        ? latestTx
        : todayStr
      : yEndFull;

    const prevYStr = String(y - 1).padStart(4, '0');
    const prevStart = `${prevYStr}-01-01`;
    const prevEndFull = `${prevYStr}-12-31`;
    const prevDateTo = isCurrentInProgress
      ? (() => {
          const elapsed = diffCalendarDays(yStart, dateTo);
          const paced = addDaysToDateString(prevStart, elapsed);
          return paced < prevEndFull ? paced : prevEndFull;
        })()
      : prevEndFull;

    const burnStart =
      available.minDate && available.minDate > yStart && available.minDate <= dateTo
        ? available.minDate
        : yStart;

    return {
      mode,
      activeKey,
      activeLabel: activeKey,
      dateFrom: yStart,
      dateTo,
      daysInPeriod: Math.max(1, diffCalendarDays(burnStart, dateTo) + 1),
      prevDateFrom: prevStart,
      prevDateTo,
    };
  }

  if (mode === 'ytd') {
    // Prefer current Warsaw year if it has data; otherwise fall back to latest year that actually has data
    const hasTodayYearData = available.years.some((yr) => yr.key === todayYearStr);
    const targetYearStr =
      hasTodayYearData || available.years.length === 0
        ? todayYearStr
        : available.years[available.years.length - 1].key;

    const y = Number(targetYearStr);
    const yStart = `${targetYearStr}-01-01`;
    const yEndFull = `${targetYearStr}-12-31`;
    const latestTx = maxDateInWindow(allTransactions, yStart, yEndFull);
    const dateTo =
      targetYearStr === todayYearStr
        ? latestTx && latestTx > todayStr
          ? latestTx
          : todayStr
        : latestTx ?? yEndFull;

    const elapsed = Math.max(0, diffCalendarDays(yStart, dateTo));
    const prevYStr = String(y - 1).padStart(4, '0');
    const prevStart = `${prevYStr}-01-01`;
    const prevEndFull = `${prevYStr}-12-31`;
    const pacedPrev = addDaysToDateString(prevStart, elapsed);
    const prevDateTo = pacedPrev < prevEndFull ? pacedPrev : prevEndFull;

    const burnStart =
      available.minDate && available.minDate > yStart && available.minDate <= dateTo
        ? available.minDate
        : yStart;

    return {
      mode,
      activeKey: `${targetYearStr}-YTD`,
      activeLabel: `${targetYearStr} YTD`,
      dateFrom: yStart,
      dateTo,
      daysInPeriod: Math.max(1, diffCalendarDays(burnStart, dateTo) + 1),
      prevDateFrom: prevStart,
      prevDateTo,
    };
  }

  // Custom range
  const validFrom =
    customFrom && isValidDateString(customFrom)
      ? customFrom
      : addDaysToDateString(todayStr, -29);
  const validTo = customTo && isValidDateString(customTo) ? customTo : todayStr;
  const dateFrom = validFrom <= validTo ? validFrom : validTo;
  const dateTo = validFrom <= validTo ? validTo : validFrom;

  const daysInPeriod = Math.max(1, diffCalendarDays(dateFrom, dateTo) + 1);
  const prevDateTo = addDaysToDateString(dateFrom, -1);
  const prevDateFrom = addDaysToDateString(prevDateTo, -(daysInPeriod - 1));

  return {
    mode,
    activeKey: 'custom',
    activeLabel: `${dateFrom} → ${dateTo}`,
    dateFrom,
    dateTo,
    daysInPeriod,
    prevDateFrom,
    prevDateTo,
  };
}

export interface ExpenseTimelineBucket {
  key: string; // '2026-12' | '2026-Q4' | '2026'
  label: string; // 'Dec 2026' | 'Q4 2026' | '2026'
  shortLabel: string; // "Dec '26" | "Q4 '26" | '2026'
  grossSpending: number;
  offsetTotal: number;
  realNetSpending: number;
  realIncome: number;
  netCashflow: number;
  txCount: number;
}

/**
 * Aggregates transactions into chronological Month, Quarter, or Year buckets,
 * returning ONLY buckets that actually have data (never empty months/years).
 */
export function computeExpenseTimelineBuckets(
  allTransactions: readonly Pick<
    PkoTransaction,
    'bookingDate' | 'amount' | 'direction' | 'isExcluded'
  >[],
  granularity: ExpenseTimelineGranularity
): ExpenseTimelineBucket[] {
  const buckets = new Map<
    string,
    {
      label: string;
      shortLabel: string;
      gross: number;
      offset: number;
      income: number;
      txCount: number;
    }
  >();

  for (const tx of allTransactions) {
    const d = tx.bookingDate;
    if (!isValidDateString(d)) continue;

    const yearStr = d.slice(0, 4);
    const monthNum = Number(d.slice(5, 7));

    let key: string;
    let label: string;
    let shortLabel: string;

    if (granularity === 'month') {
      key = d.slice(0, 7);
      const fmt = formatMonthLabels(yearStr, monthNum);
      label = fmt.label;
      shortLabel = fmt.shortLabel;
    } else if (granularity === 'quarter') {
      const q = (Math.floor((monthNum - 1) / 3) + 1) as 1 | 2 | 3 | 4;
      key = `${yearStr}-Q${q}`;
      const fmt = formatQuarterLabels(yearStr, q);
      label = fmt.label;
      shortLabel = fmt.shortLabel;
    } else {
      key = yearStr;
      label = yearStr;
      shortLabel = yearStr;
    }

    let entry = buckets.get(key);
    if (!entry) {
      entry = { label, shortLabel, gross: 0, offset: 0, income: 0, txCount: 0 };
      buckets.set(key, entry);
    }

    entry.txCount++;
    if (tx.isExcluded || tx.direction === 'transfer') continue;

    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.direction === 'expense') {
      entry.gross += amt;
    } else if (tx.direction === 'offset') {
      entry.offset += amt;
    } else if (tx.direction === 'income') {
      entry.income += amt;
    }
  }

  return Array.from(buckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, b]) => {
      const grossSpending = Number(b.gross.toFixed(2));
      const offsetTotal = Number(b.offset.toFixed(2));
      const realNetSpending = Number((grossSpending - offsetTotal).toFixed(2));
      const realIncome = Number(b.income.toFixed(2));
      const netCashflow = Number((realIncome - realNetSpending).toFixed(2));

      return {
        key,
        label: b.label,
        shortLabel: b.shortLabel,
        grossSpending,
        offsetTotal,
        realNetSpending,
        realIncome,
        netCashflow,
        txCount: b.txCount,
      };
    });
}

export function filterTransactionsByDateRange<T extends Pick<PkoTransaction, 'bookingDate'>>(
  transactions: readonly T[],
  dateFrom: string | null,
  dateTo: string | null
): T[] {
  return transactions.filter((tx) => {
    if (dateFrom && tx.bookingDate < dateFrom) return false;
    if (dateTo && tx.bookingDate > dateTo) return false;
    return true;
  });
}

export interface ExpenseCashflowKpis {
  grossSpending: number;
  offsetTotal: number;
  realNetSpending: number;
  dailyBurnRate: number;
  spendingDeltaPct: number | null;
  prevRealNetSpending: number | null;
  realIncome: number;
  netCashflow: number;
  savingsRatePct: number | null;
  excludedTotal: number;
  excludedCount: number;
  expenseCount: number;
  offsetCount: number;
  incomeCount: number;
}

function sumPeriodNetSpending(
  txs: readonly Pick<PkoTransaction, 'amount' | 'direction' | 'isExcluded'>[]
): {
  grossSpending: number;
  offsetTotal: number;
  realNetSpending: number;
  realIncome: number;
  excludedTotal: number;
  excludedCount: number;
  expenseCount: number;
  offsetCount: number;
  incomeCount: number;
} {
  let grossSpending = 0;
  let offsetTotal = 0;
  let realIncome = 0;
  let excludedTotal = 0;
  let excludedCount = 0;
  let expenseCount = 0;
  let offsetCount = 0;
  let incomeCount = 0;

  for (const tx of txs) {
    const amt = Math.abs(Number(tx.amount) || 0);
    if (tx.isExcluded || tx.direction === 'transfer') {
      excludedTotal += amt;
      excludedCount++;
      continue;
    }

    if (tx.direction === 'expense') {
      grossSpending += amt;
      expenseCount++;
    } else if (tx.direction === 'offset') {
      offsetTotal += amt;
      offsetCount++;
    } else if (tx.direction === 'income') {
      realIncome += amt;
      incomeCount++;
    }
  }

  const realNetSpending = grossSpending - offsetTotal;

  return {
    grossSpending: Number(grossSpending.toFixed(2)),
    offsetTotal: Number(offsetTotal.toFixed(2)),
    realNetSpending: Number(realNetSpending.toFixed(2)),
    realIncome: Number(realIncome.toFixed(2)),
    excludedTotal: Number(excludedTotal.toFixed(2)),
    excludedCount,
    expenseCount,
    offsetCount,
    incomeCount,
  };
}

export function computeExpenseCashflowKpis(
  periodTransactions: readonly Pick<
    PkoTransaction,
    'amount' | 'direction' | 'isExcluded'
  >[],
  daysInPeriod: number,
  prevPeriodTransactions?: readonly Pick<
    PkoTransaction,
    'amount' | 'direction' | 'isExcluded'
  >[] | null
): ExpenseCashflowKpis {
  const curr = sumPeriodNetSpending(periodTransactions);
  const safeDays = Math.max(1, daysInPeriod);
  const dailyBurnRate = Number((curr.realNetSpending / safeDays).toFixed(2));
  const netCashflow = Number((curr.realIncome - curr.realNetSpending).toFixed(2));
  const savingsRatePct =
    curr.realIncome > 0.005
      ? Number((((curr.realIncome - curr.realNetSpending) / curr.realIncome) * 100).toFixed(1))
      : null;

  let prevRealNetSpending: number | null = null;
  let spendingDeltaPct: number | null = null;

  if (prevPeriodTransactions && prevPeriodTransactions.length > 0) {
    const prev = sumPeriodNetSpending(prevPeriodTransactions);
    prevRealNetSpending = prev.realNetSpending;
    if (Math.abs(prev.realNetSpending) > 0.005) {
      spendingDeltaPct = Number(
        (
          ((curr.realNetSpending - prev.realNetSpending) / Math.abs(prev.realNetSpending)) *
          100
        ).toFixed(1)
      );
    }
  }

  return {
    grossSpending: curr.grossSpending,
    offsetTotal: curr.offsetTotal,
    realNetSpending: curr.realNetSpending,
    dailyBurnRate,
    spendingDeltaPct,
    prevRealNetSpending,
    realIncome: curr.realIncome,
    netCashflow,
    savingsRatePct,
    excludedTotal: curr.excludedTotal,
    excludedCount: curr.excludedCount,
    expenseCount: curr.expenseCount,
    offsetCount: curr.offsetCount,
    incomeCount: curr.incomeCount,
  };
}

export interface CategoryNetBreakdownItem {
  category: ExpenseCategory;
  color: string;
  grossExpense: number;
  offsetAmount: number;
  netExpense: number;
  sharePct: number;
  txCount: number;
}

export function computeCategoryBreakdown(
  transactions: readonly Pick<
    PkoTransaction,
    'amount' | 'direction' | 'category' | 'isExcluded'
  >[]
): CategoryNetBreakdownItem[] {
  const buckets = new Map<
    ExpenseCategory,
    { gross: number; offset: number; count: number }
  >();

  for (const cat of EXPENSE_CATEGORIES) {
    buckets.set(cat, { gross: 0, offset: 0, count: 0 });
  }

  for (const tx of transactions) {
    if (tx.isExcluded || tx.direction === 'transfer') continue;
    const amt = Math.abs(Number(tx.amount) || 0);
    const entry = buckets.get(tx.category) ?? { gross: 0, offset: 0, count: 0 };

    if (tx.direction === 'expense') {
      entry.gross += amt;
      entry.count++;
      buckets.set(tx.category, entry);
    } else if (tx.direction === 'offset') {
      entry.offset += amt;
      entry.count++;
      buckets.set(tx.category, entry);
    }
  }

  const rawItems = Array.from(buckets.entries())
    .filter(([, b]) => b.count > 0 && (b.gross > 0 || b.offset > 0))
    .map(([category, b]) => {
      const net = Number((b.gross - b.offset).toFixed(2));
      return {
        category,
        color: CATEGORY_COLORS[category] ?? '#94a3b8',
        grossExpense: Number(b.gross.toFixed(2)),
        offsetAmount: Number(b.offset.toFixed(2)),
        netExpense: net,
        txCount: b.count,
      };
    });

  const positiveSum = rawItems.reduce(
    (sum, item) => sum + Math.max(0, item.netExpense),
    0
  );

  return rawItems
    .map((item) => ({
      ...item,
      sharePct:
        positiveSum > 0
          ? Number(((Math.max(0, item.netExpense) / positiveSum) * 100).toFixed(1))
          : 0,
    }))
    .sort((a, b) => b.netExpense - a.netExpense);
}

export function deriveModePresetChanges(
  mode: 'expense' | 'income' | 'offset' | 'transfer',
  currentCategory: ExpenseCategory
): {
  direction: ExpenseDirection;
  isExcluded: boolean;
  category: ExpenseCategory;
} {
  if (mode === 'transfer') {
    return {
      direction: 'transfer',
      isExcluded: true,
      category: 'Internal / Transfer',
    };
  }
  if (mode === 'income') {
    return {
      direction: 'income',
      isExcluded: false,
      category:
        currentCategory === 'Internal / Transfer' || currentCategory === 'Other'
          ? 'Salary & Income'
          : currentCategory,
    };
  }
  if (mode === 'offset') {
    return {
      direction: 'offset',
      isExcluded: false,
      category:
        currentCategory === 'Internal / Transfer' || currentCategory === 'Salary & Income'
          ? 'Dining & Coffee'
          : currentCategory,
    };
  }
  return {
    direction: 'expense',
    isExcluded: false,
    category:
      currentCategory === 'Internal / Transfer' || currentCategory === 'Salary & Income'
        ? 'Other'
        : currentCategory,
  };
}
