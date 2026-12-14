import { apiFetch } from './api';

export interface ClientIfscResult {
  ok: boolean;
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

const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const clientCache = new Map<string, ClientIfscResult>();

export function isValidClientIfsc(code: string): boolean {
  return IFSC_REGEX.test(String(code || '').trim().toUpperCase());
}

export async function lookupIfscClient(rawCode: string): Promise<ClientIfscResult | null> {
  const clean = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!IFSC_REGEX.test(clean)) return null;

  const cached = clientCache.get(clean);
  if (cached) return cached;

  try {
    const res = await apiFetch<ClientIfscResult>(`/api/worker-bank-accounts/ifsc/${encodeURIComponent(clean)}`, {
      allowOfflineQueue: false,
    });
    if (res && res.ok) {
      clientCache.set(clean, res);
      return res;
    }
  } catch {
    // Non-fatal; allow manual branch entry
  }
  return null;
}
