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
  s = s.replace(/Zakup\s+przy\s+użyciu\s+kodu\s+mobilnego/gi, ' ');
  s = s.replace(/Zakup\s+przy\s+uzyciu\s+kodu\s+mobilnego/gi, ' ');
  s = s.replace(/Przelew\s+na\s+telefon\s+przychodz[ąa]cy\s*(?:zewn[ęe]trzny|wewn[ęe]trzny)?/gi, ' ');
  s = s.replace(/Przelew\s+na\s+telefon\s+wychodz[ąa]cy/gi, ' ');
  s = s.replace(/Płatność\s+kartą/gi, ' ');
  s = s.replace(/Platnosc\s+karta/gi, ' ');
  s = s.replace(/Płatność\s+zbliżeniowa/gi, ' ');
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
    /^(?:PKO\s+BANK\s+POLSKI|PKO\s+BP|BANK\s+PKO)$/i.test(counterparty);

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
  } else if (!counterpartyIsGenericBank && counterparty.length >= 2) {
    chosen = cleanedCounterparty || counterparty;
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
    .replace(/\s+(?:SP\.?\s*Z\s*O\.?\s*O\.?|S\.?\s*A\.?|SP\.?\s*K\.?)$/i, '')
    .replace(/\s+[A-Z]?\d{4,}$/i, '')
    .trim();

  if (chosen.length > 64) {
    chosen = chosen.slice(0, 64).trim();
  }

  return {
    merchantName: toCleanTitleCase(chosen || 'PKO Transaction'),
    cleanedRemittance: cleanedRemittance || remittance,
  };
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

export type ExpensePeriodPreset =
  | 'this_month'
  | 'last_month'
  | '30d'
  | '90d'
  | 'ytd'
  | 'all'
  | 'custom';

export interface ExpensePeriodWindow {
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

export function computeExpensePeriodWindow(
  preset: ExpensePeriodPreset,
  todayStr: string,
  allTransactions: readonly Pick<PkoTransaction, 'bookingDate'>[],
  customFrom?: string | null,
  customTo?: string | null
): ExpensePeriodWindow {
  const { year, month } = parseDateParts(todayStr);

  if (preset === 'all') {
    if (allTransactions.length === 0) {
      return {
        dateFrom: null,
        dateTo: null,
        daysInPeriod: 1,
        prevDateFrom: null,
        prevDateTo: null,
      };
    }
    let minDate = allTransactions[0].bookingDate;
    let maxDate = allTransactions[0].bookingDate;
    for (const tx of allTransactions) {
      if (tx.bookingDate < minDate) minDate = tx.bookingDate;
      if (tx.bookingDate > maxDate) maxDate = tx.bookingDate;
    }
    const days = Math.max(1, diffCalendarDays(minDate, maxDate) + 1);
    return {
      dateFrom: minDate,
      dateTo: maxDate,
      daysInPeriod: days,
      prevDateFrom: null,
      prevDateTo: null,
    };
  }

  let dateFrom: string;
  let dateTo: string;

  if (preset === 'this_month') {
    dateFrom = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
    dateTo = todayStr;
  } else if (preset === 'last_month') {
    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    dateFrom = `${String(prevYear).padStart(4, '0')}-${String(prevMonth).padStart(2, '0')}-01`;
    dateTo = lastDayOfMonth(prevYear, prevMonth);
  } else if (preset === '30d') {
    dateFrom = addDaysToDateString(todayStr, -29);
    dateTo = todayStr;
  } else if (preset === '90d') {
    dateFrom = addDaysToDateString(todayStr, -89);
    dateTo = todayStr;
  } else if (preset === 'ytd') {
    dateFrom = `${String(year).padStart(4, '0')}-01-01`;
    dateTo = todayStr;
  } else {
    const validFrom =
      customFrom && isValidDateString(customFrom)
        ? customFrom
        : addDaysToDateString(todayStr, -29);
    const validTo = customTo && isValidDateString(customTo) ? customTo : todayStr;
    dateFrom = validFrom <= validTo ? validFrom : validTo;
    dateTo = validFrom <= validTo ? validTo : validFrom;
  }

  const daysInPeriod = Math.max(1, diffCalendarDays(dateFrom, dateTo) + 1);
  const prevDateTo = addDaysToDateString(dateFrom, -1);
  const prevDateFrom = addDaysToDateString(prevDateTo, -(daysInPeriod - 1));

  return {
    dateFrom,
    dateTo,
    daysInPeriod,
    prevDateFrom,
    prevDateTo,
  };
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
