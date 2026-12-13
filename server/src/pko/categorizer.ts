import { GoogleGenAI, Type } from '@google/genai';
import { isPaymentGatewayName } from '../../../shared/pko';
import {
  EXPENSE_CATEGORIES,
  EXPENSE_DIRECTIONS,
  type CreditDebitIndicator,
  type ExpenseCategory,
  type ExpenseDirection,
} from '../../../shared/schemas';

export interface CategorizerInputItem {
  id: string;
  bookingDate: string;
  amount: number;
  creditDebitIndicator: CreditDebitIndicator;
  fallbackMerchantName: string;
  rawCounterparty: string | null;
  rawRemittance: string;
}

export interface CategorizerOutputItem {
  id: string;
  category: ExpenseCategory;
  direction: ExpenseDirection;
  merchantName: string;
  isExcluded: boolean;
  isRecurring: boolean;
  aiConfidence: number | null;
  source: 'gemini' | 'fallback';
}

export interface UserCategorizationExample {
  merchantOrPattern: string;
  category: ExpenseCategory;
  direction: ExpenseDirection | null;
  isExcluded: boolean;
}

const GEMINI_BATCH_SIZE = 30;

// Unicode-safe boundary around Polish words (avoids ASCII-only `\b` failing on Żabka, Urząd, Spółdzielnia, etc.)
const PL_LEFT = '(?:^|[^a-zA-Z0-9ąćęłńóśźżĄĆĘŁŃÓŚŹŻ])';
const PL_RIGHT = '(?=$|[^a-zA-Z0-9ąćęłńóśźżĄĆĘŁŃÓŚŹŻ])';

function plWordRegex(alternatives: string[], allowPrefix = false): RegExp {
  const body = alternatives.join('|');
  return new RegExp(`${PL_LEFT}(?:${body})${allowPrefix ? '' : PL_RIGHT}`, 'i');
}

interface KeywordRule {
  pattern: RegExp;
  category: ExpenseCategory;
  recurring?: boolean;
  cleanBrand?: string;
}

