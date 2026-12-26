import { beforeEach, describe, expect, it } from "vitest";
import { againCard, answerCard, claimSession, closeCard, commentCard, dismissCard, editCard, heldBy, openCard, readInbox, readState, UserError } from "../src/core/ops.js";
import { cardDetail, cardLine, inboxLine } from "../src/core/format.js";
import { fold } from "../src/core/state.js";
import { readEvents } from "../src/core/store.js";
import type { PwEvent } from "../src/core/types.js";
import { freshHome } from "./helpers.js";

beforeEach(() => {
  freshHome();
});

const now = (id = "c1") => readState().cards.get(id)!;
const ask = () =>
  openCard({
    kind: "decide",
    project: "game",
    title: "Which look?",
    body: "Two sketches.",
    options: ["Big ears", "Helmet"],
    recommend: 1,
    attach: ["Ears=/a/ears.png", "Helmet=/a/helmet.png"],
    compare: ["Ears,Helmet"],
    optionAttach: ["1=Ears", "2=Helmet"],
    session: "artist-1",
  });

describe("a card the agent puts back in front of the human", () => {
  it("shows what is new and keeps the earlier round as it was", () => {
    ask();
    answerCard("c1", { comment: "no ears, then show me again" });
    commentCard("c1", "After the planet is in.", "agent");
    expect(now().status).toBe("answered");
    againCard("c1", "The ears are gone.", { attach: ["Front=/a/front.png"], options: ["Use it", "Not yet"] });
    const c = now();
    expect(c).toMatchObject({ status: "open", title: "Which look?", body: "Two sketches.", options: ["Use it", "Not yet"], attach: ["/a/front.png"], media: { captions: ["Front"] }, answers: [] });
    expect(c.recommend).toBeUndefined();
    expect(c.comments.map((m) => m.text)).toEqual(["The ears are gone."]);
    expect(c.rounds).toHaveLength(1);
    expect(c.rounds![0]).toMatchObject({ options: ["Big ears", "Helmet"], recommend: 1, attach: ["/a/ears.png", "/a/helmet.png"], media: { compare: [[0, 1]], options: [1, 2] } });
    expect(c.rounds![0]!.answers.map((a) => a.comment)).toEqual(["no ears, then show me again"]);
    expect(c.rounds![0]!.comments.map((m) => m.text)).toEqual(["After the planet is in."]);
    expect(cardLine(c)).toContain("round 2");
    expect(cardDetail(c)).toMatch(/Round 1,[\s\S]*human: no ears, then show me again[\s\S]*Round 2,[\s\S]*agent: The ears are gone\./);
  });

  it("changes only what is given, and drops what was tied to choices that are gone", () => {
    ask();
    answerCard("c1", { comment: "what is the difference?" });
    againCard("c1", "The helmet copies yours.");
    expect(now()).toMatchObject({ options: ["Big ears", "Helmet"], recommend: 1, attach: ["/a/ears.png", "/a/helmet.png"], media: { options: [1, 2], compare: [[0, 1]] } });
    answerCard("c1", { comment: "one with both?" });
    againCard("c1", "Now with both.", { options: ["Both", "Helmet", "Neither"], recommend: 3 });
    expect(now()).toMatchObject({ options: ["Both", "Helmet", "Neither"], recommend: 3, attach: ["/a/ears.png", "/a/helmet.png"], media: { compare: [[0, 1]] } });
    expect(now().media).not.toHaveProperty("options");
    expect(now().rounds).toHaveLength(2);
    // nobody answered this round, so it can still be edited
    editCard("c1", { attach: ["/a/new.png"] });
    expect(now().attach).toEqual(["/a/new.png"]);
  });

  it("needs a card that was answered, something new to say, and fitting choices", () => {
    ask();
    expect(() => againCard("c1", "look")).toThrow(/still in front of the human/);
    answerCard("c1", { choice: 1 });
    expect(() => againCard("c1", " ")).toThrow(UserError);
    expect(() => againCard("c1", "look", { recommend: 3 })).toThrow(/between 1 and 2/);
    expect(() => againCard("c1", "look", { open: ["npm start && open ."] })).toThrow(/looks like a command/);
    closeCard("c1");
    expect(() => againCard("c1", "look")).toThrow(/is closed; open a new one/);
    ask();
    dismissCard("c2");
    expect(() => againCard("c2", "look")).toThrow(/dismissed/);
  });

  it("asks for a new yes: the earlier one does not carry over to the new command", () => {
    openCard({ kind: "decide", project: "api", title: "Merge?", action: "gh pr merge 1" });
    answerCard("c1", { choice: 1 });
    expect(() => editCard("c1", { action: "gh pr merge 2" })).toThrow(/parawatch again c1/);
    againCard("c1", "It is #2 now.", { action: "gh pr merge 2" });
    expect(now()).toMatchObject({ status: "open", action: "gh pr merge 2", options: ["Do it", "Don't"], answers: [] });
    expect(now().rounds![0]).toMatchObject({ action: "gh pr merge 1" });
  });

  it("an answer written before that machine saw it come back stays with the round it was given to", () => {
    ask();
    answerCard("c1", { comment: "no ears" });
    againCard("c1", "Gone.", { options: ["Use it", "Not yet"] });
    const at = new Date(Date.now() + 1000).toISOString();
    const late = { v: 2, seq: 99, ts: at, type: "card.answer", card: "c1", by: "human", choice: 2, seen: 1 } as PwEvent;
    const c = fold([...readEvents(), late]).cards.get("c1")!;
    expect(c.status).toBe("open");
    expect(c.answers).toEqual([]);
    expect(c.rounds![0]!.answers.map((a) => [a.choice ?? a.comment, !!a.late])).toEqual([["no ears", false], [2, false]]);
    // and one to the new round is for the new round
    const right = { ...late, choice: 1, round: 2 } as PwEvent;
    expect(fold([...readEvents(), right]).cards.get("c1")).toMatchObject({ status: "answered", answers: [{ choice: 1 }] });
  });

  it("a card closed on another machine meanwhile stays closed", () => {
    ask();
    answerCard("c1", { choice: 1 });
    closeCard("c1");
    const again = { v: 2, seq: 99, ts: new Date(Date.now() + 1000).toISOString(), type: "card.again", card: "c1", by: "agent", text: "look", set: {} } as PwEvent;
    expect(fold([...readEvents(), again]).cards.get("c1")!.status).toBe("closed");
  });
});

