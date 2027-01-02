import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { freshHome } from "./helpers.js";
import { attachLines, buildMedia, gatherMedia, mediaHints, parseAttach } from "../src/core/media.js";
import { saysJoined } from "../src/core/lang.js";
import { againCard, answerCard, editCard, openCard, readState } from "../src/core/ops.js";

let home = "";
beforeEach(() => {
  home = freshHome();
});

describe("captions on attachments", () => {
  it("reads caption=file, and a plain file as before", () => {
    expect(parseAttach("Now=/abs/now.png")).toEqual({ file: "/abs/now.png", caption: "Now" });
    expect(parseAttach("Ring removed=C:\\\\shots\\\\ring.png")).toEqual({ file: "C:\\\\shots\\\\ring.png", caption: "Ring removed" });
    expect(parseAttach("Before=https://example.com/a.png")).toEqual({ file: "https://example.com/a.png", caption: "Before" });
    expect(parseAttach("/abs/plain.png")).toEqual({ file: "/abs/plain.png" });
    // a = that is not followed by a path is part of the file name
    expect(parseAttach("shots/a=b.png")).toEqual({ file: "shots/a=b.png" });
  });

  it("keeps a file whose own name holds = when it exists", () => {
    const f = path.join(home, "x=y.png");
    fs.writeFileSync(f, "x");
    expect(parseAttach(f)).toEqual({ file: f });
  });

  it("points at attachments by place, caption or file name, and says which names there are", () => {
    const specs = [{ file: "/a/now.png", caption: "Now" }, { file: "/a/after.png", caption: "After" }, { file: "/a/plain.png" }];
    expect(buildMedia(specs, { compare: ["Now,after"], optionAttach: ["2=3", "1=now"], grid: 2 }, 2)).toEqual({
      captions: ["Now", "After", null],
      compare: [[0, 1]],
      options: [1, null, 2],
      grid: 2,
    });
    expect(buildMedia(specs, { compare: ["plain.png,1"] }, 0)?.compare).toEqual([[2, 0]]);
    expect(() => buildMedia(specs, { compare: ["Now,Later"] }, 0)).toThrow(/no attachment "Later".*1 \(Now\), 2 \(After\), 3/);
    expect(() => buildMedia(specs, { compare: ["Now"] }, 0)).toThrow(/two or more/);
    expect(() => buildMedia(specs, { compare: ["1,2", "2,3"] }, 0)).toThrow(/in two comparisons/);
    expect(() => buildMedia(specs, { optionAttach: ["3=1"] }, 2)).toThrow(/between 1 and 2/);
    expect(() => buildMedia(specs, { optionAttach: ["1=1"] }, 0)).toThrow(/needs choices/);
    expect(() => buildMedia(specs, { grid: 9 }, 0)).toThrow(/1 to 6/);
    expect(buildMedia([{ file: "/a.png" }], {}, 0)).toBeUndefined();
  });

  it("hints when pictures have no captions", () => {
    const two = ["/a/1.png", "/a/2.png"];
    expect(mediaHints({ id: "c1", attach: two })[0]).toMatch(/2 of 2 pictures.*parawatch edit c1 --attach/);
    expect(mediaHints({ id: "c1", attach: ["/a/1.mp3", "/a/2.wav"], media: { captions: ["A", null] } })[0]).toMatch(/1 of 2 pictures, videos and sounds/);
    expect(mediaHints({ id: "c1", attach: two, media: { captions: ["A", "B"] } })).toEqual([]);
    expect(mediaHints({ id: "c1", attach: ["/a/1.png", "/a/log.txt"] })).toEqual([]);
  });

  it("text views name each attachment with its caption, choice and comparison", () => {
    expect(attachLines(["/a/1.png", "/a/2.png"], { captions: ["Now", null], options: [null, 2], compare: [[0, 1]] })).toEqual(["Now: /a/1.png [compare 1]", "/a/2.png [choice 2, compare 1]"]);
  });
});

describe("cards keep their layout", () => {
  it("opens with captions and keeps them by place, not by path", () => {
    const c = openCard({ kind: "decide", project: "app", title: "Halo?", options: ["Outline", "Keep"], attach: ["Now=/x/now.png", "Outline=/x/outline.png"], compare: ["Now,Outline"], optionAttach: ["1=Outline"] });
    expect(c.attach).toEqual(["/x/now.png", "/x/outline.png"]);
    expect(c.media).toEqual({ captions: ["Now", "Outline"], compare: [[0, 1]], options: [null, 1] });
  });

  it("an edit of the layout alone keeps the files and captions; new files replace them all", () => {
    const c = openCard({ kind: "try", project: "app", title: "Look", attach: ["Now=/x/now.png", "After=/x/after.png"] });
    const grid = editCard(c.id, { grid: 2 });
    expect(grid.media).toEqual({ captions: ["Now", "After"], grid: 2 });
    const cmp = editCard(c.id, { compare: ["1,2"] });
    expect(cmp.media).toEqual({ captions: ["Now", "After"], compare: [[0, 1]], grid: 2 });
    expect(editCard(c.id, { grid: 0 }).media).toEqual({ captions: ["Now", "After"], compare: [[0, 1]] });
    const plain = editCard(c.id, { attach: ["/x/only.png"] });
    expect(plain.attach).toEqual(["/x/only.png"]);
    expect(plain.media).toBeUndefined();
    expect(readState().cards.get(c.id)?.media).toBeUndefined();
  });

  it("refuses a layout change once the human has answered", async () => {
    const { answerCard } = await import("../src/core/ops.js");
    const c = openCard({ kind: "try", project: "app", title: "Look", attach: ["A=/x/a.png", "B=/x/b.png"] });
    answerCard(c.id, { comment: "fine" });
    expect(() => editCard(c.id, { grid: 2 })).toThrow(/already answered/);
  });
});

