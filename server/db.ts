import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@shared/schema";
import { MIGRATIONS } from "./migrations.generated";

/** True when a Postgres database (Neon) is configured. Otherwise the app falls back to memory. */
export const hasDatabase = Boolean(process.env.DATABASE_URL);

let pool: Pool | undefined;

/** One small connection pool per server instance (Neon's pooled URL handles the rest). */
export function getPool(): Pool {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number(process.env.DB_POOL_MAX) || 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    // An idle connection dropping must not crash the server.
    pool.on("error", (error) => console.error("Database pool error:", error.message));
  }
  return pool;
}

export function getDb() {
  return drizzle(getPool(), { schema });
}

// Postgres error codes that just mean "this already exists": safe to skip when re-running.
const ALREADY_EXISTS = new Set(["42P07", "42710", "42701", "23505"]);

/**
 * Creates the tables if they are missing (same SQL that `drizzle-kit generate` produced, so it
 * also works on a database set up with `npm run db:push`). Safe to run many times, and safe when
 * several instances start at the same moment (an advisory lock makes them take turns).
 */
let schemaReady: Promise<void> | undefined;
export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const client = await getPool().connect();
      try {
        await client.query("SELECT pg_advisory_lock(727274)");
        try {
          for (const migration of MIGRATIONS) {
            for (const statement of migration.sql.split("--> statement-breakpoint")) {
              const sql = statement.trim();
              if (!sql) continue;
              try {
                await client.query(sql);
              } catch (error: any) {
                if (!ALREADY_EXISTS.has(error?.code)) throw error;
              }
            }
          }
          // Housekeeping: drop expired login sessions.
          await client.query('DELETE FROM "session" WHERE "expire" < NOW()');
        } finally {
          await client.query("SELECT pg_advisory_unlock(727274)");
        }
      } finally {
        client.release();
      }
    })().catch((error) => {
      schemaReady = undefined; // try again on the next request
      throw error;
    });
  }
  return schemaReady;
}
