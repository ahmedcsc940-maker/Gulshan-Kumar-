import type { NextFunction, Response } from 'express';
import { db } from './db.ts';
import { resolveUserFromAuthHeader, type AuthedRequest } from './auth.ts';

/**
 * Idempotency middleware for offline-queue replays and retried write requests.
 * When a client supplies `X-Idempotency-Key` on POST/PUT/PATCH, we deduplicate
 * identical replays scoped to (idempotency_key, user_id, method, path) so retries
 * never double-insert records.
 */
export function idempotencyMiddleware(req: AuthedRequest, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH'].includes(method)) {
    next();
    return;
  }

  const rawKey = req.headers['x-idempotency-key'];
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key || key.length < 8 || key.length > 128) {
    next();
    return;
  }

  // Skip auth, sync & DR agent endpoints
  if (
    req.path.startsWith('/auth/') ||
    req.path.startsWith('/sync/') ||
    req.path.startsWith('/dr/') ||
    req.path.startsWith('/pdf-tools/')
  ) {
    next();
    return;
  }

  const user = req.user || resolveUserFromAuthHeader(req);
  const userId = user?.id ?? 0;
  const scopedKey = `${userId}:${method}:${req.path}:${key}`;

  try {
    const existing = db
      .prepare(
        `SELECT status_code, response_json
         FROM idempotency_keys
         WHERE idempotency_key = ?`
      )
      .get(scopedKey) as { status_code: number; response_json: string } | undefined;

    if (existing) {
      res.setHeader('X-Idempotency-Replay', '1');
      try {
        res.status(existing.status_code).json(JSON.parse(existing.response_json));
      } catch {
        res.status(existing.status_code).send(existing.response_json);
      }
      return;
    }
  } catch {
    // Non-fatal; proceed normally
  }

  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const statusCode = res.statusCode || 200;
    if (statusCode >= 200 && statusCode < 300) {
      try {
        const serialized = JSON.stringify(body ?? {});
        if (serialized.length <= 250_000) {
          db.prepare(
            `INSERT OR IGNORE INTO idempotency_keys (idempotency_key, user_id, method, path, status_code, response_json)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(scopedKey, userId || null, method, req.path, statusCode, serialized);
        }
        // Opportunistic cleanup of keys older than 7 days
        db.prepare(`DELETE FROM idempotency_keys WHERE created_at < datetime('now', '-7 days')`).run();
      } catch {
        // Non-fatal
      }
    }
    return originalJson(body);
  }) as typeof res.json;

  next();
}
