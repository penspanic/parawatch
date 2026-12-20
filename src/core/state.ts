import type { Answer, Card, Claim, DeclaredRun, DeployChange, DeployRef, PrLink, Project, PwEvent } from "./types.js";

/** How many pull request and issue news events the state keeps for the recent news list. */
const NEWS_KEPT = 300;

/** The claimed name of a session (claims may hold an id prefix). */
export function sessionTitle(claims: Claim[], session: string | undefined): string | undefined {
  if (!session) return undefined;
  const c = claims.find((x) => session.startsWith(x.session) || x.session.startsWith(session));
  return c?.title;
}

/** A deployment that waited for the human, and what became of it. */
export interface DeployState {
  ref: DeployRef;
  status: DeployChange;
  /** when it started waiting */
  since: string;
  /** when its status last changed */
  at: string;
  by?: string;
  /** the machine that read it waiting from GitHub */
  dev?: string;
  ask?: { decision: "approved" | "rejected"; to: string; at: string };
  error?: string;
}

/** News that brings an ignored or seen pull request back to the human as new, or ends it. */
const PR_BACK = new Set<string>(["review", "approved", "changes_requested", "commented", "merged", "closed"]);

export interface State {
  projects: Map<string, Project>;
  /** project name to the language parawatch writes to its agents in */
  langs: Map<string, string>;
  cards: Map<string, Card>;
  runs: Map<string, DeclaredRun>;
  claims: Claim[];
  /** runs the human hid, by run id, with when */
  hidden: Map<string, string>;
  /** pull requests linked to sessions, by PR key */
  prLinks: Map<string, PrLink>;
  /** pull requests someone unlinked and nobody linked again: a session's log no longer links them */
  unlinked: Set<string>;
  /** issues the human set aside, by issue key, with when */
  aside: Map<string, string>;
  /** pull requests the human said are not their turn, by PR key, with when */
  ignoredPrs: Map<string, string>;
  /** pull requests on the human's turn they have seen, by PR key, with when */
  seenPrs: Map<string, string>;
  /** GitHub notifications the human marked read, by thread key, with when */
  readThreads: Map<string, string>;
  /** the latest pull request and issue news, oldest first */
  news: Extract<PwEvent, { type: "pr.change" | "issue.change" | "deploy.change" }>[];
  /** deployments that waited for the human, by run key */
  deploys: Map<string, DeployState>;
  lastSeq: number;
}

/**
 * Turns a path written on another machine into the same place on this one. Given the path and
 * the machine that wrote it; returns the path unchanged when there is nothing to map.
 */
export type PathMap = (p: string, from?: string) => string;

function mapAll(xs: string[] | undefined, map: PathMap | undefined, from: string | undefined): string[] | undefined {
  return xs && map ? xs.map((x) => map(x, from)) : xs;
}

