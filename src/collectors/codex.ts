import fs from "node:fs";
import path from "node:path";
import { describeSourceOpenError } from "../db/open.js";
import { normalizePath } from "../paths.js";
import { readJsonlFrom, type JsonlLine } from "../index/jsonl.js";
import { addTurns, clearSession, upsertSession, usableTitle, type TurnInput } from "../index/indexer.js";
import { classifyFile, ensureSource, markRotated, recordFileSync } from "../index/watermarks.js";
import { emptyStat, type Collector, type CollectorCtx, type SyncStat } from "./types.js";

/**
 * Codex keeps a proper session index in `~/.codex/state_5.sqlite` (`threads`),
 * with the transcripts in the rollout files it points at. The index gives us
 * titles, parent/child links and cheap change detection; the rollouts give the
 * text.
 *
 * The ChatGPT desktop app (the profile under `web/Codex`) also records
 * web-only threads in `~/.codex/sqlite/codex.db` and `codex-dev.db`
 * (`local_thread_catalog`, `source_kind = chatgpt`). Those have a title and a
 * time and no rollout, so they never appear in `threads`.
 */
export const codexCollector: Collector = {
  tool: "codex",

  async sync(ctx: CollectorCtx): Promise<SyncStat> {
    const stat = emptyStat();
    const seen = new Set<string>();
    if (!fs.existsSync(ctx.roots.codexStateDb)) {
      // The store name carries a version number. When Codex moves to
      // state_6.sqlite this collector would otherwise report zero sessions and
      // look perfectly healthy. Web-only threads can still be in the catalog.
      if (fs.existsSync(ctx.roots.codexHome)) {
        ctx.log(`codex: ${ctx.roots.codexStateDb} not found — new Codex version with a different store name?`);
      }
    } else {
      let state;
      try {
        state = ctx.openSource(ctx.roots.codexStateDb);
      } catch (err) {
        stat.errors++;
        ctx.log(`codex: ${path.basename(ctx.roots.codexStateDb)}: ${describeSourceOpenError(err)}`);
        state = undefined;
      }

      if (state) {
        try {
          const threads = readThreads(state);
          applySessionIndex(threads, sessionIndexPath(ctx));
          const parents = readSpawnEdges(state);
          for (const t of threads) {
            seen.add(t.id);
            try {
              syncThread(ctx, t, parents.get(t.id) ?? t.parentId, stat);
            } catch (err) {
              stat.errors++;
              ctx.log(`codex: ${t.id}: ${(err as Error).message}`);
            }
          }
        } finally {
          state.close();
        }
      }
    }

    syncWebCatalog(ctx, seen, stat);
    return stat;
  },
};

interface ThreadRow {
  id: string;
  rolloutPath: string | null;
  cwd: string | null;
  title: string | null;
  titleOrigin: "thread_name" | "thread_title" | null;
  source: string;
  parentId: string | null;
  agentRole: string | null;
  agentNickname: string | null;
  createdMs: number | null;
  updatedMs: number | null;
}

type SourceDb = { prepare: (sql: string) => { all: () => unknown[] } };

function columnNames(state: SourceDb, table: string): Set<string> {
  const rows = state.prepare(`pragma table_info(${table})`).all() as Array<{ name?: unknown }>;
  const names = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === "string") names.add(row.name);
  }
  return names;
}

/** Codex stores epoch SECONDS here; everything else in the hub is milliseconds. */
function secondsToMs(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  // Tolerate a future schema switching to ms.
  return v > 1e11 ? Math.round(v) : Math.round(v * 1000);
}

function readThreads(state: SourceDb): ThreadRow[] {
  const cols = columnNames(state, "threads");
  const nameSql = cols.has("name") ? "name" : "null as name";
  const rows = state
    .prepare(`select id, rollout_path, created_at, updated_at, source, cwd, title, ${nameSql} from threads`)
    .all() as Array<{
    id: string;
    rollout_path: string | null;
    created_at: number | null;
    updated_at: number | null;
    source: string | null;
    cwd: string | null;
    title: string | null;
    name: string | null;
  }>;

  return rows.map((r) => {
    const parsed = parseSource(r.source);
    // `title` is a prompt on most rows. `name` is the title the app shows.
    const named = usableTitle(r.name);
    const titled = usableTitle(r.title);
    return {
      id: r.id,
      rolloutPath: r.rollout_path,
      cwd: r.cwd,
      title: named ?? titled,
      titleOrigin: named ? "thread_name" : titled ? "thread_title" : null,
      source: parsed.kind,
      parentId: parsed.parentId,
      agentRole: parsed.role,
      agentNickname: parsed.nickname,
      createdMs: secondsToMs(r.created_at),
      updatedMs: secondsToMs(r.updated_at),
    };
  });
}

