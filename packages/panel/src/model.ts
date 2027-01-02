/** What each part of the screen lists, as plain data worked out from a snapshot. */
import { cardStart, isLeft, isReview, lastWord, LEFT_OLD_MS, needs, projectOf, todos, waitingPrs, type Need } from "../../../src/core/needs.js";
import { dayStart, having } from "../../../src/core/past.js";
import { isUnread } from "../../../src/core/exchanges.js";
import { inboxReason, newsWords } from "../../../src/core/words.js";
import { clean } from "./tree";
import type { Card, Exchange, IssueView, Listener, NewsItem, PrView, Run, Snapshot } from "./types";

/** The lists of every project, and `project`: everything of the one picked. */
export type View = "you" | "todo" | "running" | "waiting" | "done" | "replies" | "past" | "project" | "machines";
/** The lists of what is going on now. `past` is the one the human looks things up in. */
export const VIEWS: Listed[] = ["you", "todo", "running", "waiting", "done", "replies"];
export type Listed = Exclude<View, "project" | "machines">;
export const VIEW_WORD: Record<Listed, string> = { you: "For you", todo: "To do", running: "Running", waiting: "Waiting on others", done: "Done today", replies: "Replies", past: "Past cards" };
export type Tone = "you" | "go" | "bad" | "wait" | "rest";

export interface Item {
  key: string;
  title: string;
  /** what the human does about it, or what became of it, in a word */
  verb?: string;
  project?: string;
  /** `#12`, for a pull request or an issue */
  num?: string;
  /** the session it was said in, beside the project */
  who?: string;
  /** who it comes from, or what it waits on */
  sub?: string;
  at?: string;
  /** its heading says the day, so the row says the time */
  dated?: boolean;
  tone: Tone;
  /** it counts in the badge: waiting on the human now, and not seen yet */
  counts?: boolean;
  /** on the human's turn and not seen yet */
  unseen?: boolean;
  /** an answer the human has not read */
  fresh?: boolean;
  /** the heading it sits under in its list */
  group?: string;
  /** the heading it has in its own list, when shown with everything else of its project */
  was?: string;
  /** folded away under its heading until asked for */
  tucked?: boolean;
  run?: Run;
  pr?: PrView;
}

export const same = (a?: string, b?: string) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));
/** What the lists call the work of a session that belongs to no project. */
export const NONE = "No project";
/** Whether something of this project belongs under the name the human picked. */
export const inProject = (project: string | undefined, picked: string) => (project ?? NONE) === picked;
export const isLive = (r: Run) => r.state === "working" || r.state === "waiting";
export const isStopped = (r: Run) => r.state === "stalled" || r.state === "failed";

/**
 * The waits an answer to this card would wake now (the CLI's `listenersFor`). A card whose session
 * has ended, or that no session opened, reaches the project's lead only (`lead` in the snapshot).
 */
export function waitingFor(c: Card, ls: Listener[]): Listener[] {
  return ls.filter((l) =>
    l.card
      ? l.card === c.id
      : l.scope === "session"
        ? c.session && same(l.session, c.session)
          ? true
          : (!c.session || !!c.ownerEnded) && same(l.session, c.lead)
        : !l.project || l.project === c.project,
  );
}

/** What a pull request waits on, in words. */
export function prWait(p: PrView): string {
  if (p.ignored) return `${p.waitingOn}, not yours`;
  const wait = p.yourTurn ? `your ${p.yourTurn}` : isReview(p) ? "your review" : p.waitingOn + (p.who?.length && (p.waitingOn === "review" || p.waitingOn === "changes requested") ? ` (${p.who.join(", ")})` : "");
  if (!p.stalled) return wait;
  return p.waitingOn === "merge held" ? "merge held, stuck" : `stuck in ${wait}`;
}

const prItem = (p: PrView): Item => ({ key: `pr:${p.key}`, title: p.title, project: p.project ?? p.repo.split("/")[1], num: `#${p.number}`, sub: prWait(p), at: p.since, tone: p.stalled || BAD_WAIT.has(p.waitingOn) ? "bad" : "wait", pr: p });
const BAD_WAIT = new Set(["changes requested", "CI failed", "conflict"]);

