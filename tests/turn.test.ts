import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { humanTurn, parsePrRef, prViews, type GithubCache, type PrStatus } from "../src/core/github.js";
import { addProject, claimSession, ignorePr, linkPr, markPrsSeen, prEvent, unlinkPr } from "../src/core/ops.js";
import { fold } from "../src/core/state.js";
import { readEvents } from "../src/core/store.js";
import { freshHome } from "./helpers.js";

/**
 * An agent's pull request that waits on the human's review or merge counts as their turn, once it
 * has waited a few minutes, so the human hears of it without a card.
 */
const NOW = Date.parse("2026-12-14T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

function status(n: number, over: Partial<PrStatus> = {}): PrStatus {
  const ref = parsePrRef(`acme/game#${n}`)!;
  return { ...ref, title: `PR ${n}`, author: "me", state: "open", draft: false, pending: [], reviews: [], comments: 0, ci: "SUCCESS", autoMerge: false, updatedAt: minutesAgo(30), mine: true, reviewRequested: false, ...over };
}

function cache(prs: PrStatus[], waited = 30): GithubCache {
  return { prs, since: Object.fromEntries(prs.map((p) => [p.key, { waitingOn: "x", since: minutesAgo(waited) }])) } as unknown as GithubCache;
}

let home = "";
beforeEach(() => {
  home = freshHome();
  claimSession({ session: "aaaa1111-0001", project: "game", task: "#1" });
});

const turns = (c: GithubCache) => Object.fromEntries(prViews(c, fold(readEvents()), [], NOW).map((p) => [p.number, p.yourTurn ?? "-"]));

describe("the human's turn on an agent's pull request", () => {
  it("is a green pull request waiting on a merge or a review, and nothing that waits on others", () => {
    expect(humanTurn("merge", false)).toBe("merge");
    expect(humanTurn("no reviewer", false)).toBe("review");
    expect(humanTurn("review", true)).toBe("review");
    expect(humanTurn("review", false)).toBeUndefined();
    for (const w of ["draft", "CI", "CI failed", "conflict", "changes requested", "merge queue", "auto-merge", "merge held"]) expect(humanTurn(w, true)).toBeUndefined();
  });

  it("needs the pull request to be an agent's, ready, and waiting for a few minutes", () => {
    for (const n of [1, 2, 3, 4, 5]) linkPr({ pr: parsePrRef(`acme/game#${n}`)!, session: "aaaa1111-0001" });
    const prs = [
      status(1),
      status(2, { draft: true }),
      status(3, { ci: "FAILURE" }),
      status(4, { ci: "PENDING" }),
      status(5, { reviewDecision: "REVIEW_REQUIRED" }),
      // the human's own, linked to no session
      status(6),
    ];
    expect(turns(cache(prs))).toEqual({ 1: "merge", 2: "-", 3: "-", 4: "-", 5: "review", 6: "-" });
    // ready a moment ago: the agent may merge it itself
    expect(turns(cache([status(1)], 3))).toEqual({ 1: "-" });
    // unless it has ended: no one is left to merge it
    claimSession({ session: "aaaa1111-0001", done: "Opened #1" });
    expect(turns(cache([status(1)], 3))).toEqual({ 1: "merge" });
  });

  it("counts the human's own pull request in a registered project's repository as an agent's", () => {
    // agents open pull requests with the human's gh, and a session may not have linked one
    const dir = path.join(home, "game");
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".git", "config"), '[remote "origin"]\n\turl = git@github.com:acme/game.git\n');
    addProject("game", [dir]);
    expect(turns(cache([status(6), status(7, { mine: false })]))).toEqual({ 6: "merge", 7: "-" });
    // its project is not set from the repository: no session took it on, so its news is not routed
    expect(prViews(cache([status(6)]), fold(readEvents()), [], NOW)[0]!.project).toBeUndefined();
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ github: { agentsMerge: ["game"] } }));
    expect(turns(cache([status(6)]))).toEqual({ 6: "-" });
  });

  it("never comes for a project whose agents merge their own", () => {
    linkPr({ pr: parsePrRef("acme/game#1")!, session: "aaaa1111-0001" });
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ github: { agentsMerge: ["game"], turnMinutes: 0 } }));
    expect(turns(cache([status(1)], 0))).toEqual({ 1: "-" });
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ github: { turnMinutes: 0 } }));
    expect(turns(cache([status(1)], 0))).toEqual({ 1: "merge" });
  });
});

