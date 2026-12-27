import { describe, expect, it } from "vitest";
import { closedSince, dayStart, pastCards } from "../src/core/past.js";
import type { Card } from "../src/core/types.js";

const card = (over: Partial<Card>): Card => ({ id: "c1", kind: "decide", project: "app", title: "A?", openedAt: "2026-01-01T00:00:00Z", status: "closed", answers: [], comments: [], ...over });
const ids = (cs: Card[]) => cs.map((c) => c.id);

const cards = [
  card({ id: "c1", title: "Which ending?", options: ["Top box", "Side box"], closedAt: "2026-01-02T10:00:00Z", answers: [{ seq: 1, at: "2026-01-02T09:00:00Z", by: "human", choice: 1, comment: "Fill it to the RIM" }] }),
  card({ id: "c2", title: "Keep the trail?", project: "game", body: "Compare the spark trail.", closedAt: "2026-01-04T10:00:00Z", rounds: [{ title: "Which look?", at: "2026-01-03T10:00:00Z", answers: [], comments: [{ seq: 1, at: "2026-01-03T11:00:00Z", by: "agent", text: "redrawn in blue" }] }] }),
  card({ id: "c3", title: "Still open?", status: "open" }),
  card({ id: "c4", title: "\u1100\u1161\u11ab\u1111\u1161\u11ab color?", closedAt: "2026-01-03T10:00:00Z", closeNote: "Merged in #12" }),
];

describe("past cards", () => {
  it("has every closed card, newest first, and says how many there are", () => {
    const all = pastCards(cards, { limit: 2 });
    expect(ids(all.cards)).toEqual(["c2", "c4"]);
    expect(all.total).toBe(3);
    expect(all.projects).toEqual([{ name: "app", n: 2 }, { name: "game", n: 1 }]);
  });

  it("looks in everything a card says, for all the words, whatever their case", () => {
    const find = (text: string) => ids(pastCards(cards, { text, limit: 10 }).cards);
    expect(find("rim fill")).toEqual(["c1"]);
    expect(find("side box")).toEqual(["c1"]);
    expect(find("rim trail")).toEqual([]);
    expect(find("BLUE")).toEqual(["c2"]);
    expect(find("#12")).toEqual(["c4"]);
    // the same syllables, typed as whole ones and stored in parts
    expect(find("\uac04\ud310")).toEqual(["c4"]);
    expect(find("still")).toEqual([]);
    expect(find("  ")).toEqual(["c2", "c4", "c1"]);
  });

  it("keeps to one project, and still says what the others have", () => {
    const one = pastCards(cards, { project: "game", limit: 10 });
    expect(ids(one.cards)).toEqual(["c2"]);
    expect(one.total).toBe(1);
    expect(one.projects).toHaveLength(2);
  });

  it("knows what closed since the day began", () => {
    const noon = new Date(2026, 0, 5, 12).getTime();
    expect(Date.parse(dayStart(noon))).toBe(new Date(2026, 0, 5).getTime());
    expect(ids(closedSince(cards, "2026-01-03T00:00:00.000Z"))).toEqual(["c2", "c4"]);
  });
});