const POLISH_EXPENSE_KEYWORDS: KeywordRule[] = [
  // Groceries (including Jeronimo Martins / JMP legal entity for Biedronka)
  {
    pattern: plWordRegex(
      [
        'jeronimo\\s+martins',
        'jmp\\s+s\\.?a',
        'biedronka',
        'lidl',
        'żabka',
        'zabka',
        'dino',
        'auchan',
        'carrefour',
        'kaufland',
        'stokrotka',
        'lewiatan',
        'netto',
        'aldi',
        'frisco',
        'lisek',
        'jush',
        'barbora',
        'putka',
        'lubaszka',
        'grzybki',
        'oskroba',
        'gorąco\\s+polecam',
        'goraco\\s+polecam',
        'piekarnia',
        'społem',
        'spolem',
        'delikatesy',
        'chata\\s+polska',
        'groszek',
        'odido',
        'intermarche',
        'leclerc',
        'selgros',
        'makro',
        'warzywniak',
        'mięsny',
        'miesny',
      ],
      true
    ),
    category: 'Groceries',
  },

  // Subscriptions & Digital
  {
    pattern: plWordRegex(
      [
        'netflix',
        'spotify',
        'apple\\.com/bill',
        'apl\\*itunes',
        'itunes',
        'google\\s*\\*?(?:play|youtube|google\\s*one|cloud|workspace)',
        'youtubepremium',
        'youtube',
        'openai',
        'chatgpt',
        'anthropic',
        'claude\\.ai',
        'midjourney',
        'github',
        'cursor',
        'jetbrains',
        'vercel',
        'railway',
        'cloudflare',
        'digitalocean',
        'hetzner',
        'nazwa\\.pl',
        'home\\.pl',
        'p4\\s+sp',
        'orange\\s+polska',
        't-mobile',
        'polkomtel',
        'nju\\s+mobile',
        'vectra',
        'upc',
        'inea',
        'netia',
        'toya',
        'canal\\+',
        'hbo',
        'max\\.com',
        'disney',
        'amazon\\s*prime',
        'prime\\s*video',
        'player\\.pl',
        'polsat\\s*box',
        'allegro\\s*smart',
        'legimi',
        'empik\\s*go',
        'storytel',
        'audioteka',
        'bookbeat',
        'microsoft\\*',
        'adobe',
        'dropbox',
        '1password',
        'nordvpn',
        'proton',
        'patreon',
        'substack',
        'linkedin',
      ],
      true
    ),
    category: 'Subscriptions & Digital',
    recurring: true,
  },
  {
    pattern: plWordRegex(['play', 'orange', 'plus', 'icloud']),
    category: 'Subscriptions & Digital',
    recurring: true,
  },

  // Dining & Coffee (placed before Transport so "Uber Eats" & "Bolt Food" match Dining before Uber/Bolt ride!)
  {
    pattern: plWordRegex(
      [
        'uber\\s*\\*?\\s*eats',
        'bolt\\s*food',
        'pyszne',
        'glovo',
        'wolt',
        'too\\s+good\\s+to\\s+go',
        'amrest',
        'green\\s*caffe\\s*nero',
        'starbucks',
        'costa\\s*coffee',
        'etno\\s*cafe',
        'columbus\\s*coffee',
        'mcdonald',
        'kfc',
        'burger\\s*king',
        'max\\s*premium\\s*burgers',
        'pasibus',
        'bobby\\s*burger',
        'north\\s*fish',
        'salad\\s*story',
        'subway',
        'domino',
        'pizza\\s*hut',
        'telepizza',
        'papa\\s*john',
        'da\\s*grasso',
        'pizzeria',
        'pizza',
        'sphinx',
        'manekin',
        'zapiecek',
        'thai\\s*wok',
        'sushi',
        'ramen',
        'kebab',
        'restauracja',
        'restaurant',
        'bistro',
        'trattoria',
        'osteria',
        'gastropub',
        'kawiarnia',
        'cukiernia',
        'lodziarnia',
        'grycan',
        'bar\\s+mleczny',
      ],
      true
    ),
    category: 'Dining & Coffee',
  },
  {
    pattern: plWordRegex(['cafe', 'coffee', 'pub', 'bar']),
    category: 'Dining & Coffee',
  },

  // Transport & Fuel
  {
    pattern: plWordRegex(
      [
        'pkn\\s*orlen',
        'orlen',
        'circle\\s*k',
        'statoil',
        'shell',
        'moya',
        'amic',
        'lotos',
        'avia',
        'jakdojade',
        'skycash',
        'mpay',
        'mobilet',
        'freenow',
        'free\\s*now',
        'itaxi',
        'eko\\s*taxi',
        'flixbus',
        'intercity',
        'polregio',
        'koleje',
        'autopay\\s*autostrad',
        'amberone',
        'autostrada',
        'stalexport',
        'e-toll',
        'apcoa',
        'parking',
        'parkometr',
        'traficar',
        'panek',
        '4mobility',
        'nextbike',
        'veturilo',
      ],
      true
    ),
    category: 'Transport & Fuel',
  },
  {
    pattern: plWordRegex([
      'bp',
      'mol',
      'uber',
      'bolt',
      'taxi',
      'pkp',
      'skm',
      'wkd',
      'łka',
      'lka',
      'ztm',
      'mpk',
      'zkm',
      'kmk',
      'wtp',
      'lime',
      'tier',
      'dott',
    ]),
    category: 'Transport & Fuel',
  },

  // Housing & Utilities
  {
    pattern: plWordRegex(
      [
        'czynsz',
        'wspólnota',
        'wspolnota',
        'spółdzielnia',
        'spoldzielnia',
        'administracja\\s+osiedla',
        'zarząd\\s+nieruchomości',
        'najem',
        'wynajem\\s+mieszkania',
        'kaucja',
        'tauron',
        'enea',
        'energa',
        'e\\.on',
        'innogy',
        'stoen',
        'pgnig',
        'gazownia',
        'veolia',
        'fortum',
        'mpwik',
        'wodociągi',
        'wodociagi',
        'ikea',
        'castorama',
        'leroy\\s*merlin',
        'jysk',
        'agata\\s*meble',
        'agata\\s*s\\.?a',
        'black\\s*red\\s*white',
        'bricoman',
      ],
      true
    ),
    category: 'Housing & Utilities',
  },
  {
    pattern: plWordRegex(['pge', 'obi', 'brw']),
    category: 'Housing & Utilities',
  },

  // Taxes & Fees
  {
    pattern: plWordRegex(
      [
        'zakład\\s+ubezpieczeń',
        'zaklad\\s+ubezpieczen',
        'urząd\\s+skarbowy',
        'urzad\\s+skarbowy',
        'izba\\s+administracji\\s+skarbowej',
        'mikrorachunek',
        'podatek',
        'opłata\\s+skarbowa',
        'oplata\\s+skarbowa',
        'opłata\\s+za\\s+(?:konto|prowadzenie|kartę|karte)',
        'oplata\\s+za\\s+(?:konto|prowadzenie|karte)',
        'prowizja\\s+bankowa',
        'mobywatel',
        'notariusz',
      ],
      true
    ),
    category: 'Taxes & Fees',
  },
  {
    pattern: plWordRegex(['zus', 'pcc']),
    category: 'Taxes & Fees',
  },

  // Health & Fitness
  {
    pattern: plWordRegex(
      [
        'apteka',
        'doz\\.pl',
        'dbam\\s+o\\s+zdrowie',
        'super-pharm',
        'dr\\.?\\s*max',
        'lux\\s*med',
        'luxmed',
        'medicover',
        'enel-med',
        'pzu\\s+zdrowie',
        'centermed',
        'diagnostyka',
        'synevo',
        'znanylekarz',
        'booksy',
        'zdrofit',
        'cityfit',
        'well\\s*fitness',
        'mcfit',
        'fabryka\\s*formy',
        'calypso',
        'multisport',
        'benefit\\s*systems',
        'siłownia',
        'silownia',
        'stomatolog',
        'dentysta',
        'fizjoterapia',
        'vision\\s*express',
        'optyk',
      ],
      true
    ),
    category: 'Health & Fitness',
  },
  {
    pattern: plWordRegex(['doz', 'ziko', 'alab', 'basen', 'osir', 'padel', 'squash']),
    category: 'Health & Fitness',
  },

  // Shopping & Gear (including TERG S.A. = Media Expert, EURO-NET = RTV Euro AGD)
  {
    pattern: plWordRegex(
      [
        'allegro',
        'inpost',
        'paczkomat',
        'vinted',
        'amazon',
        'amzn',
        'aliexpress',
        'temu',
        'shein',
        'rossmann',
        'hebe',
        'sephora',
        'douglas',
        'notino',
        'rituals',
        'inditex',
        'zara',
        'bershka',
        'pull\\s*&?\\s*bear',
        'stradivarius',
        'massimo\\s*dutti',
        'oysho',
        'uniqlo',
        'reserved',
        'sinsay',
        'cropp',
        'mohito',
        'halfprice',
        'eobuwie',
        'modivo',
        'answear',
        'zalando',
        'about\\s*you',
        'tk\\s*maxx',
        'martes\\s*sport',
        'sizeer',
        'jd\\s*sports',
        'decathlon',
        'terg\\s+s\\.?a',
        'media\\s*expert',
        'euro-net',
        'rtv\\s*euro\\s*agd',
        'mediamarkt',
        'media\\s*saturn',
        'x-kom',
        'komputronik',
        'morele',
        'ispot',
        'cortland',
        'lantre',
        'empik',
        'świat\\s+książki',
        'swiat\\s+ksiazki',
        'smyk',
        'pepco',
        'dealz',
        'tedi',
        'flying\\s*tiger',
        'homla',
        'duka',
      ],
      true
    ),
    category: 'Shopping & Gear',
  },
  {
    pattern: plWordRegex(['olx', 'dpd', 'dhl', 'h&m', 'cos', 'lpp', 'house', 'ccc', '4f', 'nike', 'adidas', 'action', 'kik']),
    category: 'Shopping & Gear',
  },

  // Entertainment & Travel
  {
    pattern: plWordRegex(
      [
        'cinema\\s*city',
        'helios',
        'multikino',
        'ebilet',
        'going\\.',
        'biletomat',
        'ticketmaster',
        'eventim',
        'kupbilecik',
        'filharmonia',
        'energylandia',
        'suntago',
        'booking\\.com',
        'airbnb',
        'hotels\\.com',
        'agoda',
        'ryanair',
        'wizz\\s*air',
        'wizzair',
        'pll\\s*lot',
        'lot\\.com',
        'lufthansa',
        'easyjet',
        'wakacje\\.pl',
        'itaka',
        'rainbow',
        'steampowered',
        'steamgames',
        'steam\\s*purchase',
        'playstation',
        'sony\\s*ent',
        'nintendo',
        'xbox',
        'epic\\s*games',
        'gog\\.com',
      ],
      true
    ),
    category: 'Entertainment & Travel',
  },
  {
    pattern: plWordRegex(['kino', 'teatr', 'opera', 'muzeum', 'zoo', 'hotel', 'hostel', 'tui']),
    category: 'Entertainment & Travel',
  },
];

