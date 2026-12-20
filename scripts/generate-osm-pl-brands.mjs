import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const nsiPath = path.join(
  rootDir,
  'node_modules/name-suggestion-index/dist/json/nsi.min.json'
);
const genericWordsPath = path.join(
  rootDir,
  'node_modules/name-suggestion-index/dist/json/genericWords.min.json'
);

const nsiData = JSON.parse(fs.readFileSync(nsiPath, 'utf8')).nsi;
const genericWordsRaw =
  JSON.parse(fs.readFileSync(genericWordsPath, 'utf8')).genericWords || [];
const genericRegexes = genericWordsRaw.map((pat) => new RegExp(pat, 'i'));

// Allowed short (<= 3 chars) well-known consumer brands active in Poland
const ALLOWED_SHORT_BRANDS = new Set([
  '4f',
  'h&m',
  'c&a',
  'obi',
  'kfc',
  'ccc',
  'kik',
  'lpp',
  'doz',
  'pkp',
  'skm',
  'wkd',
  'ztm',
  'mpk',
  'mzk',
  'zkm',
  'lot',
  'pge',
  'upc',
  'bp',
  'aldi',
]);

// Words that are too generic, payment gateways, banks, Polish cities, or common remittance words
const BLOCKED_ALIASES = new Set([
  'bank',
  'pko',
  'pko bp',
  'pko bank polski',
  'pekao',
  'mbank',
  'ing',
  'santander',
  'millennium',
  'alior',
  'bnp paribas',
  'citibank',
  'credit agricole',
  'velo',
  'velobank',
  'nest bank',
  'pocztowy',
  'blik',
  'visa',
  'mastercard',
  'maestro',
  'payu',
  'paypro',
  'przelewy24',
  'tpay',
  'autopay',
  'dotpay',
  'ecard',
  'eservice',
  'polskie eplatnosci',
  'worldline',
  'planet pay',
  'elavon',
  'sumup',
  'revolut',
  'wise',
  'zen',
  'paypal',
  'sklep',
  'market',
  'supermarket',
  'delikatesy',
  'piekarnia',
  'cukiernia',
  'kawiarnia',
  'restauracja',
  'pizzeria',
  'bistro',
  'apteka',
  'drogeria',
  'hotel',
  'hostel',
  'motel',
  'parking',
  'stacja',
  'paliwa',
  'salon',
  'studio',
  'serwis',
  'centrum',
  'galeria',
  'polska',
  'poland',
  'europa',
  'warszawa',
  'krakow',
  'wroclaw',
  'poznan',
  'gdansk',
  'gdynia',
  'sopot',
  'szczecin',
  'bydgoszcz',
  'lublin',
  'bialystok',
  'katowice',
  'lodz',
  'czestochowa',
  'radom',
  'sosnowiec',
  'torun',
  'kielce',
  'rzeszow',
  'gliwice',
  'zabrze',
  'olsztyn',
  'bielsko biala',
  'bytom',
  'zielona gora',
  'rybnik',
  'ruda slaska',
  'opole',
  'tychy',
  'gorzow',
  'elblag',
  'plock',
  'walbrzych',
  'wloclawek',
  'tarnow',
  'chorzow',
  'koszalin',
  'kalisz',
  'legnica',
  'grudziadz',
  'jaworzno',
  'slupsk',
  'jastrzebie',
  'nowy sacz',
  'jelenia gora',
  'konin',
  'piotrkow',
  'inowroclaw',
  'lubin',
  'ostrow',
  'suwalki',
  'gniezno',
  'ostrowiec',
  'siemianowice',
  'glogow',
  'pabianice',
  'leszno',
  'zory',
  'zamosc',
  'przemysl',
  'lomza',
  'stalowa wola',
  'mielec',
  'tczew',
  'belchatow',
  'swidnica',
  'bedzin',
  'zgierz',
  'piekary',
  'raciborz',
  'legionowo',
  'ostrołęka',
  'ostroleka',
  'przelew',
  'platnosc',
  'karta',
  'zakup',
  'zwrot',
  'express',
  'fresh',
  'smart',
  'prime',
  'plus',
  'play',
  'orange',
  'max',
  'one',
  'mini',
  'midi',
  'maxi',
  'euro',
  'auto',
  'moto',
  'sport',
  'media',
  'punkt',
  'filia',
  'oddzial',
  'total',
  'nowa',
  'nova',
  'rabat',
  'sanok',
  'borek',
  'olsza',
  'best',
  'home',
  'only',
  'next',
  'emma',
  'paul',
  'wash',
  'gate',
  'loop',
  'deer',
  'prima',
  'mobil',
  'mobile',
  'mobilny',
  'mobilna',
  'mobilne',
  'mobilnego',
  'telefon',
  'telefonem',
  'online',
  'wallet',
  'contactless',
  'zblizeniowa',
  'zblizeniowy',
  'apple pay',
  'google pay',
  'garmin pay',
  'samsung pay',
  'xiaomi pay',
  'visa mobile',
  'mastercard mobile',
  'dollar',
  'change',
  'switch',
  'typo',
  'terminal',
  'koda',
  'bene',
]);

