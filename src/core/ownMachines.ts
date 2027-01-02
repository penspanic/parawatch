/**
 * The machines this one reads: itself, and those set up with `parawatch machine`. The set-up,
 * with every command, lives in this machine's `config.json` and is never shared; what was read
 * goes to `machines/<device>.json` in the shared folder (or the home, when nothing is shared).
 */
import fs from "node:fs";
import path from "node:path";
import { UserError } from "./errors.js";
import { detectOs, lastLine, probeHere, probeOver, run, ssh, SSH_HOST, type Gauges, type Ran } from "./machineProbe.js";
import { joinMachines, machineStale, parseReport, withKnownSessions } from "./machines.js";
import { DEVICE_NAME, deviceName, homeDir, readConfig, sharedDir, writeConfig } from "./store.js";
import type { Machine, MachineJob, MachineReport, SharedMachines } from "./types.js";

/** A command about a machine: run on the machine itself, or with `here` on this one. */
export interface MachineCommand {
  run: string;
  here?: boolean;
  /** a report's: seconds between two readings */
  every?: number;
}

/** One machine in `config.json`. This machine's own entry, under its device name, has no `ssh`. */
export interface MachineConfig {
  ssh?: string;
  /** what answered there when it was added */
  os?: Machine["os"];
  reports?: Record<string, MachineCommand>;
  actions?: Record<string, MachineCommand>;
}

/** This machine is read this often, one over SSH this often, and a report's command this often. */
const HERE_EVERY_MS = 30_000;
const SSH_EVERY_MS = 60_000;
const REPORT_EVERY_MS = 60_000;
const REPORT_MS = 2 * 60_000;
const ACTION_MS = 15 * 60_000;

// ---------------------------------------------------------------- the set-up

export function machineConfigs(): Record<string, MachineConfig> {
  const raw = readConfig().machines;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, MachineConfig>).filter(([name, c]) => DEVICE_NAME.test(name) && c && typeof c === "object"));
}

function change(name: string, edit: (c: MachineConfig) => MachineConfig | undefined): void {
  const all = machineConfigs();
  const next = edit(all[name] ?? {});
  if (next) all[name] = next;
  else delete all[name];
  const { machines: _m, ...rest } = readConfig();
  writeConfig(Object.keys(all).length ? { ...rest, machines: all } : rest);
}

function known(name: string): void {
  if (name !== deviceName() && !machineConfigs()[name]) throw new UserError(`No machine "${name}" is set up here. Add it: parawatch machine add ${name} --ssh <host>`);
}

/** Reach a machine over SSH and remember it. */
export async function addMachine(name: string, host: string): Promise<Gauges> {
  if (!DEVICE_NAME.test(name)) throw new UserError(`"${name}" cannot be a machine name: use a-z, 0-9 and -, up to 32 characters`);
  if (name === deviceName()) throw new UserError(`"${name}" is this machine; it is read without SSH`);
  if (!SSH_HOST.test(host)) throw new UserError(`"${host}" is not a host name. Put its port, user and key in ~/.ssh/config and name that host here`);
  let gauges: Gauges;
  try {
    const os = await detectOs(host);
    gauges = await probeOver(host, os);
  } catch (err) {
    throw new UserError(`Could not read ${host}: ${err instanceof Error ? err.message : String(err)}\nparawatch reaches it with "ssh ${host}", which has to work without asking anything.`);
  }
  change(name, (c) => ({ ...c, ssh: host, os: gauges.os }));
  return gauges;
}

export function removeMachine(name: string): void {
  if (!machineConfigs()[name]) throw new UserError(`No machine "${name}" is set up here`);
  change(name, () => undefined);
  const file = readOwn();
  if (file) write(file.machines.filter((m) => m.name !== name));
}

/** Run a machine's command line: over SSH, or here with the shell the human uses. */
function runCommand(c: MachineCommand, host: string | undefined, ms: number): Promise<Ran> {
  if (host && !c.here) return ssh(host, c.run, { ms });
  if (process.platform === "win32") return run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${c.run}"`], { ms, verbatim: true });
  // a login shell: an app opened from the Dock has none of the PATH the human's commands rely on
  return run(process.env.SHELL || "/bin/sh", ["-lc", c.run], { ms });
}

