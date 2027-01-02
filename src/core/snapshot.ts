import fs from "node:fs";
import path from "node:path";
import { deployViews } from "./deployViews.js";
import type { Talk } from "../adapters/exchanges.js";
import { joinExchanges } from "./exchanges.js";
import { inboxViews, issueViews, newsViews, prViews, keyOf, parsePrRef, readCache, githubConfig, githubFailing } from "./github.js";
import { endedSessions, leadOf, linkPr, listeners, readState } from "./ops.js";
import { machineViews } from "./ownMachines.js";
import { othersExchanges, ownExchanges, shareExchanges } from "./ownExchanges.js";
import { closedSince, pastCards, type PastCards, type PastQuery } from "./past.js";
import { knownRepos, projectRepo } from "./repos.js";
import { collectRuns } from "./runs.js";
import { cardFiles, type State } from "./state.js";
import { deviceName, eventFiles, sharedDir } from "./store.js";
import { syncedHere } from "./sync.js";
import { SCHEMA_VERSION, type Card, type Exchange, type Run, type Snapshot } from "./types.js";

export type { Snapshot };

/**
 * `closedSince`: also carry the cards closed since that moment, newest first, so a panel can show
 * them again. Off by default; open and answered cards are always there, older ones come from `past`.
 *
 * `talks`: what the human said in this machine's sessions, from a process that follows the logs.
 *
 * GitHub is read from the last reading only; `syncGithub` refreshes it.
 */
export function snapshot(opts: { sinceHours?: number; project?: string; closedSince?: string; keepRepeats?: boolean; talks?: Talk[] } = {}): Snapshot {
  let state = readState();
  const runs = collectRuns(state, { sinceHours: opts.sinceHours ?? 6, project: opts.project, keepRepeats: opts.keepRepeats });
  if (linkCreatedPrs(runs, state)) state = readState();
  const all = [...state.cards.values()].filter((c) => !opts.project || c.project === opts.project);
  const ended = endedSessions(state);
  const lead = leadOf(state, ended);
  // what has no live owner goes to the project's lead; with none, it waits here
  const route = <T extends { project?: string }>(x: T): T => {
    const to = lead(x.project);
    return to ? { ...x, lead: to } : { ...x, unrouted: true };
  };
  const { withRepo, withMissing } = asSeenHere(state);
  const cards = [...all.filter((c) => c.status !== "closed"), ...(opts.closedSince ? closedSince(all, opts.closedSince) : [])]
    .map(withRepo)
    .map((c) => (c.status !== "closed" && c.session && ended(c.session) ? { ...c, ownerEnded: true } : c))
    .map((c) => (c.status !== "closed" && (!c.session || c.ownerEnded) ? route(c) : c))
    .map(withMissing);
  quietAnsweredAsks(runs, all);
  const cache = readCache();
  const enabled = githubConfig().enabled && (cache.hosts === undefined ? false : cache.hosts.length > 0);
  let prs = enabled ? prViews(cache, state, runs) : undefined;
  if (prs && opts.project) prs = prs.filter((p) => p.project === opts.project);
  // a pull request linked to a project whose session has ended, or that has none
  // an ignored pull request asks nothing of the human, so with no lead it is not left waiting here either
  if (prs) prs = prs.map((p) => (p.state === "open" && p.project && (!p.session || ended(p.session)) ? route(p) : p)).map((p) => (p.ignored && p.unrouted ? { ...p, unrouted: undefined } : p));
  let issues = enabled ? issueViews(cache, state) : undefined;
  if (issues && opts.project) issues = issues.filter((i) => i.project === opts.project);
  let inbox = enabled ? inboxViews(cache, state) : undefined;
  if (inbox && opts.project) inbox = inbox.filter((t) => t.project === opts.project);
  let deploys = enabled ? deployViews(state) : undefined;
  if (deploys && opts.project) deploys = deploys.filter((d) => d.project === opts.project);
  let news = newsViews(state, new Date(Date.now() - 24 * 3_600_000).toISOString(), runs);
  if (opts.project) news = news.filter((n) => n.project === opts.project);
  const exchanges = opts.talks && exchangeViews(opts.talks, state, runs).filter((x) => !opts.project || x.project === opts.project);
  return {
    v: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    projects: [...state.projects.values()],
    cards,
    runs,
    repos: knownRepos(state, [...cards.map((c) => c.repo), ...(issues ?? []).map((i) => i.key.split("#")[0])]),
    prs,
    issues,
    inbox,
    deploys,
    news,
    exchanges,
    github: { enabled, fetchedAt: cache.fetchedAt, error: cache.error, failing: githubFailing(cache) || undefined, failedBy: cache.failedBy, failedAt: cache.failedAt, unreachable: cache.unreachable },
    listeners: listeners(),
    devices: sharedDir() ? { me: deviceName(), others: eventFiles().map((f) => f.device).filter((d) => d !== deviceName()) } : undefined,
    machines: machineViews(),
  };
}

