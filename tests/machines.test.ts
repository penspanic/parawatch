import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { machinesText } from "../src/core/format.js";
import { PS_PROBE, parseProbe, run, SH_PROBE, SSH_HOST } from "../src/core/machineProbe.js";
import { agentsOn, jobContextLine, joinMachines, machineJobs, parseReport } from "../src/core/machines.js";
import { sessionFinder } from "../src/core/jobSessions.js";
import { doAction, MachineWatch, machineConfigs, machineViews, removeMachine, setAction, setReport } from "../src/core/ownMachines.js";
import { readConfig, writeConfig } from "../src/core/store.js";
import type { Machine, MachineJob, PrLink, Run, SharedMachines } from "../src/core/types.js";

const NOW = Date.parse("2026-12-30T10:00:00Z");
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const file = (device: string, ...machines: Machine[]): SharedMachines => ({ v: 1, device, at: at(0), machines });

describe("what a report command prints", () => {
  it("is read field by field", () => {
    const r = parseReport(
      JSON.stringify({
        state: "paused",
        note: "until six",
        jobs: [
          { title: "Trailer", state: "working", progress: 1.4, startedAt: NOW / 1000, eta: "2026-12-30T11:00:00+01:00", url: "javascript:alert(1)", secret: "no" },
          { title: "Stills", state: "waiting", why: "the card is taken", queuedAt: "soon" },
        ],
      }),
    );
    expect(r.state).toBe("paused");
    expect(r.jobs[0]).toMatchObject({ title: "Trailer", progress: 1, startedAt: at(0), eta: at(0), url: undefined });
    expect(r.jobs[0]).not.toHaveProperty("secret");
    expect(r.jobs[1]).toMatchObject({ why: "the card is taken", queuedAt: undefined });
  });
  it("says what is wrong with it", () => {
    expect(() => parseReport("")).toThrow("printed nothing");
    expect(() => parseReport("Traceback")).toThrow("did not print JSON: Traceback");
    expect(() => parseReport('[{"title":"x","state":"running"}]')).toThrow('"x" has the state "running"');
    expect(parseReport("[]").jobs).toEqual([]);
  });
});

describe("one machine seen from several", () => {
  const own: Machine = { name: "winpc", at: at(1), cpu: { percent: 10 }, reports: [{ name: "Queue", at: at(1), jobs: [] }] };
  const seen: Machine = { name: "winpc", at: at(0), cpu: { percent: 99 }, error: "timed out", errorAt: at(0), actions: ["Pause"], reports: [{ name: "Runners", at: at(0), jobs: [] }, { name: "Queue", at: at(9), error: "old", jobs: [] }] };
  it("takes the numbers from itself and the reports from all, without anyone's buttons", () => {
    const [m] = joinMachines([file("mac", seen), file("winpc", own)], NOW);
    expect(m).toMatchObject({ name: "winpc", cpu: { percent: 10 }, by: undefined, error: undefined });
    expect(m!.reports!.map((r) => [r.name, r.error])).toEqual([["Queue", undefined], ["Runners", undefined]]);
    expect(m).not.toHaveProperty("actions");
  });
  it("falls back to who reads it when it went quiet, and lets it go after a week", () => {
    const [m] = joinMachines([file("mac", seen), file("winpc", { ...own, at: at(30) })], NOW);
    expect(m).toMatchObject({ cpu: { percent: 99 }, by: "mac", error: "timed out" });
    expect(joinMachines([file("old", { name: "old", at: at(8 * 24 * 60) })], NOW)).toEqual([]);
  });
  it("puts the jobs in order", () => {
    const jobs = machineJobs({ name: "x", reports: [{ name: "q", jobs: [
      { title: "a", state: "done", endedAt: at(9) },
      { title: "b", state: "working", startedAt: at(1) },
      { title: "c", state: "failed", endedAt: at(2) },
      { title: "d", state: "working", startedAt: at(5) },
      { title: "e", state: "waiting" },
    ] }] });
    expect(jobs.working.map((j) => j.title)).toEqual(["d", "b"]);
    expect(jobs.ended.map((j) => j.title)).toEqual(["c", "a"]);
  });
  it("counts the agents on it", () => {
    const run = (id: string, o: Partial<Run>): Run => ({ id, runtime: "claude-code", kind: "session", title: id, state: "working", ...o });
    const runs = [run("here", {}), run("there", { device: "winpc" }), run("sub", { parent: "here" }), run("idle", { state: "idle" })];
    expect(agentsOn(runs, "mac", "mac").map((r) => r.id)).toEqual(["here"]);
    expect(agentsOn(runs, "winpc", "mac").map((r) => r.id)).toEqual(["there"]);
  });
});

