import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { BEGIN, END, hookContext, newsText, writeInstructions } from "../src/core/integrate.js";
import { addProject, answerCard, claimSession, openCard, readInbox, readState, setProjectLang } from "../src/core/ops.js";
import { freshHome } from "./helpers.js";
import { words } from "../src/core/lang.js";

beforeEach(() => {
  freshHome();
});

describe("init", () => {
  it("adds the block once and replaces it in place", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pw-init-")), "AGENTS.md");
    fs.writeFileSync(file, "# Rules\n\nBe kind.\n");
    expect(writeInstructions(file, "game")).toBe(true);
    expect(writeInstructions(file, "game")).toBe(false);
    expect(writeInstructions(file, "other")).toBe(true);
    const text = fs.readFileSync(file, "utf8");
    expect(text.startsWith("# Rules\n\nBe kind.\n")).toBe(true);
    expect(text.split(BEGIN)).toHaveLength(2);
    expect(text.split(END)).toHaveLength(2);
    expect(text).toContain("--project other");
    expect(text).not.toContain("--project game");
  });
});

describe("claude code hook", () => {
  it("says nothing until the human answers, then names the answer", () => {
    addProject("game", ["/work/game"]);
    openCard({ kind: "decide", project: "game", title: "Which ending?", options: ["a", "b"] });
    expect(hookContext({ cwd: "/work/game" })).toBeUndefined();
    answerCard("c1", { choice: 2 });
    expect(hookContext({ cwd: "/work/game/src" })).toContain('c1 "Which ending?" chose 2 (b)');
    expect(hookContext({ cwd: "/elsewhere" })).toBeUndefined();
  });

  it("finds the project from a claimed session id", () => {
    claimSession({ session: "abcdef12", project: "game", role: "lead" });
    openCard({ kind: "block", project: "game", title: "Install Xcode" });
    answerCard("c1", { comment: "installed" });
    expect(hookContext({ session_id: "abcdef12-3456", cwd: "/vault" })).toContain("installed");
  });
});

describe("skill install", () => {
  it("links into runtimes that exist, keeps foreign folders, and is idempotent", async () => {
    const { installSkill, skillSource } = await import("../src/core/skill.js");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pw-skill-"));
    const claude = path.join(root, ".claude");
    const codex = path.join(root, ".codex");
    fs.mkdirSync(claude);
    const targets = [
      { runtime: "claude-code", dir: path.join(claude, "skills"), home: claude },
      { runtime: "codex", dir: path.join(codex, "skills"), home: codex },
    ];
    expect(installSkill(targets).map((r) => r.result)).toEqual(["linked", "skipped"]);
    expect(fs.realpathSync(path.join(claude, "skills", "parawatch"))).toBe(fs.realpathSync(skillSource()));
    expect(installSkill(targets)[0]!.result).toBe("already linked");
    fs.mkdirSync(path.join(codex, "skills", "parawatch"), { recursive: true });
    expect(installSkill(targets, { only: ["codex"] })[0]!.result).toBe("skipped");
    expect(installSkill(targets, { only: ["codex"], force: true })[0]!.result).toBe("linked");
  });
});

describe("the text hooks give a session", () => {
  beforeEach(() => {
    freshHome();
  });

  it("says news came after the turn, in the project's language", () => {
    openCard({ kind: "decide", project: "game", title: "Ship it?", options: ["Yes"] });
    answerCard("c1", { choice: 1 });
    const items = readInbox("x", { project: "game" }, false);
    expect(newsText(items, "afterTurn", readState(), "game").split("\n")[0]).toBe("Parawatch: 1 answer(s) on cards for this session, which arrived after your turn ended.");
    setProjectLang("game", "ko");
    expect(newsText(items, "afterTurn", readState(), "game").split("\n")).toEqual([
      "Parawatch: 턴이 끝난 뒤 이 세션에 카드 답 1건이 왔습니다.",
      '[game] c1 "Ship it?" 1번 고름 (Yes)',
      words("ko").actClose,
    ]);
  });
});
