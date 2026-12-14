import { db } from './db.ts';
import { isValidIfscCode, normalizeIfscCode } from './bankCrypto.ts';

export interface IfscLookupResult {
  found: boolean;
  ifsc_code: string;
  bank_name: string;
  branch_name: string;
  city: string;
  district: string;
  state: string;
  address: string;
  micr_code: string;
  source: 'rbi_api' | 'local_db' | 'bank_prefix' | 'not_found';
}

const IFSC_BANK_PREFIX_MAP: Record<string, string> = {
  SBIN: 'State Bank of India',
  HDFC: 'HDFC Bank',
  ICIC: 'ICICI Bank',
  UTIB: 'Axis Bank',
  PUNB: 'Punjab National Bank',
  BARB: 'Bank of Baroda',
  CNRB: 'Canara Bank',
  UBIN: 'Union Bank of India',
  BKID: 'Bank of India',
  IDIB: 'Indian Bank',
  IOBA: 'Indian Overseas Bank',
  UCBA: 'UCO Bank',
  CBIN: 'Central Bank of India',
  MAHB: 'Bank of Maharashtra',
  PSIB: 'Punjab & Sind Bank',
  KKBK: 'Kotak Mahindra Bank',
  INDB: 'IndusInd Bank',
  YESB: 'Yes Bank',
  FDRL: 'Federal Bank',
  IDFB: 'IDFC First Bank',
  IBKL: 'IDBI Bank',
  BAND: 'Bandhan Bank',
  RATN: 'RBL Bank',
  SIBL: 'South Indian Bank',
  KARB: 'Karnataka Bank',
  KVBL: 'Karur Vysya Bank',
  TMBL: 'Tamilnad Mercantile Bank',
  CIUB: 'City Union Bank',
  JAKA: 'Jammu & Kashmir Bank',
  AUBL: 'AU Small Finance Bank',
  ESFB: 'Equitas Small Finance Bank',
  UJVN: 'Ujjivan Small Finance Bank',
  JSFB: 'Jana Small Finance Bank',
  SURY: 'Suryoday Small Finance Bank',
  UTKS: 'Utkarsh Small Finance Bank',
  IPOS: 'India Post Payments Bank',
  AIRP: 'Airtel Payments Bank',
  PYTM: 'Paytm Payments Bank',
  FINO: 'Fino Payments Bank',
  DBSS: 'DBS Bank India',
  SCBL: 'Standard Chartered Bank',
  HSBC: 'HSBC Bank',
  CITI: 'Citibank',
  AGVB: 'Assam Gramin Vikash Bank',
  BGVB: 'Bangiya Gramin Vikash Bank',
  BARB0BGGB: 'Baroda Gujarat Gramin Bank',
  SBIN0RR: 'Regional Rural Bank',
};

interface CacheEntry {
  result: IfscLookupResult;
  expiresAt: number;
}

const IFSC_CACHE = new Map<string, CacheEntry>();
const IFSC_CACHE_MAX = 600;
const IFSC_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const IFSC_MISS_TTL_MS = 10 * 60 * 1000; // 10 minutes for transient/miss

/**
 * Normalizes an IFSC code and safely corrects common OCR typo where the 5th character
 * is letter 'O' instead of digit '0'.
 */
export function normalizeAndFixIfsc(raw: string): string {
  let clean = normalizeIfscCode(raw).replace(/[^A-Z0-9]/g, '');
  if (clean.length === 11 && /^[A-Z]{4}O[A-Z0-9]{6}$/.test(clean)) {
    clean = `${clean.slice(0, 4)}0${clean.slice(5)}`;
  }
  return clean;
}

