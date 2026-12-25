import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeCode } from "../src/adapters/claudeCode.js";
import { checkoutsOf } from "../src/core/repos.js";

let root: string;
beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pw-refresh-")));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the checkouts of a project", () => {
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const listed = (dir: string) =>
    git(dir, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((l) => l.startsWith("worktree "))
      .map((l) => path.normalize(l.slice("worktree ".length)))
      .sort();

  it("are what git lists, from the main one or from a worktree, and none for a folder inside", () => {
    const main = path.join(root, "app");
    fs.mkdirSync(path.join(main, "docs"), { recursive: true });
    git(main, "init", "-q");
    git(main, "commit", "-q", "--allow-empty", "-m", "first");
    expect(checkoutsOf(main)).toEqual([main]);
    const tree = path.join(root, "app-fix");
    git(main, "worktree", "add", "-q", tree);
    expect(checkoutsOf(main).sort()).toEqual(listed(main));
    expect(checkoutsOf(tree).sort()).toEqual(listed(tree));
    expect(checkoutsOf(main)).toHaveLength(2);
    expect(checkoutsOf(path.join(main, "docs"))).toEqual([]);
    expect(checkoutsOf(path.join(root, "nowhere"))).toEqual([]);
    git(main, "worktree", "remove", tree);
    expect(checkoutsOf(main)).toEqual([main]);
  });
});

describe("agent logs at each refresh", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  const line = (minute: number, text: string) =>
    JSON.stringify({ type: "user", timestamp: new Date(now - (60 - minute) * 60_000).toISOString(), cwd: "/work/app", message: { role: "user", content: text } }) + "\n";
  const scan = () => claudeCode.scan({ sinceMs: 0, now });

  it("are read again only when they changed, and one reading does not touch the next", () => {
    vi.stubEnv("PARAWATCH_CLAUDE_DIR", root);
    const quiet = path.join(root, "-work-app", "quiet-1111.jsonl");
    const busy = path.join(root, "-work-app", "busy-2222.jsonl");
    const sub = path.join(root, "-work-app", "busy-2222", "subagents", "agent-w1.jsonl");
    fs.mkdirSync(path.dirname(sub), { recursive: true });
    fs.writeFileSync(quiet, line(1, "sort the notes"));
    fs.writeFileSync(busy, line(2, "fix the login"));
    fs.writeFileSync(sub, line(3, "look at the logs"));
    const first = scan();
    expect(first.map((r) => r.id).sort()).toEqual(["busy-2222", "quiet-1111", "w1"]);
    for (const r of first) Object.assign(r, { project: "x", title: "changed by the caller" });

    const opened = vi.spyOn(fs, "openSync");
    const again = scan();
    expect(opened).not.toHaveBeenCalled();
    expect(again.find((r) => r.id === "quiet-1111")).toMatchObject({ title: "sort the notes" });

    fs.appendFileSync(busy, JSON.stringify({ type: "custom-title", customTitle: "Login" }) + "\n");
    expect(scan().find((r) => r.id === "busy-2222")?.title).toBe("Login");
    expect(new Set(opened.mock.calls.map(([f]) => String(f)))).toEqual(new Set([busy]));
  });
});
