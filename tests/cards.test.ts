import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addProject, answerCard, claimSession, closeCard, commentCard, editCard, linkPr, openCard, readInbox, storedPath, takeInbox, UserError, waitInbox } from "../src/core/ops.js";
import { codexThreadUrl, desktopSessionsDirs, desktopSessionUrl, findDesktopSession, inAppUrl, isCodexThread, resolveGoto, withRemote } from "../src/core/desktop.js";
import type { Run } from "../src/core/types.js";
import { attribute } from "../src/core/runs.js";
import { past, snapshot } from "../src/core/snapshot.js";
import { fold } from "../src/core/state.js";
import { eventsPath, homeDir, readEvents } from "../src/core/store.js";
import { parsePrRef } from "../src/core/github.js";
import { freshHome } from "./helpers.js";

beforeEach(() => {
  freshHome();
});

const ask = (title = "Which ending?") =>
  openCard({ kind: "decide", project: "demo", title, options: ["Side tank", "Top box"], recommend: 2 });

describe("cards", () => {
  it("numbers cards and folds answers into state", () => {
    const a = ask();
    const b = openCard({ kind: "try", project: "demo", title: "Try the build", open: ["/Applications/X.app"], look: "speed" });
    expect([a.id, b.id]).toEqual(["c1", "c2"]);
    answerCard("c1", { choice: 2, comment: "fill it to the rim" });
    const card = fold(readEvents()).cards.get("c1")!;
    expect(card.status).toBe("answered");
    expect(card.answers[0]).toMatchObject({ by: "human", choice: 2, comment: "fill it to the rim" });
    closeCard("c1", "done");
    expect(fold(readEvents()).cards.get("c1")!.status).toBe("closed");
  });

  it("rejects answers that do not fit the card", () => {
    ask();
    expect(() => answerCard("c1", { choice: 3 })).toThrow(UserError);
    expect(() => answerCard("c1", {})).toThrow(UserError);
    expect(() => answerCard("c9", { comment: "x" })).toThrow(UserError);
    expect(() => openCard({ kind: "decide", project: "demo", title: "x", options: ["a"], recommend: 2 })).toThrow(UserError);
  });

  it("has the cards closed since a moment in the snapshot only when asked, and all of them on their own", () => {
    ask("one");
    ask("two");
    ask("three");
    closeCard("c1");
    closeCard("c2");
    expect(snapshot().cards.map((c) => c.id)).toEqual(["c3"]);
    expect(snapshot({ closedSince: "2020-01-01" }).cards.map((c) => c.id).sort()).toEqual(["c1", "c2", "c3"]);
    expect(snapshot({ closedSince: "2999-01-01" }).cards.map((c) => c.id)).toEqual(["c3"]);
    expect(past({ limit: 10 }).cards.map((c) => c.id).sort()).toEqual(["c1", "c2"]);
    expect(past({ limit: 1 })).toMatchObject({ cards: [{ status: "closed" }], total: 2 });
  });
});

