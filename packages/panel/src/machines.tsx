/** The machines work runs on: how busy each one is, what runs there, what waits and why. */
import type { JSX } from "preact";
import { useEffect, useReducer } from "preact/hooks";
import { agentsOn, jobContextLine, machineJobs, machineStale } from "../../../src/core/machines.js";
import { Count, Out } from "./bits";
import type { Panel } from "./panel";
import { ago } from "./tree";
import type { Machine, MachineJob, MachineReport, Run } from "./types";

/** ended jobs shown before the rest is asked for */
const ENDED_SHOWN = 3;
/** jobs in line shown before the rest is asked for */
const WAITING_SHOWN = 6;
/** agent sessions shown before the rest is asked for */
const AGENTS_SHOWN = 5;
/** a meter this full is worth a look */
const FULL = 0.92;
const GB = 1024 ** 3;

const amount = (bytes: number) => {
  const g = bytes / GB;
  return g >= 1000 ? `${(g / 1024).toFixed(1)} TB` : `${g >= 10 || g === 0 ? Math.round(g) : g.toFixed(1)} GB`;
};

/** "9.4 of 12 GB" */
function share(m: { used: number; total: number }): string {
  const used = amount(m.used);
  const total = amount(m.total);
  return `${used.slice(-2) === total.slice(-2) ? used.slice(0, -3) : used} of ${total}`;
}

/** How a machine is, in a dot and a word. */
function condition(m: Machine, now: number, agents: number): { tone: "go" | "bad" | "idle" | "off"; word: string } {
  if (m.error) return { tone: "bad", word: "Not reached" };
  if (machineStale(m, now)) return { tone: "off", word: m.at ? `Last heard from ${ago(m.at, now)} ago` : "Not read yet" };
  const busy = machineJobs(m).working.length + agents > 0;
  const paused = (m.reports ?? []).find((r) => r.state === "paused");
  if (paused) return { tone: busy ? "go" : "off", word: busy ? "At work, takes no new work" : "Paused" };
  return busy ? { tone: "go", word: "At work" } : { tone: "idle", word: "Idle" };
}

const agentsAt = (p: Panel, m: Machine) => agentsOn(p.snapshot!.runs, m.name, p.snapshot!.devices?.me ?? (m.by ? undefined : m.name));

