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
      // Server-side limits so a stuck query fails fast instead of hanging until Vercel's 60 s timeout.
      statement_timeout: 15_000,
      query_timeout: 20_000,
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
const REQUIRED_TABLES = ["users", "messages", "conversations", "preferences", "session"];

/**
 * Makes sure the tables exist. Cheap when they already do: one catalog lookup, no locks and no DDL.
 * Only when something is missing does it run the migration SQL, serialized with a transaction-level
 * advisory lock (safe with Neon's pooled URL, unlike session-level locks).
 */
let schemaReady: Promise<void> | undefined;
export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = checkOrCreateSchema().catch((error) => {
      schemaReady = undefined; // try again on the next request
      throw error;
    });
  }
  return schemaReady;
}

async function checkOrCreateSchema(): Promise<void> {
  const client = await getPool().connect();
  try {
    const { rows } = await client.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1)`,
      [REQUIRED_TABLES],
    );
    if (rows.length === REQUIRED_TABLES.length) return; // everything is there already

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
  } finally {
    client.release();
  }
}