const INTERNAL_TRANSFER_RE = plWordRegex(
  [
    'przelew\\s+własny',
    'przelew\\s+wlasny',
    'konto\\s+oszczędnościowe',
    'konto\\s+oszczednosciowe',
    'lokata',
    'autooszczędzanie',
    'autooszczedzanie',
    'revolut',
    'rev\\*',
    'zen\\.com',
    'zen\\*',
    'wise\\.com',
    'transferwise',
    'walutomat',
    'cinkciarz',
    'interactive\\s+brokers',
    'ibkr',
    'degiro',
    'bossa',
    'dm\\s+pko',
    'bm\\s+pko',
    'obligacje\\s+skarbowe',
    'pko\\s+obligacje',
    'własne\\s+konto',
    'zasilenie\\s+konta',
    'coinbase',
    'binance',
    'kraken',
    'bybit',
  ],
  true
);

const INTERNAL_TRANSFER_EXACT_RE = plWordRegex(['xtb', 'ike', 'ikze', 'ppk']);

const REFUND_RE = plWordRegex(['zwrot', 'refund', 'korekta', 'storno', 'reklamacja'], true);

const BLIK_P2P_RE = plWordRegex(
  ['przelew\\s+na\\s+telefon', 'przelew\\s+blik', 'p2p\\s+blik'],
  true
);