function foldPolishDiacritics(str) {
  return str
    .replace(/ą/g, 'a')
    .replace(/ć/g, 'c')
    .replace(/ę/g, 'e')
    .replace(/ł/g, 'l')
    .replace(/ń/g, 'n')
    .replace(/ó/g, 'o')
    .replace(/ś/g, 's')
    .replace(/ź/g, 'z')
    .replace(/ż/g, 'z');
}

function normalizeTokens(raw) {
  const lower = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9ąćęłńóśźż&+]+/g, ' ')
    .trim();
  if (!lower) return [];
  return lower.split(/\s+/).filter(Boolean);
}

function mapTreeToCategory(treeKey) {
  const parts = treeKey.split('/');
  const root = parts[0]; // brands | operators | transit
  const osmKey = parts[1];
  const osmVal = parts[2];

  // Skip non-consumer infrastructure, flags, banks, ATMs, totems
  if (root === 'flags') return null;
  if (osmKey === 'advertising') return null;
  if (
    osmKey === 'amenity' &&
    ['bank', 'atm', 'bureau_de_change', 'money_transfer', 'payment_terminal', 'toilets', 'waste_disposal', 'recycling', 'public_bookcase', 'bicycle_parking', 'vending_machine'].includes(osmVal)
  ) {
    return null;
  }

  // Transit routes -> Transport & Fuel
  if (root === 'transit' && osmKey === 'route') {
    return { category: 'Transport & Fuel', recurring: false };
  }

  // Power / electric utility operators -> Housing & Utilities
  if (root === 'operators' && osmKey === 'power' && ['plant', 'substation', 'line', 'minor_line'].includes(osmVal)) {
    return { category: 'Housing & Utilities', recurring: true };
  }

  // Telecom operators & mobile phone shops -> Subscriptions & Digital
  if (
    (root === 'operators' && osmKey === 'telecom') ||
    (osmKey === 'shop' && ['mobile_phone', 'telecommunication'].includes(osmVal)) ||
    (osmKey === 'office' && osmVal === 'telecommunication')
  ) {
    return { category: 'Subscriptions & Digital', recurring: true };
  }

  if (root !== 'brands') return null;

  // Groceries
  if (
    osmKey === 'shop' &&
    [
      'supermarket',
      'convenience',
      'bakery',
      'butcher',
      'pastry',
      'frozen_food',
      'alcohol',
      'wine',
      'tea',
      'coffee',
      'chocolate',
      'confectionery',
      'wholesale',
      'greengrocer',
      'deli',
      'cheese',
      'seafood',
    ].includes(osmVal)
  ) {
    return { category: 'Groceries', recurring: false };
  }

  // Dining & Coffee
  if (
    osmKey === 'amenity' &&
    ['restaurant', 'fast_food', 'cafe', 'bar', 'pub', 'ice_cream', 'food_court', 'biergarten'].includes(osmVal)
  ) {
    return { category: 'Dining & Coffee', recurring: false };
  }

  // Transport & Fuel
  if (
    (osmKey === 'amenity' &&
      ['fuel', 'charging_station', 'car_wash', 'car_rental', 'bicycle_rental'].includes(osmVal)) ||
    (osmKey === 'man_made' && osmVal === 'charge_point') ||
    (osmKey === 'shop' && ['car_repair', 'car_parts', 'tyres', 'bicycle', 'motorcycle_repair'].includes(osmVal))
  ) {
    return { category: 'Transport & Fuel', recurring: false };
  }

  // Health & Fitness
  if (
    (osmKey === 'amenity' && ['pharmacy', 'dentist', 'doctors', 'clinic', 'hospital', 'veterinary'].includes(osmVal)) ||
    osmKey === 'healthcare' ||
    (osmKey === 'leisure' && ['fitness_centre', 'sports_centre'].includes(osmVal)) ||
    (osmKey === 'shop' &&
      ['optician', 'medical_supply', 'hearing_aids', 'nutrition_supplements', 'hairdresser', 'beauty'].includes(osmVal))
  ) {
    return {
      category: 'Health & Fitness',
      recurring: osmKey === 'leisure' && osmVal === 'fitness_centre',
    };
  }

  // Entertainment & Travel
  if (
    osmKey === 'tourism' ||
    (osmKey === 'shop' && ['travel_agency', 'ticket', 'bookmaker'].includes(osmVal)) ||
    (osmKey === 'amenity' && ['cinema', 'theatre', 'nightclub'].includes(osmVal)) ||
    (osmKey === 'leisure' && ['amusement_arcade', 'indoor_play', 'bowling_alley', 'water_park', 'dance'].includes(osmVal))
  ) {
    return { category: 'Entertainment & Travel', recurring: false };
  }

  // Housing & Utilities
  if (
    (osmKey === 'shop' && ['laundry', 'dry_cleaning', 'gas'].includes(osmVal)) ||
    (osmKey === 'office' && osmVal === 'estate_agent')
  ) {
    return { category: 'Housing & Utilities', recurring: false };
  }

  // Taxes & Fees
  if (osmKey === 'office' && ['government', 'insurance'].includes(osmVal)) {
    return { category: 'Taxes & Fees', recurring: false };
  }

  // Shopping & Gear
  if (
    (osmKey === 'shop' &&
      [
        'clothes',
        'shoes',
        'cosmetics',
        'chemist',
        'perfumery',
        'electronics',
        'furniture',
        'doityourself',
        'department_store',
        'variety_store',
        'sports',
        'outdoor',
        'books',
        'stationery',
        'toys',
        'baby_goods',
        'pet',
        'houseware',
        'interior_decoration',
        'kitchen',
        'bed',
        'bathroom_furnishing',
        'hardware',
        'paint',
        'power_tools',
        'tiles',
        'appliance',
        'hifi',
        'computer',
        'video_games',
        'video',
        'watches',
        'jewelry',
        'bag',
        'leather',
        'fashion_accessories',
        'gift',
        'kiosk',
        'newsagent',
        'mall',
        'photo',
        'camera',
        'music',
        'e-cigarette',
        'tobacco',
        'vacuum_cleaner',
        'printer_ink',
      ].includes(osmVal)) ||
    (osmKey === 'amenity' && ['parcel_locker', 'post_office', 'post_depot'].includes(osmVal))
  ) {
    return { category: 'Shopping & Gear', recurring: false };
  }

  return null;
}

