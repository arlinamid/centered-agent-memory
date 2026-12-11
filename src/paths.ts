import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Where each source store lives. Resolved per platform and per user profile —
 * nothing here is hardcoded to a machine. Injected through CollectorCtx so
 * tests can point somewhere else entirely.
 */
export interface ResolvedRoots {
  claudeHome: string;
  claudeProjects: string;
  claudePlans: string;
  codexHome: string;
  codexStateDb: string;
  desktopSessions: string;
  coworkSessions: string;
  /**
   * Every Claude Desktop data folder that still holds app data, live one
   * first. Since 4.16 that is `%LOCALAPPDATA%\Claude-Data\<package>` and the
   * old roaming folder is a husk; a third-party profile (`Claude-3p`) is a
   * separate entry. Empty when nothing is installed.
   */
  claudeDesktopData: string[];
  cursorStateDb: string;
  cursorHistory: string;
  claudeTemp: string;
  geminiHome: string;
  geminiTmp: string;
  /** IDE surface. Shares its conversation set with `antigravityIde`. */
  antigravityHome: string;
  antigravityIde: string;
  antigravityCli: string;
  /** Electron app data: `Local State` and the VS Code global storage. */
  antigravityState: string;
  devinCliHome: string;
  windsurfHome: string;
}

/**
 * Per-platform application-data directory for an Electron-style app.
 *
 * `APPDATA` and `XDG_CONFIG_HOME` describe the profile the process is running
 * as, so they are only consulted when the caller means that profile. Given some
 * other home — a fixture, or another user's — they would silently redirect the
 * answer back to this one, which is how a test that thinks it is writing into a
 * temporary directory ends up editing the real Claude Desktop config.
 */
export function appSupportDir(appName: string, home = os.homedir()): string {
  const ownProfile = home === os.homedir();
  switch (process.platform) {
    case "win32":
      return path.join(
        ownProfile && process.env.APPDATA ? process.env.APPDATA : path.join(home, "AppData", "Roaming"),
        appName,
      );
    case "darwin":
      return path.join(home, "Library", "Application Support", appName);
    default:
      return path.join(
        ownProfile && process.env.XDG_CONFIG_HOME ? process.env.XDG_CONFIG_HOME : path.join(home, ".config"),
        appName,
      );
  }
}

/**
 * Where Claude Desktop keeps its profile. Windows MSIX builds since 4.16
 * (2026-10) move the whole folder — Code-tab session index, Cowork sessions,
 * the Cowork VM — to `%LOCALAPPDATA%\Claude-Data\<package family>` and leave
 * a lock file behind in `%APPDATA%\Claude`. The candidates and the "this
 * folder actually has data" test are the ones ClaudePortable verifies.
 *
 * A folder counts when it holds one of these. A husk that only has `lockfile`
 * does not, so the old roaming path is skipped once the app has moved.
 */
const DESKTOP_DATA_MARKERS = [
  "Local State",
  "config.json",
  "claude_desktop_config.json",
  "claude-code-sessions",
  "local-agent-mode-sessions",
  "Local Storage",
  "IndexedDB",
];

/** Local and roaming roots for `home`, without borrowing this process's profile. */
export function profileLayout(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): { local: string; roaming: string } {
  const own = home === os.homedir();
  if (process.platform === "win32") {
    return {
      local: own && env.LOCALAPPDATA ? env.LOCALAPPDATA : path.join(home, "AppData", "Local"),
      roaming: own && env.APPDATA ? env.APPDATA : path.join(home, "AppData", "Roaming"),
    };
  }
  if (process.platform === "darwin") {
    const support = path.join(home, "Library", "Application Support");
    return { local: support, roaming: support };
  }
  return {
    local: own && env.XDG_DATA_HOME ? env.XDG_DATA_HOME : path.join(home, ".local", "share"),
    roaming: own && env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : path.join(home, ".config"),
  };
}

/**
 * Claude Code's profile directory. `CLAUDE_CONFIG_DIR` moves `~/.claude` and
 * `.claude.json` together; it is this process's environment, so it applies
 * only when `home` is this profile.
 */