describe("the session behind a job", () => {
  const ID = "0a1b2c3d-0000-4000-8000-000000000001";
  const run = (id: string, o: Partial<Run> = {}): Run => ({ id, runtime: "claude-code", kind: "session", title: id, state: "working", device: "pc", ...o });
  const job = (o: Partial<MachineJob>): MachineJob => ({ title: "tests", state: "working", ...o });
  const state = {
    prLinks: new Map([["github.com/acme/game#88", { session: "lead" } as PrLink]]),
    claims: [{ session: ID, title: "Trailer", at: at(0) }] as never[],
  };
  const runs = [
    run("lead", { name: "Lead" }),
    run("old", { pushed: [{ branch: "fix", at: at(50) }] }),
    run("new", { name: "New", pushed: [{ branch: "main", at: at(1) }, { branch: "fix", at: at(9) }] }),
    run("other", { pushed: [{ branch: "fix", repo: "github.com/acme/site", at: at(2) }] }),
    run("sub", { kind: "subagent", parent: "lead", pushed: [{ branch: "art", repo: "github.com/acme/game", at: at(3) }] }),
  ];
  const find = sessionFinder(state, runs);
  it("is the one it names, else its pull request's, else who pushed the branch last", () => {
    expect(find(job({ who: ID }))).toEqual({ id: ID, name: "Trailer" });
    expect(find(job({ who: "new", pr: "acme/game#88" }))?.id).toBe("new");
    expect(find(job({ pr: "https://github.com/acme/game/pull/88", branch: "fix" }))).toEqual({ id: "lead", name: "Lead" });
    expect(find(job({ pr: "acme/game#89", repo: "acme/game", branch: "fix" }))).toEqual({ id: "new", name: "New" });
    expect(find(job({ repo: "acme/site", branch: "fix" }))?.id).toBe("other");
  });
  it("is its pull request's in a merge queue, whose branch only names the number", () => {
    expect(find(job({ repo: "acme/game", branch: "gh-readonly-queue/main/pr-88-e2748839c4c2" }))?.id).toBe("lead");
  });
  it("is found by a push from before what its run shows", () => {
    expect(sessionFinder(state, runs, [{ branch: "calc", at: at(600), session: "lead" }])(job({ repo: "acme/game", branch: "calc" }))?.name).toBe("Lead");
  });
  it("counts a subagent's push as its session's", () => {
    expect(find(job({ repo: "acme/game", branch: "art" }))?.id).toBe("lead");
  });
  it("is left out when nothing says", () => {
    for (const o of [{}, { who: "Ana" }, { repo: "acme/game", branch: "main" }, { repo: "acme/game", branch: "nobody" }, { pr: "acme/game#89" }]) expect(find(job(o))).toBeUndefined();
  });
  it("stays known when a later reading, or another machine's, does not say", () => {
    const q = (min: number, session?: MachineJob["session"]): Machine => ({ name: "pc", at: at(min), reports: [{ name: "q", at: at(min), jobs: [job({ id: "1", session }), job({ id: "2" })] }] });
    const who = { id: "lead", name: "Lead" };
    for (const files of [[file("mac", q(1, who)), file("pc", q(0))], [file("mac", q(0)), file("pc", q(1, who))]])
      expect(joinMachines(files, NOW)[0]!.reports![0]!.jobs.map((j) => j.session)).toEqual([who, undefined]);
  });
  it("is told which job is meant", () => {
    expect(jobContextLine(job({ state: "failed", with: "unity-1", why: "out of memory", url: "https://x.test/1" }), "pc")).toBe('About the job "tests" on pc (failed; with unity-1; out of memory; https://x.test/1): ');
  });
});

