/**
 * Shared Quantity-to-Words converter for GK CMS A4 Material Applications.
 * Converts integers, decimals, and large numbers into CAPITAL LETTERS English words
 * without rounding or altering the user's exact entered quantity.
 *
 * Examples:
 * - 100 L      -> 100 L (ONE HUNDRED LITRES ONLY)
 * - 110 L      -> 110 L (ONE HUNDRED TEN LITRES ONLY)
 * - 33 L       -> 33 L (THIRTY-THREE LITRES ONLY)
 * - 22 NOS.    -> 22 NOS. (TWENTY-TWO ONLY)
 * - 44.42 L    -> 44.42 L (FORTY-FOUR POINT FOUR TWO LITRES ONLY)
 * - 1,250 KG   -> 1,250 KG (ONE THOUSAND TWO HUNDRED FIFTY KILOGRAMS ONLY)
 */

const ONES = [
  'ZERO',
  'ONE',
  'TWO',
  'THREE',
  'FOUR',
  'FIVE',
  'SIX',
  'SEVEN',
  'EIGHT',
  'NINE',
  'TEN',
  'ELEVEN',
  'TWELVE',
  'THIRTEEN',
  'FOURTEEN',
  'FIFTEEN',
  'SIXTEEN',
  'SEVENTEEN',
  'EIGHTEEN',
  'NINETEEN',
];

const TENS = [
  '',
  '',
  'TWENTY',
  'THIRTY',
  'FORTY',
  'FIFTY',
  'SIXTY',
  'SEVENTY',
  'EIGHTY',
  'NINETY',
];

const SCALES = ['', 'THOUSAND', 'MILLION', 'BILLION', 'TRILLION', 'QUADRILLION'];

interface UnitWording {
  singular: string;
  plural: string;
  omitUnitWord?: boolean;
}