describe("pictures given as what they are", () => {
  const card = { kind: "decide" as const, project: "app" };

  it("--before and --after are one comparison, named in the language of the title", () => {
    const c = openCard({ ...card, title: "Better?", before: ["/a/1.png"], after: ["/a/2.png"] });
    expect(c.attach).toEqual(["/a/1.png", "/a/2.png"]);
    expect(c.media).toEqual({ captions: ["Before", "After"], compare: [[0, 1]] });
    expect(openCard({ ...card, title: "나아졌나요?", before: ["/a/1.png"], after: ["/a/2.png"] }).media?.captions).toEqual(["전", "후"]);
    expect(openCard({ ...card, title: "x", before: ["Off=/a/1.png"], after: ["On=/a/2.png"] }).media?.captions).toEqual(["Off", "On"]);
  });

  it("takes several pairs, each with its name, and the other attachments after them", () => {
    const c = openCard({ ...card, title: "x", before: ["Shop=/a/1.png", "/a/3.png"], after: ["Shop=/a/2.png", "Result=/a/4.png"], attach: ["Log=/a/log.txt"] });
    expect(c.attach).toEqual(["/a/1.png", "/a/2.png", "/a/3.png", "/a/4.png", "/a/log.txt"]);
    expect(c.media).toEqual({ captions: ["Shop: Before", "Shop: After", "Result: Before", "Result: After", "Log"], compare: [[0, 1], [2, 3]] });
    expect(() => openCard({ ...card, title: "x", before: ["/a/1.png"] })).toThrow(/go in pairs: 1 before, 0 after/);
  });

  it("a choice takes its own picture, and a choice that only holds a = stays as it is", () => {
    const c = openCard({ ...card, title: "x", options: ["Blue=/a/blue.png", " ", "Red=/a/red.mp4", "fps=60", "Later"] });
    expect(c.options).toEqual(["Blue", "Red", "fps=60", "Later"]);
    expect(c.attach).toEqual(["/a/blue.png", "/a/red.mp4"]);
    expect(c.media).toEqual({ captions: ["Blue", "Red"], options: [1, 2] });
  });

  it("places in --compare still count the --attach files", () => {
    const c = openCard({ ...card, title: "x", options: ["Blue=/a/blue.png"], attach: ["A=/a/1.png", "B=/a/2.png"], compare: ["1,2"] });
    expect(c.attach).toEqual(["/a/1.png", "/a/2.png", "/a/blue.png"]);
    expect(c.media).toMatchObject({ compare: [[0, 1]], options: [null, null, 1] });
  });

  it("two attachments captioned before and after are a comparison by themselves", () => {
    expect(openCard({ ...card, title: "x", attach: ["전=/a/1.png", "후=/a/2.png"] }).media?.compare).toEqual([[0, 1]]);
    expect(openCard({ ...card, title: "x", attach: ["Before=/a/1.png", "After=/a/2.png"], grid: 2 }).media?.compare).toBeUndefined();
    expect(openCard({ ...card, title: "x", attach: ["Shop=/a/1.png", "Result=/a/2.png"] }).media?.compare).toBeUndefined();
  });

  it("works when a card is changed or put back, and replaces what it had", () => {
    const c = openCard({ ...card, title: "x", attach: ["Old=/a/0.png"] });
    expect(editCard(c.id, { before: ["/a/1.png"], after: ["/a/2.png"] }).attach).toEqual(["/a/1.png", "/a/2.png"]);
    answerCard(c.id, { comment: "and now?" });
    const again = againCard(c.id, "new", { options: ["Blue=/a/blue.png", "Red=/a/red.png"] });
    expect(again).toMatchObject({ options: ["Blue", "Red"], attach: ["/a/blue.png", "/a/red.png"], media: { captions: ["Blue", "Red"], options: [1, 2] } });
    expect(again.media?.compare).toBeUndefined();
  });

  it("refuses one picture that holds both, before the card opens", () => {
    expect(() => openCard({ ...card, title: "x", attach: ["Before and after=/a/1.png"] })).toThrow(/--before \/abs\/before.png --after/);
    expect(readState().cards.size).toBe(0);
    // only pictures and videos can be such a sheet
    expect(gatherMedia({ attach: ["Before and after=/a/notes.md"] }, "x").attach).toEqual(["Before and after=/a/notes.md"]);
  });

  it("knows such a caption from one that only mentions a time or a side", () => {
    for (const s of ["before/after", "Left: now, right: new", "전후 비교", "전·후", "전(왼쪽)과 후(오른쪽)", "왼쪽이 지금, 오른쪽이 새 화면", "위가 전이고 아래가 후", "가게 1080x1920 전·후", "배틀로얄(왼쪽 끔, 오른쪽 켬)"])
      expect(saysJoined(s), s).toBe(true);
    for (const s of ["After", "후", "가게 후", "Left wall", "왼쪽 게임 화면, 오른쪽 Blender", "왼쪽 A, 오른쪽 B", "3일 전후", "오전과 오후", "안전 후크", "Before the boss", "눈을 뜬 직후"])
      expect(saysJoined(s), s).toBe(false);
  });
});