describe("a machine read over SSH", () => {
  it("Linux with two cards", () => {
    const g = parseProbe("os\tlinux\nversion\tUbuntu 24.04.1 LTS\ncores\t64\ncpuname\tAMD EPYC 7R13 48-Core Processor\ncpu\t12.6\nmem\t4294967296\t8589934592\ndisk\t1000\t250\t/\ngpu\tNVIDIA A10G, 30, 1024, 24576, 41\ngpu\tNVIDIA GeForce RTX 4070, [N/A], 0, 12288, 30\n");
    expect(g).toMatchObject({ os: "linux", cpu: { percent: 13, cores: 64, name: "AMD EPYC 7R13" }, memory: { used: 2 ** 32, total: 2 ** 33 }, disks: [{ name: "/", free: 256000, total: 1024000 }] });
    expect(g.gpus!.map((x) => [x.name, x.percent])).toEqual([["A10G", 30], ["RTX 4070", undefined]]);
  });
  it("macOS", () => {
    const g = parseProbe(
      'os\tmacos\ncpu\t20\nmemtotal\t17179869184\nvm\tMach Virtual Memory Statistics: (page size of 16384 bytes)\nvm\tPages wired down:  10.\nvm\tPages purgeable:  2.\nvm\tAnonymous pages:  30.\nvm\tPages occupied by compressor:  5.\nioreg\t+-o AGX\nioreg\t  "model" = "Apple M2"\nioreg\t  "PerformanceStatistics" = {"Device Utilization %"=7,"x"=1}\n',
    );
    expect(g).toMatchObject({ os: "macos", memory: { used: 43 * 16384 }, gpus: [{ name: "Apple M2", percent: 7 }] });
  });
  it("the script runs on this system and answers", async () => {
    const win = process.platform === "win32";
    const r = win
      ? await run("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(PS_PROBE, "utf16le").toString("base64")], { ms: 50_000 })
      : await run("sh", ["-s"], { input: SH_PROBE, ms: 25_000 });
    expect(r.code, r.err).toBe(0);
    const g = parseProbe(r.out);
    expect(g.os).toBe(win ? "windows" : process.platform === "darwin" ? "macos" : "linux");
    expect(g.memory!.total).toBeGreaterThan(g.memory!.used);
    expect(g.memory!.used).toBeGreaterThan(0);
    expect(g.cpu!.percent).toBeLessThanOrEqual(100);
    expect(g.disks!.length).toBeGreaterThan(0);
  }, 60_000);
  it("what is not an answer", () => {
    expect(() => parseProbe("Welcome!\n")).toThrow("Welcome!");
  });
  it("its host cannot be read as an option, and its script fits a Windows command line", () => {
    expect(SSH_HOST.test("-oProxyCommand=x")).toBe(false);
    expect(SSH_HOST.test("me@10.0.0.4")).toBe(true);
    expect(Buffer.from(PS_PROBE, "utf16le").toString("base64").length).toBeLessThan(8000);
  });
});

describe("this machine", () => {
  let dir: string;
  const before = { ...process.env };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-machines-"));
    process.env.PARAWATCH_HOME = dir;
    process.env.PARAWATCH_DEVICE = "here";
    delete process.env.PARAWATCH_SHARED;
    if (process.platform !== "win32") process.env.SHELL = "/bin/sh";
  });
  afterEach(() => {
    process.env = { ...before };
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const node = (js: string) => {
    const f = path.join(dir, `c${Math.random().toString(36).slice(2)}.cjs`);
    fs.writeFileSync(f, js);
    return { run: `"${process.execPath}" "${f}"` };
  };

  it("reads itself, asks its reports and keeps the jobs when a report fails later", async () => {
    const list = path.join(dir, "jobs.json");
    fs.writeFileSync(list, JSON.stringify({ jobs: [{ title: "Bake", state: "working", progress: 0.5 }] }));
    await setReport("here", "Queue", node(`process.stdout.write(require("fs").readFileSync(${JSON.stringify(list)}))`));
    const watch = new MachineWatch();
    expect(await watch.read()).toBe(true);
    expect(await watch.read()).toBe(false); // not due yet
    let [m] = machineViews()!;
    expect(m!.cpu!.percent).toBeGreaterThanOrEqual(0);
    expect(m!.memory!.total).toBe(os.totalmem());
    expect(m!.reports![0]).toMatchObject({ name: "Queue", jobs: [{ title: "Bake" }] });
    expect(machinesText([m!])).toContain("Bake · 50%");

    fs.writeFileSync(list, "oops");
    await watch.read({ force: true });
    [m] = machineViews()!;
    expect(m!.reports![0]).toMatchObject({ error: "did not print JSON: oops", jobs: [{ title: "Bake" }] });
  }, 30_000);

  it("refuses a report that does not answer as it should", async () => {
    await expect(setReport("here", "Queue", node("process.exit(3)"))).rejects.toThrow("did not give a report");
    await expect(setReport("nowhere", "Queue", node(""))).rejects.toThrow('No machine "nowhere"');
    expect(machineConfigs()).toEqual({});
  });

  it("does what a button says, and says why it could not", async () => {
    setAction("here", "Pause", node('console.log("paused")'));
    setAction("here", "Break", node('console.error("no right to"); process.exit(1)'));
    expect(await doAction("here", "Pause")).toBe("paused");
    await expect(doAction("here", "Break")).rejects.toThrow("no right to");
    await expect(doAction("here", "Format")).rejects.toThrow('no action "Format"');
  });

  it("never takes a button from a file another machine wrote", async () => {
    process.env.PARAWATCH_SHARED = path.join(dir, "shared");
    fs.mkdirSync(path.join(dir, "shared", "machines"), { recursive: true });
    const other = { ...file("other", { name: "here", at: new Date().toISOString(), actions: ["Wipe"] }), at: new Date().toISOString() };
    fs.writeFileSync(path.join(dir, "shared", "machines", "other.json"), JSON.stringify(other));
    expect(machineViews()![0]).not.toHaveProperty("actions");
    await expect(doAction("here", "Wipe")).rejects.toThrow('no action "Wipe"');
  });

  it("keeps the rest of config.json, and forgets a machine whole", () => {
    writeConfig({ device: "here", machines: { far: { ssh: "far" } } });
    setAction("far", "Pause", { run: "x", here: true });
    expect(readConfig()).toMatchObject({ device: "here", machines: { far: { ssh: "far", actions: { Pause: { run: "x", here: true } } } } });
    setAction("far", "Pause", undefined);
    removeMachine("far");
    expect(readConfig()).toEqual({ device: "here" });
  });
});