function toCleanTitleCase(value: string): string {
  const trimmed = String(value || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  // Keep mixed-case values as-is if not all uppercase
  if (trimmed !== trimmed.toUpperCase()) return trimmed;
  return trimmed
    .toLowerCase()
    .replace(/\b([a-z0-9])/g, (m) => m.toUpperCase())
    .replace(/\b(Of|And|The|In|At|For|To)\b/g, (m) => m.toLowerCase())
    .replace(/^([a-z])/, (m) => m.toUpperCase())
    .replace(/\b(Sbi|Hdfc|Icici|Idbi|Uco|Iob|Pnb|Bob|Rbl|Dbs|Hsbc|Au|Iocl|Bhel|Ntpc|Ongc|Midc|Gidc|Iti|Bsnl)\b/gi, (m) =>
      m.toUpperCase()
    );
}

function setCache(code: string, result: IfscLookupResult, ttlMs: number): void {
  if (IFSC_CACHE.size >= IFSC_CACHE_MAX) {
    const oldestKey = IFSC_CACHE.keys().next().value;
    if (oldestKey) IFSC_CACHE.delete(oldestKey);
  }
  IFSC_CACHE.set(code, { result, expiresAt: Date.now() + ttlMs });
}

function lookupLocalDbIfsc(cleanIfsc: string): IfscLookupResult | null {
  try {
    const row = db
      .prepare(
        `SELECT bank_name, branch_name
         FROM worker_bank_accounts
         WHERE UPPER(TRIM(ifsc_code)) = ?
           AND TRIM(COALESCE(branch_name, '')) != ''
           AND COALESCE(is_deleted, 0) = 0
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(cleanIfsc) as { bank_name?: string; branch_name?: string } | undefined;
    if (row && row.branch_name && row.branch_name.trim()) {
      return {
        found: true,
        ifsc_code: cleanIfsc,
        bank_name: String(row.bank_name || IFSC_BANK_PREFIX_MAP[cleanIfsc.slice(0, 4)] || '').trim(),
        branch_name: row.branch_name.trim(),
        city: '',
        district: '',
        state: '',
        address: '',
        micr_code: '',
        source: 'local_db',
      };
    }
  } catch {
    // Non-fatal
  }
  return null;
}

/**
 * Auto-detects Bank Name & Branch Name from a validated 11-character RBI IFSC code.
 * Strict regex validation prevents SSRF/URL injection.
 * Uses in-memory cache -> Razorpay RBI IFSC Directory -> local DB history -> 4-char bank prefix fallback.
 */
export async function lookupIfscDetails(rawIfsc: string): Promise<IfscLookupResult> {
  const cleanIfsc = normalizeAndFixIfsc(rawIfsc);
  if (!isValidIfscCode(cleanIfsc)) {
    return {
      found: false,
      ifsc_code: cleanIfsc,
      bank_name: '',
      branch_name: '',
      city: '',
      district: '',
      state: '',
      address: '',
      micr_code: '',
      source: 'not_found',
    };
  }

  const cached = IFSC_CACHE.get(cleanIfsc);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  // Strict allowlisted RBI IFSC API (code already strictly validated against /^[A-Z]{4}0[A-Z0-9]{6}$/)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const resp = await fetch(`https://ifsc.razorpay.com/${cleanIfsc}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'GK-CMS/1.0' },
        signal: controller.signal,
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          BANK?: string;
          BRANCH?: string;
          CITY?: string;
          DISTRICT?: string;
          STATE?: string;
          ADDRESS?: string;
          MICR?: string | null;
          IFSC?: string;
        };
        const rawBranch = String(data?.BRANCH || '').trim();
        const rawBank = String(data?.BANK || '').trim();
        const rawCity = String(data?.CITY || '').trim();
        const rawDistrict = String(data?.DISTRICT || '').trim();
        const rawState = String(data?.STATE || '').trim();
        const rawAddress = String(data?.ADDRESS || '').trim();
        const rawMicr = String(data?.MICR || '').trim();

        if (rawBranch || rawBank) {
          const result: IfscLookupResult = {
            found: Boolean(rawBranch),
            ifsc_code: cleanIfsc,
            bank_name: rawBank || IFSC_BANK_PREFIX_MAP[cleanIfsc.slice(0, 4)] || '',
            branch_name: toCleanTitleCase(rawBranch),
            city: toCleanTitleCase(rawCity),
            district: toCleanTitleCase(rawDistrict),
            state: toCleanTitleCase(rawState),
            address: rawAddress,
            micr_code: rawMicr,
            source: 'rbi_api',
          };
          setCache(cleanIfsc, result, IFSC_CACHE_TTL_MS);
          return result;
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Network timeout or offline — fall through to local DB / prefix fallback
  }

  const localHit = lookupLocalDbIfsc(cleanIfsc);
  if (localHit) {
    setCache(cleanIfsc, localHit, IFSC_MISS_TTL_MS);
    return localHit;
  }

  const prefixBank = IFSC_BANK_PREFIX_MAP[cleanIfsc.slice(0, 4)] || '';
  const fallback: IfscLookupResult = {
    found: false,
    ifsc_code: cleanIfsc,
    bank_name: prefixBank,
    branch_name: '',
    city: '',
    district: '',
    state: '',
    address: '',
    micr_code: '',
    source: prefixBank ? 'bank_prefix' : 'not_found',
  };
  setCache(cleanIfsc, fallback, IFSC_MISS_TTL_MS);
  return fallback;
}

/**
 * Batch IFSC lookup with deduplication and bounded concurrency for bulk Excel/CSV/PDF imports.
 */
export async function lookupIfscBatch(rawCodes: string[], maxUnique = 40): Promise<Map<string, IfscLookupResult>> {
  const uniqueCodes: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawCodes) {
    const clean = normalizeAndFixIfsc(raw);
    if (!isValidIfscCode(clean) || seen.has(clean)) continue;
    seen.add(clean);
    uniqueCodes.push(clean);
    if (uniqueCodes.length >= maxUnique) break;
  }

  const results = new Map<string, IfscLookupResult>();
  const concurrency = 6;
  let idx = 0;

  async function worker(): Promise<void> {
    while (idx < uniqueCodes.length) {
      const current = uniqueCodes[idx++];
      if (!current) break;
      const res = await lookupIfscDetails(current);
      results.set(current, res);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, uniqueCodes.length) }, () => worker());
  await Promise.all(runners);
  return results;
}
