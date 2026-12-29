import {
  diffCalendarDays,
  isValidDateString,
} from './dates';
import {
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

export const PENDING_PKO_ID_PREFIX = 'pko_pdng_' as const;

export function isPendingPkoTransaction(tx: { id: string; isPending?: boolean }): boolean {
  return Boolean(tx.isPending ?? tx.id.startsWith(PENDING_PKO_ID_PREFIX));
}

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
  return text
    .replace(
      /^(?:payu|paypro|przelewy24|p24|tpay|autopay|bluemedia|dotpay|sumup|zettle|izettle|stripe|sq)\s*[*_-]\s*/i,
      ''
    )
    .trim();
}

function stripPkoBoilerplate(input: string): string {
  let s = input;

  s = s.replace(/Kwota w walucie oryginalnej.*$/i, ' ');
  s = s.replace(/Kurs przewalutowania.*$/i, ' ');
  s = s.replace(/Nr karty\s*:?\s*[0-9xX*\s-]{4,22}/gi, ' ');
  s = s.replace(/Karta\s*:?\s*[0-9xX*\s-]{4,22}/gi, ' ');
  s = s.replace(/\b\d{4,6}[xX*]{2,10}\d{2,4}\b/g, ' ');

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

  s = s.replace(
    /Lokalizacja\s*:\s*(?:Kraj\s*:\s*\S+\s*)?(?:Miasto\s*:\s*[^:\n]+?\s+)?Adres\s*:\s*/gi,
    ' '
  );
  s = s.replace(/Lokalizacja\s*:\s*/gi, ' ');
  s = s.replace(/Kraj\s*:\s*(?:POLSKA|PL|[A-Z]{2,20})\b/gi, ' ');
  s = s.replace(/Miasto\s*:\s*[^\s,;]+/gi, ' ');
  s = s.replace(/Adres\s*:\s*/gi, ' ');

  s = s.replace(/\b\d{2}[./-]\d{2}[./-]\d{4}\b/g, ' ');
  s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
  s = s.replace(/\b\d{2}:\d{2}(?::\d{2})?\b/g, ' ');
  s = s.replace(/\b[A-Z0-9]{2,4}-\d{6,}\b/gi, ' ');
  s = s.replace(/\b\d{6,}\b/g, ' ');

  s = s.replace(/^[\s,.;:/\-_*#|]+|[\s,.;:/\-_*#|]+$/g, '');
  s = s.replace(/\s{2,}/g, ' ').trim();

  return stripGatewayPrefix(s);
}

/**
 * Extracts a clean fallback merchantName and cleaned remittance summary
 * from Polish PKO Bank Polski raw remittance and counterparty strings.
 */
export function cleanPkoRemittanceAndMerchant(
  rawRemittance: string,
  rawCounterparty?: string | null
): { merchantName: string; cleanedRemittance: string } {
  const remittance = (rawRemittance || '').replace(/\s+/g, ' ').trim();
  const counterparty = (rawCounterparty || '').replace(/\s+/g, ' ').trim();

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
 * settled 1..30 days after the purchase, or `null` when purchase and booking date are the same day.
 */
export function resolveEarlierPurchaseDate(
  tx: Pick<PkoTransaction, 'bookingDate' | 'valueDate' | 'rawRemittance'>
): string | null {
  if (!isValidDateString(tx.bookingDate)) return null;

  const fromRemittance = extractPkoExecutionDateFromRemittance(tx.rawRemittance, tx.bookingDate);
  if (fromRemittance) return fromRemittance;

  if (tx.valueDate && isValidDateString(tx.valueDate)) {
    const lagDays = diffCalendarDays(tx.valueDate, tx.bookingDate);
    if (lagDays >= 1 && lagDays <= 30) {
      return tx.valueDate;
    }
  }

  return null;
}

export type ExpenseDateBasis = 'purchase' | 'booking';

export interface TxDateFields {
  bookingDate: string;
  valueDate?: string | null;
  rawRemittance?: string | null;
}

export function getEffectiveTxDate(
  tx: TxDateFields,
  dateBasis: ExpenseDateBasis = 'purchase'
): string {
  if (dateBasis === 'purchase') {
    const earlier = resolveEarlierPurchaseDate({
      bookingDate: tx.bookingDate,
      valueDate: tx.valueDate ?? null,
      rawRemittance: tx.rawRemittance ?? '',
    });
    if (earlier) return earlier;
  }
  return tx.bookingDate;
}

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
