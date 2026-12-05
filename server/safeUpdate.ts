/**
 * Non-destructive partial-update helpers for SiteLedger.
 * Guarantees:
 * 1. Omitted (undefined) fields always retain their existing database value.
 * 2. Empty strings ("") or null never overwrite an existing saved value
 *    unless the field name is explicitly listed in req.body.clear_fields.
 * 3. Numeric fields never accidentally reset to 0 when omitted or blank.
 */

export function parseClearFields(body: Record<string, unknown> | undefined): Set<string> {
  const raw = body?.clear_fields;
  if (!Array.isArray(raw)) return new Set<string>();
  return new Set(raw.map((v) => String(v).trim()).filter(Boolean));
}

export function mergeText(
  incoming: unknown,
  existing: string | null | undefined,
  fieldName: string,
  clearFields: Set<string>,
  options?: { upper?: boolean; lower?: boolean; maxLen?: number; required?: boolean }
): string {
  const prev = existing ?? '';
  if (incoming === undefined || incoming === null) {
    return prev;
  }
  let next = String(incoming).trim();
  if (next === '') {
    if (options?.required) {
      return prev;
    }
    if (prev !== '' && !clearFields.has(fieldName)) {
      return prev;
    }
    return '';
  }
  if (options?.upper) next = next.toUpperCase();
  if (options?.lower) next = next.toLowerCase();
  if (options?.maxLen && next.length > options.maxLen) next = next.slice(0, options.maxLen);
  return next;
}

export function mergeNumber(
  incoming: unknown,
  existing: number | null | undefined,
  fieldName: string,
  clearFields: Set<string>,
  options?: { min?: number; max?: number; round2?: boolean }
): number {
  const prev = Number.isFinite(Number(existing)) ? Number(existing) : 0;
  if (incoming === undefined || incoming === null || incoming === '') {
    if (clearFields.has(fieldName)) return 0;
    return prev;
  }
  const num = Number(incoming);
  if (!Number.isFinite(num)) {
    return prev;
  }
  let out = num;
  if (options?.min !== undefined) out = Math.max(options.min, out);
  if (options?.max !== undefined) out = Math.min(options.max, out);
  if (options?.round2) out = Math.round(out * 100) / 100;
  return out;
}

export function mergeNullableId(
  incoming: unknown,
  existing: number | null | undefined,
  fieldName: string,
  clearFields: Set<string>
): number | null {
  const prev = existing ?? null;
  if (incoming === undefined) return prev;
  if (incoming === null || incoming === '') {
    return clearFields.has(fieldName) ? null : prev;
  }
  const num = Number(incoming);
  return Number.isInteger(num) && num > 0 ? num : prev;
}

export function mergeBoolInt(incoming: unknown, existing: number | boolean | null | undefined): number {
  if (incoming === undefined || incoming === null) {
    return existing ? 1 : 0;
  }
  if (typeof incoming === 'boolean') return incoming ? 1 : 0;
  if (typeof incoming === 'number') return incoming ? 1 : 0;
  if (typeof incoming === 'string') {
    const lower = incoming.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return 1;
    if (lower === 'false' || lower === '0') return 0;
    return existing ? 1 : 0;
  }
  return existing ? 1 : 0;
}

export function mergeEnum(
  incoming: unknown,
  existing: string | null | undefined,
  allowed: readonly string[],
  fallback: string
): string {
  if (incoming !== undefined && incoming !== null && allowed.includes(String(incoming))) {
    return String(incoming);
  }
  if (existing && allowed.includes(existing)) {
    return existing;
  }
  return fallback;
}