const EXPLICIT_SPLIT_HINT_RE = plWordRegex(
  [
    'obiad',
    'lunch',
    'pizza',
    'sushi',
    'kolacja',
    'śniadanie',
    'sniadanie',
    'kawa',
    'piwo',
    'drinki',
    'jedzenie',
    'szama',
    'zakupy',
    'zrzutka',
    'składka',
    'skladka',
    'paliwo',
    'benzyna',
    'bilety',
    'za\\s+obiad',
    'za\\s+jedzenie',
    'za\\s+zakupy',
    'za\\s+paliwo',
    'za\\s+bilety',
  ],
  true
);

const SALARY_INCOME_RE = plWordRegex(
  [
    'wynagrodzenie',
    'pensja',
    'salary',
    'payroll',
    'umowa\\s+o\\s+prac',
    'umowa\\s+zlecenie',
    'umowa\\s+b2b',
    'faktura',
    'dywidenda',
    'odsetki',
    'świadczenie',
    'swiadczenie',
    '800\\+',
    '500\\+',
    'premia',
  ],
  true
);

const COMPANY_ENTITY_RE =
  /\b(sp\.?\s*z\s*o\.?\s*o\.?|s\.?\s*a\.?|sp\.?\s*k\.?|sp\.?\s*j\.?|ltd|inc|llc|gmbh|corp|b\.?v\.?)\b/i;

function inferExpenseCategoryFromText(haystack: string): {
  category: ExpenseCategory;
  recurring: boolean;
  matched: boolean;
} {
  for (const rule of POLISH_EXPENSE_KEYWORDS) {
    if (rule.pattern.test(haystack)) {
      return {
        category: rule.category,
        recurring: Boolean(rule.recurring),
        matched: true,
      };
    }
  }
  return { category: 'Other', recurring: false, matched: false };
}

