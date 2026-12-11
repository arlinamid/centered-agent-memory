import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { SCHEMA_SQL, SCHEMA_VERSION, TOOL_IDS } from "./schema.js";
import { migrate } from "./migrate.js";
import { stampPlatform } from "./portability.js";

export type Db = Database.Database;

/** contentless_delete=1 landed in SQLite 3.43. */
const MIN_SQLITE = [3, 43, 0] as const;

export function sqliteVersion(db: Db): string {
  return (db.prepare("select sqlite_version() as v").get() as { v: string }).v;
}

export function assertSqliteCapabilities(db: Db): void {
  const v = sqliteVersion(db);
  const parts = v.split(".").map((n) => Number.parseInt(n, 10));
  const [maj = 0, min = 0, patch = 0] = parts;
  const ok =
    maj > MIN_SQLITE[0] ||
    (maj === MIN_SQLITE[0] && (min > MIN_SQLITE[1] || (min === MIN_SQLITE[1] && patch >= MIN_SQLITE[2])));
  if (!ok) {
    throw new Error(
      `SQLite ${v} is too old: contentless FTS5 with contentless_delete=1 needs >= 3.43. ` +
        `Upgrade better-sqlite3.`,
    );
  }
}

/**
 * A hub file that SQLite refuses to read at all. Distinguished from every other
 * failure because it is the one case no command can recover from on its own —
 * the CLI turns it into a `cam doctor` / `cam rebuild` hint instead of a stack
 * trace.
 */
export class HubUnreadableError extends Error {
  constructor(
    readonly dbPath: string,
    readonly detail: string,
  ) {
    super(`database unreadable (${dbPath}): ${detail}`);
    this.name = "HubUnreadableError";
  }
}

const CORRUPTION_CODES = new Set([
  "SQLITE_CORRUPT",
  "SQLITE_CORRUPT_VTAB",
  "SQLITE_NOTADB",
  "SQLITE_CANTOPEN",
  "SQLITE_IOERR_SHORT_READ",
]);

/** Does this failure mean the file itself is damaged, rather than the query? */
export function isCorruption(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  if (typeof e.code === "string" && CORRUPTION_CODES.has(e.code)) return true;
  const m = e.message ?? "";
  return /malformed|not a database|database disk image/i.test(m);
}

export function openHub(dbPath: string): Db {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  let db: Db | null = null;
  try {
    db = new Database(dbPath);
    // The first pragma is where a damaged file actually fails: the constructor
    // above only opens the handle.
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");
  } catch (err) {
    // The handle is already open at this point; leaving it behind would keep
    // the damaged file locked for the rest of the process.
    db?.close();
    if (isCorruption(err)) throw new HubUnreadableError(dbPath, (err as Error).message);
    throw err;
  }
  assertSqliteCapabilities(db);
  return db;
}

/**
 * `pragma quick_check` without the per-row index verification: enough to catch
 * a damaged file, cheap enough to run from `doctor`. Returns the problems
 * found, empty when the database is sound.
 */
export function quickCheck(db: Db, maxErrors = 10): string[] {
  try {
    const rows = db.pragma(`quick_check(${maxErrors})`) as Array<{ quick_check: string }>;
    const messages = rows.map((r) => r.quick_check).filter((m) => m !== "ok");
    return messages;
  } catch (err) {
    return [(err as Error).message];
  }
}

/**
 * Read-only handle on somebody else's live store. Never writes, never blocks
 * the owning application. `immutable` is deliberately NOT set: these DBs have
 * live WALs and immutable would read torn pages.
 */
export function openSourceReadonly(filePath: string): Db {
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    // The Cursor store is ~8 GB; keep the page cache bounded (negative = KiB).
    db.pragma("cache_size = -16000");
  } catch (err) {
    // A file that is not a database fails here, not in the constructor. Leaving
    // the handle open would hold a lock on somebody else's store.
    db.close();
    throw err;
  }
  return db;
}

/**
 * Failures that mean "this process may not open the file here", as opposed to
 * a damaged file. A source store that exists but cannot be opened for reading
 * is almost always this: another user's ACL, or an agent's sandbox. Corruption
 * codes (NOTADB, CORRUPT) are deliberately absent: those are the file's fault.
 */