describe("paths on cards", () => {
  // written for both systems at once, so the test means the same on any host
  const posix = "/Users/Shared/Try/game/x/Game.app";
  const drive = "C:\\Users\\alex\\shots\\a.jpg";
  const unc = "\\\\server\\share\\b.png";

  it("keeps a path absolute on either system as written, and resolves a relative one", () => {
    const c = openCard({ kind: "try", project: "demo", title: "Try it", open: [posix, drive], attach: [unc, "shots/c.png", "https://example.com/d.png"] });
    const card = fold(readEvents()).cards.get(c.id)!;
    expect(card.open).toEqual([posix, drive]);
    expect(card.attach).toEqual([unc, path.resolve("shots/c.png"), "https://example.com/d.png"]);
  });

  it("keeps answers' attachments the same way", () => {
    const c = openCard({ kind: "decide", project: "demo", title: "Which?" });
    answerCard(c.id, { attach: [posix, drive, "e.png"] });
    expect(fold(readEvents()).cards.get(c.id)!.answers[0]!.attach).toEqual([posix, drive, path.resolve("e.png")]);
  });

  it("tells absolute from relative on both systems", () => {
    expect(path.posix.isAbsolute(drive) || path.win32.isAbsolute(drive)).toBe(true);
    expect(storedPath("C:relative\\f.png")).toBe(path.resolve("C:relative\\f.png"));
    expect(storedPath("./g.png")).toBe(path.resolve("g.png"));
  });

  it("refuses a command given as something to open, and says where it goes", () => {
    const cmd = "cd /Users/pp/spill && python3 scripts/play.py --player Builds/Spill.app --for owner -- -playgroundDevScreens";
    expect(() => openCard({ kind: "try", project: "demo", title: "Try it", open: [cmd] })).toThrow(/looks like a command[\s\S]*body \(-b\)/);
    expect(() => openCard({ kind: "try", project: "demo", title: "Try it", open: ["Spill.app --for owner"] })).toThrow(UserError);
    expect(() => openCard({ kind: "try", project: "demo", title: "Try it", open: ["make run | tee log"] })).toThrow(UserError);
    // paths with spaces and dashes, and URLs with query strings, still open
    const ok = openCard({
      kind: "try",
      project: "demo",
      title: "Try it",
      open: ["/Applications/My Game - beta.app", "C:\\Program Files\\Game\\game-x64.exe", "https://example.com/a?x=1&y=2"],
    });
    expect(ok.open).toHaveLength(3);
  });
});

describe("inbox", () => {
  it("shows each human answer once per consumer", () => {
    ask();
    answerCard("c1", { choice: 1 });
    expect(readInbox("demo", { project: "demo" }, true)).toHaveLength(1);
    expect(readInbox("demo", { project: "demo" }, true)).toHaveLength(0);
    // another consumer has its own cursor
    expect(readInbox("other", { project: "demo" }, false)).toHaveLength(1);
  });

  it("ignores agent comments, other projects and closed cards", () => {
    ask();
    openCard({ kind: "block", project: "elsewhere", title: "Install Xcode" });
    commentCard("c1", "working on it", "agent");
    answerCard("c2", { comment: "done" });
    expect(readInbox("demo", { project: "demo" }, false)).toHaveLength(0);
    commentCard("c1", "also make it louder", "human");
    expect(readInbox("demo", { project: "demo" }, false)).toHaveLength(1);
    closeCard("c1");
    expect(readInbox("demo", { project: "demo" }, false)).toHaveLength(0);
  });

  it("wait returns as soon as the human answers", async () => {
    ask();
    setTimeout(() => answerCard("c1", { choice: 2 }), 150);
    const started = Date.now();
    const items = await waitInbox("demo", { project: "demo" }, 5000, 50);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "answer", choice: 2, choiceText: "Top box" });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("wait times out with nothing", async () => {
    ask();
    expect(await waitInbox("demo", { project: "demo" }, 200, 50)).toEqual([]);
  });

  it("wait goes on while other processes keep the lock, and has the answer once it is free", async () => {
    ask();
    answerCard("c1", { choice: 2 });
    const lock = path.join(homeDir(), "lock");
    fs.writeFileSync(lock, "1");
    let freed = false;
    setTimeout(() => {
      freed = true;
      fs.rmSync(lock);
    }, 1200);
    const items = await waitInbox("demo", { project: "demo" }, 15_000, 50);
    expect(freed).toBe(true);
    expect(items).toMatchObject([{ kind: "answer", choice: 2 }]);
    expect(readInbox("demo", { project: "demo" }, false)).toHaveLength(0);
  }, 20_000);

  it("an answer given before the wait starts is not lost", async () => {
    ask();
    answerCard("c1", { choice: 1 });
    expect(await waitInbox("demo", { project: "demo" }, 200, 50)).toHaveLength(1);
  });

  it("a wait does not open the log again while nothing in it changed", async () => {
    ask();
    const read = vi.spyOn(fs, "readFileSync");
    try {
      const opened = () => read.mock.calls.filter(([file]) => file === eventsPath()).length;
      const waiting = waitInbox("demo", { project: "demo" }, 5000, 10);
      await new Promise((r) => setTimeout(r, 300));
      expect(opened()).toBeLessThanOrEqual(2);
      answerCard("c1", { choice: 2 });
      expect(await waiting).toHaveLength(1);
    } finally {
      read.mockRestore();
    }
  });

  it("a wait hears news another reader of its cursor took and put back", async () => {
    ask();
    answerCard("c1", { choice: 1 });
    const { items, undo } = takeInbox("demo", { project: "demo" });
    expect(items).toHaveLength(1);
    const waiting = waitInbox("demo", { project: "demo" }, 5000, 20);
    setTimeout(undo, 150);
    expect(await waiting).toHaveLength(1);
  });
});