async function ask(c: MachineCommand, host: string | undefined): Promise<Omit<MachineReport, "name" | "at">> {
  const r = await runCommand(c, host, REPORT_MS);
  if (r.code !== 0) throw new Error(lastLine(r));
  return parseReport(r.out);
}

/** Set up a command that reports a machine's jobs, after it answered once as it should. */
export async function setReport(machine: string, name: string, c: MachineCommand | undefined): Promise<number> {
  known(machine);
  let jobs = 0;
  if (c) {
    try {
      jobs = (await ask(c, machineConfigs()[machine]?.ssh)).jobs.length;
    } catch (err) {
      throw new UserError(`The command did not give a report: ${err instanceof Error ? err.message : String(err)}\nWhat it has to print: parawatch guide machines`);
    }
  } else if (!machineConfigs()[machine]?.reports?.[name]) throw new UserError(`${machine} has no report "${name}"`);
  change(machine, (m) => edited(m, "reports", name, c));
  return jobs;
}

/** Set up a button for a machine. */
export function setAction(machine: string, label: string, c: MachineCommand | undefined): void {
  known(machine);
  if (!c && !machineConfigs()[machine]?.actions?.[label]) throw new UserError(`${machine} has no action "${label}"`);
  change(machine, (m) => edited(m, "actions", label, c));
}

function edited(m: MachineConfig, kind: "reports" | "actions", key: string, c: MachineCommand | undefined): MachineConfig | undefined {
  const { [key]: _old, ...rest } = m[kind] ?? {};
  const list = c ? { ...m[kind], [key]: c } : rest;
  const next = { ...m, [kind]: Object.keys(list).length ? list : undefined };
  return next.ssh || next.reports || next.actions ? next : undefined;
}

