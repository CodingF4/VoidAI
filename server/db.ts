import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@shared/schema";
import { MIGRATIONS } from "./migrations.generated";

/** True when a Postgres database (Neon) is configured. Otherwise the app falls back to memory. */
export const hasDatabase = Boolean(process.env.DATABASE_URL);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Errors that usually mean "the database was asleep or the network hiccuped": worth retrying. */
export function isTransientDbError(error: any): boolean {
  const code = String(error?.code ?? "");
  if (["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "57P01", "57P02", "57P03", "08000", "08003", "08006", "08001", "08004", "53300"].includes(code)) return true;
  const text = `${error?.message ?? ""} ${error?.cause?.message ?? ""}`.toLowerCase();
  return /timeout|timed out|connection terminated|socket hang up|server closed the connection|too many connections|starting up/.test(text);
}

/**
 * A pg Pool that retries opening a NEW connection a few times when the failure looks transient
 * (for example Neon waking up from sleep). Everything that talks to Postgres goes through the pool
 * (drizzle queries and the session store), so they all get the retries.
 */
class RetryingPool extends Pool {
  private async connectWithRetry(): Promise<any> {
    const delays = [300, 900, 2000];
    for (let attempt = 0; ; attempt++) {
      try {
        return await super.connect();
      } catch (error) {
        if (attempt >= delays.length || !isTransientDbError(error)) throw error;
        console.warn(`Database connection failed (attempt ${attempt + 1}), retrying: ${(error as Error).message}`);
        await sleep(delays[attempt]);
      }
    }
  }

  connect(cb?: any): any {
    if (typeof cb === "function") {
      this.connectWithRetry().then(
        (client) => cb(undefined, client, client.release.bind(client)),
        (error) => cb(error, undefined, () => {}),
      );
      return undefined;
    }
    return this.connectWithRetry();
  }
}

function makePool(connectionString: string, max: number): Pool {
  const pool = new RetryingPool({
    connectionString,
    max,
    idleTimeoutMillis: 10_000,
    // Neon compute can take a few seconds to wake from sleep: give it time before giving up.
    connectionTimeoutMillis: 15_000,
    // Server-side limits so a stuck query fails fast instead of hanging until Vercel's 60 s timeout.
    statement_timeout: 20_000,
    query_timeout: 25_000,
  });
  // An idle connection dropping must not crash the server.
  pool.on("error", (error) => console.error("Database pool error:", error.message));
  return pool;
}

let pool: Pool | undefined;

/** Pool for normal queries and sessions: uses the pooled URL (Neon's PgBouncer). */
export function getPool(): Pool {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (!pool) pool = makePool(process.env.DATABASE_URL, Number(process.env.DB_POOL_MAX) || 3);
  return pool;
}

let ddlPool: Pool | undefined;

/** Pool for the one-time table creation: the direct (unpooled) URL when Neon provides it. */
function getDdlPool(): Pool {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!ddlPool) ddlPool = makePool(url, 1);
  return ddlPool;
}

export function getDb() {
  return drizzle(getPool(), { schema });
}

// Postgres error codes that just mean "this already exists": safe to skip when re-running.
const ALREADY_EXISTS = new Set(["42P07", "42710", "42701", "23505"]);
const REQUIRED_TABLES = ["users", "messages", "conversations", "preferences", "session", "uploads", "request_limits"];

/**
 * Makes sure the tables exist. Cheap when they already do: one catalog lookup, no locks and no DDL.
 * Only when something is missing does it run the migration SQL, serialized with a transaction-level
 * advisory lock (safe with Neon's pooled URL, unlike session-level locks).
 *
 * Success is remembered for the life of the instance. Failure is NEVER remembered: the next call
 * tries again (with a short pause if the last failure was very recent), so one bad cold start
 * can't leave an instance failing forever.
 */
let schemaReady: Promise<void> | undefined;
let lastFailureAt = 0;

export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    const wait = Math.max(0, 500 - (Date.now() - lastFailureAt));
    schemaReady = (wait ? sleep(wait) : Promise.resolve())
      .then(() => checkOrCreateSchema())
      .catch((error) => {
        schemaReady = undefined;
        lastFailureAt = Date.now();
        throw error;
      });
  }
  return schemaReady;
}

async function checkOrCreateSchema(): Promise<void> {
  // 1) Fast path on the pooled connection: are all tables there?
  const check = await getPool().connect();
  let missing = true;
  try {
    const { rows } = await check.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1)`,
      [REQUIRED_TABLES],
    );
    missing = rows.length !== REQUIRED_TABLES.length;
  } finally {
    check.release();
  }
  if (!missing) return;

  // 2) Something is missing: create it over the direct connection.
  const client = await getDdlPool().connect();
  try {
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
