/**
 * เน€เธเธทเนเธญเธกเธ•เนเธญ PostgreSQL โ€” เน€เธเนเธเนเธซเธฅเนเธเธเธงเธฒเธกเธเธฃเธดเธเธซเธฅเธฑเธเธเธญเธ send_log/etax_callbacks (เธ”เธน lib/sendLog.ts)
 * เน€เธเธฃเธฒเธฐ deploy เธเธ Vercel เนเธฅเนเธง filesystem เธเธญเธเนเธเธฃเน€เธเธเธ•เน read-only เธ•เธญเธเธฃเธฑเธเธเธฃเธดเธ เน€เธเธตเธขเธเนเธเธฅเน .jsonl
 * เนเธเธเน€เธ”เธดเธกเนเธกเนเนเธ”เนเธญเธตเธเธ•เนเธญเนเธ โ€” DATABASE_URL เธเธถเธเธเธณเน€เธเนเธเน€เธชเธกเธญ เนเธกเนเนเธเนเนเธเนเน€เธชเธฃเธดเธกเนเธฅเนเธง
 *
 * เธ•เธฒเธฃเธฒเธเธญเธทเนเธ (receipt_checks, contact_cache) เธขเธฑเธเน€เธเนเธ audit/cache เน€เธชเธฃเธดเธกเน€เธซเธกเธทเธญเธเน€เธ”เธดเธก เน€เธเธตเธขเธเธเนเธฒเธ
 * safeDbWrite() เธ—เธตเนเนเธกเน throw เธ–เนเธฒเธเธฅเธฒเธ” เน€เธเธฃเธฒเธฐเนเธกเนเนเธเนเนเธซเธฅเนเธเธเธงเธฒเธกเธเธฃเธดเธเธซเธฅเธฑเธ
 */
import { readFileSync } from "fs";
import path from "path";
import { Pool } from "pg";