/** This machine's exchanges and the other machines', and this machine's written down for them. */
function exchangeViews(talks: Talk[], state: State, runs: Run[]): Exchange[] {
  const own = ownExchanges(talks, state, runs);
  shareExchanges(own);
  return joinExchanges(own, othersExchanges(), state.readExchanges, state.replies);
}

/**
 * A pull request a session's log shows it opened belongs to that session, unless linked already.
 * An earlier automatic link to another session gives way when that session's log no longer shows
 * it opening the PR (it was read wrongly); a link made with `parawatch pr link` never does. A PR
 * someone unlinked stays unlinked until someone links it again.
 */
export function linkCreatedPrs(runs: Run[], state: State): boolean {
  let added = false;
  for (const r of runs) {
    for (const url of r.createdPrs ?? []) {
      const key = keyOf(url);
      const pr = parsePrRef(url);
      if (!key || !pr || state.unlinked.has(key)) continue;
      const had = state.prLinks.get(key);
      if (had) {
        if (!had.auto || !had.session || r.id.startsWith(had.session)) continue;
        const owner = runs.find((x) => x.id.startsWith(had.session!));
        if (!owner || (owner.createdPrs ?? []).some((u) => keyOf(u) === key)) continue;
      }
      linkPr({ pr, session: r.id, project: r.project, task: r.task, auto: true });
      state.prLinks.set(key, { pr, session: r.id, project: r.project, auto: true, at: new Date().toISOString() });
      added = true;
    }
  }
  return added;
}

/** Closed cards, as far back as they go, as this machine shows them. */
export function past(q: PastQuery): PastCards {
  const state = readState();
  const { withRepo, withMissing } = asSeenHere(state);
  const found = pastCards(state.cards.values(), q);
  return { ...found, cards: found.cards.map(withRepo).map(withMissing) };
}

/** What this machine adds to a card: the repository its numbers refer to, and which of its files are not here. */
function asSeenHere(state: State): { withRepo: (c: Card) => Card; withMissing: (c: Card) => Card } {
  const synced = syncedHere();
  const me = deviceName();
  const repoOf = new Map<string, string | undefined>();
  return {
    withRepo: (c) => {
      if (c.repo) return c;
      if (!repoOf.has(c.project)) repoOf.set(c.project, projectRepo(state, c.project));
      const repo = repoOf.get(c.project);
      return repo ? { ...c, repo } : c;
    },
    withMissing: (c) => {
      const missing = notHere(cardFiles(c));
      if (!missing.length) return c;
      const away = c.dev && c.dev !== me ? missing.filter((f) => !synced(f)) : [];
      return away.length ? { ...c, missing, away } : { ...c, missing };
    },
  };
}

/** Files named by absolute path (on either system) that this machine does not have. */
function notHere(targets: string[]): string[] {
  return targets.filter((t) => (path.isAbsolute(t) || /^[A-Za-z]:[\\/]/.test(t)) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(t) && !fs.existsSync(t));
}

/** A question asked in chat is no longer pending once the session put it on a card. */
function quietAnsweredAsks(runs: Run[], cards: Card[]): void {
  for (const r of runs) {
    // a permission prompt holds the session whatever cards it has open
    if (!r.asks || r.asks.via === "permission") continue;
    const turn = r.lastPromptAt ?? "";
    if (cards.some((c) => c.status !== "closed" && c.session && r.id.startsWith(c.session) && (c.againAt ?? c.openedAt) >= turn)) r.asks = undefined;
  }
}
