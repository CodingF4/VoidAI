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
        // Transaction-level lock: safe with Neon's pooled (PgBouncer, transaction mode) URL,
        // where session-level advisory locks can get stuck across pooled connections.
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(727274)");
        for (const migration of MIGRATIONS) {
          for (const statement of migration.sql.split("--> statement-breakpoint")) {
            const sql = statement.trim();
            if (!sql) continue;
            // Savepoint so an "already exists" error doesn't abort the whole transaction.
            await client.query("SAVEPOINT stmt");
            try {
              await client.query(sql);
              await client.query("RELEASE SAVEPOINT stmt");
            } catch (error: any) {
              await client.query("ROLLBACK TO SAVEPOINT stmt");
              if (!ALREADY_EXISTS.has(error?.code)) throw error;
            }
          }
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
      // Housekeeping: drop expired login sessions (best effort).
      try {
        await client.query('DELETE FROM "session" WHERE "expire" < NOW()');
      } catch (error: any) {
        console.error("Could not clean up expired sessions:", error?.message);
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