function inferOffsetCategoryFromText(haystack: string): ExpenseCategory {
  const matched = inferExpenseCategoryFromText(haystack);
  if (matched.matched) return matched.category;

  if (plWordRegex(['obiad', 'lunch', 'pizza', 'sushi', 'kolacja', 'kawa', 'piwo', 'drinki', 'jedzenie', 'szama', 'restauracja'], true).test(haystack)) {
    return 'Dining & Coffee';
  }
  if (plWordRegex(['zakupy', 'spożywcze', 'spozywcze'], true).test(haystack)) {
    return 'Groceries';
  }
  if (plWordRegex(['paliwo', 'benzyna', 'taxi', 'przejazd'], true).test(haystack)) {
    return 'Transport & Fuel';
  }
  if (plWordRegex(['bilety', 'kino', 'koncert', 'wyjazd', 'nocleg'], true).test(haystack)) {
    return 'Entertainment & Travel';
  }
  if (plWordRegex(['czynsz', 'rachunki', 'prąd', 'prad', 'gaz', 'internet'], true).test(haystack)) {
    return 'Housing & Utilities';
  }
  return 'Other';
}

/**
 * Deterministic Polish PKO BP keyword categorizer:
 * - Recognizes Polish brands, diacritics, and corporate legal entities (Jeronimo Martins, TERG, Euro-net, AmRest).
 * - Never blindly guesses `Dining & Coffee` or `Salary & Income` on ambiguous P2P BLIKs or opaque payment gateways;
 *   leaves ambiguous rows honestly in `'Other'` (`Needs Review`) with low confidence.
 */
export function categorizePolishPkoDeterministically(
  item: CategorizerInputItem
): CategorizerOutputItem {
  const haystack = [
    item.fallbackMerchantName,
    item.rawCounterparty ?? '',
    item.rawRemittance,
  ].join(' | ');

  // 1. Own transfers, savings, brokerage, Revolut/Wise/ZEN top-ups
  if (INTERNAL_TRANSFER_RE.test(haystack) || INTERNAL_TRANSFER_EXACT_RE.test(haystack)) {
    return {
      id: item.id,
      category: 'Internal / Transfer',
      direction: 'transfer',
      merchantName: item.fallbackMerchantName,
      isExcluded: true,
      isRecurring: false,
      aiConfidence: 0.9,
      source: 'fallback',
    };
  }

  // 2. Incoming credits (CRDT): only classify as Refund/Split ('offset') or Salary when clear evidence exists!
  if (item.creditDebitIndicator === 'CRDT') {
    if (REFUND_RE.test(haystack)) {
      const cat = inferExpenseCategoryFromText(haystack);
      return {
        id: item.id,
        category: cat.matched ? cat.category : 'Shopping & Gear',
        direction: 'offset',
        merchantName: item.fallbackMerchantName,
        isExcluded: false,
        isRecurring: false,
        aiConfidence: cat.matched ? 0.9 : 0.7,
        source: 'fallback',
      };
    }

    // Explicit split hint (e.g. "za obiad", "pizza", "zrzutka", "paliwo")
    if (EXPLICIT_SPLIT_HINT_RE.test(haystack) && !SALARY_INCOME_RE.test(haystack)) {
      const splitCat = inferOffsetCategoryFromText(haystack);
      return {
        id: item.id,
        category: splitCat === 'Other' ? 'Dining & Coffee' : splitCat,
        direction: 'offset',
        merchantName: item.fallbackMerchantName,
        isExcluded: false,
        isRecurring: false,
        aiConfidence: 0.8,
        source: 'fallback',
      };
    }

    // Clear salary / invoice / company payout
    if (
      SALARY_INCOME_RE.test(haystack) ||
      (COMPANY_ENTITY_RE.test(item.rawCounterparty ?? '') && !BLIK_P2P_RE.test(haystack))
    ) {
      return {
        id: item.id,
        category: 'Salary & Income',
        direction: 'income',
        merchantName: item.fallbackMerchantName,
        isExcluded: false,
        isRecurring: SALARY_INCOME_RE.test(haystack),
        aiConfidence: 0.9,
        source: 'fallback',
      };
    }

    // Ambiguous incoming P2P transfer from a person (could be old debt repayment, gift, or unlabelled bill split):
    // Place honestly into 'Other' (Needs Review) instead of falsely claiming Salary & Income or Dining!
    return {
      id: item.id,
      category: 'Other',
      direction: 'income',
      merchantName: item.fallbackMerchantName,
      isExcluded: false,
      isRecurring: false,
      aiConfidence: 0.3,
      source: 'fallback',
    };
  }

  // 3. Outgoing debits (DBIT)
  const matched = inferExpenseCategoryFromText(haystack);
  if (!matched.matched) {
    return {
      id: item.id,
      category: 'Other',
      direction: 'expense',
      merchantName: item.fallbackMerchantName,
      isExcluded: false,
      isRecurring: false,
      aiConfidence: 0.25,
      source: 'fallback',
    };
  }

  const isRentRecurring =
    matched.category === 'Housing & Utilities' &&
    plWordRegex(['czynsz', 'wspólnota', 'wspolnota', 'spółdzielnia', 'najem', 'pge', 'tauron', 'enea', 'veolia'], true).test(haystack);

  return {
    id: item.id,
    category: matched.category,
    direction: 'expense',
    merchantName: item.fallbackMerchantName,
    isExcluded: false,
    isRecurring: matched.recurring || isRentRecurring,
    aiConfidence: 0.88,
    source: 'fallback',
  };
}