describe("what the agent reads", () => {
  it("names the choice by the round it was made in, and says how to ask again after words", () => {
    ask();
    answerCard("c1", { comment: "no ears" });
    const words = readInbox("artist", { session: "artist-1" }, true);
    expect(inboxLine(words[0]!)).toContain('said: no ears (no choice made; when you have what they asked for, show it on the same card: parawatch again c1 "<what is new>" --attach <file>)');
    againCard("c1", "Gone.", { options: ["Use it", "Not yet"] });
    answerCard("c1", { choice: 1 });
    expect(inboxLine(readInbox("artist", { session: "artist-1" }, true)[0]!)).toBe('[game] c1 "Which look?" chose 1 (Use it)');
    // a reader that starts late hears both, each with its own choices
    const both = readInbox("late", { card: "c1" }, false);
    expect(both.map((i) => i.choiceText ?? i.comment)).toEqual(["no ears", "Use it"]);
    // a yes to an earlier round is not a yes to the card as it is now
    expect(inboxLine(both[0]!)).toBe('[game] c1 "Which look?" said: no ears; this answers round 1, not the card as it is now');
    expect(inboxLine(both[1]!)).not.toContain("round");
  });

  it("knows what a session still holds, and a session that puts a card back gets its answer", () => {
    ask();
    expect(heldBy("artist-1")).toEqual([]);
    answerCard("c1", { choice: 1 });
    expect(heldBy("artist-1").map((c) => c.id)).toEqual(["c1"]);
    claimSession({ session: "artist-2", project: "game", title: "Second artist" });
    againCard("c1", "Done, look.", {}, "artist-2");
    expect(now()).toMatchObject({ session: "artist-2", from: "Second artist" });
    answerCard("c1", { choice: 1 });
    expect(readInbox("two", { session: "artist-2" }, false).at(-1)).toMatchObject({ kind: "answer", choice: 1 });
  });
});