const PL_REGIONS = new Set(['pl', 'eu', '150', '151', '001']);

// Map phraseKey -> { brand, category, recurring, priority }
const indexMap = new Map();

function cleanBrandDisplay(item) {
  const base =
    item.tags?.['brand:pl'] ||
    item.tags?.['name:pl'] ||
    item.tags?.brand ||
    item.tags?.name ||
    item.tags?.operator ||
    item.displayName ||
    '';
  return base.replace(/\s*\([^)]*\)\s*$/g, '').trim();
}

function tryRegisterAlias(rawAlias, brandDisplay, category, recurring, priority) {
  if (!rawAlias || typeof rawAlias !== 'string') return;
  const trimmed = rawAlias.replace(/\([^)]*\)/g, '').trim();
  if (!trimmed) return;
  if (genericRegexes.some((re) => re.test(trimmed))) return;

  const tokens = normalizeTokens(trimmed);
  if (tokens.length === 0 || tokens.length > 5) return;

  const phrase = tokens.join(' ');
  const foldedPhrase = foldPolishDiacritics(phrase);

  for (const key of new Set([phrase, foldedPhrase])) {
    if (BLOCKED_ALIASES.has(key)) continue;
    // Reject pure numbers
    if (/^\d+$/.test(key.replace(/\s+/g, ''))) continue;
    // Enforce >= 4 chars unless explicitly allowlisted short brand
    if (key.length < 4 && !ALLOWED_SHORT_BRANDS.has(key)) continue;

    const existing = indexMap.get(key);
    if (!existing || priority > existing.priority) {
      indexMap.set(key, {
        brand: brandDisplay,
        category,
        recurring: Boolean(recurring),
        priority,
      });
    }
  }
}