/** `session_index.jsonl` carries the same short name when `threads.name` is absent. */
function sessionIndexPath(ctx: CollectorCtx): string {
  return path.join(path.dirname(ctx.roots.codexStateDb), "session_index.jsonl");
}

function applySessionIndex(threads: ThreadRow[], file: string): void {
  if (!fs.existsSync(file)) return;
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return;
  }
  const names = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const rec = JSON.parse(line) as { id?: unknown; thread_name?: unknown };
      const title = usableTitle(rec.thread_name);
      if (typeof rec.id === "string" && title) names.set(rec.id, title);
    } catch {
      /* a torn last line while the app is writing */
    }
  }
  for (const t of threads) {
    if (t.title) continue;
    const title = names.get(t.id);
    if (!title) continue;
    t.title = title;
    t.titleOrigin = "thread_name";
  }
}

interface ParsedSource {
  kind: string;
  parentId: string | null;
  role: string | null;
  nickname: string | null;
}

/** `source` is either a literal ("exec", "vscode") or a subagent descriptor. */
export function parseSource(raw: string | null): ParsedSource {
  if (!raw) return { kind: "unknown", parentId: null, role: null, nickname: null };
  if (!raw.startsWith("{")) return { kind: raw, parentId: null, role: null, nickname: null };
  try {
    const j = JSON.parse(raw) as {
      subagent?: { other?: unknown; thread_spawn?: Record<string, unknown> };
    };
    const sa = j.subagent ?? {};
    const spawn = (sa.thread_spawn ?? {}) as {
      parent_thread_id?: unknown;
      agent_role?: unknown;
      agent_nickname?: unknown;
    };
    return {
      kind: "subagent",
      parentId: typeof spawn.parent_thread_id === "string" ? spawn.parent_thread_id : null,
      role:
        typeof spawn.agent_role === "string"
          ? spawn.agent_role
          : typeof sa.other === "string"
            ? sa.other
            : null,
      nickname: typeof spawn.agent_nickname === "string" ? spawn.agent_nickname : null,
    };
  } catch {
    return { kind: "subagent", parentId: null, role: null, nickname: null };
  }
}

function readSpawnEdges(state: SourceDb): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const rows = state.prepare("select parent_thread_id, child_thread_id from thread_spawn_edges").all() as Array<{
      parent_thread_id: string;
      child_thread_id: string;
    }>;
    for (const r of rows) out.set(r.child_thread_id, r.parent_thread_id);
  } catch {
    /* older Codex builds have no such table */
  }
  return out;
}

function syncThread(ctx: CollectorCtx, t: ThreadRow, parentId: string | null, stat: SyncStat): void {
  if (!t.rolloutPath) {
    stat.skipped++;
    return;
  }

  const verdict = classifyFile(ctx.hub, "codex", t.rolloutPath, { repair: ctx.repair });
  if (verdict.action === "skip") {
    preferThreadName(ctx, t);
    stat.skipped++;
    return;
  }
  if (verdict.action === "missing") {
    // Codex may prune a rollout while keeping the index row; record the thread
    // so the timeline still shows it, then move on.
    upsertSession(ctx.hub, sessionInputFor(t, parentId, verdict.row.id, null));
    preferThreadName(ctx, t);
    stat.skipped++;
    return;
  }
  const from = verdict.action === "append" ? verdict.from : 0;
  const read = readJsonlFrom(t.rolloutPath, from);
  if (read.rotated) {
    markRotated(ctx.hub, verdict.row.id);
    stat.skipped++;
    return;
  }
  const { lines, endOffset } = read;
  const meta = extractMeta(lines);

  const sessionId = upsertSession(ctx.hub, sessionInputFor(t, parentId, verdict.row.id, meta));
  preferThreadName(ctx, t);
  if (verdict.action === "full" && verdict.reason !== "new") clearSession(ctx.hub, sessionId);

  const baseSeq =
    verdict.action === "append"
      ? ((ctx.hub.prepare("select coalesce(max(seq), -1) as s from turns where session_id = ?").get(sessionId) as {
          s: number;
        }).s + 1)
      : 0;

  const turns = buildTurns(t.rolloutPath, lines, baseSeq);

  // A prompt is not a title, but its first line is a usable stand-in when the
  // index has nothing better.
  if (!t.title) {
    const firstUser = turns.find((x) => x.role === "user");
    const synthetic = firstUser ? titleFromText(firstUser.text) : null;
    if (synthetic) {
      ctx.hub
        .prepare("update sessions set title = coalesce(title, ?), title_origin = coalesce(title_origin, ?) where id = ?")
        .run(synthetic, "first_user_msg", sessionId);
    }
  }

  const tx = ctx.hub.transaction(() => {
    stat.turns += addTurns(ctx.hub, sessionId, turns);
    recordFileSync(ctx.hub, verdict.row.id, t.rolloutPath!, endOffset, ctx.now());
  });
  tx();
  stat.sessions++;
}

