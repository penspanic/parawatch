/**
 * What needs the human, worked out once. The command line, the app's badge and menu, and both
 * layouts of the panel read this list, so they never disagree on what is waiting or how much.
 */
import type { Card, DeployView, InboxThread, PrView, Run, Snapshot } from "./types.js";

export type NeedKind =
  /** a session held by a permission prompt */
  | "permission"
  | "card"
  | "deploy"
  /** a session ended its turn with a question in chat (read from its log, so a guess) */
  | "ask"
  /** an answered card or a pull request no session gets: the project needs a lead */
  | "stranded"
  /** a card the human answered that its agent stopped working on, neither closed nor put back */
  | "left"
  /** an agent's pull request ready for the human's review or merge */
  | "turn"
  /** someone else's pull request asking the human for a review */
  | "review"
  /** a GitHub notification from another person */
  | "thread";

export interface Need {
  /** names it across redraws: `card:<id>`, `pr:<key>`, `run:<id>`, `deploy:<key>`, `inbox:<key>` */
  key: string;
  kind: NeedKind;
  /** what the human does about it, in one word */
  verb: string;
  title: string;
  project?: string;
  /** since when it has waited */
  at?: string;
  /** it counts in the badge: something waits on the human now, and they have not seen it yet */
  counts: boolean;
  card?: Card;
  run?: Run;
  pr?: PrView;
  deploy?: DeployView;
  thread?: InboxThread;
}

const sameSession = (a?: string, b?: string) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));

/** When the matter came up: when an agent last put the card back, else `since` when it is older than the card, else when it opened. */
export function cardStart(c: Pick<Card, "since" | "openedAt" | "againAt">): string {
  if (c.againAt) return c.againAt;
  return c.since && c.since < c.openedAt ? c.since : c.openedAt;
}

/** A pull request someone else wrote that asks the human for a review. */
export function isReview(p: PrView): boolean {
  return p.reviewRequested && !p.mine;
}

/**
 * The project a run works for. A session that claimed none is placed by the session it works under,
 * else by a pull request it owns.
 */
export function projectOf(r: Run, s: Pick<Snapshot, "runs" | "prs" | "news">): string | undefined {
  let at: Run | undefined = r;
  for (let i = 0; at && i < 8; i++) {
    if (at.project) return at.project;
    const id: string = at.id;
    const owned = (s.prs ?? []).find((p) => p.project && sameSession(p.session, id)) ?? (s.news ?? []).find((n) => n.project && sameSession(n.session, id));
    if (owned) return owned.project;
    const parent: string | undefined = at.parent;
    at = parent ? s.runs.find((x) => x.id === parent) : undefined;
  }
  return undefined;
}

const HOUR = 3_600_000;
/** An agent not seen working for this long after the last word on an answered card has dropped it. */
const LEFT_QUIET_MS = 24 * HOUR;
/** The same for one that said it is done, or was archived. The project's lead has this long to take over. */
const LEFT_ENDED_MS = HOUR;
/** Left for longer than this, it is old news. */
export const LEFT_OLD_MS = 7 * 24 * HOUR;

/** When the last word on a card was said, by either side. */
export function lastWord(c: Card): string {
  return [...c.answers, ...c.comments].reduce((at, x) => (x.at > at ? x.at : at), c.againAt ?? c.openedAt);
}

/**
 * Whether an answered card was left: it is the agent's turn, and the agent that has it stopped
 * without closing the card or putting it back. Until then the card stays out of the human's way.
 */
export function isLeft(c: Card, s: Pick<Snapshot, "runs" | "generatedAt">): boolean {
  if (c.status !== "answered" || c.unrouted) return false;
  const quiet = Date.parse(s.generatedAt) - Date.parse(lastWord(c));
  if (c.ownerEnded) return quiet > LEFT_ENDED_MS;
  const owner = c.session ?? c.lead;
  return quiet > LEFT_QUIET_MS && !s.runs.some((r) => !r.done && sameSession(r.id, owner));
}

export function cardVerb(c: Card): string {
  if (c.kind === "decide") return c.action ? "Approve" : c.options?.length ? "Choose" : "Answer";
  return c.kind === "try" ? "Try" : "Do";
}

/** Most pressing first: what holds an agent up, then questions, then what is ready for the human. */
const RANK: Record<NeedKind, number> = { permission: 0, card: 2, deploy: 1, ask: 4, stranded: 5, turn: 6, review: 7, thread: 8, left: 9 };
const rank = (n: Need, now: number) => (n.kind === "left" && now - Date.parse(n.at!) > LEFT_OLD_MS ? RANK.left + 1 : n.card && n.kind === "card" ? (n.card.kind === "block" ? 0.5 : n.card.kind === "try" ? 3 : 2) : RANK[n.kind]);

/** Everything that needs the human, most pressing first and the longest waiting first within that. */
export function needs(s: Snapshot | undefined): Need[] {
  if (!s) return [];
  const out: Need[] = [];
  for (const c of s.cards) {
    const common = { key: `card:${c.id}`, project: c.project, title: c.title, card: c };
    if (c.status === "open" && c.kind !== "todo") out.push({ ...common, kind: "card", verb: cardVerb(c), at: cardStart(c), counts: true });
    else if (c.status === "answered" && c.unrouted) out.push({ ...common, kind: "stranded", verb: "Assign", at: c.answers.at(-1)?.at ?? c.openedAt, counts: false });
    else if (isLeft(c, s)) out.push({ ...common, kind: "left", verb: "Left", at: lastWord(c), counts: false });
  }
  for (const r of s.runs) {
    if (!r.asks) continue;
    const held = r.asks.via === "permission";
    out.push({ key: `run:${r.id}`, kind: held ? "permission" : "ask", verb: held ? "Allow" : "Reply", project: projectOf(r, s), title: r.asks.text, at: r.asks.at ?? r.lastActivity, counts: held, run: r });
  }
  for (const d of s.deploys ?? []) out.push({ key: `deploy:${d.key}`, kind: "deploy", verb: "Deploy", project: d.project, title: d.title, at: d.since, counts: true, deploy: d });
  for (const p of s.prs ?? []) {
    const common = { key: `pr:${p.key}`, project: p.project, title: p.title, at: p.since, pr: p };
    if (p.yourTurn) out.push({ ...common, kind: "turn", verb: p.yourTurn === "merge" ? "Merge" : "Review", counts: !p.seen });
    else if (isReview(p)) out.push({ ...common, kind: "review", verb: "Review", counts: false });
    else if (p.unrouted) out.push({ ...common, kind: "stranded", verb: "Assign", counts: false });
  }
  for (const t of s.inbox ?? []) out.push({ key: `inbox:${t.key}`, kind: "thread", verb: "Read", project: t.project, title: t.title, at: t.at, counts: false, thread: t });
  const now = Date.parse(s.generatedAt);
  return out.sort((a, b) => rank(a, now) - rank(b, now) || (a.at ?? "").localeCompare(b.at ?? ""));
}

/** How many of them the badge counts. */
export function needsCount(s: Snapshot | undefined): number {
  return needs(s).filter((n) => n.counts).length;
}

/** Cards only the human can do, that nothing waits on. */
export function todos(s: Snapshot | undefined): Card[] {
  return (s?.cards ?? []).filter((c) => c.status === "open" && c.kind === "todo").sort((a, b) => cardStart(a).localeCompare(cardStart(b)));
}

/** Pull requests that wait on someone or something other than the human. */
export function waitingPrs(s: Snapshot | undefined): PrView[] {
  return (s?.prs ?? []).filter((p) => !isReview(p) && !p.unrouted && !p.yourTurn);
}
