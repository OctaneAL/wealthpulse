import { GoogleGenAI, Type } from '@google/genai';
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

const GEMINI_BATCH_SIZE = 30;

interface KeywordRule {
  pattern: RegExp;
  category: ExpenseCategory;
  recurring?: boolean;
}

const POLISH_EXPENSE_KEYWORDS: KeywordRule[] = [
  {
    pattern:
      /\b(biedronka|lidl|żabka|zabka|dino|auchan|carrefour|kaufland|stokrotka|lewiatan|netto|frisco|putka|piekarnia|społem|spolem|delikatesy|warzywniak|aldi|selgros|makro)\b/i,
    category: 'Groceries',
  },
  {
    pattern:
      /\b(netflix|spotify|apple\.com\/bill|itunes|google\s*\*?(?:play|youtube|one)|youtube|openai|chatgpt|anthropic|claude|github|cursor|vercel|railway|play\b|p4\s+sp|orange|t-mobile|plus\s+gsm|polkomtel|upc|vectra|inea|canal\+|hbo|disney|amazon\s*prime|allegro\s*smart|legimi|icloud|microsoft\*|adobe)\b/i,
    category: 'Subscriptions & Digital',
    recurring: true,
  },
  {
    pattern:
      /\b(orlen|circle\s*k|shell|bp\s|moya|amic|lotos|jakdojade|uber(?!\s*eats)|bolt(?!\s*food)|freenow|free\s*now|pkp|intercity|polregio|koleje|ztm|mpk|wkd|skycash|mpay|autostrada|autopay|amberone|parking|traficar|panek|nextbike|veturilo)\b/i,
    category: 'Transport & Fuel',
  },
  {
    pattern:
      /\b(green\s*caffe\s*nero|starbucks|costa\s*coffee|mcdonald|kfc|burger\s*king|subway|max\s*premium\s*burgers|dominos|pizza|sushi|ramen|kebab|restauracja|bistro|trattoria|cafe|kawiarnia|cukiernia|pyszne|glovo|wolt|uber\s*eats|bolt\s*food|bar\s+mleczny)\b/i,
    category: 'Dining & Coffee',
  },
  {
    pattern:
      /\b(czynsz|wspólnota|wspolnota|spółdzielnia|spoldzielnia|najem|wynajem\s*mieszkania|kaucja|pge|tauron|enea|e\.on|innogy|pgnig|gazownia|veolia|wodociągi|wodociagi|mpwik|ikea|castorama|leroy\s*merlin|obi\b|jysk|agatha)\b/i,
    category: 'Housing & Utilities',
  },
  {
    pattern:
      /\b(zus|zakład\s*ubezpieczeń|urząd\s*skarbowy|urzad\s*skarbowy|podatek|skarbowy|mikrorachunek|opłata\s*za|oplata\s*za|prowizja|mobywatel|notariusz|opłata\s*skarbowa)\b/i,
    category: 'Taxes & Fees',
  },
  {
    pattern:
      /\b(apteka|doz\.pl|doz\s|gemini\s*apteka|ziko|super-pharm|lux\s*med|luxmed|medicover|enel-med|diagnostyka|alab|zdrofit|cityfit|well\s*fitness|multisport|benefit\s*systems|stomatolog|dentysta|klinika|przychodnia)\b/i,
    category: 'Health & Fitness',
  },
  {
    pattern:
      /\b(allegro|inpost|amazon|rossmann|hebe|zalando|zara|h&m|reserved|sinsay|cropp|house\b|ccc\b|eobuwie|modivo|halfprice|tk\s*maxx|media\s*expert|rtv\s*euro\s*agd|mediamarkt|x-kom|komputronik|empik|pepco|action\b|dealz|decathlon|smyk)\b/i,
    category: 'Shopping & Gear',
  },
  {
    pattern:
      /\b(cinema\s*city|helios|multikino|kino\b|booking\.com|airbnb|ryanair|wizz\s*air|wizzair|lot\.com|pll\s*lot|lufthansa|ebilet|going\.|ticketmaster|eventim|steamgames|steam\s*purchase|playstation|nintendo|xbox|muzeum|teatr|hotel\b|hostel)\b/i,
    category: 'Entertainment & Travel',
  },
];

const INTERNAL_TRANSFER_RE =
  /\b(przelew\s*własny|przelew\s*wlasny|konto\s*oszczędnościowe|konto\s*oszczednosciowe|lokata|autooszczędzanie|autooszczedzanie|revolut|zen\.com|wise\.com|transferwise|xtb\b|interactive\s*brokers|degiro|bossa|dm\s*pko|obligacje\s*skarbowe|ike\b|ikze\b|własne\s*konto|zasilenie\s*konta)\b/i;

const REFUND_RE = /\b(zwrot|refund|korekta|storno|reklamacja)\b/i;