function sessionInputFor(t: ThreadRow, parentId: string | null, sourceId: number, meta: RolloutMeta | null) {
  const cwdRaw = meta?.cwd ?? t.cwd;
  return {
    tool: "codex" as const,
    extId: t.id,
    sourceId,
    parentExtId: parentId ?? meta?.parentThreadId ?? null,
    role: (parentId ?? meta?.parentThreadId) ? ("subagent" as const) : ("main" as const),
    agentRole: t.agentRole,
    agentNickname: t.agentNickname,
    title: t.title,
    titleOrigin: t.title ? t.titleOrigin : null,
    cwdRaw,
    cwdNorm: cwdRaw ? normalizePath(cwdRaw) : null,
    startedMs: t.createdMs ?? meta?.startedMs ?? null,
    endedMs: t.updatedMs ?? meta?.endedMs ?? null,
  };
}

export function titleFromText(text: string): string | null {
  const firstLine = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return null;
  const cleaned = firstLine.replace(/^#+\s*/, "").trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > 120 ? cleaned.slice(0, 117) + "…" : cleaned;
}

interface RolloutMeta {
  id: string | null;
  cwd: string | null;
  parentThreadId: string | null;
  startedMs: number | null;
  endedMs: number | null;
}

function extractMeta(lines: ReadonlyArray<JsonlLine>): RolloutMeta {
  const meta: RolloutMeta = { id: null, cwd: null, parentThreadId: null, startedMs: null, endedMs: null };
  for (const l of lines) {
    const rec = l.json as { type?: string; timestamp?: unknown; payload?: Record<string, unknown> } | null;
    if (!rec) continue;

    const ts = typeof rec.timestamp === "string" ? Date.parse(rec.timestamp) : Number.NaN;
    if (Number.isFinite(ts)) {
      if (meta.startedMs === null || ts < meta.startedMs) meta.startedMs = ts;
      if (meta.endedMs === null || ts > meta.endedMs) meta.endedMs = ts;
    }

    const p = rec.payload;
    if (!p) continue;
    if (rec.type === "session_meta") {
      // `payload.id` is this thread; `payload.session_id` is the PARENT for a
      // subagent, so joining on it would collapse every subagent into its parent.
      if (typeof p.id === "string") meta.id = p.id;
      if (typeof p.cwd === "string" && !meta.cwd) meta.cwd = p.cwd;
      if (typeof p.parent_thread_id === "string") meta.parentThreadId = p.parent_thread_id;
    } else if (rec.type === "turn_context") {
      if (typeof p.cwd === "string" && !meta.cwd) meta.cwd = p.cwd;
    }
  }
  return meta;
}

/**
 * Only `event_msg` carries conversation. `response_item` duplicates the same
 * content and adds `developer`-role permission boilerplate, so it is skipped.
 */
function buildTurns(filePath: string, lines: ReadonlyArray<JsonlLine>, baseSeq: number): TurnInput[] {
  const out: TurnInput[] = [];
  let seq = baseSeq;

  for (const l of lines) {
    const rec = l.json as {
      type?: string;
      timestamp?: unknown;
      payload?: Record<string, unknown>;
    } | null;

    if (!rec || rec.type !== "event_msg" || !rec.payload) continue;

    const ts = typeof rec.timestamp === "string" ? Date.parse(rec.timestamp) : Number.NaN;
    const kind = rec.payload.type;

    // Legacy Codex rollout format.
    if (kind === "user_message" || kind === "agent_message") {
      const text = rec.payload.message;
      if (typeof text !== "string" || text.trim().length === 0) continue;

      out.push({
        seq: seq++,
        role: kind === "user_message" ? "user" : "assistant",
        tsMs: Number.isFinite(ts) ? ts : null,
        text,
        locator: {
          kind: "jsonl_line",
          path: filePath,
          off: l.off,
          len: l.len,
          field: "payload.message",
        },
      });
      continue;
    }

    // Current Codex rollout format.
    if (kind === "item_completed") {
      const item = rec.payload.item;
      if (!item || typeof item !== "object") continue;

      const typedItem = item as Record<string, unknown>;
      const itemType = typedItem.type;

      if (itemType !== "UserMessage" && itemType !== "AgentMessage") continue;

      const content = typedItem.content;
      if (!Array.isArray(content)) continue;

      const parts: string[] = [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const text = (block as Record<string, unknown>).text;
        if (typeof text === "string" && text.length > 0) parts.push(text);
      }

      if (parts.length === 0) continue;

      const text = parts.join("\n");
      if (text.trim().length === 0) continue;

      out.push({
        seq: seq++,
        role: itemType === "UserMessage" ? "user" : "assistant",
        tsMs: Number.isFinite(ts) ? ts : null,
        text,
        locator: {
          kind: "jsonl_line",
          path: filePath,
          off: l.off,
          len: l.len,
          field: "payload.item.content[*].text",
        },
      });
    }
  }

  return out;
}

/**
 * A short name learned later replaces a prompt that was stored as the title.
 * The name the app shows wins over `threads.title` and over the first user line.
 */
function preferThreadName(ctx: CollectorCtx, t: ThreadRow): void {
  if (!t.title || t.titleOrigin !== "thread_name") return;
  ctx.hub
    .prepare(
      `update sessions set title = ?, title_origin = 'thread_name'
       where tool = 'codex' and ext_id = ?
         and ifnull(title_origin, '') in ('', 'thread_title', 'first_user_msg')`,
    )
    .run(t.title, t.id);
}

const CATALOG_FILES = ["codex.db", "codex-dev.db"] as const;

function catalogFiles(ctx: CollectorCtx): string[] {
  const dirs = [path.join(path.dirname(ctx.roots.codexStateDb), "sqlite"), path.join(ctx.roots.codexHome, "sqlite")];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of dirs) {
    for (const name of CATALOG_FILES) {
      const file = path.join(dir, name);
      const key = process.platform === "win32" || process.platform === "darwin" ? file.toLowerCase() : file;
      if (seen.has(key) || !fs.existsSync(file)) continue;
      seen.add(key);
      out.push(file);
    }
  }
  return out;
}