const globalForDb = globalThis as unknown as {
  __pgPool?: Pool;
  __pgSchemaReady?: Promise<void>;
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * เธเธนเนเนเธซเนเธเธฃเธดเธเธฒเธฃ Postgres เนเธเธ cloud (Supabase/Neon เธฏเธฅเธฏ) เธกเธฑเธเธชเนเธ cert chain เธ—เธตเน root CA เนเธกเนเธญเธขเธนเนเนเธ
 * เธเธธเธ”เธ—เธตเน Node เน€เธเธทเนเธญเธ–เธทเธญ default (self-signed/intermediate) โ€” เน€เธเธญเธเธฃเธดเธเธเธฑเธ Supabase pooler:
 * "self-signed certificate in certificate chain" เนเธกเนเธ•เธฑเนเธ sslmode=require เนเธงเนเนเธฅเนเธงเธเนเธ•เธฒเธก เน€เธเธฃเธฒเธฐ
 * pg-connection-string เน€เธงเธญเธฃเนเธเธฑเธเธเธฑเธเธเธธเธเธฑเธเน€เธฃเธดเนเธกเธ•เธตเธเธงเธฒเธก require/prefer เน€เธเนเธ verify-full (เธ•เธฃเธงเธ cert
 * เน€เธ•เนเธกเธฃเธนเธเนเธเธ) โ€” เธ•เนเธญเธเธเธฑเธเธเธฑเธเนเธเนเธเธงเธฒเธกเธซเธกเธฒเธขเน€เธ”เธดเธกเธเธญเธ libpq (เน€เธเนเธฒเธฃเธซเธฑเธชเธญเธขเนเธฒเธเน€เธ”เธตเธขเธง เนเธกเน verify cert) เธเนเธฒเธ
 * uselibpqcompat=true เธ–เธถเธเธเธฐเธ•เนเธญเธเนเธฒเธ
 *
 * เนเธเนเน€เธเธเธฒเธฐเธ•เธญเธเธ•เนเธญ host เธ—เธตเนเนเธกเนเนเธเน local เน€เธ—เนเธฒเธเธฑเนเธ โ€” Postgres เธ—เธตเนเธฃเธฑเธเธเธเน€เธเธฃเธทเนเธญเธเน€เธญเธ (127.0.0.1) เธเธเธ•เธด
 * เนเธกเนเนเธ”เนเน€เธเธดเธ” SSL เนเธงเน เธเธฑเธเธเธฑเธ sslmode=require เนเธชเนเนเธเธเธฐเธเธฑเธเธ—เธฑเธเธ—เธต ("server does not support SSL
 * connections") เธเธถเธเธ•เนเธญเธเนเธขเธเธเธฃเธ“เธต local เธญเธญเธเนเธเน€เธฅเธข เนเธกเนเนเธ•เธฐ connection string
 */
function normalizeConnectionString(raw: string): string {
  try {
    const url = new URL(raw);
    if (LOCAL_HOSTS.has(url.hostname)) return raw;
    if (!url.searchParams.has("uselibpqcompat")) url.searchParams.set("uselibpqcompat", "true");
    if (!url.searchParams.has("sslmode")) url.searchParams.set("sslmode", "require");
    return url.toString();
  } catch {
    return raw; // parse เนเธกเนเนเธ”เน (เธฃเธนเธเนเธเธเนเธเธฅเธ) -> เนเธเนเธเนเธฒเธ”เธดเธเนเธเธ•เธฒเธกเน€เธ”เธดเธก
  }
}

/** error เธฃเธฐเธ”เธฑเธ "เธ•เนเธญเนเธกเนเธ•เธดเธ”/เธซเธฅเธธเธ”เธฃเธฐเธซเธงเนเธฒเธเธ•เนเธญ" (เนเธกเนเนเธเน SQL เธเธดเธ”) โ€” เธฅเธญเธเนเธซเธกเนเนเธ”เนเธเธฅเธญเธ”เธ เธฑเธขเน€เธเธฃเธฒเธฐ query เธขเธฑเธเนเธกเนเธ–เธนเธเธฃเธฑเธ */
function isConnectError(err: unknown): boolean {
  const e = err as { code?: string; message?: string; errors?: unknown[] };
  const msg = e?.message ?? "";
  return (
    e?.code === "ETIMEDOUT" ||
    e?.code === "ECONNRESET" ||
    e?.code === "ECONNREFUSED" ||
    Array.isArray(e?.errors) || // AggregateError เธเธฒเธ happy-eyeballs เธ—เธตเนเธ•เนเธญเธ—เธธเธ address เนเธกเนเธ•เธดเธ”
    /connection timeout|Connection terminated|timeout expired/i.test(msg)
  );
}

/**
 * pool.query เธฅเธญเธเนเธซเธกเนเธญเธตเธ 2 เธเธฃเธฑเนเธ (เธฃเธญ 0.5s/1.5s) เน€เธกเธทเนเธญ "เธ•เนเธญ DB เนเธกเนเธ•เธดเธ”" โ€” เน€เธเธญเธเธฃเธดเธเธงเนเธฒ Supabase pooler
 * เธชเธฐเธ”เธธเธ”เน€เธเนเธเธเธฑเธ เน (ETIMEDOUT / connection timeout) เธเธฃเธฑเนเธเน€เธ”เธตเธขเธงเธเนเธ—เธณเนเธซเนเธ”เธถเธเธเนเธญเธกเธนเธฅเธ—เธฑเนเธเธฃเธญเธเธฅเนเธกเน€เธซเธฅเธง
 * เธฅเธญเธเนเธซเธกเนเธ—เธฑเธเธ—เธตเธกเธฑเธเธเนเธฒเธ เนเธเนเธเธฑเธ query เธ—เธตเนเธเนเธฒเธ pool.query เน€เธ—เนเธฒเธเธฑเนเธ (เนเธกเนเนเธเน transaction เธ—เธตเน checkout client เน€เธญเธ)
 */
function wrapQueryWithRetry(pool: Pool): void {
  const original = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  (pool as unknown as { query: unknown }).query = async (...args: unknown[]) => {
    const delays = [500, 1500];
    for (let attempt = 0; ; attempt++) {
      try {
        return await original(...args);
      } catch (err) {
        if (attempt >= delays.length || !isConnectError(err)) throw err;
        console.warn(`[db] เธ•เนเธญเนเธกเนเธ•เธดเธ” (${(err as Error).message}) โ€” เธฅเธญเธเนเธซเธกเนเธเธฃเธฑเนเธเธ—เธตเน ${attempt + 1}`);
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
    }
  };
}

function getPool(): Pool {
  if (!globalForDb.__pgPool) {
    const rawConnectionString = process.env.DATABASE_URL;
    if (!rawConnectionString) {
      throw new Error("เนเธกเนเธเธ DATABASE_URL เนเธ .env โ€” เธ•เธฑเนเธเธเนเธฒ connection string เธเธญเธ PostgreSQL เธเนเธญเธเนเธเนเธเธฒเธ");
    }
    const connectionString = normalizeConnectionString(rawConnectionString);
    // default เธเธญเธ pg เธเธทเธญ max 10 connections โ€” เนเธกเนเธเธญเธชเธณเธซเธฃเธฑเธ fetchContacts เธ—เธตเนเธขเธดเธ cache-lookup
    // query เธเธฃเนเธญเธกเธเธฑเธเธซเธฅเธฑเธเธฃเนเธญเธขเธ•เธฑเธงเธ•เธญเธเธ”เธถเธเธเนเธงเธเธงเธฑเธเธ—เธตเนเธเธงเนเธฒเธ (เน€เธเนเธ 10 เธงเธฑเธเธกเธตเนเธ”เนเธซเธฅเธฒเธขเธฃเนเธญเธข contact เนเธกเนเธเนเธณ)
    // เธ—เธณเนเธซเน query เธ•เนเธญเธเธฃเธญเธเธดเธงเธฃเธฑเธ connection เนเธ—เธเธ—เธตเนเธเธฐเธขเธดเธเธเธฃเนเธญเธกเธเธฑเธเนเธ”เนเธเธฃเธดเธ
    globalForDb.__pgPool = new Pool({
      connectionString,
      max: 30,
      // เนเธกเนเธ•เธฑเนเธเนเธงเน = เธฃเธญเธ•เนเธญ TCP เธ•เธฒเธกเธเนเธฒ OS (เธเธฒเธเธกเธฒเธ) เนเธฅเนเธงเธเนเธญเธขเธเธถเนเธ ETIMEDOUT โ€” เธ•เธฑเธ”เนเธซเนเน€เธฃเนเธงเธเธถเนเธเนเธฅเธฐเนเธซเน pool
      // เธ—เธดเนเธ connection เธเนเธฒเธเธ—เธตเน pooler เธเธฑเนเธ Supabase เธญเธฒเธเธ•เธฑเธ”เนเธเนเธฅเนเธงเธเนเธญเธเธเธฐเน€เธญเธฒเนเธเนเธเนเธเนเธณ
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      keepAlive: true,
    });
    // idle client เธ—เธตเนเธ–เธนเธเธ•เธฑเธ”เธเธฒเธเธเธฑเนเธ server เธเธฐ emit 'error' โ€” เธ–เนเธฒเนเธกเนเธกเธต listener Node เธเธฐ crash เธ—เธฑเนเธ process
    globalForDb.__pgPool.on("error", (err) => console.warn("[db] idle connection error:", err.message));
    wrapQueryWithRetry(globalForDb.__pgPool);
  }
  return globalForDb.__pgPool;
}

/** เธชเธฃเนเธฒเธเธ•เธฒเธฃเธฒเธ (เธ–เนเธฒเธขเธฑเธเนเธกเนเธกเธต) เธเธฒเธ db/schema.sql โ€” เธฃเธฑเธเธเธฃเธฑเนเธเน€เธ”เธตเธขเธงเธ•เนเธญ process เนเธฅเนเธง cache เธเธฅเนเธงเน */
function ensureSchema(): Promise<void> {
  if (!globalForDb.__pgSchemaReady) {
    const sql = readFileSync(path.join(process.cwd(), "db", "schema.sql"), "utf-8");
    globalForDb.__pgSchemaReady = getPool()
      .query(sql)
      .then(() => undefined)
      .catch((err) => {
        // เธซเนเธฒเธก cache promise เธ—เธตเนเธฅเนเธกเน€เธซเธฅเธงเนเธงเน โ€” เนเธกเนเธเธฑเนเธเธ•เนเธญ DB เธเธฅเธฒเธ”เธเธฃเธฑเนเธเน€เธ”เธตเธขเธง (เน€เธเนเธ ETIMEDOUT เธเธฑเนเธงเธเธฃเธฒเธง)
        // เธ—เธธเธ query เธซเธฅเธฑเธเธเธฒเธเธเธฑเนเธเธเธฐเธเธฑเธเธ”เนเธงเธข error เน€เธ”เธดเธกเธเธเธเธงเนเธฒเธเธฐ restart server
        globalForDb.__pgSchemaReady = undefined;
        throw err;
      });
  }
  return globalForDb.__pgSchemaReady;
}

/** เธ•เนเธญ DB + เธฃเธฑเธเธเธฃเธฐเธเธฑเธเธงเนเธฒเธกเธตเธ•เธฒเธฃเธฒเธเนเธฅเนเธง เธเนเธญเธเธเธทเธ pool เนเธซเน query เธ•เนเธญ */
export async function getDb(): Promise<Pool> {
  const pool = getPool();
  await ensureSchema();
  return pool;
}

/**
 * เนเธเนเธซเนเธญเธเธฒเธฃเน€เธเธตเธขเธเธฅเธ DB เธ—เธตเนเน€เธเนเธ audit/cache เน€เธชเธฃเธดเธกเน€เธ—เนเธฒเธเธฑเนเธ (receipt_checks, contact_cache) โ€”
 * เธ–เนเธฒเธ•เนเธญ DB เนเธกเนเนเธ”เนเธซเธฃเธทเธญ query เธเธฅเธฒเธ” เธเธฐ log เนเธเน warning เนเธกเน throw เธ•เนเธญ เน€เธเธฃเธฒเธฐเนเธกเนเนเธเนเนเธซเธฅเนเธเธเธงเธฒเธกเธเธฃเธดเธเธซเธฅเธฑเธ
 * (เธ•เนเธฒเธเธเธฒเธ send_log/etax_callbacks เนเธ lib/sendLog.ts เธ—เธตเน throw เธ•เธฃเธ เน เน€เธเธฃเธฒเธฐเน€เธเนเธเธชเธณเน€เธเธฒเน€เธ”เธตเธขเธงเธเธญเธ
 * "เนเธเธเธตเนเธชเนเธเนเธฅเนเธงเธซเธฃเธทเธญเธขเธฑเธ")
 */
export async function safeDbWrite(fn: (db: Pool) => Promise<void>): Promise<void> {
  try {
    const db = await getDb();
    await fn(db);
  } catch (exc) {
    console.warn("[db] เน€เธเธตเธขเธเธฅเธ PostgreSQL เนเธกเนเธชเธณเน€เธฃเนเธ (เนเธกเนเธเธฃเธฐเธ—เธเธเธฒเธฃเธ—เธณเธเธฒเธเธซเธฅเธฑเธ):", exc);
  }
}