/** Rebuild current state from the event log. `map` makes other machines' paths local. */
export function fold(events: PwEvent[], map?: PathMap): State {
  const s: State = { projects: new Map(), langs: new Map(), cards: new Map(), runs: new Map(), claims: [], hidden: new Map(), prLinks: new Map(), unlinked: new Set(), aside: new Map(), ignoredPrs: new Map(), seenPrs: new Map(), readThreads: new Map(), news: [], deploys: new Map(), lastSeq: 0 };
  for (const ev of events) {
    s.lastSeq = Math.max(s.lastSeq, ev.seq);
    switch (ev.type) {
      case "project.add":
        s.projects.set(ev.project.name, { ...ev.project, paths: mapAll(ev.project.paths, map, ev.dev) ?? [] });
        break;
      case "project.remove":
        s.projects.delete(ev.name);
        break;
      case "project.lang":
        if (ev.lang === "en") s.langs.delete(ev.name);
        else s.langs.set(ev.name, ev.lang);
        break;
      case "card.open": {
        const card: Card = { ...ev.card, openedAt: ev.ts, status: "open", answers: [], comments: [] };
        if (ev.v >= 2 && ev.dev) card.dev = ev.dev;
        card.attach = mapAll(card.attach, map, ev.dev);
        card.open = mapAll(card.open, map, ev.dev);
        if (card.previewFile) card.previewFile = mapAll([card.previewFile], map, ev.dev)?.[0];
        s.cards.set(ev.card.id, card);
        break;
      }
      case "card.answer": {
        const c = s.cards.get(ev.card);
        if (!c) break;
        const a: Answer = { seq: ev.seq, at: ev.ts, by: ev.by, choice: ev.choice, comment: ev.comment, attach: mapAll(ev.attach, map, ev.dev) };
        if (ev.v >= 2 && ev.dev) a.dev = ev.dev;
        // written on another machine before that machine saw an earlier answer: the earlier one stands
        if (typeof ev.seen === "number" && ev.seen < c.answers.length) a.late = true;
        c.answers.push(a);
        if (c.status === "open") c.status = "answered";
        break;
      }
      case "card.comment": {
        const c = s.cards.get(ev.card);
        if (!c) break;
        c.comments.push({ seq: ev.seq, at: ev.ts, by: ev.by, text: ev.text });
        // The human wrote without choosing and the agent replied: the choice is still the human's to make
        if (ev.by !== "human" && c.status === "answered" && c.options?.length && !c.answers.some((a) => a.choice !== undefined && !a.late)) c.status = "open";
        break;
      }
      case "card.edit": {
        const c = s.cards.get(ev.card);
        if (!c) break;
        const target = c as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(ev.set)) {
          if (v === null || v === undefined) delete target[k];
          else if (k === "attach") c.attach = mapAll(ev.set.attach, map, ev.dev);
          else if (k === "previewFile") c.previewFile = mapAll([ev.set.previewFile as string], map, ev.dev)?.[0];
          else target[k] = v;
        }
        if ("action" in ev.set || "preview" in ev.set) c.changedAt = ev.ts;
        break;
      }
      case "card.close": {
        const c = s.cards.get(ev.card);
        if (!c) break;
        c.status = "closed";
        c.closedAt = ev.ts;
        c.closeNote = ev.note;
        if (ev.dismissed) c.dismissed = true;
        break;
      }
      case "card.hand": {
        const c = s.cards.get(ev.card);
        if (!c) break;
        c.session = ev.session;
        c.handedAt = ev.ts;
        break;
      }
      case "run.start":
        s.runs.set(ev.run.id, { ...ev.run, startedAt: ev.ts, lastActivity: ev.ts, status: "running" });
        break;
      case "run.note": {
        const r = s.runs.get(ev.run);
        if (!r) break;
        r.note = ev.text;
        r.lastActivity = ev.ts;
        break;
      }
      case "run.beat": {
        const r = s.runs.get(ev.run);
        if (r) r.lastActivity = ev.ts;
        break;
      }
      case "run.end": {
        const r = s.runs.get(ev.run);
        if (!r) break;
        r.status = ev.status;
        r.endedAt = ev.ts;
        r.lastActivity = ev.ts;
        if (ev.note) r.note = ev.note;
        break;
      }
      case "run.claim":
        // a later claim of the same session replaces the earlier one
        s.claims = s.claims.filter((c) => c.session !== ev.claim.session);
        s.claims.push({ ...ev.claim, at: ev.ts });
        break;
      case "run.hide":
        s.hidden.set(ev.run, ev.ts);
        break;
      case "run.unhide":
        s.hidden.delete(ev.run);
        break;
      case "pr.link":
        s.prLinks.set(ev.link.pr.key, { ...ev.link, at: ev.ts });
        s.unlinked.delete(ev.link.pr.key);
        break;
      case "pr.unlink":
        s.prLinks.delete(ev.pr);
        s.unlinked.add(ev.pr);
        break;
      case "issue.aside":
        s.aside.set(ev.issue, ev.ts);
        break;
      case "issue.back":
        s.aside.delete(ev.issue);
        break;
      case "pr.ignore":
        s.ignoredPrs.set(ev.pr, ev.ts);
        break;
      case "pr.unignore":
        s.ignoredPrs.delete(ev.pr);
        break;
      case "pr.seen":
        s.seenPrs.set(ev.pr, ev.ts);
        break;
      case "inbox.read":
        s.readThreads.set(ev.thread, ev.ts);
        break;
      case "deploy.change": {
        const was = s.deploys.get(ev.deploy.key);
        const waiting = ev.change === "waiting";
        s.deploys.set(ev.deploy.key, {
          ref: waiting || !was ? ev.deploy : { ...was.ref, project: was.ref.project ?? ev.deploy.project },
          status: ev.change,
          since: waiting || !was ? ev.ts : was.since,
          at: ev.ts,
          by: ev.by,
          dev: waiting ? ev.dev : was?.dev,
        });
        if (waiting) break;
        s.news.push(ev);
        if (s.news.length > NEWS_KEPT * 2) s.news = s.news.slice(-NEWS_KEPT);
        break;
      }
      case "deploy.ask": {
        const d = s.deploys.get(ev.deploy);
        if (d?.status === "waiting") s.deploys.set(ev.deploy, { ...d, ask: { decision: ev.decision, to: ev.to, at: ev.ts }, error: undefined });
        break;
      }
      case "deploy.fail": {
        const d = s.deploys.get(ev.deploy);
        if (d?.status === "waiting") s.deploys.set(ev.deploy, { ...d, ask: undefined, error: ev.error });
        break;
      }
      case "pr.change":
      case "issue.change":
        // someone reviewed or commented on an ignored pull request, or it ended: it is the human's to see again
        if (ev.type === "pr.change" && PR_BACK.has(ev.change)) {
          s.ignoredPrs.delete(ev.pr.key);
          s.seenPrs.delete(ev.pr.key);
        }
        s.news.push(ev);
        if (s.news.length > NEWS_KEPT * 2) s.news = s.news.slice(-NEWS_KEPT);
        break;
    }
  }
  return s;
}

/**
 * Next id with a prefix, counting the events that created that kind of thing. In a shared folder
 * (`device` given) only that machine's own log counts and the id carries the machine's name, so
 * two machines never pick the same id: `pc-c3`.
 */
export function nextId(events: PwEvent[], prefix: "c" | "r", device?: string): string {
  let n = 0;
  for (const ev of events) {
    if (device && ev.dev !== device) continue;
    if (prefix === "c" && ev.type === "card.open") n++;
    if (prefix === "r" && ev.type === "run.start") n++;
  }
  return device ? `${device}-${prefix}${n + 1}` : `${prefix}${n + 1}`;
}

/**
 * Find a card or run by id. A shared id may be given without its machine (`c3` for `pc-c3`) as
 * long as only one machine has it; an exact id always wins.
 */
export function findId<T>(map: Map<string, T>, id: string): string | undefined {
  if (map.has(id)) return id;
  const hits = [...map.keys()].filter((k) => k.endsWith(`-${id}`));
  return hits.length === 1 ? hits[0] : undefined;
}