export function needItem(n: Need, nameOf: (r: Run) => string, now = Date.now()): Item {
  // a card its agent left: the recent ones in sight, the old ones folded under them
  if (n.kind === "left") {
    const old = now - Date.parse(n.at!) > LEFT_OLD_MS;
    return cardItem(n.card!, { group: old ? "Left long ago" : "Left by the agent", tucked: old, sub: "no word since your answer", at: n.at, tone: "wait" });
  }
  const p = n.pr;
  const t = n.thread;
  return {
    key: n.key,
    title: clean(n.title),
    verb: n.verb,
    project: n.project ?? (p ?? t ?? n.deploy)?.repo.split("/")[1],
    num: p ? `#${p.number}` : t?.number !== undefined ? `#${t.number}` : undefined,
    sub:
      n.kind === "stranded"
        ? "no session gets this"
        : n.run
          ? nameOf(n.run)
          : n.deploy
            ? `to ${n.deploy.environments.join(", ")}`
            : t
              ? inboxReason(t)
              : p
                ? (p.sessionTitle ?? p.author ?? "")
                : [n.card?.from ?? n.card?.task, n.card?.rounds && `round ${n.card.rounds.length + 1}`].filter(Boolean).join(" · "),
    at: n.at,
    tone: "you",
    counts: n.counts,
    unseen: n.kind === "turn" && n.counts,
    run: n.run,
    pr: p,
  };
}

const issueItem = (i: IssueView): Item => {
  const fresh = i.lastOther && i.lastOther.at > (i.assignedAt ?? "") ? i.lastOther : undefined;
  return { key: `issue:${i.key}`, title: i.title, project: i.project ?? i.repo.split("/")[1], num: `#${i.number}`, sub: fresh ? `${fresh.by} wrote` : i.assignedBy ? `from ${i.assignedBy}` : "assigned", at: fresh?.at ?? i.assignedAt, tone: "rest" };
};

const cardItem = (c: Card, over: Partial<Item>): Item => ({ key: `card:${c.id}`, title: clean(c.title), project: c.project, sub: c.from ?? c.task ?? "", at: cardStart(c), tone: "rest", ...over });

/** What only the human can do and nothing waits on: to-do cards, then the issues assigned to them. */
export function todoItems(s: Snapshot): Item[] {
  const issues = s.issues ?? [];
  return [
    ...todos(s).map((c) => cardItem(c, {})),
    ...issues.filter((i) => !i.aside).map((i) => ({ ...issueItem(i), group: "Assigned to you" })),
    ...issues.filter((i) => i.aside).map((i) => ({ ...issueItem(i), group: "Set aside", tucked: true })),
  ];
}

/** Whether an answered card still has someone to pick the answer up: its session, or a lead. */
const pickedUpLater = (c: Card) => c.status === "answered" && !c.unrouted && (!c.ownerEnded || !!c.lead);

/** With an agent: the human answered, and it has neither closed the card nor put it back. */
const held = (c: Card, s: Snapshot) => pickedUpLater(c) && !isLeft(c, s);

/** What an agent said last on a card since the human answered. */
export const noteOf = (c: Card) => [...c.comments].reverse().find((m) => m.by !== "human" && m.at > (c.answers.at(-1)?.at ?? ""))?.text;

export function waitingItems(s: Snapshot): Item[] {
  const prs = waitingPrs(s);
  const by = (a: PrView, b: PrView) => a.since.localeCompare(b.since);
  return [
    ...prs.filter((p) => p.stalled && !p.ignored).sort(by).map((p) => ({ ...prItem(p), group: "Stuck" })),
    ...prs.filter((p) => !p.stalled && !p.ignored).sort(by).map((p) => ({ ...prItem(p), group: "Pull requests" })),
    ...s.cards
      .filter((c) => held(c, s))
      .sort((a, b) => lastWord(b).localeCompare(lastWord(a)))
      .map((c) => cardItem(c, { group: "With the agent", sub: clean(noteOf(c) ?? c.from ?? "answered"), at: c.answers.at(-1)?.at, tone: "wait" })),
    ...prs.filter((p) => p.ignored).sort(by).map((p) => ({ ...prItem(p), group: "Not yours", tucked: true })),
  ];
}

