/**
 * What the human said to sessions and what came back, as the panel lists it. Runs in the phone app
 * too, so it only works on what it is given; reading the logs is in adapters/exchanges.ts.
 */
import type { Exchange, ExchangeReply, Run } from "./types.js";

/** How far back the list goes. */
export const EXCHANGES_KEPT_MS = 3 * 24 * 3_600_000;

/** `exchanges/<device>.json` in the shared folder: the latest ones of a machine's sessions. */
export interface SharedExchanges {
  v: 1;
  device: string;
  at: string;
  exchanges: Exchange[];
}

const SHARED = 60;
const SHARED_CHARS = 6000;

/** An answer the human has not read yet. */
export const isUnread = (x: Exchange): boolean => x.answer !== undefined && !x.read;

/** Whether its session can be opened from here: on another machine only through its Remote Control link. */
export const canOpenExchange = (x: Exchange): boolean => !x.device || !!x.remote;

/** The sessions of these exchanges that no run stands for any more, so one that ended days ago still opens. */
export function sessionsOf(all: Exchange[] | undefined, runs: Run[]): Run[] {
  const out = new Map<string, Run>();
  const known = new Set(runs.map((r) => r.id));
  for (const x of all ?? []) if (!known.has(x.session) && !out.has(x.session)) out.set(x.session, { id: x.session, runtime: x.runtime, kind: "session", title: x.from ?? x.session.slice(0, 8), project: x.project, state: "idle", remote: x.remote, device: x.device });
  return [...out.values()];
}

/** What other machines are given: every answer not read yet and the latest others, long ones cut. */
export function toShare(all: Exchange[]): Exchange[] {
  const cut = (s: string) => (s.length > SHARED_CHARS ? `${s.slice(0, SHARED_CHARS - 1).trimEnd()}…` : s);
  return all
    .filter((x, i) => i < SHARED || isUnread(x))
    .slice(0, SHARED * 2)
    .map((x) => ({ ...x, answer: x.answer && cut(x.answer), later: x.later && { ...x.later, text: cut(x.later.text) } }));
}

const ABOUT_SAID = 600;
const ABOUT_ANSWER = 3000;

/**
 * What the human writes about an exchange, for its session. It carries what it is about, so the
 * session need not look for it: reports may have piled up since, or its conversation been compacted.
 */
export function replyTo(x: Exchange, text: string, attach?: string[], now = Date.now()): ExchangeReply {
  const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
  const at = new Date(now).toISOString();
  return {
    id: `${x.session}@${at}`,
    session: x.session,
    runtime: x.runtime,
    at,
    text: text.trim(),
    attach: attach?.length ? attach : undefined,
    about: { id: x.id, at: x.at, said: cut(x.said, ABOUT_SAID), answer: x.answer && cut(x.answer, ABOUT_ANSWER), answeredAt: x.answeredAt, later: x.later && { ...x.later, text: cut(x.later.text, ABOUT_ANSWER) } },
    project: x.project,
    from: x.from,
    remote: x.remote,
  };
}

/** How long a session's machine may take to show words the session got, before they are no longer shown on their own. */
const GIVEN_SHOWS_MS = 2 * 60_000;

/** Replies the logs do not show yet, as exchanges: the ones not with their session, and the ones just given to it. */
function onTheWay(replies: ReadonlyMap<string, ExchangeReply>, all: Exchange[], now: number): Exchange[] {
  const known = new Map(all.map((x) => [x.id, x]));
  return [...replies.values()]
    .filter((r) => !known.has(r.id) && (!r.given || now - Date.parse(r.given) < GIVEN_SHOWS_MS))
    .map((r) => {
      const about = known.get(r.about.id);
      return { id: r.id, session: r.session, runtime: r.runtime, at: r.at, said: r.text || "(a picture)", to: r.about.id, waiting: !r.given || undefined, project: r.project, from: about?.from ?? r.from, remote: r.remote, device: about?.device, archived: about?.archived };
    });
}

/** The exchanges of this machine and the others as one list, the last said first, with what was read anywhere. */
export function joinExchanges(own: Exchange[], others: SharedExchanges[], read: ReadonlyMap<string, string>, replies: ReadonlyMap<string, ExchangeReply> = new Map(), now = Date.now()): Exchange[] {
  const since = new Date(now - EXCHANGES_KEPT_MS).toISOString();
  const all: Exchange[] = [...own, ...others.flatMap((o) => (Array.isArray(o.exchanges) ? o.exchanges.map((x) => ({ ...x, device: o.device })) : []))];
  return [...all, ...onTheWay(replies, all, now)]
    .filter((x) => (x.later?.at ?? x.answeredAt ?? x.at) >= since)
    .map((x) => (!x.read && read.has(x.id) ? { ...x, read: true } : x))
    .sort((a, b) => b.at.localeCompare(a.at));
}
