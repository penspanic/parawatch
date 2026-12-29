import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { words } from "../src/core/lang.js";

/**
 * The command line as an agent and the human use it: the real program in a child process, against
 * a fresh state folder, run from a folder outside any repository.
 */
const repo = path.resolve(import.meta.dirname, "..");
const cli = path.join(repo, "src", "bin", "cli.ts");
const loader = pathToFileURL(path.join(repo, "node_modules", "tsx", "dist", "loader.mjs")).href;

let home = "";
let cwd = "";

function pw(args: string[], opts: { session?: string; input?: string; env?: NodeJS.ProcessEnv } = {}): { out: string; err: string; code: number } {
  const env = pwEnv(opts);
  const r = spawnSync(process.execPath, ["--import", loader, cli, ...args], { cwd, env, input: opts.input ?? "", encoding: "utf8", timeout: 30_000 });
  return { out: r.stdout, err: r.stderr, code: r.status ?? -1 };
}

function pwEnv(opts: { session?: string; env?: NodeJS.ProcessEnv }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PARAWATCH_HOME: home,
    PARAWATCH_NOTIFY: "0",
    PARAWATCH_GITHUB: "0",
    PARAWATCH_SHARED: "",
    PARAWATCH_CLAUDE_DESKTOP_DIR: path.join(home, "claude-desktop"),
    PARAWATCH_CLAUDE_DIR: path.join(home, "claude"),
    PARAWATCH_CODEX_DIR: path.join(home, "codex"),
  };
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CODEX_THREAD_ID;
  if (opts.session) env.CLAUDE_CODE_SESSION_ID = opts.session;
  return { ...env, ...opts.env };
}

/** Run and expect success; returns stdout. */
function ok(args: string[], opts: { session?: string; input?: string } = {}): string {
  const r = pw(args, opts);
  expect(r.err, `parawatch ${args.join(" ")}`).toBe("");
  expect(r.code, `parawatch ${args.join(" ")}`).toBe(0);
  return r.out;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "parawatch-cli-"));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "parawatch-cwd-"));
});

describe("cli: a card from question to close", () => {
  it("asks, shows, takes an answer once, and closes", () => {
    expect(ok(["ask", "-p", "demo", "Ship it?", "-o", "yes", "-o", "no", "-r", "1", "-b", "Users see it today."]).trim()).toBe("c1");
    expect(ok(["cards", "-p", "demo"])).toMatch(/c1\s+decide\s+demo\s+Ship it\?/);
    const shown = ok(["show", "c1"]);
    expect(shown).toContain("Users see it today.");
    expect(shown).toContain("1. yes  (recommended)");
    expect(shown).toContain("no session gets an answer");

    const bad = pw(["answer", "c1", "--choice", "9"]);
    expect(bad).toMatchObject({ code: 1, err: "parawatch: --choice must be between 1 and 2\n" });
    ok(["answer", "c1", "--choice", "1", "--comment", "go"]);

    const line = '[demo] c1 "Ship it?" chose 1 (yes); said: go\n';
    expect(ok(["inbox", "--peek"])).toBe(line);
    expect(ok(["inbox"])).toBe(line);
    expect(ok(["inbox"])).toBe("");

    ok(["close", "c1", "-n", "shipped"]);
    expect(ok(["cards", "-p", "demo"])).not.toContain("c1");
    expect(ok(["cards", "-p", "demo", "-a"])).toContain("c1");
  });

  it("says what is wrong and exits 1 on a card that does not exist", () => {
    expect(pw(["show", "c99"])).toMatchObject({ code: 1, err: 'parawatch: no card "c99"\n' });
    expect(pw(["answer", "c99", "--choice", "1"]).code).toBe(1);
  });

  it("an answer needs something in it", () => {
    ok(["ask", "-p", "demo", "Which?"]);
    expect(pw(["answer", "c1"])).toMatchObject({ code: 1, err: expect.stringContaining("needs --choice, --comment or --attach") });
  });

  it("a wait with a timeout and nothing to read exits 2", () => {
    expect(pw(["wait", "--timeout", "1"]).code).toBe(2);
  });

  it("a waiting wait wakes for an answer given meanwhile", () => {
    ok(["ask", "-p", "demo", "Go?", "-o", "go"]);
    ok(["answer", "c1", "--choice", "1"]);
    expect(ok(["wait", "--timeout", "5"])).toContain('c1 "Go?" chose 1 (go)');
  });

  it("dismiss closes a card and tells its asker once", () => {
    ok(["ask", "-p", "demo", "Still needed?"]);
    ok(["dismiss", "c1"]);
    expect(ok(["inbox"])).toContain("dismissed by the human");
    expect(ok(["inbox"])).toBe("");
  });
});

