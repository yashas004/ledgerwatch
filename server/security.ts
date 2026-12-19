import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

// Ephemeral per-boot HMAC key (reads optional env var or generates CSPRNG fallback in memory)
const SESSION_HMAC_SECRET =
  process.env.LEDGERWATCH_SESSION_SECRET?.trim() ||
  crypto.randomBytes(32).toString('hex');

export function signAuditToken(auditId: string): string {
  return crypto
    .createHmac('sha256', SESSION_HMAC_SECRET)
    .update(`ledgerwatch:audit:${auditId}`)
    .digest('base64url');
}

export function verifyAuditToken(auditId: string, providedToken: string | undefined): boolean {
  if (!auditId || !providedToken) return false;
  const expected = signAuditToken(auditId);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(providedToken.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractRequestToken(req: Request): string | undefined {
  const headerToken = req.header('x-audit-token')?.trim();
  if (headerToken) return headerToken;
  const authHeader = req.header('authorization')?.trim();
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return undefined;
}

export function isValidAuditId(id: string): boolean {
  return /^lw_[a-f0-9]{12}$/.test(id);
}

export function isValidEntityId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{3,80}$/.test(id);
}

export function sanitizeFileName(raw: string): string {
  const base = raw
    .replace(/\\/g, '/')
    .split('/')
    .pop() ?? 'upload.csv';
  const cleaned = base
    .replace(/[\u0000-\u001F\u007F<>:"|?*]/g, '')
    .replace(/\.\.+/g, '.')
    .trim()
    .slice(0, 140);
  return cleaned || 'payment_export.csv';
}

export function securityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
  }

  next();
}

export function sameOriginMutationGuard(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.path.startsWith('/api/')) {
    next();
    return;
  }

  const isMutating = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE';
  if (!isMutating) {
    next();
    return;
  }

  // Verify Origin header matches Host / X-Forwarded-Host when sent by browsers (CSRF defense)
  const origin = req.header('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const forwardedHost = req.header('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase();
      const host = req.header('host')?.trim().toLowerCase();
      const allowedHosts = new Set([forwardedHost, host].filter(Boolean));
      if (allowedHosts.size > 0 && !allowedHosts.has(originHost)) {
        res.status(403).json({
          error: 'Cross-origin API mutation rejected by origin verification policy.',
        });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Malformed Origin header rejected.' });
      return;
    }
  }

  // Enforce JSON Content-Type on POST/PUT/PATCH requests with bodies
  if (req.method !== 'DELETE') {
    const contentType = req.header('content-type')?.toLowerCase() ?? '';
    if (contentType && !contentType.includes('application/json')) {
      res.status(415).json({
        error: 'Unsupported Content-Type. API endpoints accept application/json payloads.',
      });
      return;
    }
  }

  next();
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  label: string;
}

export function createRateLimiter(options: RateLimiterOptions) {
  const buckets = new Map<string, number[]>();
  let lastPrune = Date.now();

  return function rateLimit(req: Request, res: Response, next: NextFunction): void {
    const ip =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'unknown';
    const now = Date.now();

    // Periodic pruning to prevent unbounded memory growth
    if (now - lastPrune > options.windowMs * 2) {
      for (const [key, tsList] of buckets.entries()) {
        const fresh = tsList.filter((t) => now - t < options.windowMs);
        if (fresh.length === 0) buckets.delete(key);
        else buckets.set(key, fresh);
      }
      lastPrune = now;
    }

    const timestamps = (buckets.get(ip) ?? []).filter((ts) => now - ts < options.windowMs);
    const remaining = Math.max(0, options.maxRequests - timestamps.length);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, remaining - 1)));

    if (timestamps.length >= options.maxRequests) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((options.windowMs - (now - timestamps[0])) / 1000)
      );
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Rate limit exceeded for ${options.label} (max ${options.maxRequests} requests/min). Retry in ${retryAfterSec}s.`,
      });
      return;
    }

    timestamps.push(now);
    buckets.set(ip, timestamps);
    next();
  };
}

export function structuredLog(
  level: 'INFO' | 'WARN' | 'ERROR',
  event: string,
  meta: Record<string, unknown> = {}
): void {
  const payload = {
    severity: level,
    service: 'ledgerwatch',
    event,
    timestamp: new Date().toISOString(),
    ...meta,
  };
  if (level === 'ERROR') {
    console.error(JSON.stringify(payload));
  } else {
    console.log(JSON.stringify(payload));
  }
}
