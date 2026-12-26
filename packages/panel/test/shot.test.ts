import { describe, expect, it } from "vitest";
import { gridShot, overlap, shotScale, sliderShot, type Rect, type Seen } from "../src/shot";

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const cell = (label: string, place: Rect, seen = place, own = { w: 1600, h: 900 }): Seen => ({ part: { src: label, video: false, place, own, label }, seen });

describe("a comparison as one picture", () => {
  it("puts the pictures beside each other without the room the window left around them", () => {
    // each sits in the middle of a tall pane
    const s = gridShot([cell("a", r(0, 200, 640, 360)), cell("b", r(0, 200, 640, 360)), cell("c", r(80, 200, 480, 360))], 2)!;
    expect([s.w, s.h]).toEqual([640 * 2 + 8, 360 * 2 + 8]);
    expect(s.parts.map((p) => p.clip)).toEqual([r(0, 0, 640, 360), r(648, 0, 640, 360), r(80, 368, 480, 360)]);
    expect(s.parts.map((p) => p.place)).toEqual(s.parts.map((p) => p.clip));
    expect(s.parts.map((p) => p.label?.text)).toEqual(["a", "b", "c"]);
  });

  it("shows only what a zoomed pane shows", () => {
    const pane = r(0, 0, 640, 700);
    const place = r(-300, -100, 1920, 1080);
    const s = gridShot([cell("a", place, overlap(place, pane))], 1)!;
    expect([s.w, s.h]).toEqual([640, 700]);
    expect(s.parts[0]!.place).toEqual(place);
  });

  it("cuts the slider at its line, names on both sides", () => {
    const at = r(100, 50, 800, 450);
    const s = sliderShot(cell("before", at), cell("after", at), 300)!;
    expect([s.w, s.h, s.line]).toEqual([800, 450, 200]);
    expect(s.parts.map((p) => p.clip)).toEqual([r(0, 0, 200, 450), r(200, 0, 600, 450)]);
    expect(s.parts.map((p) => p.place)).toEqual([r(0, 0, 800, 450), r(0, 0, 800, 450)]);
    expect(s.parts.map((p) => !!p.label?.right)).toEqual([false, true]);
  });

  it("is as sharp as the pictures, and no larger than can be pasted", () => {
    expect(shotScale(gridShot([cell("a", r(0, 0, 800, 450))], 1)!, 1)).toBe(2);
    expect(shotScale(gridShot([cell("a", r(0, 0, 3200, 1800))], 1)!, 2)).toBe(4096 / 3200);
    const huge = gridShot([cell("a", r(0, 0, 800, 450), undefined, { w: 8000, h: 4500 })], 1)!;
    expect(shotScale(huge, 2) * huge.w).toBe(4096);
  });

  it("is nothing while no picture is in", () => {
    expect(gridShot([], 2)).toBeUndefined();
    expect(gridShot([cell("a", r(0, 0, 0, 0))], 1)).toBeUndefined();
  });
});