export function claudeConfigHome(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  if (home === os.homedir()) {
    const custom = env.CLAUDE_CONFIG_DIR?.trim();
    if (custom) return custom;
  }
  return path.join(home, ".claude");
}

/**
 * Codex / ChatGPT profile. `CODEX_HOME` moves `~/.codex` (the CLI store and
 * the desktop app's thread catalog). It is this process's environment, so it
 * applies only when `home` is this profile.
 */
export function codexConfigHome(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  if (home === os.homedir()) {
    const custom = env.CODEX_HOME?.trim();
    if (custom) return custom;
  }
  return path.join(home, ".codex");
}

/**
 * Desktop data folders that hold sessions, newest layout first.
 * Several can be live at once (a half-finished move, plus the 3p profile),
 * and an indexer has to read all of them.
 */
export function claudeDesktopDataDirs(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const { local, roaming } = profileLayout(home, env);
  const patterns = [
    path.join(local, "Claude-Data", "claude_*"),
    path.join(local, "Claude-Data", "anthropicpbc.claude_*"),
    path.join(roaming, "Claude"),
    path.join(local, "Packages", "Claude_*", "LocalCache", "Roaming", "Claude"),
    path.join(local, "Packages", "AnthropicPBC.Claude_*", "LocalCache", "Roaming", "Claude"),
    path.join(local, "Claude-3p"),
    path.join(roaming, "Claude-3p"),
    path.join(local, "Packages", "Claude_*", "LocalCache", "Local", "Claude-3p"),
    path.join(local, "Packages", "AnthropicPBC.Claude_*", "LocalCache", "Local", "Claude-3p"),
    path.join(local, "Packages", "Claude_*", "LocalCache", "Roaming", "Claude-3p"),
    path.join(local, "Packages", "AnthropicPBC.Claude_*", "LocalCache", "Roaming", "Claude-3p"),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const pattern of patterns) {
    for (const dir of expandStar(pattern)) {
      if (!hasDesktopData(dir)) continue;
      const key = process.platform === "win32" || process.platform === "darwin" ? path.resolve(dir).toLowerCase() : path.resolve(dir);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(dir);
    }
  }
  return out;
}

/** `primary` plus `<data>/<leaf>` for every discovered Desktop folder, duplicates dropped. */
export function desktopLeafDirs(primary: string, dataDirs: readonly string[], leaf: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (dir: string) => {
    const key = process.platform === "win32" || process.platform === "darwin" ? path.resolve(dir).toLowerCase() : path.resolve(dir);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(dir);
  };
  add(primary);
  for (const data of dataDirs) add(path.join(data, leaf));
  return out;
}

function hasDesktopData(dir: string): boolean {
  for (const marker of DESKTOP_DATA_MARKERS) {
    try {
      if (fs.existsSync(path.join(dir, marker))) return true;
    } catch {
      // An unreadable entry is not a marker.
    }
  }
  return false;
}

/** Expand one `*` path segment. A pattern with no star is returned as itself. */
function expandStar(pattern: string): string[] {
  const parts = pattern.split(path.sep);
  const star = parts.findIndex((part) => part.includes("*"));
  if (star < 0) return [pattern];
  if (star === 0) return [];
  const parent = parts.slice(0, star).join(path.sep);
  let names: string[];
  try {
    names = fs
      .readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const glob = parts[star];
  if (glob === undefined) return [];
  const body = glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  const flags = process.platform === "win32" || process.platform === "darwin" ? "i" : "";
  const re = new RegExp(`^${body}$`, flags);
  const rest = parts.slice(star + 1);
  return names
    .filter((name) => re.test(name))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => path.join(parent, name, ...rest))
    .filter((dir) => {
      try {
        return fs.existsSync(dir);
      } catch {
        return false;
      }
    });
}