describe("whose merge it is", () => {
  it("is the human's only in a repository they run; a review asked of them is theirs anywhere", () => {
    for (const role of [undefined, "ADMIN", "MAINTAIN"]) {
      expect(humanTurn("merge", false, role)).toBe("merge");
      expect(humanTurn("no reviewer", false, role)).toBe("review");
    }
    for (const role of ["WRITE", "TRIAGE", "READ"]) {
      expect(humanTurn("merge", false, role)).toBeUndefined();
      expect(humanTurn("no reviewer", false, role)).toBeUndefined();
      expect(humanTurn("review", true, role)).toBe("review");
    }
  });

  it("leaves a pull request in someone else's repository waiting on its owner", () => {
    linkPr({ pr: parsePrRef("acme/game#1")!, session: "aaaa1111-0001" });
    linkPr({ pr: parsePrRef("acme/game#2")!, session: "aaaa1111-0001" });
    expect(turns(cache([status(1, { permission: "WRITE" }), status(2, { permission: "ADMIN" })]))).toEqual({ 1: "-", 2: "merge" });
  });
});

describe("ignoring a pull request on the human's turn", () => {
  const view = (c: GithubCache) => prViews(c, fold(readEvents()), [], NOW)[0]!;

  it("takes it off their turn and out of stuck until someone reviews or comments", () => {
    const ref = parsePrRef("acme/game#1")!;
    linkPr({ pr: ref, session: "aaaa1111-0001" });
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ github: { stallHours: { merge: 1 } } }));
    const c = cache([status(1)], 600);
    expect(view(c)).toMatchObject({ yourTurn: "merge", stalled: true });
    ignorePr(ref.key, true);
    expect(view(c)).toMatchObject({ yourTurn: undefined, ignored: true, stalled: false });
    // CI running again is not someone turning to the human
    prEvent(ref, "ci_passed");
    expect(view(c).ignored).toBe(true);
    prEvent(ref, "commented", { by: "kim" });
    expect(view(c)).toMatchObject({ yourTurn: "merge", ignored: undefined });
  });

  it("can be taken back, and says so when there is nothing to take back", () => {
    const ref = parsePrRef("acme/game#1")!;
    linkPr({ pr: ref, session: "aaaa1111-0001" });
    expect(() => ignorePr(ref.key, false)).toThrow(/not ignored/);
    ignorePr(ref.key, true);
    ignorePr(ref.key, false);
    expect(view(cache([status(1)])).yourTurn).toBe("merge");
  });

  it("is also what unlinking a pull request the human's log or repository would count does", () => {
    const ref = parsePrRef("acme/game#1")!;
    linkPr({ pr: ref, session: "aaaa1111-0001" });
    unlinkPr(ref.key);
    const runs = [{ id: "aaaa1111-0001", createdPrs: [ref.url] }] as unknown as Parameters<typeof prViews>[2];
    expect(prViews(cache([status(1)]), fold(readEvents()), runs, NOW)[0]!.yourTurn).toBeUndefined();
  });
});

describe("seeing a pull request on the human's turn", () => {
  const view = (c: GithubCache) => prViews(c, fold(readEvents()), [], NOW)[0]!;

  it("marks it seen until someone reviews or comments on it, and is told once", () => {
    const ref = parsePrRef("acme/game#1")!;
    linkPr({ pr: ref, session: "aaaa1111-0001" });
    const c = cache([status(1)]);
    expect(view(c)).toMatchObject({ yourTurn: "merge", seen: undefined });
    markPrsSeen([ref.key, ref.key]);
    markPrsSeen([ref.key]);
    expect(readEvents().filter((e) => e.type === "pr.seen")).toHaveLength(1);
    expect(view(c)).toMatchObject({ yourTurn: "merge", seen: true });
    // CI running again is nothing new for the human
    prEvent(ref, "ci_passed");
    expect(view(c).seen).toBe(true);
    prEvent(ref, "approved", { by: "kim" });
    expect(view(c).seen).toBeUndefined();
  });

  it("says nothing of pull requests that are not on the human's turn", () => {
    const ref = parsePrRef("acme/game#3")!;
    linkPr({ pr: ref, session: "aaaa1111-0001" });
    markPrsSeen([ref.key]);
    expect(view(cache([status(3, { ci: "PENDING" })])).seen).toBeUndefined();
  });
});
