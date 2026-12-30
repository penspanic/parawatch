import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Conversation, ExchangeLog, feedClaude, feedCodex, markedLines, ownWords, type Talk } from "../src/adapters/exchanges.js";
import { isUnread, joinExchanges, sessionsOf, toShare } from "../src/core/exchanges.js";
import { addProject, claimSession, markExchangesRead, readInbox, readState, replyToExchange, inboxScope } from "../src/core/ops.js";
import { ownExchanges, seenInApp } from "../src/core/ownExchanges.js";
import { hookContext } from "../src/core/integrate.js";
import { inboxLines } from "../src/core/format.js";
import { wakeMessage } from "../src/core/codexWake.js";
import { snapshot } from "../src/core/snapshot.js";
import { readEvents } from "../src/core/store.js";
import { setupSync } from "../src/core/sync.js";
import type { Exchange } from "../src/core/types.js";
import { freshHome } from "./helpers.js";

const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const text = (t: string) => [{ type: "text", text: t }];

const human = (min: number, t: string, over = {}) => ({ type: "user", timestamp: ago(min), origin: { kind: "human" }, message: { role: "user", content: text(t) }, ...over });
const midTurn = (min: number, t: string) => ({ type: "attachment", timestamp: ago(min), attachment: { type: "queued_command", origin: { kind: "human" }, prompt: text(t) } });
const notice = (min: number, kind = "task-notification") => ({ type: "user", timestamp: ago(min), origin: { kind }, message: { role: "user", content: text("<task-notification>done</task-notification>") } });
const end = (min: number, t: string, id = `m${min}`) => ({ type: "assistant", timestamp: ago(min), message: { id, role: "assistant", model: "claude-opus-5", stop_reason: "end_turn", content: text(t) } });
const work = (min: number, t: string) => ({ type: "assistant", timestamp: ago(min), message: { id: `w${min}`, role: "assistant", stop_reason: "tool_use", content: text(t) } });
const interrupt = (min: number) => ({ type: "user", timestamp: ago(min), message: { role: "user", content: text("[Request interrupted by user]") } });

function claude(recs: unknown[]): Talk[] {
  const c = new Conversation("s1", "claude-code");
  for (const r of recs) feedClaude(c, r);
  return c.talks;
}
const brief = (ts: Talk[]) => ts.map((t) => [t.said, t.answer, t.later?.n ?? 0]);

let home = "";
beforeEach(() => {
  home = freshHome();
});
const write = (session: string, recs: unknown[], dir = "p") => {
  const f = path.join(home, "claude", dir, `${session}.jsonl`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, recs.map((r) => JSON.stringify(r) + "\n").join(""));
  return f;
};

describe("a conversation read from a Claude Code log", () => {
  it("pairs what the human said with the message that ended the turn", () => {
    expect(brief(claude([human(9, "Why?"), work(8, "Looking"), end(7, "Because."), human(5, "And now?")]))).toEqual([
      ["Why?", "Because.", 0],
      ["And now?", undefined, 0],
    ]);
  });

  it("keeps the answer apart from reports that notices and other sessions set off", () => {
    const [t] = claude([human(9, "Why?"), end(8, "Because."), notice(7), end(6, "The build passed"), notice(5, "peer"), end(4, "All landed")]);
    expect(t).toMatchObject({ answer: "Because.", laterFrom: ago(6), later: { n: 2, at: ago(4), text: "All landed" } });
    expect(t!.followed).toBeUndefined();
  });

  it("takes words written while the turn ran, or after stopping it, with the ones before them", () => {
    expect(brief(claude([human(9, "Do it"), midTurn(8, "in blue"), end(7, "Done in blue")]))).toEqual([["Do it\n\nin blue", "Done in blue", 0]]);
    expect(brief(claude([human(9, "Do it"), interrupt(8), human(7, "no, that one"), end(6, "That one")]))).toEqual([["Do it\n\nno, that one", "That one", 0]]);
    expect(claude([human(9, "Do it"), interrupt(8)])[0]!.stopped).toBe(true);
  });

  it("joins an answer logged in several records", () => {
    expect(brief(claude([human(9, "Why?"), end(8, "One.", "m"), end(8, "Two.", "m"), end(6, "Later", "n")]))).toEqual([["Why?", "One.\n\nTwo.", 1]]);
  });

  it("knows an answer was read when the human wrote there again", () => {
    expect(claude([human(9, "Why?"), end(8, "Because."), human(5, "ok")]).map((t) => t.followed)).toEqual([true, undefined]);
  });

  it("leaves out what is not the human's", () => {
    expect(claude([{ ...human(9, "from an agent"), origin: undefined }, human(8, "meta", { isMeta: true }), human(7, "sub", { isSidechain: true }), human(6, "<bash-input>ls</bash-input>")])).toEqual([]);
    expect(ownWords("<system-reminder>\nx\n</system-reminder>\nhello")).toBe("hello");
    expect(ownWords('<pasted_content id="a">\nline\n</pasted_content id="a">\nfix this')).toBe("line\n\nfix this");
    expect(ownWords("", true)).toBe("(a picture)");
    expect(ownWords("")).toBeUndefined();
  });
});

