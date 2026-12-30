import { describe, expect, it } from "vitest";
import { linkRefs, refPieces, type RefContext, plainLinks } from "../src/refs";

const ctx: RefContext = {
  repo: "github.com/acme/game",
  repos: ["github.com/acme/game", "github.com/kim/ways", "github.com/kim/kit", "github.com/acme/kit", "ghe.example.com/team/api"],
  known: [{ key: "github.com/acme/game#12", url: "https://github.com/acme/game/pull/12", title: "Fix the hinge" }],
};
const links = (text: string, c = ctx) => refPieces(text, c).filter((p) => typeof p !== "string");

describe("issue and pull request references", () => {
  it("links a bare number to the card's repository, and a known pull request to itself", () => {
    expect(refPieces("Ship the ending (#829)?", ctx)).toEqual(["Ship the ending (", { text: "#829", url: "https://github.com/acme/game/issues/829" }, ")?"]);
    expect(links("PR #12 입니다")).toEqual([{ text: "#12", url: "https://github.com/acme/game/pull/12", title: "Fix the hinge" }]);
    // next to Korean text, which is not a word character here
    expect(links("설계(#227)대로")).toEqual([{ text: "#227", url: "https://github.com/acme/game/issues/227" }]);
  });

  it("reads a repository named without its owner only when one known repository has that name", () => {
    expect(links("ways#28")).toEqual([{ text: "ways#28", url: "https://github.com/kim/ways/issues/28" }]);
    // two owners have a kit: no guess
    expect(links("kit#3")).toEqual([]);
    expect(links("other#3")).toEqual([]);
    expect(links("acme/kit#3")).toEqual([{ text: "acme/kit#3", url: "https://github.com/acme/kit/issues/3" }]);
    expect(links("team/api#5")).toEqual([{ text: "team/api#5", url: "https://ghe.example.com/team/api/issues/5" }]);
  });

  it("leaves what is not a reference, and a card with no repository, alone", () => {
    expect(links("color #fff, #1a2b3c, a/b.ts#L12, file#12x, &#123;, c#4-5")).toEqual([]);
    expect(links("see #12", { repos: ctx.repos })).toEqual([]);
  });

  it("links in Markdown outside code and existing links", () => {
    const md = ["Fixed in #12 and ways#28.", "`#13` and [#14](https://x.test) and https://github.com/acme/game/pull/15#top", "```", "#16", "```", "after #17"].join("\n");
    expect(linkRefs(md, ctx).split("\n")).toEqual([
      'Fixed in [#12](https://github.com/acme/game/pull/12 "Fix the hinge") and [ways#28](https://github.com/kim/ways/issues/28).',
      "`#13` and [#14](https://x.test) and https://github.com/acme/game/pull/15#top",
      "```",
      "#16",
      "```",
      "after [#17](https://github.com/acme/game/issues/17)",
    ]);
  });
});

describe("plainLinks", () => {
  it("keeps web pages, and turns what only the session's app can open into words", () => {
    expect(plainLinks("See [the page](https://a.example/x_(1)) and [export.ts:41](src/export.ts:41), [a tab](#terminal/3).")).toBe("See [the page](https://a.example/x_(1)) and export.ts:41, a tab.");
  });
  it("keeps a file by its whole path, as the system opens it", () => {
    expect(plainLinks("[shot](/Users/me/a%20b/shot.png) [line](</tmp/x.ts:12>) [win](C:/a/b.md:3-9)")).toBe("[shot](</Users/me/a b/shot.png>) [line](</tmp/x.ts>) [win](<C:/a/b.md>)");
  });
});