/** tsx's own entry, run with this node: `node_modules/.bin/tsx` is a shell script on Windows. */
const TSX = path.resolve("node_modules/tsx/dist/cli.mjs");

describe("concurrent writers", () => {
  it("several processes appending at once keep every event and unique ids", async () => {
    const run = promisify(execFile);
    const cli = path.resolve("src/bin/cli.ts");
    await Promise.all(
      Array.from({ length: 6 }, (_, i) => run(process.execPath, [TSX, cli, "block", "-p", "demo", `job ${i}`], { env: process.env })),
    );
    const cards = [...fold(readEvents()).cards.values()];
    expect(cards).toHaveLength(6);
    expect(new Set(cards.map((c) => c.id)).size).toBe(6);
    expect(readEvents().map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  }, 30_000);
});

describe("calling session", () => {
  it("claim and run start default to the agent session in the environment", async () => {
    const run = promisify(execFile);
    const cli = path.resolve("src/bin/cli.ts");
    const env = { ...process.env, CLAUDE_CODE_SESSION_ID: "abcdef12-0000-4000-8000-000000000001" };
    await run(process.execPath, [TSX, cli, "claim", "-p", "demo", "--role", "lead"], { env });
    const { stdout } = await run(process.execPath, [TSX, cli, "run", "start", "-p", "demo", "CI"], { env });
    const state = fold(readEvents());
    expect(state.claims[0]).toMatchObject({ session: "abcdef12-0000-4000-8000-000000000001", project: "demo", role: "lead" });
    expect(state.runs.get(stdout.trim())?.parent).toBe("abcdef12-0000-4000-8000-000000000001");
  }, 30_000);
});

describe("card kinds, origin and editing", () => {
  it("records the asking session, names it from its claim and keeps when the matter came up", () => {
    claimSession({ session: "abcdef12", project: "demo", role: "lead", title: "Demo Director" });
    const c = openCard({ kind: "todo", project: "demo", title: "Check billing", session: "abcdef12-0000-4000-8000-000000000001", since: "2026-10-01" });
    expect(c).toMatchObject({ kind: "todo", from: "Demo Director", session: "abcdef12-0000-4000-8000-000000000001" });
    expect(new Date(c.since!).getDate()).toBe(1);
    expect(() => openCard({ kind: "todo", project: "demo", title: "x", since: "someday" })).toThrow(UserError);
  });

  it("edits kind and fields, and clears a field given an empty value", () => {
    openCard({ kind: "block", project: "demo", title: "Check billing", body: "Org settings" });
    const c = editCard("c1", { kind: "todo", since: "2026-10-01", body: "" });
    expect(c.kind).toBe("todo");
    expect(c.body).toBeUndefined();
    expect(c.since).toBeDefined();
    expect(fold(readEvents()).cards.get("c1")!.body).toBeUndefined();
    expect(() => editCard("c1", { kind: "later" as never })).toThrow(UserError);
    expect(() => editCard("c1", {})).toThrow(UserError);
  });
});

describe("approval cards", () => {
  const write = (name: string, text: string) => {
    const f = path.join(os.tmpdir(), `parawatch-preview-${process.pid}-${name}`);
    fs.writeFileSync(f, text);
    return f;
  };

  it("keeps the preview text and the absolute path of its file", () => {
    const f = write("a.md", "---\ntitle: x\n---\nBody");
    const c = openCard({ kind: "decide", project: "demo", title: "Send?", action: "gh pr create", preview: f });
    expect(c.preview).toBe("---\ntitle: x\n---\nBody");
    expect(c.previewFile).toBe(f);
    expect(c.changedAt).toBeUndefined();
    fs.writeFileSync(f, "changed on disk");
    expect(fold(readEvents()).cards.get("c1")!.preview).toContain("Body");
  });

  it("edits action, preview and attachments on an unanswered card and records when", () => {
    const f1 = write("b1.md", "one");
    const f2 = write("b2.md", "two");
    openCard({ kind: "decide", project: "demo", title: "Send?", action: "old", preview: f1, attach: ["x.png"] });
    const c = editCard("c1", { action: "new command", preview: f2, attach: ["y.png", "z.png"] });
    expect(c).toMatchObject({ action: "new command", preview: "two", previewFile: f2 });
    expect(c.attach).toEqual([path.resolve("y.png"), path.resolve("z.png")]);
    expect(c.changedAt).toBeDefined();
    const cleared = editCard("c1", { preview: "", attach: [] });
    expect(cleared.preview).toBeUndefined();
    expect(cleared.previewFile).toBeUndefined();
    expect(cleared.attach).toBeUndefined();
    expect(cleared.action).toBe("new command");
    expect(() => editCard("c1", { preview: "/no/such/file.md" })).toThrow(UserError);
  });

  it("does not change the approval text of a card that was already answered", () => {
    openCard({ kind: "decide", project: "demo", title: "Send?", action: "old" });
    answerCard("c1", { choice: 1 });
    expect(() => editCard("c1", { action: "new" })).toThrow(/already answered/);
    expect(() => editCard("c1", { attach: [] })).toThrow(UserError);
    expect(editCard("c1", { title: "Send it?" }).title).toBe("Send it?");
  });
});

describe("desktop sessions", () => {
  it("finds the desktop session that runs a CLI session, preferring a live one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parawatch-desk-"));
    const sub = path.join(dir, "acct", "org");
    fs.mkdirSync(sub, { recursive: true });
    const write = (id: string, d: object) => fs.writeFileSync(path.join(sub, `${id}.json`), JSON.stringify({ sessionId: id, ...d }));
    write("local_old", { cliSessionId: "abcdef12-1", isArchived: true, lastActivityAt: 5 });
    write("local_live", { cliSessionId: "zzz", lastAssistantCliSessionId: "abcdef12-1", lastActivityAt: 1, title: "Director" });
    const s = findDesktopSession("abcdef12", dir)!;
    expect(s.id).toBe("local_live");
    expect(desktopSessionUrl(s)).toBe("claude://code/continue?session=local_live&source=parawatch");
    expect(findDesktopSession("nothere", dir)).toBeUndefined();
  });

  it("reads a session's Remote Control id, from any of several folders", () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), "parawatch-desk-a-"));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), "parawatch-desk-b-"));
    fs.writeFileSync(path.join(b, "local_pc.json"), JSON.stringify({ sessionId: "local_pc", cliSessionId: "c004f2a7-1", bridgeSessionIds: ["session_01ABC", "not one"] }));
    expect(findDesktopSession("c004f2a7", [a, b])).toMatchObject({ id: "local_pc", remote: "session_01ABC" });
    const runs = withRemote([{ id: "c004f2a7-1", runtime: "claude-code", kind: "session", title: "Director", state: "idle" } as Run], [a, b]);
    expect(runs[0]!.remote).toBe("https://claude.ai/code/session_01ABC");
  });

  it("finds the Windows Store build's folder", () => {
    const local = fs.mkdtempSync(path.join(os.tmpdir(), "parawatch-local-"));
    fs.mkdirSync(path.join(local, "Claude-Data", "claude_pzs8sxrjxfjjc", "claude-code-sessions"), { recursive: true });
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const saved = { dir: process.env.PARAWATCH_CLAUDE_DESKTOP_DIR, local: process.env.LOCALAPPDATA, roaming: process.env.APPDATA };
    try {
      delete process.env.PARAWATCH_CLAUDE_DESKTOP_DIR;
      process.env.LOCALAPPDATA = local;
      process.env.APPDATA = path.join(local, "roaming");
      Object.defineProperty(process, "platform", { value: "win32" });
      expect(desktopSessionsDirs()).toEqual([path.join(local, "roaming", "Claude", "claude-code-sessions"), path.join(local, "Claude-Data", "claude_pzs8sxrjxfjjc", "claude-code-sessions")]);
    } finally {
      Object.defineProperty(process, "platform", platform);
      for (const [k, v] of [["PARAWATCH_CLAUDE_DESKTOP_DIR", saved.dir], ["LOCALAPPDATA", saved.local], ["APPDATA", saved.roaming]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("goto opens a subagent's session, and a session on another machine by its Remote Control link", () => {
    const state = fold([]);
    const run = (r: Partial<Run> & Pick<Run, "id">) => ({ runtime: "claude-code", kind: "session", title: r.id, state: "idle", ...r }) as Run;
    const runs = [
      run({ id: "pc-lead-0001", title: "Spill Director", device: "winpc", remote: "https://claude.ai/code/session_01ABC" }),
      run({ id: "agent-206", kind: "subagent", parent: "pc-lead-0001", title: "206 bottle shop", device: "winpc" }),
      run({ id: "pc-other-0002", title: "No remote", device: "winpc" }),
    ];
    expect(resolveGoto("agent-206", state, runs)).toMatchObject({ session: "pc-lead-0001", name: "Spill Director", device: "winpc", url: "https://claude.ai/code/session_01ABC" });
    expect(resolveGoto("pc-other-0002", state, runs)).toMatchObject({ device: "winpc", url: undefined });
  });
});

describe("goto a Codex thread", () => {
  const thread = "01a1f831-cff1-74c2-bf0b-d6463f079c98";
  it("opens it in the Codex app, from its run or from its id alone", () => {
    const state = fold([]);
    const runs = [{ id: thread, runtime: "codex", kind: "session", title: "Host velocity API", state: "idle" } as Run];
    expect(resolveGoto(thread, state, runs)).toMatchObject({ codex: true, url: "codex://threads/01a1f831-cff1-74c2-bf0b-d6463f079c98", desktop: undefined });
    expect(resolveGoto(thread, state, [])).toMatchObject({ codex: true, url: codexThreadUrl(thread) });
  });
  it("leaves a Codex thread on another machine to that machine", () => {
    const runs = [{ id: thread, runtime: "codex", kind: "session", title: "x", state: "idle", device: "winpc" } as Run];
    expect(resolveGoto(thread, fold([]), runs)).toMatchObject({ codex: true, device: "winpc", url: undefined });
  });
  it("tells Codex ids from Claude Code ids", () => {
    expect(isCodexThread(thread)).toBe(true);
    expect(isCodexThread("7fb2b866-824b-443c-aac7-f12055489674")).toBe(false);
    expect(isCodexThread("agent-206")).toBe(false);
  });
});

describe("inAppUrl", () => {
  it("opens a Remote Control session in the Claude app", () => {
    expect(inAppUrl("https://claude.ai/code/session_01MRK3WpFSD1YjG78pT31JKN")).toBe("claude://claude.ai/code/session_01MRK3WpFSD1YjG78pT31JKN");
  });
  it("leaves other links alone", () => {
    expect(inAppUrl("https://claude.ai/chat/abc")).toBeUndefined();
    expect(inAppUrl("https://evil.example/code/session_01ABC")).toBeUndefined();
    expect(inAppUrl("http://claude.ai/code/session_01ABC")).toBeUndefined();
    expect(inAppUrl("https://claude.ai/code/session_01ABC/../../settings")).toBeUndefined();
    expect(inAppUrl("claude://code/continue?session=x")).toBeUndefined();
  });
});

describe("a session's name and its work", () => {
  const session = (over: Partial<Run> = {}): Run => ({ id: "c004f2a7-1", runtime: "claude-code", kind: "session", title: "Spill Director", state: "working", ...over }) as Run;
  const claim = (title?: string) =>
    fold([{ v: 2, seq: 1, ts: "2026-11-15T18:21:53.250Z", type: "run.claim", claim: { session: "c004f2a7-1", project: "spill", task: "248", role: "lead", ...(title ? { title } : {}) } }]);

  it("a claim's title is the work; the session keeps its own name beside it", () => {
    const [r] = attribute([session()], claim("Model and launch of the shooter"));
    expect(r).toMatchObject({ title: "Model and launch of the shooter", work: "Model and launch of the shooter", name: "Spill Director", task: "248" });
  });

  it("a claim with no title leaves the name alone and claims no work", () => {
    const [r] = attribute([session()], claim());
    expect(r!.title).toBe("Spill Director");
    expect(r!.work).toBeUndefined();
  });

  it("the Claude app's name for the session is its name, and what to call it when it claimed no work", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parawatch-names-"));
    fs.writeFileSync(path.join(dir, "local_a.json"), JSON.stringify({ sessionId: "local_a", cliSessionId: "c004f2a7-1", title: "Spill Director", isArchived: true }));
    fs.writeFileSync(path.join(dir, "local_b.json"), JSON.stringify({ sessionId: "local_b", cliSessionId: "c004f2a7-1", title: "Spill Director (live)" }));
    fs.writeFileSync(path.join(dir, "local_c.json"), JSON.stringify({ sessionId: "local_c", cliSessionId: "other-1", title: "Other" }));
    const [plain] = withRemote([session({ title: "first prompt…" })], dir);
    expect(plain).toMatchObject({ name: "Spill Director (live)", title: "Spill Director (live)" });
    const [working] = withRemote([session({ title: "Fix the camera", work: "Fix the camera", name: "from the log" })], dir);
    expect(working).toMatchObject({ name: "Spill Director (live)", title: "Fix the camera", work: "Fix the camera" });
    // a session of another machine is named there
    const [away] = withRemote([session({ device: "winpc", name: "Director", title: "x" })], dir);
    expect(away).toMatchObject({ name: "Director", title: "x" });
  });
});

describe("the repository a card's numbers refer to", () => {
  /** A folder that is a git checkout with this origin. */
  const checkout = (dir: string, origin: string) => {
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".git", "config"), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
    return dir;
  };

  it("is stored when the card is opened, from the project's checkout, not its notes folder", () => {
    const home = process.env.PARAWATCH_HOME!;
    const notes = checkout(path.join(home, "vault"), "git@github.com:kim/vault.git");
    const game = checkout(path.join(home, "game"), "https://github.com/Acme/Game.git");
    addProject("game", [path.join(notes, "Game"), game]);
    expect(openCard({ kind: "decide", project: "game", title: "Ship #12?" }).repo).toBe("github.com/acme/game");
    expect(snapshot().repos).toEqual(["github.com/acme/game"]);
  });

  it("is filled in a snapshot for an older card, from a checkout here or the project's linked pull requests", () => {
    ask();
    expect(snapshot().cards[0]!.repo).toBeUndefined();
    linkPr({ pr: parsePrRef("https://github.com/acme/demo/pull/7")!, project: "demo" });
    expect(snapshot().cards[0]!.repo).toBe("github.com/acme/demo");
  });
});