describe("cli: a card that comes back", () => {
  const artist = "cccc3333-0003";

  it("stays with the agent through a note, and comes back with again", () => {
    ok(["claim", "-p", "demo", "--title", "Artist"], { session: artist });
    ok(["ask", "-p", "demo", "Which look?", "-o", "Ears", "-o", "Helmet"], { session: artist });
    ok(["answer", "c1", "-m", "no ears"]);
    expect(pw(["comment", "c1", "On it"], { session: artist })).toMatchObject({ code: 0, err: expect.stringContaining("parawatch again c1") });
    expect(ok(["status"])).toContain("ANSWERED, WITH THE AGENT  1");
    expect(ok(["again", "c1", "The ears are gone", "-o", "Use it", "-o", "Not yet", "-r", "1"], { session: artist })).toContain("round 2");
    const status = ok(["status"]);
    expect(status).toMatch(/NEEDS YOU  1/);
    expect(status).not.toContain("WITH THE AGENT");
    expect(ok(["show", "c1"])).toContain("The ears are gone");
    ok(["answer", "c1", "--choice", "1"]);
    expect(ok(["claim", "--done", "Drawn"], { session: artist })).toContain("The human answered c1 and it is still with you.");
  });
});

describe("cli: sessions, leads and hand-overs", () => {
  const worker = "aaaa1111-0001";
  const lead = "bbbb2222-0002";

  it("a session reads only its own answers; the human's status splits what no session gets", () => {
    expect(ok(["claim", "-p", "demo", "-t", "T1", "--title", "Worker"], { session: worker })).toContain("demo / T1");
    ok(["ask", "-p", "demo", "Mine?", "-o", "a"], { session: worker });
    ok(["ask", "-p", "demo", "Loose?", "-o", "a"]);
    ok(["answer", "c1", "--choice", "1"]);
    ok(["answer", "c2", "--choice", "1"]);

    expect(ok(["inbox", "--peek"], { session: worker })).toBe('[demo] c1 "Mine?" chose 1 (a)\n');
    const status = ok(["status"]);
    expect(status).toContain("NO SESSION GETS THESE  1");
    expect(status).toMatch(/c2\s+decide\s+demo\s+Loose\?/);
    expect(status).toContain("pick a lead: parawatch lead demo <session>");
    expect(status).toContain("ANSWERED, WITH THE AGENT  1");
  });

  it("lead picks a lead and hands it what no session got, told once", () => {
    ok(["ask", "-p", "demo", "Loose?", "-o", "a"]);
    ok(["answer", "c1", "--choice", "1"]);
    ok(["claim", "-p", "demo", "--title", "Director"], { session: lead });
    expect(ok(["lead", "demo", lead])).toBe(`${lead.slice(0, 8)} leads demo; handed c1\n`);
    expect(ok(["inbox"], { session: lead })).toContain('c1 "Loose?" handed to you by the human; the answer: chose 1 (a)');
    expect(ok(["inbox"], { session: lead })).toBe("");
    expect(ok(["status"])).not.toContain("NO SESSION GETS THESE");
  });

  it("claim --role lead does the same", () => {
    ok(["ask", "-p", "demo", "Loose?", "-o", "a"]);
    ok(["answer", "c1", "--choice", "1"]);
    expect(ok(["claim", "-p", "demo", "--role", "lead", "--title", "Director"], { session: lead })).toContain("handed c1");
  });

  it("a lead that claims done is told it no longer leads; a worker that does is not", () => {
    ok(["claim", "-p", "demo", "--role", "lead", "--title", "Director"], { session: lead });
    ok(["claim", "-p", "demo", "-t", "T1", "--title", "Worker"], { session: worker });
    expect(ok(["claim", "--done", "T1 merged"], { session: worker })).toBe(`${worker.slice(0, 8)} → demo / T1 · done\n`);
    ok(["claim", "-p", "demo", "-t", "250", "--role", "lead"], { session: lead });
    const out = ok(["claim", "--done", "250 checked"], { session: lead });
    expect(out).toContain("This session no longer leads demo");
    expect(out).toContain("parawatch claim -p demo -t <task> --role lead");
    ok(["ask", "-p", "demo", "Loose?", "-o", "a"]);
    ok(["answer", "c1", "--choice", "1"]);
    expect(ok(["status"])).toContain("pick a lead: parawatch lead demo <session>");
    // done again, no longer the lead: nothing more to say
    expect(ok(["claim", "--done", "really done"], { session: lead })).toBe(`${lead.slice(0, 8)} → demo / 250 (lead) · done\n`);
  });

  it("hand gives a card, or a pull request named by owner/repo#n or URL, to another session", () => {
    ok(["claim", "-p", "demo", "--title", "Worker"], { session: worker });
    ok(["ask", "-p", "demo", "Mine?", "-o", "a"], { session: worker });
    expect(ok(["hand", "c1", lead])).toBe(`c1 → ${lead.slice(0, 8)}\n`);
    ok(["answer", "c1", "--choice", "1"]);
    expect(ok(["inbox"], { session: worker })).toBe("");
    expect(ok(["inbox"], { session: lead })).toContain("handed to you");

    ok(["pr", "link", "https://github.com/acme/app/pull/5", "-p", "demo"]);
    expect(ok(["hand", "acme/app#5", lead])).toBe(`acme/app#5 → ${lead.slice(0, 8)}\n`);
    expect(ok(["hand", "https://github.com/acme/app/pull/6", worker])).toBe(`acme/app#6 → ${worker.slice(0, 8)}\n`);
  });
});