const BLIK_P2P_RE =
  /\b(przelew\s+na\s+telefon|przelew\s+blik|p2p\s+blik)\b/i;

const OFFSET_SPLIT_HINT_RE =
  /\b(obiad|lunch|pizza|sushi|kolacja|śniadanie|sniadanie|kawa|piwo|drinki|bar|jedzenie|szama|zakupy|biedronka|lidl|zrzutka|składka|skladka|paliwo|benzyna|uber|bolt|taxi|bilety|kino|koncert|wyjazd|hotel|airbnb|za\s+wczoraj|rozliczenie|zwrot)\b/i;

const SALARY_INCOME_RE =
  /\b(wynagrodzenie|pensja|salary|payroll|umowa|faktura|fv\b|dywidenda|odsetki|świadczenie|swiadczenie|800\+|500\+|premia)\b/i;

function inferExpenseCategoryFromText(haystack: string): {
  category: ExpenseCategory;
  recurring: boolean;
} {
  for (const rule of POLISH_EXPENSE_KEYWORDS) {
    if (rule.pattern.test(haystack)) {
      return {
        category: rule.category,
        recurring: Boolean(rule.recurring),
      };
    }
  }
  return { category: 'Other', recurring: false };
}

function inferOffsetCategoryFromText(haystack: string): ExpenseCategory {
  const matched = inferExpenseCategoryFromText(haystack);
  if (matched.category !== 'Other') return matched.category;

  if (/\b(obiad|lunch|pizza|sushi|kolacja|kawa|piwo|drinki|jedzenie|szama|restauracja)\b/i.test(haystack)) {
    return 'Dining & Coffee';
  }
  if (/\b(zakupy|spożywcze|spozywcze)\b/i.test(haystack)) {
    return 'Groceries';
  }
  if (/\b(paliwo|benzyna|taxi|przejazd)\b/i.test(haystack)) {
    return 'Transport & Fuel';
  }
  if (/\b(bilety|kino|koncert|wyjazd|nocleg)\b/i.test(haystack)) {
    return 'Entertainment & Travel';
  }
  if (/\b(czynsz|rachunki|prąd|prad|gaz|internet)\b/i.test(haystack)) {
    return 'Housing & Utilities';
  }
  return 'Dining & Coffee';
}

/**
 * Deterministic Polish PKO BP keyword categorizer used whenever GEMINI_API_KEY
 * is unconfigured or if the Gemini API call fails.
 */
export function categorizePolishPkoDeterministically(
  item: CategorizerInputItem
): CategorizerOutputItem {
  const haystack = [
    item.fallbackMerchantName,
    item.rawCounterparty ?? '',
    item.rawRemittance,
  ].join(' | ');

  // 1. Own transfers, savings, brokerage, Revolut/Wise top-ups
  if (INTERNAL_TRANSFER_RE.test(haystack)) {
    return {
      id: item.id,
      category: 'Internal / Transfer',
      direction: 'transfer',
      merchantName: item.fallbackMerchantName,
      isExcluded: true,
      isRecurring: false,
      aiConfidence: null,
      source: 'fallback',
    };
  }

  // 2. Incoming credits (CRDT): distinguish refunds/BLIK friend-splits ('offset') vs real 'income'
  if (item.creditDebitIndicator === 'CRDT') {
    if (REFUND_RE.test(haystack)) {
      const cat = inferExpenseCategoryFromText(haystack).category;
      return {
        id: item.id,
        category: cat === 'Other' ? 'Shopping & Gear' : cat,
        direction: 'offset',
        merchantName: item.fallbackMerchantName,
        isExcluded: false,
        isRecurring: false,
        aiConfidence: null,
        source: 'fallback',
      };
    }

    if (
      (BLIK_P2P_RE.test(haystack) && (OFFSET_SPLIT_HINT_RE.test(haystack) || item.amount <= 400)) ||
      (OFFSET_SPLIT_HINT_RE.test(haystack) && !SALARY_INCOME_RE.test(haystack) && item.amount <= 600)
    ) {
      return {
        id: item.id,
        category: inferOffsetCategoryFromText(haystack),
        direction: 'offset',
        merchantName: item.fallbackMerchantName,
        isExcluded: false,
        isRecurring: false,
        aiConfidence: null,
        source: 'fallback',
      };
    }

    return {
      id: item.id,
      category: 'Salary & Income',
      direction: 'income',
      merchantName: item.fallbackMerchantName,
      isExcluded: false,
      isRecurring: SALARY_INCOME_RE.test(haystack),
      aiConfidence: null,
      source: 'fallback',
    };
  }

  // 3. Outgoing debits (DBIT)
  const matched = inferExpenseCategoryFromText(haystack);
  const isRentRecurring =
    matched.category === 'Housing & Utilities' &&
    /\b(czynsz|wspólnota|wspolnota|spółdzielnia|najem|pge|tauron|enea|veolia)\b/i.test(haystack);

  return {
    id: item.id,
    category: matched.category,
    direction: 'expense',
    merchantName: item.fallbackMerchantName,
    isExcluded: false,
    isRecurring: matched.recurring || isRentRecurring,
    aiConfidence: null,
    source: 'fallback',
  };
}