const UNIT_WORD_MAP: Record<string, UnitWording> = {
  L: { singular: 'LITRE', plural: 'LITRES' },
  LT: { singular: 'LITRE', plural: 'LITRES' },
  LTR: { singular: 'LITRE', plural: 'LITRES' },
  LTRS: { singular: 'LITRE', plural: 'LITRES' },
  LITRE: { singular: 'LITRE', plural: 'LITRES' },
  LITRES: { singular: 'LITRE', plural: 'LITRES' },
  LITER: { singular: 'LITRE', plural: 'LITRES' },
  LITERS: { singular: 'LITRE', plural: 'LITRES' },

  KG: { singular: 'KILOGRAM', plural: 'KILOGRAMS' },
  KGS: { singular: 'KILOGRAM', plural: 'KILOGRAMS' },
  KILOGRAM: { singular: 'KILOGRAM', plural: 'KILOGRAMS' },
  KILOGRAMS: { singular: 'KILOGRAM', plural: 'KILOGRAMS' },

  GM: { singular: 'GRAM', plural: 'GRAMS' },
  GMS: { singular: 'GRAM', plural: 'GRAMS' },
  GRAM: { singular: 'GRAM', plural: 'GRAMS' },
  GRAMS: { singular: 'GRAM', plural: 'GRAMS' },

  MT: { singular: 'METRIC TON', plural: 'METRIC TONS' },
  TON: { singular: 'TON', plural: 'TONS' },
  TONS: { singular: 'TON', plural: 'TONS' },
  TONNE: { singular: 'TONNE', plural: 'TONNES' },
  TONNES: { singular: 'TONNE', plural: 'TONNES' },

  NO: { singular: '', plural: '', omitUnitWord: true },
  NOS: { singular: '', plural: '', omitUnitWord: true },
  NUMBER: { singular: '', plural: '', omitUnitWord: true },
  NUMBERS: { singular: '', plural: '', omitUnitWord: true },

  PIECE: { singular: 'PIECE', plural: 'PIECES' },
  PIECES: { singular: 'PIECE', plural: 'PIECES' },
  PC: { singular: 'PIECE', plural: 'PIECES' },
  PCS: { singular: 'PIECE', plural: 'PIECES' },

  METER: { singular: 'METRE', plural: 'METRES' },
  METERS: { singular: 'METRE', plural: 'METRES' },
  METRE: { singular: 'METRE', plural: 'METRES' },
  METRES: { singular: 'METRE', plural: 'METRES' },
  MTR: { singular: 'METRE', plural: 'METRES' },
  MTRS: { singular: 'METRE', plural: 'METRES' },
  M: { singular: 'METRE', plural: 'METRES' },

  SQM: { singular: 'SQUARE METRE', plural: 'SQUARE METRES' },
  SQFT: { singular: 'SQUARE FOOT', plural: 'SQUARE FEET' },

  SET: { singular: 'SET', plural: 'SETS' },
  SETS: { singular: 'SET', plural: 'SETS' },
  KIT: { singular: 'KIT', plural: 'KITS' },
  KITS: { singular: 'KIT', plural: 'KITS' },
  PAIR: { singular: 'PAIR', plural: 'PAIRS' },
  PAIRS: { singular: 'PAIR', plural: 'PAIRS' },

  DRUM: { singular: 'DRUM', plural: 'DRUMS' },
  DRUMS: { singular: 'DRUM', plural: 'DRUMS' },
  TIN: { singular: 'TIN', plural: 'TINS' },
  TINS: { singular: 'TIN', plural: 'TINS' },
  CAN: { singular: 'CAN', plural: 'CANS' },
  CANS: { singular: 'CAN', plural: 'CANS' },
  BUCKET: { singular: 'BUCKET', plural: 'BUCKETS' },
  BUCKETS: { singular: 'BUCKET', plural: 'BUCKETS' },
  PAIL: { singular: 'PAIL', plural: 'PAILS' },
  PAILS: { singular: 'PAIL', plural: 'PAILS' },

  BAG: { singular: 'BAG', plural: 'BAGS' },
  BAGS: { singular: 'BAG', plural: 'BAGS' },
  BOX: { singular: 'BOX', plural: 'BOXES' },
  BOXES: { singular: 'BOX', plural: 'BOXES' },
  PACK: { singular: 'PACK', plural: 'PACKS' },
  PACKS: { singular: 'PACK', plural: 'PACKS' },
  PKT: { singular: 'PACKET', plural: 'PACKETS' },
  PACKET: { singular: 'PACKET', plural: 'PACKETS' },
  PACKETS: { singular: 'PACKET', plural: 'PACKETS' },
  ROLL: { singular: 'ROLL', plural: 'ROLLS' },
  ROLLS: { singular: 'ROLL', plural: 'ROLLS' },
  BUNDLE: { singular: 'BUNDLE', plural: 'BUNDLES' },
  BUNDLES: { singular: 'BUNDLE', plural: 'BUNDLES' },
  BOTTLE: { singular: 'BOTTLE', plural: 'BOTTLES' },
  BOTTLES: { singular: 'BOTTLE', plural: 'BOTTLES' },
  CYLINDER: { singular: 'CYLINDER', plural: 'CYLINDERS' },
  CYLINDERS: { singular: 'CYLINDER', plural: 'CYLINDERS' },
  LENGTH: { singular: 'LENGTH', plural: 'LENGTHS' },
  LENGTHS: { singular: 'LENGTH', plural: 'LENGTHS' },
};

function convertUnder1000(n: number): string {
  const parts: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rem = n % 100;

  if (hundreds > 0) {
    parts.push(`${ONES[hundreds]} HUNDRED`);
  }
  if (rem >= 20) {
    const ten = Math.floor(rem / 10);
    const one = rem % 10;
    if (one > 0) {
      parts.push(`${TENS[ten]}-${ONES[one]}`);
    } else {
      parts.push(TENS[ten]);
    }
  } else if (rem > 0) {
    parts.push(ONES[rem]);
  }
  return parts.join(' ');
}

