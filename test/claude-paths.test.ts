import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeConfigHome, claudeDesktopDataDirs, codexConfigHome, desktopLeafDirs, profileLayout } from "../src/paths.js";

let dir = "";

afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

function home(): string {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cam-paths-"));
  return dir;
}

function marker(folder: string, name = "config.json"): void {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, name), "{}");
}

describe("Claude Desktop data folders", () => {
  it("prefers Claude-Data over a roaming husk", () => {
    const root = home();
    const { local, roaming } = profileLayout(root);
    const live = path.join(local, "Claude-Data", "claude_pzs8sxrjxfjjc");
    marker(live, "claude-code-sessions");
    fs.mkdirSync(path.join(roaming, "Claude"), { recursive: true });
    fs.writeFileSync(path.join(roaming, "Claude", "lockfile"), "");

    expect(claudeDesktopDataDirs(root)).toEqual([live]);
  });

  it("keeps the roaming folder when the app has not moved", () => {
    const root = home();
    const { roaming } = profileLayout(root);
    const legacy = path.join(roaming, "Claude");
    marker(legacy, "local-agent-mode-sessions");

    expect(claudeDesktopDataDirs(root)).toEqual([legacy]);
  });

  it("reads every folder that still has data, live layout first", () => {
    const root = home();
    const { local, roaming } = profileLayout(root);
    const live = path.join(local, "Claude-Data", "claude_bbb");
    const older = path.join(local, "Claude-Data", "claude_aaa");
    const legacy = path.join(roaming, "Claude");
    const third = path.join(local, "Claude-3p");
    marker(live);
    marker(older);
    marker(legacy, "IndexedDB");
    marker(third, "Local State");

    expect(claudeDesktopDataDirs(root)).toEqual([older, live, legacy, third]);
  });

  it("resolves a Store package fallback", () => {
    const root = home();
    const { local } = profileLayout(root);
    const pkg = path.join(local, "Packages", "Claude_1.0_x64__pzs8sxrjxfjjc", "LocalCache", "Roaming", "Claude");
    marker(pkg, "Local Storage");

    expect(claudeDesktopDataDirs(root)).toEqual([pkg]);
  });

  it("honours CODEX_HOME for this profile only", () => {
    const custom = path.join(home(), "custom-codex");
    expect(codexConfigHome(os.homedir(), { CODEX_HOME: custom })).toBe(custom);
    expect(codexConfigHome(path.join(dir, "other"), { CODEX_HOME: custom })).toBe(path.join(dir, "other", ".codex"));
  });

  it("honours CLAUDE_CONFIG_DIR for this profile only", () => {
    const custom = path.join(home(), "custom-claude");
    expect(claudeConfigHome(os.homedir(), { CLAUDE_CONFIG_DIR: custom })).toBe(custom);
    expect(claudeConfigHome(path.join(dir, "other"), { CLAUDE_CONFIG_DIR: custom })).toBe(
      path.join(dir, "other", ".claude"),
    );
  });

  it("lists the primary session folder once when it is also a discovered data folder", () => {
    const root = home();
    const data = path.join(root, "Claude-Data", "claude_pkg");
    const primary = path.join(data, "local-agent-mode-sessions");
    const other = path.join(root, "Claude-3p");
    expect(desktopLeafDirs(primary, [data, other], "local-agent-mode-sessions")).toEqual([
      primary,
      path.join(other, "local-agent-mode-sessions"),
    ]);
  });
});