interface CatalogRow {
  id: string;
  title: string | null;
  cwd: string | null;
  createdMs: number | null;
  updatedMs: number | null;
}

/**
 * Web-only ChatGPT threads. The desktop app catalogs them locally; the
 * messages stay on the web, so the index keeps the title and the time.
 * A thread already present in `state_5` is left to the rollout path.
 */
function syncWebCatalog(ctx: CollectorCtx, localIds: ReadonlySet<string>, stat: SyncStat): void {
  const best = new Map<string, { row: CatalogRow; file: string }>();
  for (const file of catalogFiles(ctx)) {
    let db;
    try {
      db = ctx.openSource(file);
    } catch (err) {
      stat.errors++;
      ctx.log(`codex: ${path.basename(file)}: ${describeSourceOpenError(err)}`);
      continue;
    }
    try {
      for (const row of readChatgptCatalog(db)) {
        if (localIds.has(row.id)) continue;
        const prev = best.get(row.id);
        if (!prev || (row.updatedMs ?? 0) >= (prev.row.updatedMs ?? 0)) best.set(row.id, { row, file });
      }
    } catch (err) {
      if (!String((err as Error).message).includes("no such table")) {
        stat.errors++;
        ctx.log(`codex: ${path.basename(file)}: ${(err as Error).message}`);
      }
    } finally {
      db.close();
    }
  }

  for (const { row, file } of best.values()) {
    try {
      syncCatalogRow(ctx, row, file, stat);
    } catch (err) {
      stat.errors++;
      ctx.log(`codex: ${row.id}: ${(err as Error).message}`);
    }
  }
}

function readChatgptCatalog(db: SourceDb): CatalogRow[] {
  const rows = db
    .prepare(
      `select thread_id, display_title, source_created_at, source_updated_at, cwd
       from local_thread_catalog
       where lower(source_kind) = 'chatgpt'`,
    )
    .all() as Array<{
    thread_id: string;
    display_title: string | null;
    source_created_at: number | null;
    source_updated_at: number | null;
    cwd: string | null;
  }>;
  return rows.map((r) => ({
    id: r.thread_id,
    title: usableTitle(r.display_title),
    cwd: r.cwd,
    createdMs: secondsToMs(r.source_created_at),
    updatedMs: secondsToMs(r.source_updated_at),
  }));
}

function syncCatalogRow(ctx: CollectorCtx, row: CatalogRow, file: string, stat: SyncStat): void {
  const source = ensureSource(ctx.hub, "codex", "sqlite", file);
  const existing = ctx.hub.prepare("select id from sessions where tool = 'codex' and ext_id = ?").get(row.id) as
    | { id: number }
    | undefined;
  upsertSession(ctx.hub, {
    tool: "codex",
    extId: row.id,
    sourceId: source.id,
    role: "main",
    title: row.title,
    titleOrigin: row.title ? "chatgpt_catalog" : null,
    cwdRaw: row.cwd,
    cwdNorm: row.cwd ? normalizePath(row.cwd) : null,
    startedMs: row.createdMs,
    endedMs: row.updatedMs,
  });
  if (row.title) {
    ctx.hub
      .prepare(
        `update sessions set title = ?, title_origin = 'chatgpt_catalog'
         where tool = 'codex' and ext_id = ? and ifnull(title_origin, '') in ('', 'chatgpt_catalog')`,
      )
      .run(row.title, row.id);
  }
  if (existing) stat.skipped++;
  else stat.sessions++;
}