describe("cli: pull requests and runs", () => {
  it("news recorded on a linked pull request wakes its session", () => {
    const s = "cccc3333-0003";
    ok(["claim", "-p", "demo", "--title", "Worker"], { session: s });
    expect(ok(["pr", "link", "acme/app#9"], { session: s })).toBe(`acme/app#9 → ${s.slice(0, 8)}\n`);
    ok(["pr", "event", "acme/app#9", "ci_failed", "-m", "lint"]);
    expect(ok(["inbox"], { session: s })).toContain("PR acme/app#9");
    expect(pw(["pr", "event", "acme/app#9", "exploded"])).toMatchObject({ code: 1, err: expect.stringContaining("change must be one of") });
  });

  it("a declared run starts, takes notes and ends", () => {
    const id = ok(["run", "start", "-p", "demo", "overnight bench", "--heartbeat", "600"]).trim();
    expect(id).not.toBe("");
    ok(["run", "note", id, "scene 3 of 8"]);
    expect(ok(["runs", "-p", "demo", "--wide"])).toContain("overnight bench");
    ok(["run", "end", id, "--failed", "-n", "editor stopped"]);
  });
});

describe("cli: projects and the hook", () => {
  it("adds and lists a project", () => {
    ok(["project", "add", "game", cwd]);
    expect(ok(["project", "list"])).toContain("game");
  });

  it("the Claude Code hook tells a session of its own news, and stays quiet otherwise", () => {
    const s = "dddd4444-0004";
    ok(["claim", "-p", "demo", "--title", "Worker"], { session: s });
    ok(["ask", "-p", "demo", "Mine?", "-o", "a"], { session: s });
    const input = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: s, cwd });
    expect(ok(["hook", "claude-code"], { input })).toBe("");
    ok(["answer", "c1", "--choice", "1"]);
    const out = JSON.parse(ok(["hook", "claude-code"], { input }));
    expect(out.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(out.hookSpecificOutput.additionalContext).toContain("c1");
    // what the hook told the session is delivered: not again at the next prompt, nor to its wait
    expect(ok(["hook", "claude-code"], { input })).toBe("");
    expect(ok(["inbox"], { session: s })).toBe("");
    expect(pw(["hook", "vim"])).toMatchObject({ code: 1 });
  });

  it("writes to a project's agents in the language set for it", () => {
    expect(ok(["project", "lang", "demo"])).toBe("en\n");
    expect(pw(["project", "lang", "demo", "fr"])).toMatchObject({ code: 1, err: expect.stringContaining("use one of en, ko") });
    ok(["project", "lang", "demo", "ko"]);
    expect(ok(["project", "lang", "demo"])).toBe("ko\n");
    const s = "abab1212-0008";
    ok(["claim", "-p", "demo", "--title", "Worker"], { session: s });
    ok(["ask", "-p", "demo", "Go?", "-o", "go"], { session: s });
    ok(["answer", "c1", "--choice", "1", "--comment", "yes"]);
    // the card's own words stay as the agent wrote them
    expect(ok(["inbox", "--peek"], { session: s })).toBe('[demo] c1 "Go?" 1번 고름 (go); 남긴 말: yes\n');
    const input = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: s, cwd });
    const ctx = JSON.parse(ok(["hook", "claude-code"], { input })).hookSpecificOutput.additionalContext;
    expect(ctx).toBe(['Parawatch: demo 에 아직 처리하지 않은 카드 답 1건이 있습니다.', '[demo] c1 "Go?" 1번 고름 (go); 남긴 말: yes', words("ko").actClose].join("\n"));
    ok(["project", "lang", "demo", "en"]);
    ok(["answer", "c1", "--comment", "again"]);
    expect(ok(["inbox"], { session: s })).toBe('[demo] c1 "Go?" said: again\n');
  });

  it("the Stop hook with --rewake does nothing for a session parawatch does not know, or whose Claude Code is gone", () => {
    const input = (s: string) => JSON.stringify({ hook_event_name: "Stop", session_id: s, cwd });
    expect(pw(["hook", "claude-code", "--rewake"], { input: input("eeee5555-0005") })).toMatchObject({ code: 0, out: "", err: "" });
    const s = "eeee5555-0006";
    ok(["ask", "-p", "demo", "Mine?", "-o", "a"], { session: s });
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    expect(pw(["hook", "claude-code", "--rewake"], { input: input(s), env: { CLAUDE_PID: String(dead) } })).toMatchObject({ code: 0, out: "", err: "" });
  });

  it("the Stop hook with --rewake waits for the session's news and wakes it with exit code 2, once", async () => {
    const s = "ffff6666-0007";
    ok(["claim", "-p", "demo", "--title", "Worker"], { session: s });
    ok(["ask", "-p", "demo", "Mine?", "-o", "a"], { session: s });
    const input = JSON.stringify({ hook_event_name: "Stop", session_id: s, cwd });
    const env = pwEnv({ env: { CLAUDE_PID: String(process.pid) } });
    const hook = spawn(process.execPath, ["--import", loader, cli, "hook", "claude-code", "--rewake"], { cwd, env });
    hook.stdin.end(input);
    let err = "";
    let out = "";
    hook.stderr.on("data", (d) => (err += d));
    hook.stdout.on("data", (d) => (out += d));
    const exited = new Promise<number>((resolve) => hook.on("exit", (code) => resolve(code ?? -1)));
    const listening = path.join(home, "listeners", `${hook.pid}.json`);
    for (let i = 0; i < 200 && !fs.existsSync(listening); i++) await new Promise((r) => setTimeout(r, 50));
    expect(fs.existsSync(listening)).toBe(true);
    // the card says an agent waits for the answer
    expect(ok(["show", "c1"])).not.toContain("no session gets an answer");
    // the Stop hook of the next turn steps aside while this one waits
    expect(pw(["hook", "claude-code", "--rewake"], { input, env: { CLAUDE_PID: String(process.pid) } })).toMatchObject({ code: 0, err: "" });
    ok(["answer", "c1", "--choice", "1"]);
    expect(await exited).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("Parawatch: 1 answer(s) on cards for this session, which arrived after your turn ended.");
    expect(err).toContain('c1 "Mine?" chose 1 (a)');
    // taken off the session's inbox: its own wait does not get it again
    expect(ok(["inbox"], { session: s })).toBe("");
  }, 30_000);

  it("the Stop hook with --rewake asks for a card when a question was left only in chat", () => {
    const s = "ffff6666-0008";
    const old = (m: number) => new Date(Date.now() - (30 - m) * 60_000).toISOString();
    const log = path.join(home, "chat.jsonl");
    const recs = [
      { type: "user", timestamp: old(0), origin: { kind: "human" }, message: { role: "user", content: "go" } },
      { type: "assistant", timestamp: old(1), message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
      { type: "assistant", timestamp: old(2), message: { role: "assistant", content: [{ type: "text", text: "Merge it now?" }] } },
    ];
    fs.writeFileSync(log, recs.map((r) => JSON.stringify(r)).join("\n") + "\n");
    ok(["project", "add", "chatty", path.join(home, "chatty")]);
    const input = JSON.stringify({ hook_event_name: "Stop", session_id: s, cwd: path.join(home, "chatty"), transcript_path: log });
    // a session that never ran parawatch, then one that has a claim and so waits for news too
    for (let i = 0; i < 2; i++) {
      const r = pw(["hook", "claude-code", "--rewake"], { input, env: { CLAUDE_PID: String(process.pid) } });
      expect(r).toMatchObject({ code: 2, out: "" });
      expect(r.err).toContain("asked: Merge it now?");
      if (!i) ok(["claim", "-p", "chatty", "--title", "Worker"], { session: s });
    }
    expect(fs.readdirSync(path.join(home, "listeners"))).toEqual([]);
  }, 60_000);
});