function isValidCategory(val: unknown): val is ExpenseCategory {
  return typeof val === 'string' && (EXPENSE_CATEGORIES as readonly string[]).includes(val);
}

function isValidDirection(val: unknown): val is ExpenseDirection {
  return typeof val === 'string' && (EXPENSE_DIRECTIONS as readonly string[]).includes(val);
}

/**
 * Categorizes brand-new PKO transactions in batches of up to 30 rows using `gemini-2.5-flash`
 * with strict JSON `responseSchema`, falling back deterministically per item on any error.
 */
export async function categorizeNewTransactionsWithGemini(
  items: readonly CategorizerInputItem[],
  apiKey: string | undefined = process.env.GEMINI_API_KEY
): Promise<CategorizerOutputItem[]> {
  if (items.length === 0) return [];

  const trimmedKey = apiKey?.trim();
  if (!trimmedKey) {
    return items.map(categorizePolishPkoDeterministically);
  }

  const ai = new GoogleGenAI({ apiKey: trimmedKey });
  const resultsById = new Map<string, CategorizerOutputItem>();

  for (let offset = 0; offset < items.length; offset += GEMINI_BATCH_SIZE) {
    const chunk = items.slice(offset, offset + GEMINI_BATCH_SIZE);

    try {
      const compactInput = chunk.map((tx) => ({
        id: tx.id,
        date: tx.bookingDate,
        amount: tx.amount,
        indicator: tx.creditDebitIndicator,
        merchantHint: tx.fallbackMerchantName,
        counterparty: tx.rawCounterparty,
        remittance: tx.rawRemittance.slice(0, 260),
      }));

      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [
          'You are an expert Polish personal finance & PKO Bank Polski transaction categorizer.',
          'Categorize each transaction in the input JSON array using these rules:',
          '- Polish merchants: Biedronka/Lidl/Żabka/Dino/Auchan/Carrefour -> "Groceries"; Orlen/Jakdojade/Uber/Bolt/PKP/ZTM -> "Transport & Fuel"; Allegro/InPost/Rossmann/Hebe/Zalando/Media Expert -> "Shopping & Gear"; ZUS/Urząd Skarbowy/Podatek -> "Taxes & Fees"; Netflix/Spotify/Apple/Google/Play/Orange/T-Mobile/UPC -> "Subscriptions & Digital" (isRecurring: true); restaurants/cafes/Green Caffe Nero/Starbucks/McDonalds/Pyszne/Wolt/Glovo -> "Dining & Coffee".',
          '- Own account transfers, savings accounts, Revolut/Wise/ZEN top-ups, or XTB/IKE/IKZE brokerage transfers -> direction: "transfer", category: "Internal / Transfer", isExcluded: true.',
          '- Incoming CRDT merchant refunds ("zwrot") or small incoming BLIK P2P friend-splits ("Przelew na telefon" with food/split hints or shared bill amounts) -> direction: "offset" with the corresponding expense category (e.g. "Dining & Coffee", "Groceries", "Transport & Fuel", "Shopping & Gear") so they net against spending instead of inflating income.',
          '- Genuine salaries, B2B invoices, or earnings -> direction: "income", category: "Salary & Income".',
          '- Return a clean, human-readable merchantName (strip PKO card masks, terminal numbers, and boilerplate).',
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

            const direction = row.direction;
            const category =
              direction === 'transfer' ? 'Internal / Transfer' : row.category;
            const isExcluded =
              direction === 'transfer' ? true : Boolean(row.isExcluded);
            const cleanName =
              typeof row.cleanMerchantName === 'string' && row.cleanMerchantName.trim().length >= 2
                ? row.cleanMerchantName.trim().slice(0, 100)
                : sourceItem.fallbackMerchantName;
            const confNum = Number(row.confidence);
            const aiConfidence =
              Number.isFinite(confNum) ? Math.min(1, Math.max(0, Number(confNum.toFixed(2)))) : 0.85;

            resultsById.set(id, {
              id,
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
    } catch (err) {
      console.warn('[pko-categorizer] Gemini batch failed, falling back to Polish keyword rules:', err);
    }

    // Fill any unreturned items in this chunk via deterministic Polish keyword fallback
    for (const item of chunk) {
      if (!resultsById.has(item.id)) {
        resultsById.set(item.id, categorizePolishPkoDeterministically(item));
      }
    }
  }

  return items.map(
    (item) => resultsById.get(item.id) ?? categorizePolishPkoDeterministically(item)
  );
}
