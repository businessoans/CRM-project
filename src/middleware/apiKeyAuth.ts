import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

import { logger } from '../logger';

/**
 * API-key authentication for the call-control endpoints.
 *
 * Placing a call spends money on the SIP trunk, so these routes must not be
 * open to anyone who can reach the service (toll-fraud risk). Clients present
 * a key via either header:
 *
 *   Authorization: Bearer <key>
 *   X-API-Key: <key>
 *
 * Keys are compared by SHA-256 digest so the comparison never leaks key
 * material through timing, and so raw keys are never held in a structure we
 * might accidentally log.
 *
 * If NO keys are configured the middleware allows all requests (so mock/dev
 * runs stay frictionless) but logs a loud warning. Production safety is
 * enforced separately at startup: see assertAuthConfigured().
 */
export function apiKeyAuth(apiKeys: string[]) {
  const allowed = new Set(apiKeys.map(hashKey));
  const enabled = allowed.size > 0;

  if (!enabled) {
    logger.warn('API-key auth is DISABLED (no API_KEYS configured) — do not use in production');
  }

  return function apiKeyAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (!enabled) {
      next();
      return;
    }

    const presented = extractKey(req);
    if (!presented) {
      res.status(401).json({ error: 'Missing API key' });
      return;
    }
    if (!allowed.has(hashKey(presented))) {
      res.status(403).json({ error: 'Invalid API key' });
      return;
    }
    next();
  };
}

/**
 * Fail closed: refuse to start against a real PBX with no auth configured.
 * Call this at startup. Throws when driver is `ami` and no keys are set.
 */
export function assertAuthConfigured(driver: string, apiKeys: string[]): void {
  if (driver === 'ami' && apiKeys.length === 0) {
    throw new Error(
      'Refusing to start: ASTERISK_DRIVER=ami requires at least one API_KEYS entry ' +
        '(unauthenticated call origination is a toll-fraud risk).',
    );
  }
}

function extractKey(req: Request): string | undefined {
  const header = req.header('authorization');
  if (header) {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match) return match[1].trim();
  }
  const apiKeyHeader = req.header('x-api-key');
  if (apiKeyHeader && apiKeyHeader.trim() !== '') return apiKeyHeader.trim();
  return undefined;
}

function hashKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}