function isValidCategory(val: unknown): val is ExpenseCategory {
  return typeof val === 'string' && (EXPENSE_CATEGORIES as readonly string[]).includes(val);
}

function isValidDirection(val: unknown): val is ExpenseDirection {
  return typeof val === 'string' && (EXPENSE_DIRECTIONS as readonly string[]).includes(val);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildDeduplicationKey(item: CategorizerInputItem): string {
  // Opaque payment gateways or P2P BLIK transfers vary per individual remittance, so keep full remittance signature
  const isGateway =
    isPaymentGatewayName(item.fallbackMerchantName) ||
    (item.rawCounterparty ? isPaymentGatewayName(item.rawCounterparty) : false);
  const isP2p = BLIK_P2P_RE.test(item.rawRemittance);

  if (isGateway || isP2p || item.creditDebitIndicator === 'CRDT') {
    return `${item.creditDebitIndicator}|${item.fallbackMerchantName.toLowerCase()}|${item.rawRemittance.toLowerCase().slice(0, 120)}`;
  }

  return `${item.creditDebitIndicator}|${item.fallbackMerchantName.toLowerCase()}`;
}

/**
 * Categorizes PKO transactions using `gemini-2.5-flash`:
 * - Deduplicates repeating merchants first so 300 card swipes become ~40 unique merchant prompts (preventing 429 rate-limits).
 * - Injects the user's saved rules & manually verified rows as few-shot context.
 * - Retries transient 429 / 5xx Gemini errors with backoff, falling back to `categorizePolishPkoDeterministically`.
 */
export async function categorizeNewTransactionsWithGemini(
  items: readonly CategorizerInputItem[],
  apiKey: string | undefined = process.env.GEMINI_API_KEY,
  userExamples: readonly UserCategorizationExample[] = []
): Promise<CategorizerOutputItem[]> {
  if (items.length === 0) return [];

  const trimmedKey = apiKey?.trim();
  if (!trimmedKey) {
    return items.map(categorizePolishPkoDeterministically);
  }

  // Group items by merchant/remittance signature so repeating merchants are billed & latency-paid only once
  const groupsByKey = new Map<string, CategorizerInputItem[]>();
  const representatives: CategorizerInputItem[] = [];

  for (const item of items) {
    // If the merchant is purely an opaque payment gateway with no letters in remittance beyond gateway boilerplate,
    // skip Gemini hallucination and mark honestly as Needs Review ('Other')
    const onlyOpaqueGateway =
      isPaymentGatewayName(item.fallbackMerchantName) &&
      !inferExpenseCategoryFromText(`${item.fallbackMerchantName} ${item.rawRemittance}`).matched &&
      isPaymentGatewayName(item.rawCounterparty || item.fallbackMerchantName);

    if (onlyOpaqueGateway && !/[a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ]{4,}\.[a-z]{2,3}/i.test(item.rawRemittance)) {
      // Still let Gemini try if remittance has descriptive words; otherwise group normally
    }

    const sig = buildDeduplicationKey(item);
    let bucket = groupsByKey.get(sig);
    if (!bucket) {
      bucket = [];
      groupsByKey.set(sig, bucket);
      representatives.push(item);
    }
    bucket.push(item);
  }

  const ai = new GoogleGenAI({ apiKey: trimmedKey });
  const repResultsById = new Map<string, Omit<CategorizerOutputItem, 'id'>>();

  const fewShotLines =
    userExamples.length > 0
      ? [
          'User-confirmed personal categorization preferences (follow similar patterns):',
          ...userExamples.slice(0, 25).map(
            (ex) =>
              `- "${ex.merchantOrPattern}" -> category: "${ex.category}", direction: "${ex.direction ?? 'expense'}", isExcluded: ${ex.isExcluded}`
          ),
        ]
      : [];

  for (let offset = 0; offset < representatives.length; offset += GEMINI_BATCH_SIZE) {
    const chunk = representatives.slice(offset, offset + GEMINI_BATCH_SIZE);

    if (offset > 0) {
      await sleep(350); // Gentle pacing across multi-batch backfills
    }

    const compactInput = chunk.map((tx) => ({
      id: tx.id,
      date: tx.bookingDate,
      amount: tx.amount,
      indicator: tx.creditDebitIndicator,
      merchantHint: tx.fallbackMerchantName,
      counterparty: tx.rawCounterparty,
      remittance: tx.rawRemittance.slice(0, 260),
    }));

    let succeeded = false;
    for (let attempt = 0; attempt < 3 && !succeeded; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: [
            'You are an expert Polish personal finance & PKO Bank Polski transaction categorizer.',
            'Categorize each transaction in the input JSON array using these strict rules:',
            '1. Polish merchants & legal corporate names: Jeronimo Martins/JMP/Biedronka/Lidl/Żabka/Dino/Auchan/Carrefour/Kaufland/Putka -> "Groceries"; Orlen/Circle K/Jakdojade/Uber (ride)/Bolt (ride)/PKP/Intercity/ZTM/MPK/FlixBus/Parking -> "Transport & Fuel"; Allegro/InPost/Rossmann/Hebe/Zalando/Zara/Reserved/LPP/CCC/TERG (Media Expert)/Euro-net (RTV Euro AGD)/Empik/Pepco/Decathlon -> "Shopping & Gear"; ZUS/Urząd Skarbowy/Mikrorachunek/Podatek -> "Taxes & Fees"; Netflix/Spotify/Apple/Google/OpenAI/Play/P4/Orange/T-Mobile/UPC/Vectra -> "Subscriptions & Digital" (isRecurring: true); AmRest/Green Caffe Nero/Starbucks/McDonalds/KFC/Pyszne/Wolt/Glovo/Uber Eats/Bolt Food/restaurants/cafes/bakeries -> "Dining & Coffee"; Apteka/DOZ/LuxMed/Medicover/Zdrofit/MultiSport/Benefit Systems/Booksy -> "Health & Fitness"; Cinema City/Helios/Booking.com/Airbnb/Ryanair/Wizz Air/LOT/Steam/PlayStation -> "Entertainment & Travel".',
            '2. Own account transfers, savings, Revolut/Wise/ZEN top-ups, or XTB/IKE/IKZE/IBKR brokerage transfers -> direction: "transfer", category: "Internal / Transfer", isExcluded: true.',
            '3. Outgoing DBIT purchases MUST use direction: "expense" (or "transfer" if own transfer). Never assign "income" or "offset" to a DBIT row.',
            '4. Incoming CRDT rows: ONLY use direction: "offset" (Refund / Bill Split) when it is clearly a store refund ("zwrot") or a friend splitting a specific expense (e.g. "za obiad", "pizza", "paliwo", "bilety"). ONLY use category: "Salary & Income" for genuine salaries, B2B invoices, or bank interest. If an incoming CRDT is a generic P2P transfer from a person ("Przelew na telefon") without a clear food/bill-split note or salary title, set direction: "income", category: "Other", and confidence: 0.35 so the user can review it!',
            '5. HONEST UNCERTAINTY: If an outgoing payment only shows an opaque payment gateway (e.g. "PayPro S.A.", "PayU S.A.", "Przelewy24", "Tpay", "Autopay") with just an order ID and NO recognizable store or domain, DO NOT GUESS — set category: "Other" and confidence: 0.3.',
            ...fewShotLines,
            `Transactions JSON: ${JSON.stringify(compactInput)}`,
          ].join('\n'),
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  category: {
                    type: Type.STRING,
                    enum: [...EXPENSE_CATEGORIES],
                  },
                  direction: {
                    type: Type.STRING,
                    enum: [...EXPENSE_DIRECTIONS],
                  },
                  cleanMerchantName: { type: Type.STRING },
                  isExcluded: { type: Type.BOOLEAN },
                  isRecurring: { type: Type.BOOLEAN },
                  confidence: { type: Type.NUMBER },
                },
                required: [
                  'id',
                  'category',
                  'direction',
                  'cleanMerchantName',
                  'isExcluded',
                  'isRecurring',
                  'confidence',
                ],
              },
            },
          },
        });

        const rawJson = response.text?.trim();
        if (rawJson) {
          const parsed = JSON.parse(rawJson) as Array<Record<string, unknown>>;
          if (Array.isArray(parsed)) {
            for (const row of parsed) {
              const id = typeof row.id === 'string' ? row.id : '';
              const sourceItem = chunk.find((c) => c.id === id);
              if (!sourceItem) continue;
              if (!isValidCategory(row.category) || !isValidDirection(row.direction)) continue;

              // Enforce DBIT sanity: outgoing debits cannot be 'income' or 'offset'
              let direction = row.direction;
              if (
                sourceItem.creditDebitIndicator === 'DBIT' &&
                (direction === 'income' || direction === 'offset')
              ) {
                direction = 'expense';
              }

              const category =
                direction === 'transfer' ? 'Internal / Transfer' : row.category;
              const isExcluded =
                direction === 'transfer' ? true : Boolean(row.isExcluded);
              const cleanName =
                typeof row.cleanMerchantName === 'string' &&
                row.cleanMerchantName.trim().length >= 2
                  ? row.cleanMerchantName.trim().slice(0, 100)
                  : sourceItem.fallbackMerchantName;
              const confNum = Number(row.confidence);
              const aiConfidence = Number.isFinite(confNum)
                ? Math.min(1, Math.max(0, Number(confNum.toFixed(2))))
                : 0.85;

              repResultsById.set(id, {
                category,
                direction,
                merchantName: cleanName,
                isExcluded,
                isRecurring: Boolean(row.isRecurring),
                aiConfidence,
                source: 'gemini',
              });
            }
          }
        }
        succeeded = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isRetryable = /429|500|502|503|504|quota|rate|timeout/i.test(msg);
        if (isRetryable && attempt < 2) {
          await sleep(1200 * Math.pow(2, attempt));
          continue;
        }
        console.warn('[pko-categorizer] Gemini batch failed, falling back to Polish keyword rules:', err);
        break;
      }
    }
  }

  // Fan representative results back out to every transaction in each deduplicated group
  const finalById = new Map<string, CategorizerOutputItem>();
  for (const bucket of groupsByKey.values()) {
    const rep = bucket[0];
    const aiRes = repResultsById.get(rep.id);
    if (aiRes) {
      for (const item of bucket) {
        finalById.set(item.id, { id: item.id, ...aiRes });
      }
    } else {
      for (const item of bucket) {
        finalById.set(item.id, categorizePolishPkoDeterministically(item));
      }
    }
  }

  return items.map(
    (item) => finalById.get(item.id) ?? categorizePolishPkoDeterministically(item)
  );
}
