import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { leftInChat } from "../src/adapters/leftInChat.js";
import { CHAT_GRACE_MS, chatCheck } from "../src/core/integrate.js";
import { words } from "../src/core/lang.js";
import { addProject, claimSession, setProjectLang } from "../src/core/ops.js";
import { freshHome } from "./helpers.js";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const ts = (m: number) => new Date(NOW + m * 60_000).toISOString();
const from = (kind: string, m: number, content: string) => ({ type: "user", timestamp: ts(m), origin: { kind }, ...(kind === "peer" ? { isMeta: true } : {}), message: { role: "user", content } });
const human = (m: number, text: string) => from("human", m, text);
const job = (m: number, text = "<task-notification><status>completed</status></task-notification>") => from("task-notification", m, text);
const says = (m: number, text: string) => ({ type: "assistant", timestamp: ts(m), message: { role: "assistant", content: [{ type: "text", text }] } });
const uses = (m: number, name: string, input: Record<string, unknown>) => ({ type: "assistant", timestamp: ts(m), message: { role: "assistant", content: [{ type: "tool_use", id: `t${m}`, name, input }] } });
const bash = (m: number, command: string) => uses(m, "Bash", { command });

describe("what a turn left for the human only in chat", () => {
  it("is the question it ended with and the pictures it sent, when it used no card", () => {
    const recs = [human(0, "fix it"), bash(1, "npm test"), uses(2, "SendUserFile", { files: ["/a/now.png", "/a/notes.md", "/a/run.mp4"] }), says(3, "Fixed.\n\n**Merge it now?**")];
    expect(leftInChat(recs)).toEqual({ turn: ts(0), endedAt: ts(3), questions: ["Merge it now?"], files: ["now.png", "run.mp4"] });
    expect(leftInChat([...recs.slice(0, 3), says(3, "Fixed.")]).questions).toEqual([]);
    // the desktop app's end-of-turn question
    expect(leftInChat([human(0, "go"), bash(1, "ls"), uses(2, "mcp__ccd_turn__wrap_up", { recap: "Done.", ask: "Ship it?" }), says(3, "Done.")]).questions).toEqual(["Ship it?"]);
  });

  it("is nothing when the turn used a card, asked in a dialog, or only talked with the human", () => {
    const ask = says(3, "Merge it now?");
    for (const c of ['parawatch ask -p game "Merge?" -o Yes', "cd /x && parawatch again c3 new", "node dist/cli.js try -p game Look"]) expect(leftInChat([human(0, "go"), bash(1, c), ask]).questions).toEqual([]);
    // reading about cards is not opening one
    for (const c of ["parawatch cards", "parawatch show c1", "grep 'parawatch ask' README.md"]) expect(leftInChat([human(0, "go"), bash(1, c), ask]).questions).toHaveLength(1);
    expect(leftInChat([human(0, "go"), uses(1, "AskUserQuestion", {}), ask]).questions).toEqual([]);
    expect(leftInChat([human(0, "which is better?"), says(1, "The first. Shall I use it?")]).questions).toEqual([]);
  });

  it("stays open over turns the human did not start, until a card or the human's reply", () => {
    const asked = [human(0, "go"), bash(1, "ls"), says(2, "Merge it now?"), job(3), says(4, "CI passed.")];
    expect(leftInChat(asked)).toMatchObject({ turn: ts(3), questions: ["Merge it now?"] });
    expect(leftInChat([...asked, job(5), bash(6, "parawatch ask -p game Merge?"), says(7, "On a card.")]).questions).toEqual([]);
    expect(leftInChat([...asked, human(5, "yes"), bash(6, "gh pr merge 1"), says(7, "Merged.")]).questions).toEqual([]);
    const midTurn = { type: "attachment", timestamp: ts(5), attachment: { type: "queued_command", origin: { kind: "human" }, prompt: "yes" } };
    expect(leftInChat([...asked, job(4), midTurn, says(6, "Merged.")]).questions).toEqual([]);
  });

  it("a worker's message to another session counts as handing it to the lead", () => {
    const recs = [from("peer", 0, "make the picture"), uses(1, "SendUserFile", { files: ["/a.png"] }), uses(2, "SendMessage", { to: "lead" }), says(3, "Sent.")];
    expect(leftInChat(recs, true).files).toEqual([]);
    expect(leftInChat(recs, false).files).toEqual(["a.png"]);
  });

  it("is asked about once: the turn that asking started is skipped, a later one is not", () => {
    for (const l of ["en", "ko"] as const) {
      const recs = [human(0, "go"), bash(1, "ls"), says(2, "Merge it now?"), job(9, `Stop hook blocking error: ${words(l).leftHead}\nasked: Merge it now?`), bash(10, "ls"), says(11, "Merge it now?")];
      expect(leftInChat(recs).questions).toEqual([]);
      expect(leftInChat([...recs, job(12), bash(13, "ls"), says(14, "Drop the old flag?")]).questions).toEqual(["Drop the old flag?"]);
    }
  });
});

describe("the Stop hook's look at the chat", () => {
  const s = "abcd1234-0001";
  let log = "";
  const write = (recs: unknown[]) => fs.writeFileSync(log, recs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const asked = [human(0, "go"), bash(1, "ls"), says(2, "Merge it now?")];
  let now = 0;
  const check = (cwd = "/elsewhere") => chatCheck({ session_id: s, cwd, transcript_path: log }, () => now);

  beforeEach(() => {
    log = path.join(freshHome(), "log.jsonl");
    now = Date.parse(ts(2));
    write(asked);
    addProject("game", ["/work/game"]);
  });

  it("gives the human time to answer in chat, then asks for a card", () => {
    claimSession({ session: s, project: "game" });
    const look = check();
    expect(look()).toBe("later");
    now += CHAT_GRACE_MS - 1;
    expect(look()).toBe("later");
    now += 1;
    expect(look()).toContain("asked: Merge it now?");
    expect(look()).not.toContain("lead");
  });

  it("stops when a new turn begins, and when nothing was left", () => {
    claimSession({ session: s, project: "game" });
    const look = check();
    write([...asked, human(3, "yes")]);
    now += CHAT_GRACE_MS;
    expect(look()).toBeUndefined();
    write([human(0, "go"), bash(1, "ls"), says(2, "Done.")]);
    const quiet = check();
    expect(quiet()).toBe("later"); // the last answer may not be in the log yet
    now += 5_000;
    expect(quiet()).toBeUndefined();
  });

  it("only looks at sessions of a registered project, by claim or by folder", () => {
    now += CHAT_GRACE_MS;
    expect(check()()).toBeUndefined();
    expect(check("/work/game/src")()).toContain("asked:");
    claimSession({ session: s, project: "notes" });
    expect(check("/work/game/src")()).toBeUndefined();
  });

  it("points a worker to its lead, and writes in the project's language", () => {
    now += CHAT_GRACE_MS;
    claimSession({ session: s, project: "game" });
    claimSession({ session: "ffff9999-0001", project: "game", role: "lead" });
    expect(check()()).toContain("send it to the lead");
    setProjectLang("game", "ko");
    expect(check()()).toContain("물은 것: Merge it now?");
    claimSession({ session: s, project: "game", role: "lead" });
    expect(check()()).not.toContain("리드");
  });
});
