import type { Request, Response, NextFunction } from "express";

/**
 * Tiny in-memory rate limiter (no extra dependency).
 * Counts requests per key (the signed-in user, or the client IP) inside a time window.
 * Note: on Vercel each serverless instance has its own counters, so this is a best-effort
 * guard, not a hard guarantee. A shared store (e.g. Upstash Redis) would make it exact.
 */
export function rateLimit(options: {
  windowMs: number;
  max: number;
  message?: string;
  key?: (req: Request) => string;
}) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = options.key ? options.key(req) : req.ip || "unknown";
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + options.windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;

    // Keep the map from growing forever.
    if (hits.size > 5000) {
      hits.forEach((v, k) => { if (v.resetAt <= now) hits.delete(k); });
    }

    if (entry.count > options.max) {
      res.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000).toString());
      return res.status(429).json({ message: options.message || "Too many requests. Please slow down." });
    }
    next();
  };
}