export function defaultRoots(home = os.homedir()): ResolvedRoots {
  const claudeHome = claudeConfigHome(home);
  const codexHome = codexConfigHome(home);
  const desktopData = claudeDesktopDataDirs(home);
  const claudeApp = desktopData[0] ?? appSupportDir("Claude", home);
  const cursorUser = path.join(appSupportDir("Cursor", home), "User");
  return {
    claudeHome,
    claudeProjects: path.join(claudeHome, "projects"),
    claudePlans: path.join(claudeHome, "plans"),
    codexHome,
    codexStateDb: path.join(codexHome, "state_5.sqlite"),
    desktopSessions: path.join(claudeApp, "claude-code-sessions"),
    coworkSessions: path.join(claudeApp, "local-agent-mode-sessions"),
    claudeDesktopData: desktopData,
    cursorStateDb: path.join(cursorUser, "globalStorage", "state.vscdb"),
    cursorHistory: path.join(cursorUser, "History"),
    claudeTemp: path.join(os.tmpdir(), "claude"),
    geminiHome: path.join(home, ".gemini"),
    geminiTmp: path.join(home, ".gemini", "tmp"),
    antigravityHome: path.join(home, ".gemini", "antigravity"),
    antigravityIde: path.join(home, ".gemini", "antigravity-ide"),
    antigravityCli: path.join(home, ".gemini", "antigravity-cli"),
    antigravityState: appSupportDir("Antigravity", home),
    devinCliHome: path.join(appSupportDir("devin", home), "cli"),
    windsurfHome: path.join(home, ".codeium", "windsurf"),
  };
}

/**
 * Windows and macOS paths compare case-insensitively; POSIX ones do not.
 *
 * Overridable through `CAM_CASE_FOLD` (`1`/`0`), because the folding decision
 * is baked into every stored path: an index written on Windows holds lowercase
 * paths, and reading it on Linux with folding off finds nothing. The test suite
 * pins it so the same expectations hold on every platform.
 */
export const CASE_INSENSITIVE_FS =
  process.env.CAM_CASE_FOLD !== undefined
    ? process.env.CAM_CASE_FOLD === "1"
    : process.platform === "win32" || process.platform === "darwin";

/**
 * Normalize any path or file URI to a comparable absolute form, or null when
 * it is not an absolute local filesystem path. Handles both Windows drive
 * paths and POSIX paths, on any host.
 */
export function normalizePath(raw: string | null | undefined, caseFold = CASE_INSENSITIVE_FS): string | null {
  if (!raw) return null;
  let p = String(raw).trim();
  if (!p) return null;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p) && !/^file:\/\//i.test(p)) return null;
  if (/^(untitled|data|vscode-[a-z-]+|output|inmemory):/i.test(p)) return null;

  const wasFileUri = /^file:\/\//i.test(p);
  if (wasFileUri) {
    p = p.replace(/^file:\/\//i, "");
    // Decode per segment: a stray '%' in one filename must not discard the path.
    p = p
      .split("/")
      .map((seg) => {
        try {
          return decodeURIComponent(seg);
        } catch {
          return seg;
        }
      })
      .join("/");
  }

  p = p.replace(/\\/g, "/");
  p = p.replace(/^\/\/\?\//, ""); // \\?\ long-path prefix
  p = p.replace(/^\/+([a-zA-Z]:)/, "$1"); // /C:/foo (file URI form) -> C:/foo

  const isWindows = /^[a-zA-Z]:\//.test(p);
  const isPosix = p.startsWith("/");
  if (!isWindows && !isPosix) return null;

  p = p.replace(/\/+/g, "/").replace(/(.)\/+$/, "$1");
  if (caseFold) p = p.toLowerCase();

  return p.length >= 2 ? p : null;
}

/** Ancestor chain of a normalized path, nearest first, excluding the root. */
export function ancestors(normalized: string): string[] {
  const out: string[] = [];
  let cur = normalized;
  for (;;) {
    const idx = cur.lastIndexOf("/");
    if (idx <= 0) break;
    const parent = cur.slice(0, idx);
    if (/^[a-zA-Z]:$/.test(parent)) break; // drive root
    out.push(parent);
    cur = parent;
  }
  return out;
}

export function basename(normalized: string): string {
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}
