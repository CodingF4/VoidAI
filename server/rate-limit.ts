import { createHmac } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { getPool, hasDatabase } from "./db";

type Counter = { hits: number; expires: number };
const local = new Map<string, Counter>();
const day = 86_400_000;

// Use one atomic increment per attempt. Fixed windows align across workers and
// the daily budget resets at midnight UTC. No raw IP addresses are stored.
export async function consume(scope: string, key: string, windowMs: number, max: number, now = Date.now()) {
  const expires = (Math.floor(now / windowMs) + 1) * windowMs;
  const digest = createHmac("sha256", process.env.SESSION_SECRET!).update(key).digest("hex");
  const bucket = [scope, digest, expires].join(":");
  let hits: number;
  if (hasDatabase) {
    const pool = getPool();
    const result = await pool.query<{ hits: number }>(
      `INSERT INTO request_limits (bucket, hits, expires_at) VALUES ($1, 1, $2)
       ON CONFLICT (bucket) DO UPDATE SET hits = request_limits.hits + 1
       WHERE request_limits.hits <= $3 RETURNING hits`,
      [bucket, new Date(expires), max]);
    hits = result.rows[0]?.hits ?? max + 2;
    if (Math.random() < 0.02) {
      await pool.query(`DELETE FROM request_limits WHERE bucket IN
        (SELECT bucket FROM request_limits WHERE expires_at <= now() ORDER BY expires_at LIMIT 250)`)
        .catch(() => console.warn("request_limit_cleanup_failed"));
    }
  } else {
    if (process.env.VERCEL || process.env.NODE_ENV === "production") throw new Error("Shared counters unavailable");
    if (local.size >= 5000) {
      local.forEach((entry, id) => { if (entry.expires <= now) local.delete(id); });
      if (local.size >= 5000 && !local.has(bucket)) throw new Error("Counter capacity reached");
    }
    hits = (local.get(bucket)?.hits ?? 0) + 1;
    local.set(bucket, { hits, expires });
  }
  return { hits, allowed: hits <= max, retry: Math.ceil((expires - now) / 1000) };
}

export class LimitError extends Error {
  constructor(readonly status: 429 | 503, readonly retry: number, message: string) {
    super(message);
  }
  send(res: Response) {
    return res.set("Retry-After", String(this.retry)).status(this.status).json({ message: this.message });
  }
}

function unavailable() {
  console.error("request_limit_unavailable");
  return new LimitError(503, 5, "Service temporarily unavailable. Please try again shortly.");
}

export async function reserveGeminiAttempt() {
  const cap = Number(process.env.GEMINI_DAILY_REQUEST_LIMIT ?? 1000);
  if (!Number.isSafeInteger(cap) || cap < 0 || cap > 2_000_000_000) throw unavailable();
  const result = await consume("gemini", "global", day, cap).catch(() => { throw unavailable(); });
  if (result.hits === Math.ceil(cap * 0.8) || result.hits === cap || result.hits === cap + 1) {
    console.warn(JSON.stringify({ event: "gemini_daily_usage", attempts: result.hits, cap }));
  }
  if (!result.allowed) throw new LimitError(429, result.retry, "Daily AI limit reached. Please try again after midnight UTC.");
}

export function rateLimit(options: {
  scope: string;
  windowMs: number;
  max: number;
  message: string;
  key?: (req: Request) => string;
}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = options.key?.(req) ?? req.ip ?? "unknown";
      const result = await consume(options.scope, key, options.windowMs, options.max);
      if (!result.allowed) return new LimitError(429, result.retry, options.message).send(res);
    } catch {
      return unavailable().send(res);
    }
    next();
  };
}
