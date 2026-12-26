import { describe, expect, it } from "vitest";
import { needs, needsCount, projectOf, todos, waitingPrs } from "../src/core/needs.js";
import type { Card, PrView, Run, Snapshot } from "../src/core/types.js";

const card = (id: string, over: Partial<Card> = {}): Card => ({ id, kind: "decide", project: "app", title: id, status: "open", openedAt: "2026-01-02T00:00:00Z", answers: [], comments: [], ...over });
const pr = (number: number, over: Partial<PrView> = {}): PrView => ({ key: `github.com/a/app#${number}`, url: "", repo: "a/app", number, title: `PR ${number}`, state: "open", draft: false, waitingOn: "CI", since: "2026-01-02T00:00:00Z", stalled: false, reviewRequested: false, mine: true, project: "app", ...over });
const run = (id: string, over: Partial<Run> = {}): Run => ({ id, runtime: "claude-code", kind: "session", title: id, state: "working", ...over });
const snap = (over: Partial<Snapshot>): Snapshot => ({ v: 1, generatedAt: "2026-01-02T01:00:00Z", projects: [], cards: [], runs: [], ...over });

describe("what needs the human", () => {
  it("puts what holds an agent up first, then questions, then pull requests, the longest waiting first", () => {
    const s = snap({
      cards: [card("new", { options: ["a", "b"] }), card("old", { since: "2025-12-01" }), card("stuck", { kind: "block" }), card("look", { kind: "try" }), card("later", { kind: "todo" })],
      runs: [run("s1", { asks: { text: "Which one?", via: "text" } as Run["asks"] }), run("s2", { asks: { text: "Run it?", via: "permission" } as Run["asks"] })],
      prs: [pr(1, { yourTurn: "merge" }), pr(2)],
    });
    expect(needs(s).map((n) => n.key)).toEqual(["run:s2", "card:stuck", "card:old", "card:new", "card:look", "run:s1", "pr:github.com/a/app#1"]);
    expect(needs(s).map((n) => n.verb)).toEqual(["Allow", "Do", "Answer", "Choose", "Try", "Reply", "Merge"]);
    expect(todos(s).map((c) => c.id)).toEqual(["later"]);
  });

  it("counts what waits on the human now: not a guess from a log, nor a pull request they have seen", () => {
    const s = snap({
      cards: [card("c1")],
      runs: [run("s1", { asks: { text: "?", via: "text" } as Run["asks"] }), run("s2", { asks: { text: "?", via: "permission" } as Run["asks"] })],
      prs: [pr(1, { yourTurn: "merge" }), pr(2, { yourTurn: "review", seen: true }), pr(3, { reviewRequested: true, mine: false })],
    });
    expect(needs(s)).toHaveLength(6);
    expect(needsCount(s)).toBe(3);
  });

  it("asks for a lead where no session gets an answer or a pull request's news", () => {
    const s = snap({ cards: [card("c1", { status: "answered", unrouted: true })], prs: [pr(1, { unrouted: true }), pr(2, { unrouted: true, yourTurn: "merge" }), pr(3)] });
    expect(needs(s).map((n) => `${n.kind} ${n.verb}`)).toEqual(["stranded Assign", "stranded Assign", "turn Merge"]);
    expect(waitingPrs(s).map((p) => p.number)).toEqual([3]);
  });

  it("places a session that claimed no project by its parent, or by a pull request it owns", () => {
    const s = snap({ runs: [run("s1-long"), run("sub", { parent: "s1-long" }), run("s2")], prs: [pr(1, { session: "s1", project: "tools" })] });
    expect(s.runs.map((r) => projectOf(r, s))).toEqual(["tools", "tools", undefined]);
  });

  it("keeps an answered card out of the way while its agent is at it, and brings it back when the agent left", () => {
    const answered = (id: string, at: string, over: Partial<Card> = {}) => card(id, { status: "answered", session: "s1-long", answers: [{ seq: 1, at, by: "human", comment: "no ears" }], ...over });
    const now = "2026-01-20T12:00:00Z";
    const left = (c: Card, runs: Run[] = []) => needs(snap({ generatedAt: now, cards: [c], runs })).map((n) => n.kind);
    // quiet for a day, with no sign of the session
    expect(left(answered("c1", "2026-01-20T10:00:00Z"))).toEqual([]);
    expect(left(answered("c1", "2026-01-19T10:00:00Z"))).toEqual(["left"]);
    expect(left(answered("c1", "2026-01-19T10:00:00Z"), [run("s1-long", { state: "idle" })])).toEqual([]);
    // a note from the agent counts as a word on it
    expect(left(answered("c1", "2026-01-19T10:00:00Z", { comments: [{ seq: 2, at: "2026-01-20T09:00:00Z", by: "agent", text: "On it" }] }))).toEqual([]);
    // the session said it is done
    expect(left(answered("c1", "2026-01-20T10:00:00Z", { ownerEnded: true, lead: "s2" }))).toEqual(["left"]);
    expect(left(answered("c1", "2026-01-20T11:30:00Z", { ownerEnded: true, lead: "s2" }))).toEqual([]);
    // it does not count in the badge, and the ones from long ago come last
    const s = snap({ generatedAt: now, cards: [answered("old", "2026-01-03T00:00:00Z"), answered("new", "2026-01-18T00:00:00Z"), card("open")] });
    expect(needs(s).map((n) => n.card!.id)).toEqual(["open", "new", "old"]);
    expect(needsCount(s)).toBe(1);
  });
});