describe("cli: helping agents get commands right", () => {
  it("a command one level down is named, and todo given choices points to ask", () => {
    const link = pw(["link", "https://github.com/acme/api/pull/1"]);
    expect(link.code).toBe(1);
    expect(link.err).toContain("Did you mean parawatch pr link?");
    const todo = pw(["todo", "-p", "app", "Renew the domain", "-o", "now"]);
    expect(todo.code).toBe(1);
    expect(todo.err).toContain("todo has no choices");
  });

  it("help ends with examples, and guide prints the skill for this version", () => {
    expect(ok(["ask", "--help"])).toMatch(/Examples:\n {2}parawatch ask -p game/);
    expect(ok(["guide"])).toMatch(/A worker a lead started/);
    expect(ok(["guide", "attachments"])).toMatch(/^# Pictures and videos on a card/);
    expect(pw(["guide", "nope"]).err).toMatch(/Topics: .*attachments/);
  });

  it("a card with uncaptioned pictures opens and hints at the edit", () => {
    const r = pw(["try", "-p", "app", "Look", "--attach", "/x/a.png", "--attach", "/x/b.png"]);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("c1");
    expect(r.err).toMatch(/hint: 2 of 2 pictures, .*parawatch edit c1/);
    const quiet = pw(["try", "-p", "app", "Look", "--attach", "A=/x/a.png", "--attach", "B=/x/b.png", "--compare", "A,B"]);
    expect(quiet.err).toBe("");
    expect(ok(["show", "c2"])).toContain("Attached: A: /x/a.png [compare 1]");
  });

  it("run watch starts a run, ends it with the command, and passes the exit code on", () => {
    const fail = pw(["run", "watch", "Bench", "-p", "app", "--", process.execPath, "-e", "process.exit(3)"]);
    expect(fail.code).toBe(3);
    const good = pw(["run", "watch", "Bench 2", "-p", "app", "--", process.execPath, "-e", "console.log('ok')"]);
    expect(good.code).toBe(0);
    expect(good.out).toContain("ok");
    const runs = ok(["runs", "-p", "app", "--all"]);
    expect(runs).toMatch(/Bench .*exit code 3/);
  });
  it("app update says when no desktop app runs here", () => {
    const r = pw(["app", "update"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/not running on this machine/);
  });
});
