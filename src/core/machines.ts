/**
 * Machines: what each one wrote about itself and the ones it reads, put together. No file or
 * process access here, so the phone uses it too.
 */
import type { Machine, MachineJob, MachineJobState, MachineReport, Run, SharedMachines } from "./types.js";

/** Numbers older than this are shown as old, not as how the machine is now. */
export const MACHINE_STALE_MS = 5 * 60_000;
/** A machine nobody has read for this long is left out. */
export const MACHINE_GONE_MS = 7 * 24 * 3_600_000;
/** The most jobs kept of one report, so a command that prints its whole history cannot flood the folder. */
const JOBS_KEPT = 200;
const STATES = new Set<MachineJobState>(["working", "waiting", "done", "failed", "stopped"]);

export function machineStale(m: Pick<Machine, "at">, now = Date.now()): boolean {
  const at = m.at ? Date.parse(m.at) : NaN;
  return !Number.isFinite(at) || now - at > MACHINE_STALE_MS;
}

const time = (iso?: string) => (iso ? Date.parse(iso) || 0 : 0);

/**
 * One entry per machine. Its numbers come from itself while it writes, else from whoever read it
 * last; reports from every machine that asks are put together, the newest of a name.
 */
export function joinMachines(files: SharedMachines[], now = Date.now()): Machine[] {
  const seen = new Map<string, { m: Machine; from: string }[]>();
  for (const f of files) {
    if (!Array.isArray(f.machines)) continue;
    for (const m of f.machines) {
      if (!m || typeof m.name !== "string") continue;
      const list = seen.get(m.name) ?? [];
      list.push({ m, from: f.device });
      seen.set(m.name, list);
    }
  }
  const out: Machine[] = [];
  for (const [name, list] of seen) {
    const own = list.find((x) => x.from === name && !machineStale(x.m, now));
    const best = own ?? [...list].sort((a, b) => time(b.m.at) - time(a.m.at))[0]!;
    const reports = new Map<string, MachineReport>();
    for (const { m } of list)
      for (const r of m.reports ?? []) {
        const had = reports.get(r.name);
        if (!had) reports.set(r.name, r);
        else reports.set(r.name, time(r.at) > time(had.at) ? withKnownSessions(r, had) : withKnownSessions(had, r));
      }
    const last = Math.max(time(best.m.at), ...[...reports.values()].map((r) => time(r.at)), ...list.map((x) => time(x.m.errorAt)));
    if (now - last > MACHINE_GONE_MS) continue;
    const { actions: _a, by: _b, reports: _r, ...rest } = best.m;
    out.push({
      ...rest,
      by: best.from === name ? undefined : best.from,
      // one that writes for itself is reached, whatever another machine's SSH said
      ...(own ? { error: undefined, errorAt: undefined } : {}),
      reports: reports.size ? [...reports.values()].sort((a, b) => a.name.localeCompare(b.name)) : undefined,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The sessions `r` does not name, from an earlier reading of the same report or another machine's. */
export function withKnownSessions(r: MachineReport, other: MachineReport | undefined): MachineReport {
  const known = new Map((other?.jobs ?? []).flatMap((j) => (j.id && j.session ? [[j.id, j.session] as const] : [])));
  if (!known.size || r.jobs.every((j) => j.session || !j.id || !known.has(j.id))) return r;
  return { ...r, jobs: r.jobs.map((j) => (j.session || !j.id || !known.has(j.id) ? j : { ...j, session: known.get(j.id) })) };
}

/** A line to paste into a session so it knows which job the human means, and how it stands. */
export function jobContextLine(j: MachineJob, machine: string): string {
  const facts = [j.state, j.with && `with ${j.with}`, j.progress !== undefined && j.state === "working" && `${Math.round(j.progress * 100)}%`, j.why, j.note, j.url].filter(Boolean).join("; ");
  return `About the job "${j.title}" on ${machine} (${facts}): `;
}

/** The jobs of a machine in the order they matter: at work, in line (the first in first), then ended, the last first. */
export function machineJobs(m: Machine): { working: MachineJob[]; waiting: MachineJob[]; ended: MachineJob[] } {
  const all = (m.reports ?? []).flatMap((r) => r.jobs);
  const since = (j: MachineJob) => time(j.startedAt ?? j.queuedAt);
  return {
    working: all.filter((j) => j.state === "working").sort((a, b) => since(a) - since(b)),
    waiting: all.filter((j) => j.state === "waiting"),
    ended: all.filter((j) => j.state === "done" || j.state === "failed" || j.state === "stopped").sort((a, b) => time(b.endedAt) - time(a.endedAt)),
  };
}

/** The sessions and declared runs of agents at work on a machine. */
export function agentsOn(runs: Run[], name: string, me?: string): Run[] {
  return runs.filter((r) => !r.parent && (r.device ?? me) === name && (r.state === "working" || r.state === "waiting"));
}

// ---------------------------------------------------------------- what a command printed

const text = (v: unknown, max = 300): string | undefined => {
  if (typeof v === "number") return String(v);
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
};
/** An ISO date, or seconds or milliseconds since 1970. */
const when = (v: unknown): string | undefined => {
  const ms = typeof v === "number" ? (v < 1e11 ? v * 1000 : v) : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : undefined;
};
const link = (v: unknown): string | undefined => (typeof v === "string" && /^https?:\/\/\S+$/i.test(v) ? v : undefined);

/** Read what a report command printed. Throws with words the human can act on when it is not that. */
export function parseReport(out: string): Omit<MachineReport, "name" | "at"> {
  let raw: unknown;
  try {
    raw = JSON.parse(out.replace(/^\uFEFF/, "").trim());
  } catch {
    throw new Error(out.trim() ? `did not print JSON: ${out.trim().split("\n")[0]!.slice(0, 120)}` : "printed nothing");
  }
  if (!raw || typeof raw !== "object") throw new Error("did not print a JSON object");
  const body = (Array.isArray(raw) ? { jobs: raw } : raw) as Record<string, unknown>;
  if (body.jobs !== undefined && !Array.isArray(body.jobs)) throw new Error('"jobs" is not a list');
  const jobs: MachineJob[] = [];
  for (const j of ((body.jobs ?? []) as unknown[]).slice(0, JOBS_KEPT)) {
    if (!j || typeof j !== "object") continue;
    const o = j as Record<string, unknown>;
    const title = text(o.title);
    const state = o.state as MachineJobState;
    if (!title) throw new Error("a job has no title");
    if (!STATES.has(state)) throw new Error(`"${title}" has the state ${JSON.stringify(o.state)}; use one of ${[...STATES].join(", ")}`);
    const progress = typeof o.progress === "number" && Number.isFinite(o.progress) ? Math.min(1, Math.max(0, o.progress)) : undefined;
    jobs.push({
      title,
      state,
      id: text(o.id, 100),
      who: text(o.who, 100),
      pr: text(o.pr),
      repo: text(o.repo, 200),
      branch: text(o.branch, 250),
      with: text(o.with, 100),
      why: text(o.why),
      note: text(o.note),
      progress,
      queuedAt: when(o.queuedAt),
      startedAt: when(o.startedAt),
      endedAt: when(o.endedAt),
      eta: when(o.eta),
      url: link(o.url),
    });
  }
  return { state: body.state === "paused" ? "paused" : body.state === "on" ? "on" : undefined, note: text(body.note), url: link(body.url), jobs };
}
