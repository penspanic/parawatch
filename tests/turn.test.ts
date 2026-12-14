import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { humanTurn, parsePrRef, prViews, type GithubCache, type PrStatus } from "../src/core/github.js";
import { addProject, claimSession, linkPr } from "../src/core/ops.js";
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