function integerStringToWords(intStr: string): string {
  const normalized = intStr.replace(/^0+/, '') || '0';
  if (normalized === '0') return 'ZERO';

  // Split into 3-digit groups from right to left so arbitrarily large integers never lose precision
  const groups: number[] = [];
  for (let i = normalized.length; i > 0; i -= 3) {
    const start = Math.max(0, i - 3);
    groups.push(Number(normalized.slice(start, i)));
  }

  if (groups.length > SCALES.length) {
    // Fallback for extremely huge numbers: spell digits individually
    return normalized
      .split('')
      .map((d) => ONES[Number(d)])
      .join(' ');
  }

  const parts: string[] = [];
  for (let idx = groups.length - 1; idx >= 0; idx--) {
    const val = groups[idx];
    if (val === 0) continue;
    const words = convertUnder1000(val);
    const scale = SCALES[idx];
    parts.push(scale ? `${words} ${scale}` : words);
  }
  return parts.join(' ');
}

function resolveUnitWord(unitRaw: string, isSingular: boolean): string {
  const trimmed = String(unitRaw || '').trim();
  if (!trimmed) return '';
  const key = trimmed.replace(/\./g, '').replace(/\s+/g, '').toUpperCase();
  const mapped = UNIT_WORD_MAP[key];
  if (mapped) {
    if (mapped.omitUnitWord) return '';
    return isSingular ? mapped.singular : mapped.plural;
  }
  // Custom unit: preserve cleanly in uppercase
  return trimmed.toUpperCase();
}

export interface ParsedQuantityResult {
  valid: boolean;
  displayQuantity: string;
  numericValue: number;
  wordsOnly: string; // e.g., "ONE HUNDRED LITRES ONLY"
  formattedCell: string; // e.g., "100 L (ONE HUNDRED LITRES ONLY)"
}

/**
 * Parses a raw quantity string without rounding and produces CAPITAL LETTERS English words.
 * Returns { valid: false, wordsOnly: '', formattedCell: '' } for blank or invalid inputs.
 */
export function convertQuantityToWords(rawInput: string | number | null | undefined, unitRaw = ''): ParsedQuantityResult {
  const raw = String(rawInput ?? '').trim();
  const unit = String(unitRaw ?? '').trim();

  if (!raw) {
    return { valid: false, displayQuantity: '', numericValue: 0, wordsOnly: '', formattedCell: '' };
  }

  // Strip commas for parsing, but preserve original formatted number string for display
  const stripped = raw.replace(/,/g, '');

  // Strictly accept non-negative integer or decimal (e.g., "100", "44.42", "0.5", "1250")
  if (!/^\d+(\.\d+)?$/.test(stripped)) {
    return { valid: false, displayQuantity: raw, numericValue: NaN, wordsOnly: '', formattedCell: raw };
  }

  const numericValue = Number(stripped);
  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return { valid: false, displayQuantity: raw, numericValue: numericValue || 0, wordsOnly: '', formattedCell: raw };
  }

  const [intPartRaw, decPartRaw] = stripped.split('.');
  const intWords = integerStringToWords(intPartRaw);

  let numberWords = intWords;
  if (decPartRaw && decPartRaw.length > 0) {
    const decDigitsWords = decPartRaw
      .split('')
      .map((d) => ONES[Number(d)])
      .join(' ');
    numberWords = `${intWords} POINT ${decDigitsWords}`;
  }

  // Singular only when exact value is 1 (e.g., 1 L -> ONE LITRE ONLY; 1.5 L -> ONE POINT FIVE LITRES ONLY)
  const isSingular = numericValue === 1 && !decPartRaw;
  const unitWord = resolveUnitWord(unit, isSingular);
  const wordsOnly = unitWord ? `${numberWords} ${unitWord} ONLY` : `${numberWords} ONLY`;

  const qtyWithUnit = unit ? `${raw} ${unit}` : raw;
  const formattedCell = `${qtyWithUnit} (${wordsOnly})`;

  return {
    valid: true,
    displayQuantity: raw,
    numericValue,
    wordsOnly,
    formattedCell,
  };
}
