/** Which agent session set a machine's job going. */
import { findDesktopSession } from "./desktop.js";
import { keyOf } from "./github.js";
import { sessionTitle, type State } from "./state.js";
import type { MachineJob, PushedBranch, Run } from "./types.js";

/** Branches many sessions push to, so a push there names nobody. */
const SHARED_BRANCH = /^(main|master|develop|trunk)$/;
/** The branch a merge queue makes for a pull request; the queue pushes it, not a session. */
const QUEUE_BRANCH = /^gh-readonly-queue\/.+\/pr-(\d+)-[0-9a-f]+$/;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

/**
 * A function from a job to its session: the one the job names, else the one its pull request is
 * linked to, else the one that last pushed its branch or started a workflow on it. A job that leads
 * to none of them gets no session rather than a likely one.
 *
 * `older`: branches pushed further back than a run's log is read for its state.
 */
export function sessionFinder(state: Pick<State, "prLinks" | "claims">, runs: Run[], older: (PushedBranch & { session: string })[] = []): (j: MachineJob) => MachineJob["session"] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const pushes = [...older, ...runs.flatMap((r) => (r.pushed ?? []).map((p) => ({ ...p, session: r.id })))];
  const names = new Map<string, string>();

  /** a subagent or a job of a session counts as the session */
  const rootOf = (id: string): string => {
    let run = byId.get(id);
    for (let i = 0; run?.parent && i < 8; i++) {
      id = run.parent;
      run = byId.get(id);
    }
    return id;
  };
  const named = (from: string) => {
    const id = rootOf(byId.has(from) ? from : (runs.find((r) => from.length >= 6 && r.id.startsWith(from))?.id ?? from));
    if (!names.has(id)) {
      const run = byId.get(id);
      names.set(id, run?.name ?? (run?.device ? undefined : findDesktopSession(id)?.title) ?? sessionTitle(state.claims, id) ?? run?.title ?? id.slice(0, 8));
    }
    return { id, name: names.get(id)! };
  };

  return (j) => {
    if (j.who) return SESSION_ID.test(j.who) || byId.has(j.who) ? named(j.who) : undefined;
    const queued = QUEUE_BRANCH.exec(j.branch ?? "")?.[1];
    const pr = j.pr ?? (queued && j.repo ? `${j.repo}#${queued}` : undefined);
    const key = pr && keyOf(pr);
    const owner = key && state.prLinks.get(key)?.session;
    if (owner) return named(owner);
    if (!j.branch || SHARED_BRANCH.test(j.branch)) return undefined;
    const repo = j.repo?.toLowerCase();
    const mine = pushes.filter((p) => p.branch === j.branch && (!p.repo || !repo || p.repo === repo || p.repo.endsWith(`/${repo}`)));
    // a push whose output named the repository is surer than one that only names the branch
    const sure = mine.filter((p) => p.repo && repo);
    const last = (sure.length ? sure : mine).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))[0];
    return last && named(last.session);
  };
}