const ENDINGS: Partial<Record<string, string>> = { merged: "Merged", closed: "Closed", succeeded: "Deployed", failed: "Failed", rejected: "Rejected" };

/** How a closed card ended. */
const endOf = (c: Card) => (c.dismissed ? "Dismissed" : [c, ...(c.rounds ?? [])].some((x) => x.answers.length) ? "Answered" : "Closed");

/** What the human said last on a card, in a line. */
function saidOn(c: Card): string {
  const a = c.answers.at(-1);
  if (!a) return "";
  return clean([a.choice !== undefined ? c.options?.[a.choice - 1]?.split(/[:.]/)[0] : "", a.comment].filter(Boolean).join(" · "));
}

/** The day something happened on, as a heading. */
export function dayName(at: string | undefined, now = Date.now()): string {
  if (!at) return "Earlier";
  const day = dayStart(Date.parse(at));
  if (day === dayStart(now)) return "Today";
  if (day === dayStart(Date.parse(dayStart(now)) - 1)) return "Yesterday";
  const d = new Date(at);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

/** Cards the human answered that no agent has closed yet, the last answer first: past to the human already. */
export function answeredCards(s: Snapshot, text = ""): Card[] {
  const has = having(text);
  const at = (c: Card) => c.answers.at(-1)?.at ?? "";
  return s.cards.filter((c) => c.status === "answered" && has(c)).sort((a, b) => at(b).localeCompare(at(a)));
}

/**
 * What the human answered: first the cards that are not closed yet, then the closed ones under the
 * day they were closed on. Cards left long ago are folded, except in a search.
 */
export function pastItems(answered: Card[], closed: Card[], s: Snapshot, searching: boolean, now = Date.now()): Item[] {
  const groups: Item[][] = [[], [], []];
  for (const c of answered) {
    const old = now - Date.parse(lastWord(c)) > LEFT_OLD_MS;
    const n = held(c, s) ? 0 : old ? 2 : 1;
    groups[n]!.push(cardItem(c, { verb: "Answered", sub: saidOn(c) || c.from || "", at: c.answers.at(-1)?.at, group: ["With the agent", "Not closed yet", "Left long ago"][n], tucked: n === 2 && !searching, tone: "wait" }));
  }
  return [...groups.flat(), ...closed.map((c) => cardItem(c, { verb: endOf(c), sub: saidOn(c) || clean(c.closeNote) || c.from || "", at: c.closedAt, dated: true, group: dayName(c.closedAt, now) }))];
}

/** What ended today: pull requests that landed, cards that are done with, sessions that said they finished. Newest first. */
export function doneItems(s: Snapshot, now = Date.now()): Item[] {
  const out: Item[] = [];
  const told = new Set<string>();
  for (const n of s.news ?? []) {
    const verb = ENDINGS[n.change];
    if (!verb || told.has(n.key)) continue;
    told.add(n.key);
    out.push({ key: `news:${n.key}`, title: n.title ?? `${n.repo}#${n.number}`, verb, project: n.project ?? n.repo.split("/")[1], num: n.label ? undefined : `#${n.number}`, sub: n.sessionTitle ?? n.label ?? newsWords(n), at: n.at, tone: n.change === "failed" || n.change === "rejected" ? "bad" : n.change === "closed" ? "rest" : "go" });
  }
  for (const c of s.cards) {
    if (c.status === "closed") out.push(cardItem(c, { verb: endOf(c), at: c.closedAt ?? c.answers.at(-1)?.at }));
    else if (c.status === "answered" && !c.unrouted && !pickedUpLater(c) && !isLeft(c, s)) out.push(cardItem(c, { verb: "Answered", at: c.answers.at(-1)?.at }));
  }
  for (const r of s.runs) if (r.done && r.kind === "session") out.push({ key: `run:${r.id}`, title: clean(r.done), verb: "Finished", project: projectOf(r, s), sub: r.name ?? r.title, at: r.lastActivity, tone: "rest", run: r });
  const today = dayStart(now);
  return out.filter((i) => (i.at ?? "") >= today).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
}

/** Whether words for the session of this exchange reach it on their own: it waits for news, or its turn ends soon. */
export function reachable(x: Exchange, s: Snapshot): boolean {
  if (x.archived) return false;
  const r = s.runs.find((y) => y.id === x.session);
  return (!!r && isLive(r)) || (s.listeners ?? []).some((l) => l.scope === "session" && same(l.session, x.session));
}

/** What an exchange without an answer says in its place. */
export function noAnswer(x: Exchange, s: Snapshot): string {
  const r = s.runs.find((y) => y.id === x.session);
  if (x.waiting) return reachable(x, s) ? "On its way to the session" : "Waits until you next write to the session";
  return x.stopped ? "Stopped before an answer" : r && isLive(r) ? doing(r, s) : "No answer yet";
}

/**
 * What the human said to sessions, with what came back: answers they have not read first, then what
 * is being answered, then the rest under the day it was said. `reading` keeps its place in the first
 * group while it is open, though it is read by now.
 */
export function replyItems(s: Snapshot, nameOf: (r: Run) => string, reading?: string, now = Date.now()): Item[] {
  const item = (x: Exchange, over: Partial<Item>): Item => {
    const r = s.runs.find((y) => y.id === x.session);
    return { key: `said:${x.id}`, title: clean(x.said), project: x.project, who: r ? nameOf(r) : x.from, sub: x.answer ? clean(x.answer.slice(0, 600)) : noAnswer(x, s), at: x.at, tone: "rest", ...over };
  };
  const fresh: Item[] = [];
  const pending: Item[] = [];
  const rest: Item[] = [];
  for (const x of s.exchanges ?? []) {
    const r = s.runs.find((y) => y.id === x.session);
    if (isUnread(x) || `said:${x.id}` === reading) fresh.push(item(x, { group: "Not read yet", at: x.answeredAt, tone: isUnread(x) ? "go" : "rest", fresh: isUnread(x) }));
    else if (x.waiting || (!x.answer && !x.stopped && r && isLive(r))) pending.push(item(x, { group: "Being answered", tone: "wait" }));
    else rest.push(item(x, { group: dayName(x.at, now), dated: true }));
  }
  fresh.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return [...fresh, ...pending, ...rest];
}

/** Runs that nothing on screen runs under. */
export function rootRuns(s: Snapshot): Run[] {
  const ids = new Set(s.runs.map((r) => r.id));
  return s.runs.filter((r) => !r.parent || !ids.has(r.parent));
}

/** Everything working under a run, at any depth. */
export function under(r: Run, s: Snapshot): Run[] {
  const out: Run[] = [];
  const walk = (id: string, depth: number) => {
    if (depth > 8) return;
    for (const k of s.runs) if (k.parent === id) (out.push(k), walk(k.id, depth + 1));
  };
  walk(r.id, 0);
  return out;
}

export function runTone(r: Run, s: Snapshot): Tone {
  if (r.asks) return "you";
  if (isStopped(r)) return "bad";
  return isLive(r) || under(r, s).some(isLive) ? "go" : "rest";
}

/** What a run is doing, in plain words; the exact command stays in the tooltip. */
export function doing(r: Run, s: Snapshot): string {
  const kids = under(r, s).filter(isLive).length;
  const a = clean(r.action);
  if (r.error) return `Its log could not be read: ${r.error}`;
  if (r.asks) return r.asks.via === "permission" ? "Held until you allow a command" : "Asked you something";
  if (r.state === "stalled") return `Stopped${a ? `: ${a}` : ", no sign of life"}`;
  if (r.state === "failed") return `Failed${a ? `: ${a}` : ""}`;
  if (r.done) return clean(r.done);
  if (kids) return `${kids} working under it`;
  if (!isLive(r)) return clean(r.recap) || a || "Idle";
  if (!a || a === "thinking") return "Thinking";
  if (/^(Bash|PowerShell|exec)\b/i.test(a)) return "Running a command";
  if (/^(Edit|Write|MultiEdit|NotebookEdit)\b/.test(a)) return `Editing ${a.split(/[\\/]/).pop()}`;
  if (/^Read\b/.test(a)) return `Reading ${a.split(/[\\/]/).pop()}`;
  if (/^waiting for a background/i.test(a)) return "Waiting for a background job";
  return a;
}

/** Sessions to show as running: live, stopped or asking, or with something live under them. */
export function runningRoots(s: Snapshot): { live: Run[]; quiet: Run[] } {
  const live: Run[] = [];
  const quiet: Run[] = [];
  for (const r of rootRuns(s)) (runTone(r, s) === "rest" ? quiet : live).push(r);
  return { live, quiet };
}

export function runningItems(s: Snapshot, nameOf: (r: Run) => string): Item[] {
  const { live, quiet } = runningRoots(s);
  const item = (r: Run): Item => ({ key: `run:${r.id}`, title: nameOf(r), project: projectOf(r, s), sub: doing(r, s), at: r.lastActivity, tone: runTone(r, s), run: r });
  const byProject = [...live].sort((a, b) => (projectOf(a, s) ?? "~").localeCompare(projectOf(b, s) ?? "~"));
  return [...byProject.map((r) => ({ ...item(r), group: projectOf(r, s) ?? NONE })), ...quiet.map((r) => ({ ...item(r), group: "Quiet", tucked: true }))];
}

export function allNeeds(s: Snapshot | undefined): Need[] {
  return needs(s);
}

export interface BoardLine {
  project: string;
  you: Item[];
  todo: Item[];
  running: Item[];
  waiting: Item[];
  done: Item[];
}

/** One line per project: the ones that need the human first, then the busy ones. Quiet ones are left out. */
export function boardLines(you: Item[], todo: Item[], s: Snapshot, nameOf: (r: Run) => string): { lines: BoardLine[]; quiet: string[] } {
  const by = new Map<string, BoardLine>();
  const line = (p = NONE) => {
    if (!by.has(p)) by.set(p, { project: p, you: [], todo: [], running: [], waiting: [], done: [] });
    return by.get(p)!;
  };
  for (const i of you) if (!i.tucked) line(i.project).you.push(i);
  for (const i of todo) if (!i.tucked) line(i.project).todo.push(i);
  for (const i of runningItems(s, nameOf)) if (!i.tucked) line(i.project).running.push(i);
  for (const i of waitingItems(s)) if (!i.tucked) line(i.project).waiting.push(i);
  for (const i of doneItems(s)) line(i.project).done.push(i);
  const all = [...by.values()];
  const busy = (l: BoardLine) => l.you.length + l.todo.length + l.running.length + l.waiting.length + l.done.length > 0;
  const lines = all.filter(busy).sort((a, b) => Number(b.you.length > 0) - Number(a.you.length > 0) || Number(a.project === NONE) - Number(b.project === NONE) || b.running.length - a.running.length || b.waiting.length - a.waiting.length || a.project.localeCompare(b.project));
  const quiet = [...new Set([...all.filter((l) => !busy(l)).map((l) => l.project), ...s.projects.map((p) => p.name).filter((p) => !by.has(p))])].sort();
  return { lines, quiet };
}

/** Everything told about a pull request or an issue in the last day, newest first. */
export function newsOf(s: Snapshot, key: string): NewsItem[] {
  return (s.news ?? []).filter((n) => n.key === key);
}

/** The minutes a run was busy as spans of `[oldest, newest]` minutes ago, newest first, within `span`. */
export function stretches(activity: number[] | undefined, shift: number, span: number): [number, number][] {
  const mins = (activity ?? []).map((m) => m + shift).filter((m) => m < span);
  const out: [number, number][] = [];
  for (let i = 0; i < mins.length; ) {
    let j = i;
    while (j + 1 < mins.length && mins[j + 1] === mins[j]! + 1) j++;
    out.push([mins[j]!, mins[i]!]);
    i = j + 1;
  }
  return out;
}