describe("a conversation read from a Codex log", () => {
  it("pairs a message with what the task ended on", () => {
    const c = new Conversation("x", "codex");
    const at = (min: number, type: string, payload: object) => feedCodex(c, { timestamp: ago(min), type, payload });
    at(9, "response_item", { type: "message", role: "user", content: [{ text: "<environment_context>x</environment_context>" }] });
    at(9, "response_item", { type: "message", role: "user", content: [{ text: "Which file?" }] });
    at(8, "event_msg", { type: "task_complete", turn_id: "t", last_agent_message: "main.ts" });
    expect(brief(c.talks)).toEqual([["Which file?", "main.ts", 0]]);
  });
});

describe("following logs", () => {
  it("finds marked lines, in a long one only at its ends", () => {
    const long = `{"pad":"${"x".repeat(20_000)}","kind":"human"}`;
    const middle = `{"pad":"${"x".repeat(20_000)}","kind":"human","more":"${"y".repeat(20_000)}"}`;
    const buf = Buffer.from(['{"a":1}', '{"kind":"human"}', long, middle, '{"b":2}'].join("\n"));
    expect([...markedLines(buf, [Buffer.from('"kind":"human"')])]).toEqual(['{"kind":"human"}', long]);
  });

  it("reads on from where a log ended, half a line included", async () => {
    const log = new ExchangeLog(3 * 86_400_000);
    const f = write("s1", [human(9, "Why?")]);
    await log.read(NOW);
    expect(brief(log.talks())).toEqual([["Why?", undefined, 0]]);
    const line = JSON.stringify(end(8, "Because. 그래서")) + "\n";
    fs.appendFileSync(f, line.slice(0, 60));
    await log.read(NOW);
    fs.appendFileSync(f, line.slice(60));
    await log.read(NOW);
    expect(brief(log.talks())).toEqual([["Why?", "Because. 그래서", 0]]);
  });

  it("forgets what is older than it keeps, and tells a copied log's words once", async () => {
    const log = new ExchangeLog(60 * 60_000);
    write("s1", [human(200, "long ago"), end(199, "yes"), human(9, "Why?"), end(8, "Because.")]);
    write("s2", [human(9, "Why?"), end(8, "Because."), human(5, "and?")]);
    await log.read(NOW);
    expect(log.talks().map((t) => t.said)).toEqual(["and?", "Why?"]);
  });

  it("leaves out jobs an agent started in Codex", async () => {
    const d = new Date(NOW);
    const dir = path.join(home, "codex", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    fs.mkdirSync(dir, { recursive: true });
    const session = (id: string, meta: object) =>
      fs.writeFileSync(
        path.join(dir, `rollout-${id}.jsonl`),
        [
          { timestamp: ago(9), type: "session_meta", payload: { id, cwd: "/w", ...meta } },
          { timestamp: ago(9), type: "response_item", payload: { type: "message", role: "user", content: [{ text: `ask ${id}` }] } },
        ].map((r) => JSON.stringify(r) + "\n").join(""),
      );
    session("job", { originator: "codex_exec", source: "exec" });
    session("helper", { originator: "codex_desktop", source: { subagent: {} } });
    session("mine", { originator: "codex_desktop", source: "vscode" });
    const log = new ExchangeLog(3 * 86_400_000);
    await log.read(NOW);
    expect(log.talks().map((t) => t.said)).toEqual(["ask mine"]);
  });
});

const talk = (session: string, over: Partial<Talk> = {}): Talk => ({ id: `${session}@${ago(10)}`, session, runtime: "claude-code", at: ago(10), said: "Why?", answer: "Because.", answeredAt: ago(9), ...over });

describe("what the human read", () => {
  it("counts an answer as seen when its session was opened while it was the last thing there", () => {
    const at = (min: number) => NOW - min * 60_000;
    const focused = new Map([["after", at(5)], ["before", at(20)], ["buried", at(5)], ["early", at(8)], ["on screen", at(2)]]);
    const talks = [talk("after"), talk("before"), talk("buried", { laterFrom: ago(7) }), talk("early", { laterFrom: ago(7) }), talk("never")];
    expect(seenInApp(talks, false, focused)).toEqual([talk("after").id, talk("early").id]);
  });

  it("counts one that came into the session on screen only while the human is there", () => {
    const focused = new Map([["open", NOW - 20 * 60_000], ["other", NOW - 30 * 60_000]]);
    expect(seenInApp([talk("open"), talk("other")], true, focused)).toEqual([talk("open").id]);
    expect(seenInApp([talk("open")], false, focused)).toEqual([]);
    expect(seenInApp([talk("open", { laterFrom: ago(8) })], true, focused)).toEqual([]);
  });

  it("is written down once", () => {
    markExchangesRead(["a", "b", "a"]);
    markExchangesRead(["b", "c"]);
    expect(readEvents().filter((e) => e.type === "exchange.read")).toHaveLength(3);
    expect([...readState().readExchanges.keys()]).toEqual(["a", "b", "c"]);
  });
});

describe("in the snapshot", () => {
  it("names the session and project, and says what was read", () => {
    addProject("api", [path.join(home, "api")]);
    claimSession({ session: "s-claimed", project: "web", title: "Login page" });
    const read = talk("s-read");
    markExchangesRead([read.id]);
    const got = snapshot({ talks: [talk("s-claimed"), talk("s-here", { cwd: path.join(home, "api") }), talk("s-edits", { cwd: "/notes", touched: [path.join(home, "api", "src")] }), read, talk("s-followed", { followed: true })] }).exchanges!;
    expect(got.map((x) => [x.session, x.project, isUnread(x)])).toEqual([
      ["s-claimed", "web", true],
      ["s-here", "api", true],
      ["s-edits", "api", true],
      ["s-read", undefined, false],
      ["s-followed", undefined, false],
    ]);
    expect(got[0]!.from).toBe("Login page");
    expect(Object.keys(got[1]!)).not.toContain("cwd");
  });

  it("is left out where nobody follows the logs", () => {
    expect(snapshot().exchanges).toBeUndefined();
  });

  it("goes to the other machines, and theirs come here", () => {
    const shared = path.join(home, "shared");
    setupSync({ dir: shared, device: "mac" });
    fs.mkdirSync(path.join(shared, "exchanges"), { recursive: true });
    const { cwd: _c, ...theirs } = talk("s-pc", { said: "Is it up?" });
    fs.writeFileSync(path.join(shared, "exchanges", "pc.json"), JSON.stringify({ v: 1, device: "pc", at: ago(1), exchanges: [theirs] }));
    const got = snapshot({ talks: [talk("s-mac")] }).exchanges!;
    expect(got.map((x) => [x.session, x.device]).sort()).toEqual([["s-mac", undefined], ["s-pc", "pc"]]);
    const mine = JSON.parse(fs.readFileSync(path.join(shared, "exchanges", "mac.json"), "utf8"));
    expect(mine.exchanges.map((x: Exchange) => x.session)).toEqual(["s-mac"]);
  });

  it("shares every unread answer and the latest others, long ones cut", () => {
    const all = Array.from({ length: 100 }, (_, i) => ({ ...talk(`s${i}`), read: i !== 90 || undefined, answer: "x".repeat(9000) }));
    const out = toShare(all);
    expect(out).toHaveLength(61);
    expect(out.at(-1)!.session).toBe("s90");
    expect(out[0]!.answer!.length).toBe(6000);
  });

  it("drops what is older than three days and stands in for sessions no run shows", () => {
    const old = { ...talk("old"), at: ago(60 * 80), answeredAt: ago(60 * 79) };
    const pc = { ...talk("s-pc"), remote: "https://claude.ai/code/session_1", from: "Preview" };
    const got = joinExchanges([old], [{ v: 1, device: "pc", at: ago(1), exchanges: [pc] }], new Map([[pc.id, ago(1)]]), new Map(), NOW);
    expect(got.map((x) => [x.session, x.read])).toEqual([["s-pc", true]]);
    expect(sessionsOf(got, [])).toMatchObject([{ id: "s-pc", device: "pc", title: "Preview", remote: "https://claude.ai/code/session_1" }]);
  });
});

describe("going on from an answer in parawatch", () => {
  const x: Exchange = { ...talk("session-one"), project: "app", from: "Login", later: { n: 3, at: ago(2), text: "The build passed" } };
  const inbox = (session: string) => {
    const { consumer, filter } = inboxScope({}, session);
    return readInbox(consumer, filter, true, true);
  };

  it("reaches that session alone, once, with what it is about", () => {
    claimSession({ session: "session-two", project: "app", title: "Lead", role: "lead" });
    replyToExchange(x, " And on the phone? ");
    expect(inbox("session-two")).toEqual([]);
    const got = inbox("session-one");
    expect(got.map((i) => i.kind)).toEqual(["reply"]);
    const text = inboxLines(got, readState()).join("\n");
    expect(text).toContain("[app] The human wrote to you in Parawatch:\nAnd on the phone?");
    expect(text).toMatch(/They had said \(\d{4}-\d\d-\d\d \d\d:\d\d\):\n> Why\?/);
    expect(text).toMatch(/You answered \(.*\):\n> Because\./);
    expect(text).toMatch(/Your last of 3 report\(s\) since \(.*\):\n> The build passed/);
    expect(inbox("session-one")).toEqual([]);
    expect([...readState().replies.values()][0]!.given).toBeDefined();
    expect(readState().readExchanges.has(x.id)).toBe(true);
  });

  it("comes with the next message to a session that was closed, also one that said it is done", () => {
    claimSession({ session: "session-one", project: "app", done: "Merged" });
    replyToExchange(x, "One more thing");
    const text = hookContext({ session_id: "session-one" })!;
    expect(text).toMatch(/^Parawatch: 1 message\(s\) from the human for app/);
    expect(text).toContain("One more thing");
    expect(text).not.toContain("parawatch close");
    expect(hookContext({ session_id: "session-one" })).toBeUndefined();
  });

  it("refuses an empty one, and cuts a long answer", () => {
    expect(() => replyToExchange(x, "  ")).toThrow(/write something/);
    replyToExchange({ ...x, answer: "y".repeat(9000) }, "ok");
    expect([...readState().replies.values()][0]!.about.answer!.length).toBe(3000);
  });

  it("is an exchange of its own: on its way, being answered, answered", async () => {
    const log = new ExchangeLog(3 * 86_400_000);
    write("session-one", [human(10, "Why?"), end(9, "Because.")]);
    const views = async () => {
      await log.read(Date.now(), readState().replies.values());
      return snapshot({ talks: log.talks() }).exchanges!.map((y) => [y.said, y.answer, y.waiting ?? false]);
    };
    await views();
    const id = replyToExchange(x, "And on the phone?");
    expect(await views()).toEqual([["And on the phone?", undefined, true], ["Why?", "Because.", false]]);
    inbox("session-one");
    expect(await views()).toEqual([["And on the phone?", undefined, false], ["Why?", "Because.", false]]);
    write("session-one", [{ ...end(0, "There too."), timestamp: new Date(Date.now() + 5).toISOString() }]);
    await new Promise((r) => setTimeout(r, 10));
    expect(await views()).toEqual([["And on the phone?", "There too.", false], ["Why?", "Because.", false]]);
    expect(log.talks()[0]).toMatchObject({ id, to: x.id });
    // read again from the start, as after the app was opened anew
    const again = new ExchangeLog(3 * 86_400_000);
    await again.read(Date.now(), readState().replies.values());
    expect(brief(again.talks())).toEqual([["And on the phone?", "There too.", 0], ["Why?", "Because.", 0]]);
  });

  it("is not taken for the human's words where the app queued it to a Codex thread", () => {
    replyToExchange(x, "And on the phone?");
    const message = wakeMessage(inbox("session-one"), readState(), "app");
    const c = new Conversation("x", "codex");
    feedCodex(c, { timestamp: ago(1), type: "response_item", payload: { type: "message", role: "user", content: [{ text: message }] } });
    expect(c.talks).toEqual([]);
  });
});