for (const [treeKey, treeObj] of Object.entries(nsiData)) {
  const mapped = mapTreeToCategory(treeKey);
  if (!mapped) continue;

  for (const item of treeObj.items || []) {
    const inc = (item.locationSet?.include || []).map((x) => String(x).toLowerCase());
    const exc = (item.locationSet?.exclude || []).map((x) => String(x).toLowerCase());
    if (exc.includes('pl')) continue;

    const isExplicitPl = inc.includes('pl');
    const isEurope = inc.includes('eu') || inc.includes('150') || inc.includes('151');
    const isGlobal = inc.includes('001');
    if (!isExplicitPl && !isEurope && !isGlobal) continue;

    // Priority: Explicit Poland (3) > Europe (2) > Global (1)
    const priority = isExplicitPl ? 3 : isEurope ? 2 : 1;
    const brandDisplay = cleanBrandDisplay(item);
    if (!brandDisplay) continue;

    const candidateAliases = [
      item.tags?.brand,
      item.tags?.['brand:pl'],
      item.tags?.name,
      item.tags?.['name:pl'],
      item.tags?.short_name,
      item.tags?.operator,
      item.displayName?.replace(/\s*\([^)]*\)\s*$/g, ''),
      ...(item.matchNames || []),
    ];

    for (const alias of candidateAliases) {
      tryRegisterAlias(alias, brandDisplay, mapped.category, mapped.recurring, priority);
    }
  }
}

// Sort deterministically by key
const sortedEntries = Array.from(indexMap.entries()).sort((a, b) =>
  a[0].localeCompare(b[0])
);

const compactObject = {};
for (const [key, val] of sortedEntries) {
  compactObject[key] = val.recurring
    ? [val.brand, val.category, 1]
    : [val.brand, val.category];
}

const outPath = path.join(rootDir, 'server/src/pko/osmPolandBrands.generated.ts');
const fileContent = `// AUTO-GENERATED by scripts/generate-osm-pl-brands.mjs from OpenStreetMap name-suggestion-index (BSD-3-Clause).
// Do not edit manually; re-run \`node scripts/generate-osm-pl-brands.mjs\` to update.
import type { ExpenseCategory } from '../../../shared/schemas';

export type CompactOsmBrandTuple =
  | readonly [brandName: string, category: ExpenseCategory]
  | readonly [brandName: string, category: ExpenseCategory, recurring: 1];

export const OSM_POLAND_BRAND_INDEX: Readonly<Record<string, CompactOsmBrandTuple>> = ${JSON.stringify(
  compactObject,
  null,
  2
)};
`;

fs.writeFileSync(outPath, fileContent, 'utf8');
console.log(
  `Generated ${sortedEntries.length} brand phrase keys into ${path.relative(rootDir, outPath)} (${(
    Buffer.byteLength(fileContent, 'utf8') / 1024
  ).toFixed(1)} KB)`
);