const ACCESS_CODES = /^(SQLITE_(CANTOPEN|PERM|AUTH|READONLY|BUSY|LOCKED)\w*|EACCES|EPERM)$/;

export function isAccessFailure(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && ACCESS_CODES.test(code);
}

/**
 * Codex marks the commands it runs in its sandbox; Codex Dot runs them in a
 * stricter one that is not always marked. Only the marked case is certain.
 */
export function sandboxMarker(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const name of ["CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED"]) {
    const v = env[name]?.trim();
    if (v) return `${name}=${v}`;
  }
  return null;
}

/**
 * The message for a source store that would not open. SQLite's own text for
 * the commonest case is "unable to open database file", which says nothing
 * about why; an agent's sandbox is the usual reason, and the remedy is to run
 * the sync where the store is readable — which the scheduled sync already is.
 */
export function describeSourceOpenError(err: unknown, env: NodeJS.ProcessEnv = process.env): string {
  const e = err as { code?: unknown; message?: unknown } | null;
  const message = typeof e?.message === "string" ? e.message : String(err);
  const code = typeof e?.code === "string" ? e.code : null;
  const base = code && !message.includes(code) ? `${message} (${code})` : message;
  if (!isAccessFailure(err)) return base;
  const marker = sandboxMarker(env);
  const where = marker
    ? `cam is running inside a Codex sandbox (${marker}), which cannot read this store`
    : "cam cannot read this store from here. If it runs inside an agent's sandbox (a Codex command, Codex Dot), that is why";
  return `${base} — ${where}. Run cam sync outside the sandbox; the scheduled sync does.`;
}

/**
 * The index was written by a newer version than the one running.
 *
 * Migrations only ever go forward: they add columns, and nothing knows how to
 * take one away. An older build opening a newer index would read a schema it
 * does not fully know, and — because the version is stamped unconditionally —
 * would erase the only evidence that the index was ever newer. Refusing is the
 * one honest answer, and it names both ways out.
 */
export class SchemaTooNewError extends Error {
  constructor(
    readonly found: number,
    readonly supported: number,
  ) {
    super(
      `this index is schema version ${found}, and this build of cam understands ${supported}. ` +
        "It was written by a newer version.\n" +
        "  Either update: cam update --yes\n" +
        "  or point this build at a different index: cam --db <path> ...",
    );
    this.name = "SchemaTooNewError";
  }
}

/** What the index says about itself, before anything is written to it. */
function storedSchemaVersion(db: Db): number | null {
  try {
    const row = db.prepare("select value from meta where key = 'schema_version'").get() as
      | { value: string }
      | undefined;
    if (!row) return null;
    const n = Number.parseInt(row.value, 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null; // no meta table yet: a fresh hub
  }
}

export function initSchema(db: Db): void {
  // Asked before anything is written, because writing is what would destroy
  // the answer.
  const found = storedSchemaVersion(db);
  if (found !== null && found > SCHEMA_VERSION) throw new SchemaTooNewError(found, SCHEMA_VERSION);

  // Columns first: `CREATE INDEX IF NOT EXISTS` over a column an older table
  // does not have yet fails despite the IF NOT EXISTS, so the upgrade has to
  // happen before the DDL, not after it.
  migrate(db);
  db.exec(SCHEMA_SQL);
  // Again afterwards: on a fresh hub the first pass had no tables to work with.
  migrate(db);
  const tx = db.transaction(() => {
    const tool = db.prepare("insert or ignore into tools(id) values (?)");
    for (const t of TOOL_IDS) tool.run(t);
    // No seeded roots or aliases: workspace roots are learned from the corpus
    // (see attribution/roots.ts) and aliases are the user's own decisions.
    db.prepare("insert or replace into meta(key, value) values ('schema_version', ?)").run(String(SCHEMA_VERSION));
    stampPlatform(db);
  });
  tx();
}

export function getMeta(db: Db, key: string): string | null {
  const row = db.prepare("select value from meta where key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare("insert or replace into meta(key, value) values (?, ?)").run(key, value);
}