/** The machines in the menu on the left. */
export function MachineNav({ p }: { p: Panel }): JSX.Element | null {
  const machines = p.snapshot?.machines;
  if (!machines) return null;
  const now = Date.now();
  return (
    <div class="pw-machinenav">
      <h2>Machines</h2>
      <div class="pw-nav">
        {machines.map((m) => {
          const c = condition(m, now, agentsAt(p, m).length);
          const on = p.view === "machines" && p.machine === m.name;
          const jobs = machineJobs(m);
          const open = jobs.working.length + jobs.waiting.length;
          return (
            <button key={m.name} data-machine={m.name} class={on ? "is-on" : ""} aria-current={on ? "page" : undefined} title={`${m.name}: ${c.word.toLowerCase()}`} onClick={() => p.openMachines(m.name)}>
              <span class={`pw-dot is-${c.tone}`} />
              <span class="pw-one">{m.name}</span>
              {open ? <Count n={open} /> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Machines({ p }: { p: Panel }): JSX.Element {
  // the times on screen go on between snapshots
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const t = setInterval(() => tick(undefined), 15_000);
    return () => clearInterval(t);
  }, []);
  const now = Date.now();
  const machines = p.snapshot?.machines ?? [];
  return (
    <div class="pw-machines">
      {machines.length ? null : <p class="pw-mid">No machine has been read yet.</p>}
      {machines.map((m) => <One key={m.name} p={p} m={m} now={now} />)}
      {p.backend.machineDo ? (
        <p class="pw-machinehelp">
          Another computer shows here once this one can reach it with ssh: <code>parawatch machine add &lt;name&gt; --ssh &lt;host&gt;</code>
        </p>
      ) : null}
    </div>
  );
}

function One({ p, m, now }: { p: Panel; m: Machine; now: number }): JSX.Element {
  const agents = agentsAt(p, m);
  const c = condition(m, now, agents.length);
  const old = machineStale(m, now);
  const { working, waiting, ended } = machineJobs(m);
  const said = (m.reports ?? []).filter((r) => r.error || r.state === "paused" || r.note);
  const nothing = !working.length && !waiting.length && !ended.length && !agents.length && !said.length;
  return (
    <section class={`pw-machine${old || m.error ? " is-old" : ""}`} data-machine-row={m.name} aria-label={m.name}>
      <header>
        <div class="pw-machinehead">
          <h2>{m.name}</h2>
          <p class={`pw-machinestate is-${c.tone}`}>
            <span class={`pw-dot is-${c.tone}`} />
            {c.word}
          </p>
        </div>
        <p class="pw-machinewhat">{[m.version, m.by && `read by ${m.by}`].filter(Boolean).join(", ")}</p>
        {m.error ? (
          <p class="pw-machineerror">
            {m.error}
            {m.at ? <span>{` Numbers from ${ago(m.at, now)} ago.`}</span> : null}
          </p>
        ) : null}
        <Meters m={m} />
        {p.backend.machineDo && m.actions ? (
          <div class="pw-machinedo">
            {m.actions.map((a) => {
              const key = `machine:${m.name}:${a}`;
              const busy = p.busy.has(key);
              const sure = p.sure === key;
              return (
                <button key={a} class={sure ? "is-sure" : ""} disabled={busy} title={sure ? undefined : `${a} on ${m.name}; asks once more`} onClick={() => void p.machineDo(m.name, a)}>
                  {busy ? `${a}…` : sure ? `Press again: ${a}` : a}
                </button>
              );
            })}
          </div>
        ) : null}
      </header>
      <div class="pw-machinejobs">
        {said.map((r) => <Said key={r.name} p={p} r={r} now={now} />)}
        {agents.length ? <Agents p={p} m={m} agents={agents} /> : null}
        {working.length ? <Jobs p={p} m={m} title="Running" jobs={working} now={now} /> : null}
        {waiting.length ? <Jobs p={p} m={m} title="Waiting" jobs={waiting} now={now} shown={WAITING_SHOWN} fold={`machine:${m.name}:waiting`} /> : null}
        {ended.length ? <Jobs p={p} m={m} title="Ended" jobs={ended} now={now} shown={ENDED_SHOWN} fold={`machine:${m.name}:ended`} /> : null}
        {nothing ? <p class="pw-machinenone">{m.error ? "What runs here is not known while it cannot be reached." : "Nothing runs here."}</p> : null}
      </div>
    </section>
  );
}

/** What a report says besides its jobs: that it is paused, a note, or that it gave no answer. */
function Said({ p, r, now }: { p: Panel; r: MachineReport; now: number }): JSX.Element {
  return (
    <p class={`pw-machinesaid${r.error ? " is-bad" : ""}`}>
      <b>{r.url ? <Out p={p} url={r.url}>{r.name}</Out> : r.name}</b>
      <span>
        {r.error
          ? `${r.error}${r.at ? ` (its jobs are from ${ago(r.at, now)} ago)` : ""}`
          : [r.state === "paused" ? "Paused" : "", r.note].filter(Boolean).join(": ")}
      </span>
    </p>
  );
}

function Meters({ m }: { m: Machine }): JSX.Element {
  const rows: { key: string; name: string; part?: number; value: string; title?: string }[] = [];
  if (m.cpu) rows.push({ key: "cpu", name: "CPU", part: m.cpu.percent / 100, value: `${m.cpu.percent}%`, title: [m.cpu.name, m.cpu.cores && `${m.cpu.cores} threads`].filter(Boolean).join(", ") });
  if (m.memory) rows.push({ key: "mem", name: "Memory", part: m.memory.used / m.memory.total, value: share(m.memory) });
  const many = (m.gpus?.length ?? 0) > 1;
  (m.gpus ?? []).forEach((g, n) => {
    const title = [g.name, g.celsius !== undefined && `${g.celsius} °C`].filter(Boolean).join(", ");
    const name = many ? `GPU ${n + 1}` : "GPU";
    if (g.percent !== undefined) rows.push({ key: `gpu${n}`, name, part: g.percent / 100, value: `${g.percent}%`, title });
    if (g.memory) rows.push({ key: `vram${n}`, name: `${name} memory`, part: g.memory.used / g.memory.total, value: share(g.memory), title });
  });
  for (const d of m.disks ?? []) rows.push({ key: `disk${d.name}`, name: (m.disks?.length ?? 0) > 1 ? `Disk ${d.name}` : "Disk", part: 1 - d.free / d.total, value: `${amount(d.free)} free` });
  return (
    <dl class="pw-meters">
      {rows.map((r) => (
        <div key={r.key} title={r.title} class={r.part !== undefined && r.part >= FULL && !/^(cpu|gpu)/.test(r.key) ? "is-full" : ""}>
          <dt>{r.name}</dt>
          <dd>{r.value}</dd>
          <i aria-hidden="true">
            <b style={{ transform: `scaleX(${Math.min(1, Math.max(0, r.part ?? 0))})` }} />
          </i>
        </div>
      ))}
    </dl>
  );
}

function Jobs({ p, m, title, jobs, now, shown, fold }: { p: Panel; m: Machine; title: string; jobs: MachineJob[]; now: number; shown?: number; fold?: string }): JSX.Element {
  const all = !shown || !!(fold && p.folds.get(fold));
  const rows = all ? jobs : jobs.slice(0, shown);
  return (
    <div class="pw-jobs">
      <h3>
        {title} <Count n={jobs.length} />
      </h3>
      <ul>
        {rows.map((j, n) => <Job key={j.id ?? `${j.title}|${j.startedAt ?? j.queuedAt ?? n}`} p={p} m={m} j={j} now={now} />)}
      </ul>
      {shown && jobs.length > shown ? (
        <button class="pw-more" onClick={() => p.toggleFold(fold!, !all)}>
          {all ? "Show fewer" : `${jobs.length - shown} more`}
        </button>
      ) : null}
    </div>
  );
}

/** The agent sessions at work on a machine; pressing one opens it. */
function Agents({ p, m, agents }: { p: Panel; m: Machine; agents: Run[] }): JSX.Element {
  const fold = `machine:${m.name}:agents`;
  const all = !!p.folds.get(fold);
  return (
    <div class="pw-jobs">
      <h3>
        Agent sessions <Count n={agents.length} />
      </h3>
      <ul>
        {(all ? agents : agents.slice(0, AGENTS_SHOWN)).map((r) => (
          <li key={r.id}>
            <button class="pw-job is-agent" onClick={() => p.openChat(r)}>
              <span class="pw-jobtitle">{p.nameOf(r)}</span>
              <span class="pw-jobtime">{r.project}</span>
            </button>
          </li>
        ))}
      </ul>
      {agents.length > AGENTS_SHOWN ? (
        <button class="pw-more" onClick={() => p.toggleFold(fold, !all)}>
          {all ? "Show fewer" : `${agents.length - AGENTS_SHOWN} more`}
        </button>
      ) : null}
    </div>
  );
}

/** "41 min", "2 h 10 min": how long something took or has taken. */
export function lasted(from: string, to: number): string {
  const min = Math.max(0, Math.round((to - Date.parse(from)) / 60_000));
  if (min < 1) return "under a minute";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

/** The session behind a job, named as it is elsewhere in the panel while it is listed there. */
function sessionOf(p: Panel, j: MachineJob): { id: string; name: string } | undefined {
  const run = p.snapshot!.runs.find((r) => r.id === (j.session?.id ?? j.who));
  return run ? { id: run.id, name: p.nameOf(run) } : j.session;
}

/** Who asked for a job, when that is not a session: an id nobody knows says nothing. */
const whoElse = (j: MachineJob) => (j.who && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(j.who) ? j.who : undefined);

const ENDED_WORD: Partial<Record<MachineJob["state"], string>> = { done: "Done", failed: "Failed", stopped: "Stopped" };

function jobTime(j: MachineJob, now: number): string {
  if (j.state === "working") {
    const left = j.eta ? Date.parse(j.eta) - now : NaN;
    return [j.startedAt && lasted(j.startedAt, now), left > 30_000 && `about ${lasted(new Date(now).toISOString(), now + left)} left`].filter(Boolean).join(", ");
  }
  if (j.state === "waiting") return j.queuedAt ? `for ${lasted(j.queuedAt, now)}` : "";
  const took = j.startedAt && j.endedAt ? `, took ${lasted(j.startedAt, Date.parse(j.endedAt))}` : "";
  return `${ENDED_WORD[j.state]}${j.endedAt ? ` ${lasted(j.endedAt, now)} ago` : ""}${took}`;
}

function Job({ p, m, j, now }: { p: Panel; m: Machine; j: MachineJob; now: number }): JSX.Element {
  const by = sessionOf(p, j);
  const sub = [by ? undefined : whoElse(j), j.with].filter(Boolean).join(", ");
  return (
    <li class={`pw-job is-${j.state}`}>
      <span class="pw-jobtitle">{j.url ? <Out p={p} url={j.url}>{j.title}</Out> : j.title}</span>
      <span class="pw-jobtime">{jobTime(j, now)}</span>
      {by || sub ? (
        <span class="pw-jobsub">
          {by ? (
            <button
              class="pw-jobby"
              title="Open this session and copy a line about this job to paste there"
              onClick={() => p.goto(by.id, `Opened ${by.name}. A line about this job is on your clipboard; paste it to talk about it.`, jobContextLine(j, m.name))}
            >
              {by.name}
            </button>
          ) : null}
          {sub ? <span>{sub}</span> : null}
        </span>
      ) : null}
      {j.progress !== undefined && j.state === "working" ? (
        <span class="pw-jobbar">
          <i aria-hidden="true">
            <b style={{ transform: `scaleX(${j.progress})` }} />
          </i>
          {`${Math.round(j.progress * 100)}%`}
        </span>
      ) : null}
      {j.why ? <span class="pw-jobwhy">{j.why}</span> : null}
      {j.note ? <span class="pw-jobnote">{j.note}</span> : null}
    </li>
  );
}