/** Do what a button says. Only a command from this machine's own set-up ever runs. */
export async function doAction(machine: string, label: string): Promise<string> {
  const m = machineConfigs()[machine];
  const c = m?.actions?.[label];
  if (!m || !c) throw new UserError(`${machine} has no action "${label}" on this machine`);
  let r: Ran;
  try {
    r = await runCommand(c, m.ssh, ACTION_MS);
  } catch (err) {
    throw new UserError(`${label} could not start: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (r.code !== 0) throw new UserError(`${label} on ${machine} failed: ${lastLine(r)}`);
  return r.out.trim();
}

// ---------------------------------------------------------------- reading

const FILE = /^([a-z0-9][a-z0-9-]{0,31})\.json$/;

function dirOf(): string {
  return path.join(sharedDir() ?? homeDir(), "machines");
}

function readOwn(): SharedMachines | undefined {
  try {
    const f = JSON.parse(fs.readFileSync(path.join(dirOf(), `${deviceName()}.json`), "utf8")) as SharedMachines;
    return Array.isArray(f.machines) ? f : undefined;
  } catch {
    return undefined;
  }
}

function write(machines: Machine[], now = Date.now()): void {
  const device = deviceName();
  const dir = dirOf();
  const body: SharedMachines = { v: 1, device, at: new Date(now).toISOString(), machines };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${device}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(body) + "\n");
    fs.renameSync(tmp, path.join(dir, `${device}.json`));
  } catch {
    // the folder may be busy syncing; the next reading writes it again
  }
}

/** What every machine wrote, this one's included, as their files say. */
function allFiles(): SharedMachines[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dirOf());
  } catch {
    // nothing read yet
  }
  const out: SharedMachines[] = [];
  for (const n of names.sort()) {
    const device = FILE.exec(n)?.[1];
    if (!device) continue;
    try {
      out.push({ ...(JSON.parse(fs.readFileSync(path.join(dirOf(), n), "utf8")) as SharedMachines), device });
    } catch {
      // half synced; read it next time
    }
  }
  return out;
}

/** Every machine known, this one first, with what can be done from here. */
export function machineViews(now = Date.now()): Machine[] | undefined {
  const me = deviceName();
  const configs = machineConfigs();
  const list = joinMachines(allFiles(), now).map((m) => {
    const actions = Object.keys(configs[m.name]?.actions ?? {});
    return actions.length ? { ...m, actions } : m;
  });
  if (!list.length) return undefined;
  return list.sort((a, b) => Number(b.name === me) - Number(a.name === me) || a.name.localeCompare(b.name));
}

const words = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 200);

/**
 * Read what is due and write it down. Machines are read side by side, and one that does not answer
 * holds up neither the others nor the next round. `force` reads everything now.
 *
 * `sessions` gives a way to find the session behind a job. What it finds is kept with the job: the
 * session's log moves on, and the phone and the other machines cannot look.
 */
export class MachineWatch {
  constructor(private sessions: () => ((j: MachineJob) => MachineJob["session"]) | undefined = () => undefined) {}

  private due = new Map<string, number>();
  private busy = new Set<string>();
  private got = new Map<string, Machine>();
  private loaded = false;

  /** Resolves to whether anything was read. */
  async read(opts: { force?: boolean; only?: string } = {}): Promise<boolean> {
    if (!this.loaded) {
      this.loaded = true;
      for (const m of readOwn()?.machines ?? []) this.got.set(m.name, m);
    }
    const me = deviceName();
    const configs: Record<string, MachineConfig> = { ...machineConfigs() };
    configs[me] = { ...configs[me], ssh: undefined };
    for (const name of this.got.keys()) if (!configs[name]) this.got.delete(name);
    const others = allFiles().filter((f) => f.device !== me);
    const jobs: Promise<void>[] = [];
    for (const [name, c] of Object.entries(configs)) {
      if (opts.only && opts.only !== name) continue;
      const m = this.got.get(name) ?? { name };
      this.got.set(name, m);
      this.prune(m, c);
      // one that writes for itself needs nobody to look over SSH
      const speaks = others.some((f) => f.device === name && f.machines?.some((x) => x.name === name && !machineStale(x)));
      const probe = name === me ? probeHere : c.ssh && !speaks ? () => this.over(c) : undefined;
      if (probe)
        jobs.push(
          ...this.when(name, name === me ? HERE_EVERY_MS : SSH_EVERY_MS, opts.force, async () => {
            try {
              Object.assign(m, await probe(), { at: new Date().toISOString(), error: undefined, errorAt: undefined });
            } catch (err) {
              m.errorAt = m.error ? m.errorAt : new Date().toISOString();
              m.error = words(err);
            }
          }),
        );
      for (const [title, command] of Object.entries(c.reports ?? {}))
        jobs.push(...this.when(`${name}\n${title}`, (command.every ?? 0) * 1000 || REPORT_EVERY_MS, opts.force, () => this.report(m, title, command, c.ssh)));
    }
    if (!jobs.length) return false;
    await Promise.all(jobs);
    return true;
  }

  /** Forget reports whose command is no longer set up. */
  private prune(m: Machine, c: MachineConfig): void {
    const kept = m.reports?.filter((r) => c.reports?.[r.name]);
    m.reports = kept?.length ? kept : undefined;
  }

  private async over(c: MachineConfig): Promise<Gauges> {
    return probeOver(c.ssh!, c.os ?? (await detectOs(c.ssh!)));
  }

  private async report(m: Machine, name: string, c: MachineCommand, host?: string): Promise<void> {
    const had = m.reports?.find((r) => r.name === name);
    let next: MachineReport;
    try {
      const said = await ask(c, host);
      const find = this.sessions();
      if (find) said.jobs = said.jobs.map((j) => ({ ...j, session: find(j) }));
      next = withKnownSessions({ name, at: new Date().toISOString(), ...said }, had);
    } catch (err) {
      next = { ...(had ?? { name, jobs: [] }), error: words(err), errorAt: had?.error ? had.errorAt : new Date().toISOString() };
    }
    m.reports = [...(m.reports ?? []).filter((r) => r.name !== name), next];
  }

  /** Run `job` when its time has come and it is not still running, then write what is known. */
  private when(key: string, every: number, force: boolean | undefined, job: () => Promise<void>): Promise<void>[] {
    const now = Date.now();
    if (this.busy.has(key) || (!force && now < (this.due.get(key) ?? 0))) return [];
    this.busy.add(key);
    // a little early, so a timer of the same length does not skip every other turn
    this.due.set(key, now + every - 2000);
    return [
      job().finally(() => {
        this.busy.delete(key);
        write([...this.got.values()]);
      }),
    ];
  }
}
